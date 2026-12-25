"""Layer 1 core-loop REST routes: notes, open items, call cards, read-aloud TTS, and debriefs."""

from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import uuid
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from backend.config import REPO_ROOT, get_settings
from backend.db import DEFAULT_PROFILE_ID, get_db, utc_now_iso
from backend.media import (
    MAX_REST_STT_BYTES,
    SUPPORTED_AUDIO_EXTENSIONS,
    MediaValidationError,
    normalize_to_wav_16k,
    validate_rest_audio,
)
from backend.routes.health import SAFE_BETA_LABEL
from backend.sarvam.llm import (
    extract_moments_and_items,
    generate_call_card,
    has_telugu_script,
    parse_debrief,
)
from backend.sarvam.stt import transcribe_short_audio
from backend.sarvam.translate import translate_text
from backend.sarvam.tts_provider import (
    VERIFIED_PUBLIC_TE_SPEAKERS,
    TTSRequest,
    get_tts_provider,
)
from backend.telemetry import record_event

router = APIRouter(prefix="/api", tags=["layer1"])

ALLOWED_STT_MODES: frozenset[str] = frozenset(
    {"codemix", "transcribe", "translate", "verbatim", "translit"}
)
ALLOWED_ITEM_KINDS: frozenset[str] = frozenset(
    {"follow_up", "share_update", "question", "doc_check"}
)
ALLOWED_ITEM_STATUSES: frozenset[str] = frozenset({"open", "resolved", "deferred"})

_SPEAKER_META: dict[str, dict[str, str]] = {
    "kavitha_te_conversation": {
        "id": "kavitha_te_conversation",
        "label": "Kavitha (Conversation)",
        "style": "Warm, everyday dialogue",
        "language_code": "te-IN",
    },
    "kavitha_te_narration": {
        "id": "kavitha_te_narration",
        "label": "Kavitha (Narration)",
        "style": "Clear, steady reading",
        "language_code": "te-IN",
    },
    "pooja_te_conversation": {
        "id": "pooja_te_conversation",
        "label": "Pooja (Conversation)",
        "style": "Gentle, conversational",
        "language_code": "te-IN",
    },
    "tarun_te_narration": {
        "id": "tarun_te_narration",
        "label": "Tarun (Narration)",
        "style": "Calm, structured reading",
        "language_code": "te-IN",
    },
}


def get_audio_dir() -> Path:
    """Return directory for cached call-card read-aloud audio files."""
    custom = (os.getenv("GHARLINE_AUDIO_DIR") or "").strip()
    base = Path(custom) if custom else (REPO_ROOT / "data" / "audio")
    base.mkdir(parents=True, exist_ok=True)
    return base.resolve()


def _safe_json_loads(raw: str | None, fallback: Any) -> Any:
    if not raw:
        return fallback
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return fallback


def _safe_unlink(path: Path | None) -> None:
    if path is None:
        return
    try:
        if path.is_file():
            path.unlink()
    except OSError:
        pass


def _resolve_profile(conn: sqlite3.Connection, profile_id: str | None) -> dict[str, Any]:
    target_id = (profile_id or "").strip()
    if target_id:
        row = conn.execute(
            "SELECT * FROM family_profiles WHERE id = ?", (target_id,)
        ).fetchone()
        if row is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Family profile not found.",
            )
        return dict(row)

    row = conn.execute(
        "SELECT * FROM family_profiles WHERE id = ?", (DEFAULT_PROFILE_ID,)
    ).fetchone()
    if row is None:
        row = conn.execute(
            "SELECT * FROM family_profiles ORDER BY created_at ASC LIMIT 1"
        ).fetchone()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No family profile exists yet.",
        )
    return dict(row)


def _serialize_profile(row: sqlite3.Row, open_item_count: int) -> dict[str, Any]:
    return {
        "id": row["id"],
        "display_name": row["display_name"],
        "relationship": row["relationship"],
        "language_code": row["language_code"],
        "tone_pref": row["tone_pref"],
        "preferred_speaker": row["preferred_speaker"],
        "memory_snippets": _safe_json_loads(row["memory_snippets_json"], []),
        "last_call_at": row["last_call_at"],
        "is_sample": bool(row["is_sample"]),
        "open_item_count": open_item_count,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _serialize_voice_note(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "profile_id": row["profile_id"],
        "input_kind": row["input_kind"],
        "duration_sec": row["duration_sec"],
        "transcript_raw": row["transcript_raw"],
        "stt_model": row["stt_model"],
        "stt_mode": row["stt_mode"],
        "language_detected": row["language_detected"],
        "moments": _safe_json_loads(row["moments_json"], []),
        "is_sample": bool(row["is_sample"]),
        "created_at": row["created_at"],
    }


def _serialize_open_item(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "profile_id": row["profile_id"],
        "title_en": row["title_en"],
        "title_te": row["title_te"],
        "item_kind": row["item_kind"],
        "status": row["status"],
        "source_type": row["source_type"],
        "source_id": row["source_id"],
        "resolved_by_debrief": row["resolved_by_debrief"],
        "due_hint": row["due_hint"],
        "created_at": row["created_at"],
        "resolved_at": row["resolved_at"],
    }


def _audio_url_for_card(row: sqlite3.Row | dict[str, Any]) -> str | None:
    audio_path_raw = row["tts_audio_path"]
    if not audio_path_raw:
        return None
    p = Path(audio_path_raw)
    if not p.is_file():
        return None
    version = p.stem.split("_")[-1] if "_" in p.stem else "1"
    return f"/api/call-cards/{row['id']}/audio?v={version}"


def _serialize_call_card(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "profile_id": row["profile_id"],
        "title": row["title"],
        "openers": _safe_json_loads(row["openers_json"], []),
        "script_en": row["script_en"],
        "script_te": row["script_te"],
        "translation_model": row["translation_model"],
        "tts_model": row["tts_model"],
        "tts_speaker": row["tts_speaker"],
        "audio_url": _audio_url_for_card(row),
        "tts_audio_mime": row["tts_audio_mime"],
        "tts_char_count": row["tts_char_count"],
        "included_item_ids": _safe_json_loads(row["included_item_ids_json"], []),
        "created_at": row["created_at"],
    }


def _serialize_debrief(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "profile_id": row["profile_id"],
        "call_card_id": row["call_card_id"],
        "input_kind": row["input_kind"],
        "source": row["source"],
        "status": row["status"],
        "raw_input": row["raw_input"],
        "summary_en": row["summary_en"],
        "summary_te": row["summary_te"],
        "resolved_item_ids": _safe_json_loads(row["resolved_item_ids_json"], []),
        "created_item_ids": _safe_json_loads(row["created_item_ids_json"], []),
        "new_items": _safe_json_loads(row["new_items_json"], []),
        "created_at": row["created_at"],
        "applied_at": row["applied_at"],
    }


def _cleanup_card_audio_files(card_id: str) -> None:
    audio_dir = get_audio_dir()
    for candidate in audio_dir.glob(f"call_card_{card_id}_*.mp3"):
        _safe_unlink(candidate)


async def _read_upload_bounded(upload: Any, max_bytes: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await upload.read(65536)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise MediaValidationError(
                "Audio file exceeds the 10 MB REST limit. Trim it to 30 seconds or less."
            )
        chunks.append(chunk)
    return b"".join(chunks)


async def _extract_note_or_debrief_input(
    request: Request,
    *,
    prefix: str,
) -> dict[str, Any]:
    """Parse either JSON text payload or multipart audio/text upload."""
    content_type = (request.headers.get("content-type") or "").lower()
    if "application/json" in content_type:
        try:
            body = await request.json()
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid JSON request body.",
            ) from exc
        if not isinstance(body, dict):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Request body must be a JSON object.",
            )
        raw_text = str(body.get("text") or "").strip()
        if not raw_text:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Please provide non-empty text or upload an audio clip.",
            )
        return {
            "input_kind": "text",
            "profile_id": body.get("profile_id"),
            "call_card_id": body.get("call_card_id"),
            "text": raw_text,
            "mode": str(body.get("mode") or "codemix").strip().lower(),
            "language_code": str(body.get("language_code") or "").strip(),
            "is_sample": bool(body.get("is_sample", False)),
            "audio_path": None,
        }

    form = await request.form()
    profile_id = str(form.get("profile_id") or "").strip() or None
    call_card_id = str(form.get("call_card_id") or "").strip() or None
    mode = str(form.get("mode") or "codemix").strip().lower()
    language_code = str(form.get("language_code") or "").strip()
    is_sample_raw = str(form.get("is_sample") or "").strip().lower()
    is_sample = is_sample_raw in {"1", "true", "yes", "on"}

    upload = form.get("audio")
    if upload is not None and hasattr(upload, "read"):
        filename = Path(getattr(upload, "filename", None) or "clip.webm").name
        ext = Path(filename).suffix.lower() or ".webm"
        if ext not in SUPPORTED_AUDIO_EXTENSIONS:
            allowed = ", ".join(sorted(SUPPORTED_AUDIO_EXTENSIONS))
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unsupported audio format '{ext}'. Allowed formats: {allowed}.",
            )
        try:
            payload = await _read_upload_bounded(upload, MAX_REST_STT_BYTES)
        except MediaValidationError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        if not payload:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Uploaded audio file is empty.",
            )
        audio_dir = get_audio_dir()
        raw_path = audio_dir / f"{prefix}_{uuid.uuid4().hex}{ext}"
        raw_path.write_bytes(payload)
        return {
            "input_kind": "audio",
            "profile_id": profile_id,
            "call_card_id": call_card_id,
            "text": "",
            "mode": mode,
            "language_code": language_code,
            "is_sample": is_sample,
            "audio_path": raw_path,
        }

    raw_text = str(form.get("text") or "").strip()
    if not raw_text:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provide either an audio file ('audio') or non-empty 'text'.",
        )
    return {
        "input_kind": "text",
        "profile_id": profile_id,
        "call_card_id": call_card_id,
        "text": raw_text,
        "mode": mode,
        "language_code": language_code,
        "is_sample": is_sample,
        "audio_path": None,
    }


def _record_llm_usage(
    conn: sqlite3.Connection,
    *,
    operation: str,
    usage: dict[str, Any],
    commit: bool = False,
) -> None:
    if not usage:
        return
    record_event(
        conn,
        layer=1,
        product_pillar="llm",
        model_id=usage.get("model_id", "sarvam-105b"),
        operation=operation,
        units={
            "input_tokens": usage.get("input_tokens", 0),
            "output_tokens": usage.get("output_tokens", 0),
            "cached_input_tokens": usage.get("cached_input_tokens", 0),
            "attempts": usage.get("attempts", 1),
            "used_fallback_format": bool(usage.get("used_fallback_format", False)),
        },
        estimated_inr=usage.get("estimated_inr", 0.0),
        latency_ms=usage.get("latency_ms"),
        cache_hit=False,
        status="ok",
        commit=commit,
    )


def _transcribe_uploaded_audio(
    conn: sqlite3.Connection,
    *,
    raw_path: Path,
    language_code: str,
    mode: str,
    operation: str,
) -> tuple[str, str, float | None, str, str]:
    normalized_path: Path | None = None
    try:
        if mode not in ALLOWED_STT_MODES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unsupported STT mode '{mode}'.",
            )
        duration_sec = validate_rest_audio(raw_path)
        maybe_norm = normalize_to_wav_16k(raw_path)
        if maybe_norm != raw_path:
            normalized_path = maybe_norm
        audio_for_stt = normalized_path or raw_path

        stt_res = transcribe_short_audio(
            audio_for_stt,
            language_code=language_code,
            mode=mode,
            duration_sec=duration_sec,
        )
        record_event(
            conn,
            layer=1,
            product_pillar="stt_rest",
            model_id=stt_res.model,
            operation=operation,
            units={
                "seconds": stt_res.duration_sec or 0.0,
                "mode": stt_res.mode,
                "language_code": stt_res.language_detected or language_code,
            },
            estimated_inr=stt_res.estimated_inr,
            latency_ms=stt_res.latency_ms,
            cache_hit=False,
            status="ok",
            commit=True,
        )
        if not stt_res.transcript:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="No speech detected in the audio clip. Try recording again or type a note.",
            )
        return (
            stt_res.transcript,
            stt_res.language_detected or language_code,
            stt_res.duration_sec,
            stt_res.model,
            stt_res.mode,
        )
    except MediaValidationError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    finally:
        _safe_unlink(raw_path)
        _safe_unlink(normalized_path)


class OpenItemCreateRequest(BaseModel):
    profile_id: str | None = None
    title_en: str = Field(min_length=1, max_length=240)
    title_te: str | None = Field(default=None, max_length=320)
    item_kind: Literal["follow_up", "share_update", "question", "doc_check"] = "follow_up"
    due_hint: str | None = Field(default=None, max_length=120)


class OpenItemPatchRequest(BaseModel):
    title_en: str | None = Field(default=None, min_length=1, max_length=240)
    title_te: str | None = Field(default=None, max_length=320)
    item_kind: Literal["follow_up", "share_update", "question", "doc_check"] | None = None
    status: Literal["open", "resolved", "deferred"] | None = None
    due_hint: str | None = Field(default=None, max_length=120)


class CallCardCreateRequest(BaseModel):
    profile_id: str | None = None
    title: str | None = Field(default=None, max_length=140)


class CallCardOpenerPatch(BaseModel):
    en: str = Field(min_length=1, max_length=320)
    te: str = Field(min_length=1, max_length=420)
    open_item_id: str | None = None


class CallCardPatchRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=140)
    script_en: str | None = Field(default=None, min_length=1, max_length=1200)
    script_te: str | None = Field(default=None, min_length=1, max_length=2400)
    openers: list[CallCardOpenerPatch] | None = None


class ReadAloudRequest(BaseModel):
    speaker: str | None = None
    pace: float | None = Field(default=None, ge=0.5, le=2.0)


@router.get("/profiles")
def list_profiles(conn: sqlite3.Connection = Depends(get_db)) -> list[dict[str, Any]]:
    """Read-only Layer 1 profile list returning seeded Amma + open item counts."""
    rows = conn.execute(
        """
        SELECT fp.*,
               COALESCE(SUM(CASE WHEN oi.status = 'open' THEN 1 ELSE 0 END), 0) AS open_item_count
        FROM family_profiles fp
        LEFT JOIN open_items oi ON oi.profile_id = fp.id
        GROUP BY fp.id
        ORDER BY fp.created_at ASC
        """
    ).fetchall()
    return [_serialize_profile(row, int(row["open_item_count"])) for row in rows]


@router.get("/speakers")
def list_speakers() -> dict[str, Any]:
    """Return verified public Telugu TTS speakers and safe active provider labels."""
    provider = get_settings(require_api_key=False).tts_provider
    if provider == "beta":
        safe_provider_label = SAFE_BETA_LABEL
        safe_model_label = SAFE_BETA_LABEL
    else:
        safe_provider_label = "public"
        safe_model_label = "bulbul:v4-flash"

    speakers = [_SPEAKER_META[sid] for sid in VERIFIED_PUBLIC_TE_SPEAKERS]
    return {
        "speakers": speakers,
        "tts_provider": safe_provider_label,
        "model_label": safe_model_label,
    }


@router.post("/voice-notes", status_code=status.HTTP_201_CREATED)
async def create_voice_note(
    request: Request,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Ingest a short voice note (<=30s) or text note, extract moments and open items."""
    parsed = await _extract_note_or_debrief_input(request, prefix="note")
    profile = _resolve_profile(conn, parsed["profile_id"])
    lang_code = parsed["language_code"] or profile["language_code"] or "te-IN"

    if parsed["input_kind"] == "audio":
        raw_path: Path = parsed["audio_path"]
        transcript_raw, language_detected, duration_sec, stt_model, stt_mode = (
            _transcribe_uploaded_audio(
                conn,
                raw_path=raw_path,
                language_code=lang_code,
                mode=parsed["mode"],
                operation="transcribe_note",
            )
        )
    else:
        transcript_raw = parsed["text"]
        language_detected = lang_code
        duration_sec = None
        stt_model = None
        stt_mode = None

    llm_usage: dict[str, Any] = {}
    extracted = extract_moments_and_items(
        transcript_raw,
        profile,
        usage_out=llm_usage,
    )

    note_id = str(uuid.uuid4())
    now = utc_now_iso()
    moments: list[str] = [
        str(m).strip() for m in (extracted.get("moments") or []) if str(m).strip()
    ]
    raw_items: list[dict[str, Any]] = extracted.get("open_items") or []

    created_items: list[dict[str, Any]] = []
    with conn:
        _record_llm_usage(
            conn, operation="extract_moments_and_items", usage=llm_usage, commit=False
        )
        conn.execute(
            """
            INSERT INTO voice_notes (
                id, profile_id, input_kind, audio_path, duration_sec, transcript_raw,
                stt_model, stt_mode, language_detected, moments_json, is_sample, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                note_id,
                profile["id"],
                parsed["input_kind"],
                None,
                duration_sec,
                transcript_raw,
                stt_model,
                stt_mode,
                language_detected,
                json.dumps(moments, ensure_ascii=False),
                1 if parsed["is_sample"] else 0,
                now,
            ),
        )
        for item in raw_items:
            item_id = str(uuid.uuid4())
            item_kind = item.get("item_kind") or "follow_up"
            if item_kind not in ALLOWED_ITEM_KINDS:
                item_kind = "follow_up"
            conn.execute(
                """
                INSERT INTO open_items (
                    id, profile_id, title_en, title_te, item_kind, status,
                    source_type, source_id, resolved_by_debrief, due_hint,
                    created_at, resolved_at
                ) VALUES (?, ?, ?, ?, ?, 'open', 'voice_note', ?, NULL, ?, ?, NULL)
                """,
                (
                    item_id,
                    profile["id"],
                    str(item["title_en"]).strip(),
                    (str(item["title_te"]).strip() if item.get("title_te") else None),
                    item_kind,
                    note_id,
                    (str(item["due_hint"]).strip() if item.get("due_hint") else None),
                    now,
                ),
            )
            created_row = conn.execute(
                "SELECT * FROM open_items WHERE id = ?", (item_id,)
            ).fetchone()
            if created_row is not None:
                created_items.append(_serialize_open_item(created_row))

    note_row = conn.execute("SELECT * FROM voice_notes WHERE id = ?", (note_id,)).fetchone()
    return {
        "voice_note": _serialize_voice_note(note_row),
        "open_items": created_items,
        "moments": moments,
    }


@router.get("/voice-notes")
def list_voice_notes(
    profile_id: str | None = Query(default=None),
    conn: sqlite3.Connection = Depends(get_db),
) -> list[dict[str, Any]]:
    """List voice notes newest-first, optionally scoped to a profile."""
    if profile_id:
        rows = conn.execute(
            "SELECT * FROM voice_notes WHERE profile_id = ? ORDER BY created_at DESC, rowid DESC",
            (profile_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM voice_notes ORDER BY created_at DESC, rowid DESC"
        ).fetchall()
    return [_serialize_voice_note(row) for row in rows]


@router.get("/open-items")
def list_open_items(
    profile_id: str | None = Query(default=None),
    item_status: str | None = Query(default=None, alias="status"),
    conn: sqlite3.Connection = Depends(get_db),
) -> list[dict[str, Any]]:
    """List open items filtered by optional profile_id and status."""
    clauses: list[str] = []
    params: list[Any] = []
    if profile_id:
        clauses.append("profile_id = ?")
        params.append(profile_id)
    if item_status:
        normalized = item_status.strip().lower()
        if normalized not in ALLOWED_ITEM_STATUSES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="status must be one of: open, resolved, deferred.",
            )
        clauses.append("status = ?")
        params.append(normalized)

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    rows = conn.execute(
        f"SELECT * FROM open_items {where_sql} ORDER BY created_at DESC, rowid DESC",
        params,
    ).fetchall()
    return [_serialize_open_item(row) for row in rows]


@router.post("/open-items", status_code=status.HTTP_201_CREATED)
def create_open_item(
    body: OpenItemCreateRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Manually create an open item."""
    profile = _resolve_profile(conn, body.profile_id)
    item_id = str(uuid.uuid4())
    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO open_items (
            id, profile_id, title_en, title_te, item_kind, status,
            source_type, source_id, resolved_by_debrief, due_hint,
            created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, 'open', 'manual', NULL, NULL, ?, ?, NULL)
        """,
        (
            item_id,
            profile["id"],
            body.title_en.strip(),
            body.title_te.strip() if body.title_te else None,
            body.item_kind,
            body.due_hint.strip() if body.due_hint else None,
            now,
        ),
    )
    conn.commit()
    row = conn.execute("SELECT * FROM open_items WHERE id = ?", (item_id,)).fetchone()
    return _serialize_open_item(row)


@router.patch("/open-items/{item_id}")
def patch_open_item(
    item_id: str,
    body: OpenItemPatchRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Update an open item's text, kind, due_hint, or status."""
    existing = conn.execute(
        "SELECT * FROM open_items WHERE id = ?", (item_id,)
    ).fetchone()
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Open item not found.",
        )

    updates = body.model_dump(exclude_unset=True)
    if not updates:
        return _serialize_open_item(existing)

    title_en = existing["title_en"]
    if "title_en" in updates and updates["title_en"] is not None:
        title_en = updates["title_en"].strip()
    title_te = existing["title_te"]
    if "title_te" in updates:
        title_te = updates["title_te"].strip() if updates["title_te"] else None
    item_kind = updates.get("item_kind") or existing["item_kind"]
    due_hint = existing["due_hint"]
    if "due_hint" in updates:
        due_hint = updates["due_hint"].strip() if updates["due_hint"] else None

    new_status = updates.get("status") or existing["status"]
    resolved_at = existing["resolved_at"]
    if new_status == "resolved" and existing["status"] != "resolved":
        resolved_at = utc_now_iso()
    elif new_status == "open":
        resolved_at = None

    conn.execute(
        """
        UPDATE open_items
        SET title_en = ?, title_te = ?, item_kind = ?, status = ?,
            due_hint = ?, resolved_at = ?
        WHERE id = ?
        """,
        (title_en, title_te, item_kind, new_status, due_hint, resolved_at, item_id),
    )
    conn.commit()
    row = conn.execute("SELECT * FROM open_items WHERE id = ?", (item_id,)).fetchone()
    return _serialize_open_item(row)


@router.post("/call-cards", status_code=status.HTTP_201_CREATED)
def create_call_card(
    body: CallCardCreateRequest | None = None,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Generate a Telugu pre-call card from active open items and recent moments."""
    req = body or CallCardCreateRequest()
    profile = _resolve_profile(conn, req.profile_id)

    item_rows = conn.execute(
        """
        SELECT * FROM open_items
        WHERE profile_id = ? AND status = 'open'
        ORDER BY created_at DESC, rowid DESC
        LIMIT 15
        """,
        (profile["id"],),
    ).fetchall()
    open_items = [dict(r) for r in item_rows]

    note_rows = conn.execute(
        """
        SELECT moments_json FROM voice_notes
        WHERE profile_id = ?
        ORDER BY created_at DESC, rowid DESC
        LIMIT 5
        """,
        (profile["id"],),
    ).fetchall()
    moments: list[str] = []
    for row in note_rows:
        for moment in _safe_json_loads(row["moments_json"], []):
            text = str(moment).strip()
            if text and text not in moments:
                moments.append(text)

    llm_usage: dict[str, Any] = {}
    draft = generate_call_card(
        profile, open_items, moments[:8], usage_out=llm_usage
    )

    script_en = str(draft["script_en"]).strip()
    script_te = str(draft["script_te"]).strip()
    translation_model: str | None = None
    translate_event: dict[str, Any] | None = None

    if not has_telugu_script(script_te) and script_en:
        tr = translate_text(
            script_en,
            source_language_code="en-IN",
            target_language_code="te-IN",
            mode="modern-colloquial",
        )
        script_te = tr.translated_text
        translation_model = tr.model
        translate_event = {
            "model_id": tr.model,
            "units": {"chars": tr.char_count, "chunks": tr.chunk_count, "mode": tr.mode},
            "estimated_inr": tr.estimated_inr,
            "latency_ms": tr.latency_ms,
        }

    card_id = str(uuid.uuid4())
    title = (req.title or "").strip() or str(draft["title"]).strip()
    openers = draft["openers"]
    included_ids = [item["id"] for item in open_items]
    now = utc_now_iso()

    with conn:
        _record_llm_usage(
            conn, operation="generate_call_card", usage=llm_usage, commit=False
        )
        if translate_event is not None:
            record_event(
                conn,
                layer=1,
                product_pillar="translate",
                model_id=translate_event["model_id"],
                operation="translate_call_card",
                units=translate_event["units"],
                estimated_inr=translate_event["estimated_inr"],
                latency_ms=translate_event["latency_ms"],
                cache_hit=False,
                status="ok",
                commit=False,
            )
        conn.execute(
            """
            INSERT INTO call_cards (
                id, profile_id, title, openers_json, script_en, script_te,
                translation_model, tts_model, tts_speaker, tts_audio_path,
                tts_audio_mime, tts_char_count, included_item_ids_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?)
            """,
            (
                card_id,
                profile["id"],
                title,
                json.dumps(openers, ensure_ascii=False),
                script_en,
                script_te,
                translation_model,
                json.dumps(included_ids),
                now,
            ),
        )

    row = conn.execute("SELECT * FROM call_cards WHERE id = ?", (card_id,)).fetchone()
    return _serialize_call_card(row)


@router.get("/call-cards")
def list_call_cards(
    profile_id: str | None = Query(default=None),
    conn: sqlite3.Connection = Depends(get_db),
) -> list[dict[str, Any]]:
    """List call cards newest-first, optionally scoped to a profile."""
    if profile_id:
        rows = conn.execute(
            "SELECT * FROM call_cards WHERE profile_id = ? ORDER BY created_at DESC, rowid DESC",
            (profile_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM call_cards ORDER BY created_at DESC, rowid DESC"
        ).fetchall()
    return [_serialize_call_card(row) for row in rows]


@router.patch("/call-cards/{card_id}")
def patch_call_card(
    card_id: str,
    body: CallCardPatchRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Allow inline edits to a call card. Invalidates cached audio if `script_te` changes."""
    existing = conn.execute(
        "SELECT * FROM call_cards WHERE id = ?", (card_id,)
    ).fetchone()
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Call card not found.",
        )

    updates = body.model_dump(exclude_unset=True)
    if not updates:
        return _serialize_call_card(existing)

    title = existing["title"]
    if "title" in updates and updates["title"] is not None:
        title = updates["title"].strip()
    script_en = existing["script_en"]
    if "script_en" in updates and updates["script_en"] is not None:
        script_en = updates["script_en"].strip()
    openers_json = existing["openers_json"]
    if "openers" in updates and updates["openers"] is not None:
        openers_json = json.dumps(updates["openers"], ensure_ascii=False)

    script_te = existing["script_te"]
    invalidate_audio = False
    if "script_te" in updates and updates["script_te"] is not None:
        candidate = updates["script_te"].strip()
        if not candidate:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="script_te cannot be empty.",
            )
        if candidate != existing["script_te"]:
            script_te = candidate
            invalidate_audio = True

    if invalidate_audio:
        _cleanup_card_audio_files(card_id)
        conn.execute(
            """
            UPDATE call_cards
            SET title = ?, openers_json = ?, script_en = ?, script_te = ?,
                tts_model = NULL, tts_speaker = NULL, tts_audio_path = NULL,
                tts_audio_mime = NULL, tts_char_count = NULL
            WHERE id = ?
            """,
            (title, openers_json, script_en, script_te, card_id),
        )
    else:
        conn.execute(
            """
            UPDATE call_cards
            SET title = ?, openers_json = ?, script_en = ?, script_te = ?
            WHERE id = ?
            """,
            (title, openers_json, script_en, script_te, card_id),
        )
    conn.commit()
    row = conn.execute("SELECT * FROM call_cards WHERE id = ?", (card_id,)).fetchone()
    return _serialize_call_card(row)


@router.post("/call-cards/{card_id}/read-aloud")
def read_call_card_aloud(
    card_id: str,
    body: ReadAloudRequest | None = None,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Synthesize `script_te` via active TTSProvider and cache MP3 audio on disk."""
    card = conn.execute("SELECT * FROM call_cards WHERE id = ?", (card_id,)).fetchone()
    if card is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Call card not found.",
        )

    profile = _resolve_profile(conn, card["profile_id"])
    req = body or ReadAloudRequest()
    speaker = (req.speaker or profile["preferred_speaker"] or "kavitha_te_conversation").strip()
    if speaker not in VERIFIED_PUBLIC_TE_SPEAKERS:
        allowed = ", ".join(VERIFIED_PUBLIC_TE_SPEAKERS)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported Telugu speaker '{speaker}'. Choose one of: {allowed}.",
        )
    pace = float(req.pace) if req.pace is not None else 1.0

    script_te = (card["script_te"] or "").strip()
    if not script_te:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Call card has no Telugu script to read aloud.",
        )

    provider_mode = get_settings(require_api_key=False).tts_provider
    cache_key_src = f"{provider_mode}|{script_te}|{speaker}|{pace:.2f}|mp3|22050"
    cache_hash = hashlib.sha256(cache_key_src.encode("utf-8")).hexdigest()[:16]
    audio_dir = get_audio_dir()
    cache_path = audio_dir / f"call_card_{card_id}_{cache_hash}.mp3"

    default_model_label = SAFE_BETA_LABEL if provider_mode == "beta" else "bulbul:v4-flash"

    if cache_path.is_file() and cache_path.stat().st_size > 0:
        model_label = card["tts_model"] or default_model_label
        char_count = len(script_te)
        with conn:
            conn.execute(
                """
                UPDATE call_cards
                SET tts_model = ?, tts_speaker = ?, tts_audio_path = ?,
                    tts_audio_mime = 'audio/mpeg', tts_char_count = ?
                WHERE id = ?
                """,
                (model_label, speaker, str(cache_path), char_count, card_id),
            )
            record_event(
                conn,
                layer=1,
                product_pillar="tts",
                model_id=model_label,
                operation="read_aloud",
                units={"chars": char_count, "speaker": speaker, "pace": pace},
                estimated_inr=0.0,
                latency_ms=0,
                cache_hit=True,
                status="ok",
                commit=False,
            )
        updated = conn.execute("SELECT * FROM call_cards WHERE id = ?", (card_id,)).fetchone()
        serialized = _serialize_call_card(updated)
        return {
            "card": serialized,
            "audio_url": serialized["audio_url"],
            "cache_hit": True,
            "model_label": model_label,
            "estimated_inr": 0.0,
            "latency_ms": 0,
            "warnings": [],
        }

    provider = get_tts_provider()
    tts_result = provider.synthesize(
        TTSRequest(
            text=script_te,
            language_code=profile["language_code"] or "te-IN",
            speaker=speaker,
            output_audio_codec="mp3",
            speech_sample_rate=22050,
            pace=pace,
        )
    )

    tmp_path = cache_path.with_suffix(".mp3.tmp")
    tmp_path.write_bytes(tts_result.audio_bytes)
    os.replace(tmp_path, cache_path)

    safe_model_label = tts_result.model_label
    with conn:
        conn.execute(
            """
            UPDATE call_cards
            SET tts_model = ?, tts_speaker = ?, tts_audio_path = ?,
                tts_audio_mime = ?, tts_char_count = ?
            WHERE id = ?
            """,
            (
                safe_model_label,
                speaker,
                str(cache_path),
                tts_result.content_type,
                tts_result.char_count,
                card_id,
            ),
        )
        record_event(
            conn,
            layer=1,
            product_pillar="tts",
            model_id=safe_model_label,
            operation="read_aloud",
            units={
                "chars": tts_result.char_count,
                "chunks": tts_result.chunk_count,
                "speaker": speaker,
                "pace": pace,
            },
            estimated_inr=tts_result.estimated_inr,
            latency_ms=tts_result.latency_ms,
            cache_hit=False,
            status="ok",
            commit=False,
        )

    updated = conn.execute("SELECT * FROM call_cards WHERE id = ?", (card_id,)).fetchone()
    serialized = _serialize_call_card(updated)
    return {
        "card": serialized,
        "audio_url": serialized["audio_url"],
        "cache_hit": False,
        "model_label": safe_model_label,
        "estimated_inr": tts_result.estimated_inr,
        "latency_ms": tts_result.latency_ms,
        "warnings": list(tts_result.warnings),
    }


@router.get("/call-cards/{card_id}/audio")
def stream_call_card_audio(
    card_id: str,
    conn: sqlite3.Connection = Depends(get_db),
) -> FileResponse:
    """Stream cached in-app call-card read-aloud audio."""
    row = conn.execute(
        "SELECT tts_audio_path, tts_audio_mime FROM call_cards WHERE id = ?",
        (card_id,),
    ).fetchone()
    if row is None or not row["tts_audio_path"]:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Audio has not been generated for this call card yet.",
        )

    audio_dir = get_audio_dir()
    resolved = Path(row["tts_audio_path"]).resolve()
    try:
        resolved.relative_to(audio_dir)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Cached audio file is unavailable.",
        ) from exc

    if not resolved.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Cached audio file is missing. Click Read card aloud to regenerate.",
        )

    return FileResponse(
        path=resolved,
        media_type=row["tts_audio_mime"] or "audio/mpeg",
        headers={"Cache-Control": "no-store"},
    )


@router.post("/debriefs", status_code=status.HTTP_201_CREATED)
async def create_debrief(
    request: Request,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Submit a post-call text or <=30s voice debrief, resolve items, create follow-ups."""
    parsed = await _extract_note_or_debrief_input(request, prefix="debrief")
    profile = _resolve_profile(conn, parsed["profile_id"])
    lang_code = parsed["language_code"] or profile["language_code"] or "te-IN"

    call_card_id = parsed["call_card_id"]
    if call_card_id:
        card_row = conn.execute(
            "SELECT id FROM call_cards WHERE id = ? AND profile_id = ?",
            (call_card_id, profile["id"]),
        ).fetchone()
        if card_row is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Referenced call card not found for this profile.",
            )

    if parsed["input_kind"] == "audio":
        raw_path: Path = parsed["audio_path"]
        raw_input, _lang, _dur, _model, _mode = _transcribe_uploaded_audio(
            conn,
            raw_path=raw_path,
            language_code=lang_code,
            mode=parsed["mode"],
            operation="transcribe_debrief",
        )
        source = "manual_voice"
    else:
        raw_input = parsed["text"]
        source = "manual_text"

    open_rows = conn.execute(
        """
        SELECT * FROM open_items
        WHERE profile_id = ? AND status = 'open'
        ORDER BY created_at DESC, rowid DESC
        """,
        (profile["id"],),
    ).fetchall()
    open_items = [dict(r) for r in open_rows]
    valid_open_ids = {item["id"] for item in open_items}

    llm_usage: dict[str, Any] = {}
    parsed_debrief = parse_debrief(raw_input, open_items, usage_out=llm_usage)

    resolved_ids: list[str] = []
    for candidate_id in parsed_debrief.get("resolved_item_ids") or []:
        cid = str(candidate_id).strip()
        if cid in valid_open_ids and cid not in resolved_ids:
            resolved_ids.append(cid)

    new_items_raw: list[dict[str, Any]] = parsed_debrief.get("new_open_items") or []
    debrief_id = str(uuid.uuid4())
    now = utc_now_iso()
    created_item_ids: list[str] = []
    created_items: list[dict[str, Any]] = []

    with conn:
        _record_llm_usage(
            conn, operation="parse_debrief", usage=llm_usage, commit=False
        )
        conn.execute(
            """
            INSERT INTO debriefs (
                id, profile_id, call_card_id, input_kind, source, status,
                raw_input, summary_en, summary_te, resolved_item_ids_json,
                created_item_ids_json, new_items_json, new_memories_json,
                created_at, applied_at
            ) VALUES (?, ?, ?, ?, ?, 'applied', ?, ?, ?, ?, '[]', ?, '[]', ?, ?)
            """,
            (
                debrief_id,
                profile["id"],
                call_card_id,
                parsed["input_kind"],
                source,
                raw_input,
                str(parsed_debrief["summary_en"]).strip(),
                (
                    str(parsed_debrief["summary_te"]).strip()
                    if parsed_debrief.get("summary_te")
                    else None
                ),
                json.dumps(resolved_ids),
                json.dumps(new_items_raw, ensure_ascii=False),
                now,
                now,
            ),
        )

        for rid in resolved_ids:
            conn.execute(
                """
                UPDATE open_items
                SET status = 'resolved', resolved_by_debrief = ?, resolved_at = ?
                WHERE id = ? AND profile_id = ?
                """,
                (debrief_id, now, rid, profile["id"]),
            )

        for item in new_items_raw:
            item_id = str(uuid.uuid4())
            item_kind = item.get("item_kind") or "follow_up"
            if item_kind not in ALLOWED_ITEM_KINDS:
                item_kind = "follow_up"
            conn.execute(
                """
                INSERT INTO open_items (
                    id, profile_id, title_en, title_te, item_kind, status,
                    source_type, source_id, resolved_by_debrief, due_hint,
                    created_at, resolved_at
                ) VALUES (?, ?, ?, ?, ?, 'open', 'debrief', ?, NULL, ?, ?, NULL)
                """,
                (
                    item_id,
                    profile["id"],
                    str(item["title_en"]).strip(),
                    (str(item["title_te"]).strip() if item.get("title_te") else None),
                    item_kind,
                    debrief_id,
                    (str(item["due_hint"]).strip() if item.get("due_hint") else None),
                    now,
                ),
            )
            created_item_ids.append(item_id)
            row = conn.execute(
                "SELECT * FROM open_items WHERE id = ?", (item_id,)
            ).fetchone()
            if row is not None:
                created_items.append(_serialize_open_item(row))

        conn.execute(
            "UPDATE debriefs SET created_item_ids_json = ? WHERE id = ?",
            (json.dumps(created_item_ids), debrief_id),
        )
        conn.execute(
            "UPDATE family_profiles SET last_call_at = ?, updated_at = ? WHERE id = ?",
            (now, now, profile["id"]),
        )

    debrief_row = conn.execute(
        "SELECT * FROM debriefs WHERE id = ?", (debrief_id,)
    ).fetchone()
    return {
        "debrief": _serialize_debrief(debrief_row),
        "resolved_item_ids": resolved_ids,
        "created_items": created_items,
    }


@router.get("/debriefs")
def list_debriefs(
    profile_id: str | None = Query(default=None),
    conn: sqlite3.Connection = Depends(get_db),
) -> list[dict[str, Any]]:
    """List post-call debrief history newest-first."""
    if profile_id:
        rows = conn.execute(
            "SELECT * FROM debriefs WHERE profile_id = ? ORDER BY created_at DESC, rowid DESC",
            (profile_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM debriefs ORDER BY created_at DESC, rowid DESC"
        ).fetchall()
    return [_serialize_debrief(row) for row in rows]

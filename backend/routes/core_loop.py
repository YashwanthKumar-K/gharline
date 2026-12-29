"""Layer 1 core-loop REST routes: notes, open items, call cards, read-aloud TTS, and debriefs."""

from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from backend.config import REPO_ROOT, get_settings
from backend.db import get_db, utc_now_iso
from backend.languages import (
    DEFAULT_LANGUAGE_CODE,
    get_language,
    get_speaker_meta,
    has_target_script,
    validate_language_code,
    validate_speaker_for_language,
)
from backend.media import (
    MAX_REST_STT_BYTES,
    SUPPORTED_AUDIO_EXTENSIONS,
    MediaValidationError,
    normalize_to_wav_16k,
    validate_rest_audio,
)
from backend.progress import (
    DEFAULT_TIMEZONE,
    compute_progress,
    local_date_for_timestamp,
    parse_iso_datetime,
    recompute_profile_last_call_at,
    require_iso_datetime,
    require_local_date,
    resolve_progress_tz,
)
from backend.routes.health import SAFE_BETA_LABEL
from backend.routes.profiles import resolve_profile
from backend.sarvam.llm import (
    LLM_MODEL_ID,
    LLMOutputError,
    extract_moments_and_items,
    generate_call_card,
    parse_debrief,
)
from backend.sarvam.stt import STT_MODEL_ID, transcribe_short_audio
from backend.sarvam.translate import MAYURA_MODEL, translate_text
from backend.sarvam.tts_provider import (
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

SAMPLE_VOICE_NOTES: dict[str, dict[str, str]] = {
    "tenglish": {
        "filename": "sample_voice_note_tenglish.mp3",
        "language_code": "te-IN",
        "mode": "codemix",
    },
    "hinglish": {
        "filename": "sample_voice_note_hinglish.mp3",
        "language_code": "hi-IN",
        "mode": "codemix",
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


def _sanitize_error_message(exc: Exception, fallback: str) -> str:
    text = str(exc).strip()
    if (
        not text
        or "sk_" in text
        or "SARVAM_API_KEY" in text
        or "api-subscription-key" in text.lower()
    ):
        return fallback
    return text[:320]


def _fallback_warning_if_needed(speaker: str, language_code: str) -> list[str]:
    meta = get_speaker_meta(speaker, language_code)
    if meta and meta.get("is_fallback"):
        lang_info = get_language(language_code)
        return [
            f"No native {lang_info['name']} speaker persona exists in SDK 0.1.52; "
            f"using cross-lingual fallback voice '{speaker}'."
        ]
    return []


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


def _row_language_code(row: sqlite3.Row | dict[str, Any], explicit: str | None) -> str:
    if explicit:
        return explicit
    try:
        val = row["profile_language_code"]
        if val:
            return str(val)
    except (KeyError, IndexError):
        pass
    return DEFAULT_LANGUAGE_CODE


def _serialize_open_item(
    row: sqlite3.Row | dict[str, Any], *, language_code: str | None = None
) -> dict[str, Any]:
    lang = _row_language_code(row, language_code)
    return {
        "id": row["id"],
        "profile_id": row["profile_id"],
        "language_code": lang,
        "title_en": row["title_en"],
        "title_te": row["title_te"],
        "title_local": row["title_te"],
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


def _serialize_openers(raw_openers: Any) -> list[dict[str, Any]]:
    if not isinstance(raw_openers, list):
        return []
    out: list[dict[str, Any]] = []
    for entry in raw_openers:
        if not isinstance(entry, dict):
            continue
        local_val = entry.get("te") if entry.get("te") is not None else entry.get("local")
        local_text = str(local_val or "")
        out.append(
            {
                "en": str(entry.get("en") or ""),
                "te": local_text,
                "local": local_text,
                "open_item_id": entry.get("open_item_id"),
            }
        )
    return out


def _serialize_call_card(
    row: sqlite3.Row | dict[str, Any], *, language_code: str | None = None
) -> dict[str, Any]:
    lang = _row_language_code(row, language_code)
    return {
        "id": row["id"],
        "profile_id": row["profile_id"],
        "language_code": lang,
        "title": row["title"],
        "openers": _serialize_openers(_safe_json_loads(row["openers_json"], [])),
        "script_en": row["script_en"],
        "script_te": row["script_te"],
        "script_local": row["script_te"],
        "translation_model": row["translation_model"],
        "tts_model": row["tts_model"],
        "tts_speaker": row["tts_speaker"],
        "audio_url": _audio_url_for_card(row),
        "tts_audio_mime": row["tts_audio_mime"],
        "tts_char_count": row["tts_char_count"],
        "included_item_ids": _safe_json_loads(row["included_item_ids_json"], []),
        "created_at": row["created_at"],
    }


def _serialize_debrief(
    row: sqlite3.Row | dict[str, Any], *, language_code: str | None = None
) -> dict[str, Any]:
    lang = _row_language_code(row, language_code)
    return {
        "id": row["id"],
        "profile_id": row["profile_id"],
        "language_code": lang,
        "call_card_id": row["call_card_id"],
        "input_kind": row["input_kind"],
        "source": row["source"],
        "status": row["status"],
        "raw_input": row["raw_input"],
        "summary_en": row["summary_en"],
        "summary_te": row["summary_te"],
        "summary_local": row["summary_te"],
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

        try:
            stt_res = transcribe_short_audio(
                audio_for_stt,
                language_code=language_code,
                mode=mode,
                duration_sec=duration_sec,
            )
        except Exception as exc:
            err_msg = _sanitize_error_message(
                exc, "Could not transcribe audio right now. Please try again."
            )
            record_event(
                conn,
                layer=1,
                product_pillar="stt_rest",
                model_id=STT_MODEL_ID,
                operation=operation,
                units={
                    "seconds": duration_sec or 0.0,
                    "mode": mode,
                    "language_code": language_code,
                },
                estimated_inr=0.0,
                cache_hit=False,
                status="error",
                error_code=type(exc).__name__,
                commit=True,
            )
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=err_msg,
            ) from exc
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
    title_local: str | None = Field(default=None, max_length=320)
    item_kind: Literal["follow_up", "share_update", "question", "doc_check"] = "follow_up"
    due_hint: str | None = Field(default=None, max_length=120)


class OpenItemPatchRequest(BaseModel):
    title_en: str | None = Field(default=None, min_length=1, max_length=240)
    title_te: str | None = Field(default=None, max_length=320)
    title_local: str | None = Field(default=None, max_length=320)
    item_kind: Literal["follow_up", "share_update", "question", "doc_check"] | None = None
    status: Literal["open", "resolved", "deferred"] | None = None
    due_hint: str | None = Field(default=None, max_length=120)


class CallCardCreateRequest(BaseModel):
    profile_id: str | None = None
    title: str | None = Field(default=None, max_length=140)


class CallCardOpenerPatch(BaseModel):
    en: str = Field(min_length=1, max_length=320)
    te: str | None = Field(default=None, max_length=420)
    local: str | None = Field(default=None, max_length=420)
    open_item_id: str | None = None


class CallCardPatchRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=140)
    script_en: str | None = Field(default=None, min_length=1, max_length=1200)
    script_te: str | None = Field(default=None, min_length=1, max_length=2400)
    script_local: str | None = Field(default=None, min_length=1, max_length=2400)
    openers: list[CallCardOpenerPatch] | None = None


class ReadAloudRequest(BaseModel):
    speaker: str | None = None
    pace: float | None = Field(default=None, ge=0.5, le=2.0)


class LoadSampleVoiceNoteRequest(BaseModel):
    sample_key: str
    profile_id: str | None = None


_ITEM_STOPWORDS: frozenset[str] = frozenset(
    {"the", "a", "an", "to", "for", "of", "on", "in", "at", "about", "and", "or", "is", "are", "ask", "check"}
)


def _item_tokens(title: str) -> tuple[str, frozenset[str]]:
    words = re.findall(r"[a-z0-9]+", (title or "").lower())
    normalized = " ".join(words)
    meaningful = frozenset(w for w in words if w not in _ITEM_STOPWORDS) or frozenset(words)
    return normalized, meaningful


def _is_duplicate_open_item(
    title_en: str,
    seen_exact: set[str],
    seen_tokens: list[frozenset[str]],
) -> bool:
    norm, tokens = _item_tokens(title_en)
    if not norm:
        return True
    if norm in seen_exact:
        return True
    if len(tokens) >= 2:
        for existing in seen_tokens:
            if not existing:
                continue
            overlap = len(tokens & existing)
            union = len(tokens | existing)
            if union > 0 and (overlap / union) >= 0.75:
                return True
    return False


def _process_voice_note_record(
    conn: sqlite3.Connection,
    *,
    profile: dict[str, Any],
    input_kind: str,
    transcript_raw: str,
    language_detected: str,
    duration_sec: float | None,
    stt_model: str | None,
    stt_mode: str | None,
    is_sample: bool,
) -> dict[str, Any]:
    profile_lang = profile["language_code"] or DEFAULT_LANGUAGE_CODE
    llm_usage: dict[str, Any] = {}
    try:
        extracted = extract_moments_and_items(
            transcript_raw,
            profile,
            usage_out=llm_usage,
        )
    except LLMOutputError:
        raise
    except Exception as exc:
        err_msg = _sanitize_error_message(
            exc, "Could not analyze note right now. Please try again."
        )
        record_event(
            conn,
            layer=1,
            product_pillar="llm",
            model_id=LLM_MODEL_ID,
            operation="extract_moments_and_items",
            units={},
            estimated_inr=0.0,
            cache_hit=False,
            status="error",
            error_code=type(exc).__name__,
            commit=True,
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=err_msg,
        ) from exc

    note_id = str(uuid.uuid4())
    now = utc_now_iso()
    moments: list[str] = [
        str(m).strip() for m in (extracted.get("moments") or []) if str(m).strip()
    ]
    raw_items: list[dict[str, Any]] = extracted.get("open_items") or []

    created_items: list[dict[str, Any]] = []
    skipped_duplicates = 0
    existing_open_rows = conn.execute(
        "SELECT title_en FROM open_items WHERE profile_id = ? AND status = 'open'",
        (profile["id"],),
    ).fetchall()
    seen_exact: set[str] = set()
    seen_tokens: list[frozenset[str]] = []
    for existing_row in existing_open_rows:
        norm, toks = _item_tokens(str(existing_row["title_en"] or ""))
        if norm:
            seen_exact.add(norm)
            seen_tokens.append(toks)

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
                input_kind,
                None,
                duration_sec,
                transcript_raw,
                stt_model,
                stt_mode,
                language_detected,
                json.dumps(moments, ensure_ascii=False),
                1 if is_sample else 0,
                now,
            ),
        )
        for item in raw_items:
            title_en = str(item["title_en"]).strip()
            if _is_duplicate_open_item(title_en, seen_exact, seen_tokens):
                skipped_duplicates += 1
                continue
            norm, toks = _item_tokens(title_en)
            seen_exact.add(norm)
            seen_tokens.append(toks)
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
                    title_en,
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
                created_items.append(
                    _serialize_open_item(created_row, language_code=profile_lang)
                )

    note_row = conn.execute("SELECT * FROM voice_notes WHERE id = ?", (note_id,)).fetchone()
    return {
        "voice_note": _serialize_voice_note(note_row),
        "open_items": created_items,
        "moments": moments,
        "skipped_duplicates": skipped_duplicates,
    }


@router.post("/voice-notes", status_code=status.HTTP_201_CREATED)
async def create_voice_note(
    request: Request,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Ingest a short voice note (<=30s) or text note, extract moments and open items."""
    parsed = await _extract_note_or_debrief_input(request, prefix="note")
    profile = resolve_profile(conn, parsed["profile_id"])
    profile_lang = profile["language_code"] or DEFAULT_LANGUAGE_CODE
    raw_lang = parsed["language_code"] or profile_lang

    if parsed["input_kind"] == "audio":
        lang_code = validate_language_code(raw_lang, allow_unknown=True)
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
        lang_code = validate_language_code(raw_lang)
        transcript_raw = parsed["text"]
        language_detected = lang_code
        duration_sec = None
        stt_model = None
        stt_mode = None

    return _process_voice_note_record(
        conn,
        profile=profile,
        input_kind=parsed["input_kind"],
        transcript_raw=transcript_raw,
        language_detected=language_detected,
        duration_sec=duration_sec,
        stt_model=stt_model,
        stt_mode=stt_mode,
        is_sample=bool(parsed["is_sample"]),
    )


@router.post("/voice-notes/load-sample", status_code=status.HTTP_201_CREATED)
def load_sample_voice_note(
    body: LoadSampleVoiceNoteRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Run Layer 1 STT + extraction on a synthetic sample clip from `sample_data/audio/`."""
    sample_key = (body.sample_key or "").strip().lower()
    spec = SAMPLE_VOICE_NOTES.get(sample_key)
    if spec is None:
        allowed = ", ".join(sorted(SAMPLE_VOICE_NOTES))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported sample_key '{body.sample_key}'. Allowed: {allowed}.",
        )
    sample_path = REPO_ROOT / "sample_data" / "audio" / spec["filename"]
    if not sample_path.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Sample audio '{spec['filename']}' is missing.",
        )

    profile = resolve_profile(conn, body.profile_id)
    audio_dir = get_audio_dir()
    temp_path = audio_dir / f"sample_note_{uuid.uuid4().hex}.mp3"
    temp_path.write_bytes(sample_path.read_bytes())

    transcript_raw, language_detected, duration_sec, stt_model, stt_mode = (
        _transcribe_uploaded_audio(
            conn,
            raw_path=temp_path,
            language_code=spec["language_code"],
            mode=spec["mode"],
            operation="transcribe_note",
        )
    )
    return _process_voice_note_record(
        conn,
        profile=profile,
        input_kind="audio",
        transcript_raw=transcript_raw,
        language_detected=language_detected,
        duration_sec=duration_sec,
        stt_model=stt_model,
        stt_mode=stt_mode,
        is_sample=True,
    )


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
        clauses.append("oi.profile_id = ?")
        params.append(profile_id)
    if item_status:
        normalized = item_status.strip().lower()
        if normalized not in ALLOWED_ITEM_STATUSES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="status must be one of: open, resolved, deferred.",
            )
        clauses.append("oi.status = ?")
        params.append(normalized)

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    rows = conn.execute(
        f"""
        SELECT oi.*, fp.language_code AS profile_language_code
        FROM open_items oi
        JOIN family_profiles fp ON fp.id = oi.profile_id
        {where_sql}
        ORDER BY oi.created_at DESC, oi.rowid DESC
        """,
        params,
    ).fetchall()
    return [_serialize_open_item(row) for row in rows]


@router.post("/open-items", status_code=status.HTTP_201_CREATED)
def create_open_item(
    body: OpenItemCreateRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Manually create an open item."""
    profile = resolve_profile(conn, body.profile_id)
    item_id = str(uuid.uuid4())
    now = utc_now_iso()
    local_title_raw = body.title_local if body.title_local is not None else body.title_te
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
            local_title_raw.strip() if local_title_raw else None,
            body.item_kind,
            body.due_hint.strip() if body.due_hint else None,
            now,
        ),
    )
    conn.commit()
    row = conn.execute("SELECT * FROM open_items WHERE id = ?", (item_id,)).fetchone()
    return _serialize_open_item(row, language_code=profile["language_code"])


@router.patch("/open-items/{item_id}")
def patch_open_item(
    item_id: str,
    body: OpenItemPatchRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Update an open item's text, kind, due_hint, or status."""
    existing = conn.execute(
        """
        SELECT oi.*, fp.language_code AS profile_language_code
        FROM open_items oi
        JOIN family_profiles fp ON fp.id = oi.profile_id
        WHERE oi.id = ?
        """,
        (item_id,),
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
    if "title_local" in updates:
        title_te = updates["title_local"].strip() if updates["title_local"] else None
    elif "title_te" in updates:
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
    moved_away_from_resolved = existing["status"] == "resolved" and new_status != "resolved"
    compute_progress(
        conn,
        profile_id=existing["profile_id"],
        prune_unearned=moved_away_from_resolved,
    )
    row = conn.execute(
        """
        SELECT oi.*, fp.language_code AS profile_language_code
        FROM open_items oi
        JOIN family_profiles fp ON fp.id = oi.profile_id
        WHERE oi.id = ?
        """,
        (item_id,),
    ).fetchone()
    return _serialize_open_item(row)


@router.post("/call-cards", status_code=status.HTTP_201_CREATED)
def create_call_card(
    body: CallCardCreateRequest | None = None,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Generate a pre-call briefing card in the profile's language using its memories and items."""
    req = body or CallCardCreateRequest()
    profile = resolve_profile(conn, req.profile_id)
    target_lang = validate_language_code(profile["language_code"] or DEFAULT_LANGUAGE_CODE)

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
    try:
        draft = generate_call_card(
            profile, open_items, moments[:8], usage_out=llm_usage
        )
    except LLMOutputError:
        raise
    except Exception as exc:
        err_msg = _sanitize_error_message(
            exc, "Could not generate call card right now. Please try again."
        )
        record_event(
            conn,
            layer=1,
            product_pillar="llm",
            model_id=LLM_MODEL_ID,
            operation="generate_call_card",
            units={},
            estimated_inr=0.0,
            cache_hit=False,
            status="error",
            error_code=type(exc).__name__,
            commit=True,
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=err_msg,
        ) from exc

    script_en = str(draft["script_en"]).strip()
    script_te = str(draft["script_te"]).strip()
    translation_model: str | None = None
    translate_event: dict[str, Any] | None = None

    if target_lang != "en-IN" and not has_target_script(script_te, target_lang) and script_en:
        try:
            tr = translate_text(
                script_en,
                source_language_code="en-IN",
                target_language_code=target_lang,
                mode="modern-colloquial",
            )
        except Exception as exc:
            err_msg = _sanitize_error_message(
                exc, "Could not translate call card right now. Please try again."
            )
            record_event(
                conn,
                layer=1,
                product_pillar="translate",
                model_id=MAYURA_MODEL,
                operation="translate_call_card",
                units={"chars": len(script_en), "mode": "modern-colloquial"},
                estimated_inr=0.0,
                cache_hit=False,
                status="error",
                error_code=type(exc).__name__,
                commit=True,
            )
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=err_msg,
            ) from exc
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
    return _serialize_call_card(row, language_code=target_lang)


@router.get("/call-cards")
def list_call_cards(
    profile_id: str | None = Query(default=None),
    conn: sqlite3.Connection = Depends(get_db),
) -> list[dict[str, Any]]:
    """List call cards newest-first, optionally scoped to a profile."""
    if profile_id:
        rows = conn.execute(
            """
            SELECT cc.*, fp.language_code AS profile_language_code
            FROM call_cards cc
            JOIN family_profiles fp ON fp.id = cc.profile_id
            WHERE cc.profile_id = ?
            ORDER BY cc.created_at DESC, cc.rowid DESC
            """,
            (profile_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            """
            SELECT cc.*, fp.language_code AS profile_language_code
            FROM call_cards cc
            JOIN family_profiles fp ON fp.id = cc.profile_id
            ORDER BY cc.created_at DESC, cc.rowid DESC
            """
        ).fetchall()
    return [_serialize_call_card(row) for row in rows]


@router.patch("/call-cards/{card_id}")
def patch_call_card(
    card_id: str,
    body: CallCardPatchRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Allow inline edits to a call card. Invalidates cached audio if local script changes."""
    existing = conn.execute(
        """
        SELECT cc.*, fp.language_code AS profile_language_code
        FROM call_cards cc
        JOIN family_profiles fp ON fp.id = cc.profile_id
        WHERE cc.id = ?
        """,
        (card_id,),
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
        normalized_openers: list[dict[str, Any]] = []
        for op in updates["openers"]:
            local_text = str(op.get("local") or op.get("te") or "").strip()
            if not local_text:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Each opener must include non-empty local text.",
                )
            normalized_openers.append(
                {
                    "en": str(op.get("en") or "").strip(),
                    "te": local_text,
                    "open_item_id": op.get("open_item_id"),
                }
            )
        openers_json = json.dumps(normalized_openers, ensure_ascii=False)

    script_te = existing["script_te"]
    invalidate_audio = False
    raw_local_script = None
    if "script_local" in updates and updates["script_local"] is not None:
        raw_local_script = updates["script_local"]
    elif "script_te" in updates and updates["script_te"] is not None:
        raw_local_script = updates["script_te"]
    if raw_local_script is not None:
        candidate = raw_local_script.strip()
        if not candidate:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="script_local cannot be empty.",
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
    row = conn.execute(
        """
        SELECT cc.*, fp.language_code AS profile_language_code
        FROM call_cards cc
        JOIN family_profiles fp ON fp.id = cc.profile_id
        WHERE cc.id = ?
        """,
        (card_id,),
    ).fetchone()
    return _serialize_call_card(row)


@router.post("/call-cards/{card_id}/read-aloud")
def read_call_card_aloud(
    card_id: str,
    body: ReadAloudRequest | None = None,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Synthesize the card's local script via active TTSProvider and cache MP3 audio on disk."""
    card = conn.execute("SELECT * FROM call_cards WHERE id = ?", (card_id,)).fetchone()
    if card is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Call card not found.",
        )

    profile = resolve_profile(conn, card["profile_id"])
    target_lang = validate_language_code(profile["language_code"] or DEFAULT_LANGUAGE_CODE)
    req = body or ReadAloudRequest()
    speaker = (req.speaker or profile["preferred_speaker"] or "").strip()
    speaker = validate_speaker_for_language(speaker, target_lang)
    pace = float(req.pace) if req.pace is not None else 1.0

    script_te = (card["script_te"] or "").strip()
    if not script_te:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Call card has no script to read aloud.",
        )

    provider_mode = get_settings(require_api_key=False).tts_provider
    cache_key_src = f"{provider_mode}|{target_lang}|{script_te}|{speaker}|{pace:.2f}|mp3|22050"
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
                units={
                    "chars": char_count,
                    "speaker": speaker,
                    "pace": pace,
                    "language_code": target_lang,
                },
                estimated_inr=0.0,
                latency_ms=0,
                cache_hit=True,
                status="ok",
                commit=False,
            )
        updated = conn.execute("SELECT * FROM call_cards WHERE id = ?", (card_id,)).fetchone()
        serialized = _serialize_call_card(updated, language_code=target_lang)
        return {
            "card": serialized,
            "audio_url": serialized["audio_url"],
            "cache_hit": True,
            "model_label": model_label,
            "estimated_inr": 0.0,
            "latency_ms": 0,
            "warnings": _fallback_warning_if_needed(speaker, target_lang),
        }

    provider = get_tts_provider()
    try:
        tts_result = provider.synthesize(
            TTSRequest(
                text=script_te,
                language_code=target_lang,
                speaker=speaker,
                output_audio_codec="mp3",
                speech_sample_rate=22050,
                pace=pace,
            )
        )
    except Exception as exc:
        err_msg = _sanitize_error_message(
            exc, "Could not synthesize audio right now. Please try again."
        )
        record_event(
            conn,
            layer=1,
            product_pillar="tts",
            model_id=default_model_label,
            operation="read_aloud",
            units={
                "chars": len(script_te),
                "speaker": speaker,
                "pace": pace,
                "language_code": target_lang,
            },
            estimated_inr=0.0,
            cache_hit=False,
            status="error",
            error_code=type(exc).__name__,
            commit=True,
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=err_msg,
        ) from exc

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
                "language_code": target_lang,
            },
            estimated_inr=tts_result.estimated_inr,
            latency_ms=tts_result.latency_ms,
            cache_hit=False,
            status="ok",
            commit=False,
        )

    updated = conn.execute("SELECT * FROM call_cards WHERE id = ?", (card_id,)).fetchone()
    serialized = _serialize_call_card(updated, language_code=target_lang)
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
    profile = resolve_profile(conn, parsed["profile_id"])
    profile_lang = profile["language_code"] or DEFAULT_LANGUAGE_CODE
    raw_lang = parsed["language_code"] or profile_lang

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
        lang_code = validate_language_code(raw_lang, allow_unknown=True)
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
        validate_language_code(raw_lang)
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
    try:
        parsed_debrief = parse_debrief(
            raw_input, open_items, profile=profile, usage_out=llm_usage
        )
    except LLMOutputError:
        raise
    except Exception as exc:
        err_msg = _sanitize_error_message(
            exc, "Could not process debrief right now. Please try again."
        )
        record_event(
            conn,
            layer=1,
            product_pillar="llm",
            model_id=LLM_MODEL_ID,
            operation="parse_debrief",
            units={},
            estimated_inr=0.0,
            cache_hit=False,
            status="error",
            error_code=type(exc).__name__,
            commit=True,
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=err_msg,
        ) from exc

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
                created_items.append(
                    _serialize_open_item(row, language_code=profile_lang)
                )

        conn.execute(
            "UPDATE debriefs SET created_item_ids_json = ? WHERE id = ?",
            (json.dumps(created_item_ids), debrief_id),
        )
        conn.execute(
            "UPDATE family_profiles SET last_call_at = ?, updated_at = ? WHERE id = ?",
            (now, now, profile["id"]),
        )

    compute_progress(conn, profile_id=profile["id"], prune_unearned=False)
    debrief_row = conn.execute(
        "SELECT * FROM debriefs WHERE id = ?", (debrief_id,)
    ).fetchone()
    return {
        "debrief": _serialize_debrief(debrief_row, language_code=profile_lang),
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
            """
            SELECT d.*, fp.language_code AS profile_language_code
            FROM debriefs d
            JOIN family_profiles fp ON fp.id = d.profile_id
            WHERE d.profile_id = ?
            ORDER BY d.created_at DESC, d.rowid DESC
            """,
            (profile_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            """
            SELECT d.*, fp.language_code AS profile_language_code
            FROM debriefs d
            JOIN family_profiles fp ON fp.id = d.profile_id
            ORDER BY d.created_at DESC, d.rowid DESC
            """
        ).fetchall()
    return [_serialize_debrief(row) for row in rows]


def _serialize_call_log(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "profile_id": row["profile_id"],
        "called_at": row["called_at"],
        "local_date": row["local_date"],
        "note": row["note"],
        "created_at": row["created_at"],
    }


def _serialize_story(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "profile_id": row["profile_id"],
        "question": row["question"],
        "answer": row["answer"],
        "story_date": row["story_date"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


class CallLogCreateRequest(BaseModel):
    profile_id: str | None = None
    called_at: str | None = None
    local_date: str | None = None
    tz: str | None = None
    note: str = Field(default="", max_length=400)


class StoryCreateRequest(BaseModel):
    profile_id: str | None = None
    question: str = Field(min_length=1, max_length=400)
    answer: str = Field(min_length=1, max_length=2000)
    story_date: str | None = None
    tz: str | None = None


class StoryPatchRequest(BaseModel):
    question: str | None = Field(default=None, min_length=1, max_length=400)
    answer: str | None = Field(default=None, min_length=1, max_length=2000)
    story_date: str | None = None


@router.post("/call-logs", status_code=status.HTTP_201_CREATED)
def create_call_log(
    body: CallLogCreateRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Log a free manual call (zero AI cost), update last_call_at, and return updated progress."""
    profile = resolve_profile(conn, body.profile_id)
    tz_info, tz_name = resolve_progress_tz(body.tz)

    now = utc_now_iso()
    called_at = require_iso_datetime(body.called_at) if body.called_at and body.called_at.strip() else now
    if body.local_date is not None and body.local_date.strip():
        local_date = require_local_date(body.local_date, field_name="local_date")
    else:
        derived = local_date_for_timestamp(called_at, tz_info)
        if derived is None:
            raise ValueError("called_at must be a valid ISO-8601 date and time.")
        local_date = derived.isoformat()

    note = (body.note or "").strip()
    if len(note) > 400:
        raise ValueError("note must be 400 characters or fewer.")

    call_log_id = str(uuid.uuid4())
    existing_last_dt = parse_iso_datetime(profile["last_call_at"])
    new_called_dt = parse_iso_datetime(called_at)

    with conn:
        conn.execute(
            """
            INSERT INTO call_logs (id, profile_id, called_at, local_date, note, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (call_log_id, profile["id"], called_at, local_date, note, now),
        )
        if existing_last_dt is None or (new_called_dt is not None and new_called_dt > existing_last_dt):
            conn.execute(
                "UPDATE family_profiles SET last_call_at = ?, updated_at = ? WHERE id = ?",
                (called_at, now, profile["id"]),
            )

    row = conn.execute("SELECT * FROM call_logs WHERE id = ?", (call_log_id,)).fetchone()
    progress = compute_progress(
        conn, profile_id=profile["id"], tz_name=tz_name, prune_unearned=False
    )
    return {
        "call_log": _serialize_call_log(row),
        "progress": progress,
    }


@router.get("/call-logs")
def list_call_logs(
    profile_id: str | None = Query(default=None),
    conn: sqlite3.Connection = Depends(get_db),
) -> list[dict[str, Any]]:
    """List manual call logs newest-first, optionally scoped to a profile."""
    if profile_id:
        rows = conn.execute(
            "SELECT * FROM call_logs WHERE profile_id = ? ORDER BY called_at DESC, rowid DESC",
            (profile_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM call_logs ORDER BY called_at DESC, rowid DESC"
        ).fetchall()
    return [_serialize_call_log(row) for row in rows]


@router.delete("/call-logs/{call_log_id}")
def delete_call_log(
    call_log_id: str,
    tz: str = Query(default=DEFAULT_TIMEZONE),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Delete a call log, recompute last_call_at, and prune unearned badges."""
    existing = conn.execute(
        "SELECT id, profile_id FROM call_logs WHERE id = ?", (call_log_id,)
    ).fetchone()
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Call log not found.",
        )

    profile_id = str(existing["profile_id"])
    _, tz_name = resolve_progress_tz(tz)

    with conn:
        conn.execute("DELETE FROM call_logs WHERE id = ?", (call_log_id,))
        new_last_call_at = recompute_profile_last_call_at(conn, profile_id, commit=False)

    progress = compute_progress(
        conn, profile_id=profile_id, tz_name=tz_name, prune_unearned=True
    )
    return {
        "deleted": True,
        "id": call_log_id,
        "last_call_at": new_last_call_at,
        "progress": progress,
    }


@router.get("/stories")
def list_stories(
    profile_id: str | None = Query(default=None),
    conn: sqlite3.Connection = Depends(get_db),
) -> list[dict[str, Any]]:
    """List saved family stories newest story_date then created_at first."""
    if profile_id:
        rows = conn.execute(
            """
            SELECT * FROM stories
            WHERE profile_id = ?
            ORDER BY story_date DESC, created_at DESC, rowid DESC
            """,
            (profile_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM stories ORDER BY story_date DESC, created_at DESC, rowid DESC"
        ).fetchall()
    return [_serialize_story(row) for row in rows]


@router.post("/stories", status_code=status.HTTP_201_CREATED)
def create_story(
    body: StoryCreateRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Save a keepsake family story (separate from profile memory snippets)."""
    profile = resolve_profile(conn, body.profile_id)
    tz_info, tz_name = resolve_progress_tz(body.tz)

    question = (body.question or "").strip()
    answer = (body.answer or "").strip()
    if not question:
        raise ValueError("question must not be empty.")
    if not answer:
        raise ValueError("answer must not be empty.")

    if body.story_date is not None and body.story_date.strip():
        story_date = require_local_date(body.story_date, field_name="story_date")
    else:
        story_date = datetime.now(timezone.utc).astimezone(tz_info).date().isoformat()

    story_id = str(uuid.uuid4())
    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO stories (id, profile_id, question, answer, story_date, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (story_id, profile["id"], question, answer, story_date, now, now),
    )
    conn.commit()
    row = conn.execute("SELECT * FROM stories WHERE id = ?", (story_id,)).fetchone()
    progress = compute_progress(
        conn, profile_id=profile["id"], tz_name=tz_name, prune_unearned=False
    )
    return {
        "story": _serialize_story(row),
        "progress": progress,
    }


@router.patch("/stories/{story_id}")
def patch_story(
    story_id: str,
    body: StoryPatchRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Edit a saved family story's question, answer, or date."""
    existing = conn.execute(
        "SELECT * FROM stories WHERE id = ?", (story_id,)
    ).fetchone()
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Story not found.",
        )

    updates = body.model_dump(exclude_unset=True)
    if not updates:
        return _serialize_story(existing)

    question = existing["question"]
    if "question" in updates:
        cleaned_q = (updates["question"] or "").strip()
        if not cleaned_q:
            raise ValueError("question must not be empty.")
        question = cleaned_q

    answer = existing["answer"]
    if "answer" in updates:
        cleaned_a = (updates["answer"] or "").strip()
        if not cleaned_a:
            raise ValueError("answer must not be empty.")
        answer = cleaned_a

    story_date = existing["story_date"]
    if "story_date" in updates:
        if not updates["story_date"] or not str(updates["story_date"]).strip():
            raise ValueError("story_date must be a valid YYYY-MM-DD date.")
        story_date = require_local_date(str(updates["story_date"]), field_name="story_date")

    now = utc_now_iso()
    conn.execute(
        """
        UPDATE stories
        SET question = ?, answer = ?, story_date = ?, updated_at = ?
        WHERE id = ?
        """,
        (question, answer, story_date, now, story_id),
    )
    conn.commit()
    row = conn.execute("SELECT * FROM stories WHERE id = ?", (story_id,)).fetchone()
    return _serialize_story(row)


@router.delete("/stories/{story_id}")
def delete_story(
    story_id: str,
    tz: str = Query(default=DEFAULT_TIMEZONE),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Delete a saved family story and prune unearned badges."""
    existing = conn.execute(
        "SELECT id, profile_id FROM stories WHERE id = ?", (story_id,)
    ).fetchone()
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Story not found.",
        )

    profile_id = str(existing["profile_id"])
    _, tz_name = resolve_progress_tz(tz)
    conn.execute("DELETE FROM stories WHERE id = ?", (story_id,))
    conn.commit()
    progress = compute_progress(
        conn, profile_id=profile_id, tz_name=tz_name, prune_unearned=True
    )
    return {
        "deleted": True,
        "id": story_id,
        "progress": progress,
    }


@router.get("/progress")
def get_progress(
    profile_id: str | None = Query(default=None),
    tz: str = Query(default=DEFAULT_TIMEZONE),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Return N-day call goal streak, household badges, and counts."""
    target_profile_id: str | None = None
    if profile_id and profile_id.strip():
        profile = resolve_profile(conn, profile_id)
        target_profile_id = str(profile["id"])
    _, tz_name = resolve_progress_tz(tz)
    return compute_progress(
        conn, profile_id=target_profile_id, tz_name=tz_name, prune_unearned=False
    )

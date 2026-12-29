"""Layer 3 REST routes: consented call recordings, Batch STT diarization, and auto-debriefs."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from backend.config import REPO_ROOT, get_settings
from backend.db import get_db, utc_now_iso
from backend.languages import DEFAULT_LANGUAGE_CODE, validate_language_code
from backend.media import (
    MAX_CALL_AUDIO_BYTES,
    SUPPORTED_AUDIO_EXTENSIONS,
    MediaValidationError,
    prepare_call_audio_wav,
)
from backend.progress import compute_progress
from backend.routes.profiles import resolve_profile
from backend.sarvam.llm import (
    LLMOutputError,
    format_diarized_transcript_text,
    generate_auto_debrief,
)
from backend.sarvam.stt import (
    ALLOWED_STT_MODES,
    MIN_BATCH_POLL_INTERVAL_SEC,
    STT_MODEL_ID,
    poll_and_fetch_diarization,
    submit_diarization_job,
)
from backend.telemetry import estimate_stt_diarized_inr, record_event

router = APIRouter(prefix="/api", tags=["layer3"])

ALLOWED_ITEM_KINDS: frozenset[str] = frozenset(
    {"follow_up", "share_update", "question", "doc_check"}
)
_TRUTHY_FORM_VALUES: frozenset[str] = frozenset({"1", "true", "yes", "on"})

SAMPLE_CALL_RECORDINGS: dict[str, dict[str, Any]] = {
    "two_speaker_en": {
        "filename": "sample_call_2speaker_en.mp3",
        "language_code": "en-IN",
        "mode": "codemix",
        "num_speakers_hint": 2,
    },
}

_POLL_LOCK = threading.Lock()
_LAST_POLL_MONOTONIC: dict[str, float] = {}


def get_calls_dir() -> Path:
    """Return directory for temporary consented call recordings (gitignored)."""
    custom = (os.getenv("GHARLINE_CALLS_DIR") or "").strip()
    base = Path(custom) if custom else (REPO_ROOT / "data" / "calls")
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


def _unlink_call_audio_if_safe(audio_path_raw: str | None) -> bool:
    if not audio_path_raw:
        return False
    calls_dir = get_calls_dir()
    candidate = Path(audio_path_raw).resolve()
    try:
        candidate.relative_to(calls_dir)
    except ValueError:
        return False
    if not candidate.is_file():
        return False
    try:
        candidate.unlink()
        return True
    except OSError:
        return False


def _is_truthy(raw: Any) -> bool:
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, (int, float)):
        return raw == 1
    if raw is None:
        return False
    return str(raw).strip().lower() in _TRUTHY_FORM_VALUES


def _parse_bool_default(raw: Any, *, default: bool) -> bool:
    if raw is None or str(raw).strip() == "":
        return default
    return _is_truthy(raw)


def _sanitize_error_message(exc: Exception, fallback: str) -> str:
    text = str(exc).strip()
    if not text or "sk_" in text or "SARVAM_API_KEY" in text or "api-subscription-key" in text.lower():
        return fallback
    return text[:320]


def _default_speaker_labels(speaker_ids: list[str]) -> dict[str, str]:
    labels: dict[str, str] = {}
    for idx, sid in enumerate(speaker_ids):
        cleaned = str(sid).strip() or str(idx)
        if cleaned.isdigit():
            labels[cleaned] = f"Speaker {int(cleaned) + 1}"
        else:
            labels[cleaned] = f"Speaker {idx + 1}"
    return labels


def _sort_speaker_ids(speaker_ids: set[str]) -> list[str]:
    return sorted(
        speaker_ids,
        key=lambda sid: (0, int(sid)) if sid.isdigit() else (1, sid),
    )


def _can_poll_now(recording_id: str) -> bool:
    now = time.monotonic()
    with _POLL_LOCK:
        last = _LAST_POLL_MONOTONIC.get(recording_id)
        if last is not None and (now - last) < MIN_BATCH_POLL_INTERVAL_SEC:
            return False
        _LAST_POLL_MONOTONIC[recording_id] = now
        return True


def _mark_polled_now(recording_id: str) -> None:
    with _POLL_LOCK:
        _LAST_POLL_MONOTONIC[recording_id] = time.monotonic()


def _clear_poll_state(recording_id: str) -> None:
    with _POLL_LOCK:
        _LAST_POLL_MONOTONIC.pop(recording_id, None)


def _serialize_segment(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "call_recording_id": row["call_recording_id"],
        "segment_index": int(row["segment_index"]),
        "speaker_raw_id": row["speaker_raw_id"],
        "start_sec": row["start_sec"],
        "end_sec": row["end_sec"],
        "text": row["text"],
        "language_code": row["language_code"],
    }


def _serialize_new_items(raw_items: Any) -> list[dict[str, Any]]:
    if not isinstance(raw_items, list):
        return []
    out: list[dict[str, Any]] = []
    for entry in raw_items:
        if not isinstance(entry, dict):
            continue
        title_en = str(entry.get("title_en") or "").strip()
        if not title_en:
            continue
        local_val = entry.get("title_local")
        if local_val is None:
            local_val = entry.get("title_te")
        title_local = str(local_val).strip() if local_val else None
        item_kind = str(entry.get("item_kind") or "follow_up").strip()
        if item_kind not in ALLOWED_ITEM_KINDS:
            item_kind = "follow_up"
        due_hint = str(entry.get("due_hint")).strip() if entry.get("due_hint") else None
        out.append(
            {
                "title_en": title_en,
                "title_te": title_local,
                "title_local": title_local,
                "item_kind": item_kind,
                "due_hint": due_hint,
            }
        )
    return out


def _serialize_recording_debrief(
    row: sqlite3.Row | dict[str, Any], *, language_code: str
) -> dict[str, Any]:
    summary_local = row["summary_te"]
    return {
        "id": row["id"],
        "profile_id": row["profile_id"],
        "language_code": language_code,
        "call_recording_id": row["call_recording_id"],
        "source": row["source"],
        "status": row["status"],
        "raw_input": row["raw_input"],
        "summary_en": row["summary_en"],
        "summary_te": summary_local,
        "summary_local": summary_local,
        "resolved_item_ids": _safe_json_loads(row["resolved_item_ids_json"], []),
        "created_item_ids": _safe_json_loads(row["created_item_ids_json"], []),
        "new_items": _serialize_new_items(_safe_json_loads(row["new_items_json"], [])),
        "new_memories": _safe_json_loads(row["new_memories_json"], []),
        "created_at": row["created_at"],
        "applied_at": row["applied_at"],
    }


def _serialize_open_item(
    row: sqlite3.Row | dict[str, Any], *, language_code: str
) -> dict[str, Any]:
    return {
        "id": row["id"],
        "profile_id": row["profile_id"],
        "language_code": language_code,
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


def _serialize_recording(
    row: sqlite3.Row | dict[str, Any],
    *,
    language_code: str,
    segment_count: int = 0,
    speaker_count: int = 0,
    debrief_id: str | None = None,
    debrief_status: str | None = None,
) -> dict[str, Any]:
    labels = _safe_json_loads(row["speaker_labels_json"], {})
    if not isinstance(labels, dict):
        labels = {}
    return {
        "id": row["id"],
        "profile_id": row["profile_id"],
        "language_code": language_code,
        "consent_confirmed": bool(row["consent_confirmed"]),
        "consent_confirmed_at": row["consent_confirmed_at"],
        "consent_note": row["consent_note"],
        "delete_audio_after": bool(row["delete_audio_after"]),
        "audio_deleted": bool(row["audio_deleted_at"]),
        "audio_deleted_at": row["audio_deleted_at"],
        "duration_sec": row["duration_sec"],
        "num_speakers_hint": row["num_speakers_hint"],
        "provider_job_id": row["provider_job_id"],
        "job_status": row["job_status"],
        "error_message": row["error_message"],
        "stt_model": row["stt_model"],
        "speaker_labels": labels,
        "segment_count": int(segment_count),
        "speaker_count": int(speaker_count),
        "debrief_id": debrief_id,
        "debrief_status": debrief_status,
        "is_sample": bool(row["is_sample"]),
        "created_at": row["created_at"],
        "completed_at": row["completed_at"],
    }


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
                "Call recording exceeds the 250 MB upload limit. Please compress or split it."
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _fetch_recording_and_profile(
    conn: sqlite3.Connection, recording_id: str
) -> tuple[sqlite3.Row, dict[str, Any]]:
    row = conn.execute(
        "SELECT * FROM call_recordings WHERE id = ?", (recording_id,)
    ).fetchone()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Call recording not found.",
        )
    profile = resolve_profile(conn, row["profile_id"])
    return row, profile


def _fetch_segments(
    conn: sqlite3.Connection, recording_id: str
) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT * FROM transcript_segments
        WHERE call_recording_id = ?
        ORDER BY segment_index ASC
        """,
        (recording_id,),
    ).fetchall()
    return [_serialize_segment(r) for r in rows]


def _fetch_linked_debrief_row(
    conn: sqlite3.Connection, recording_id: str
) -> sqlite3.Row | None:
    return conn.execute(
        """
        SELECT * FROM debriefs
        WHERE call_recording_id = ?
        ORDER BY created_at DESC, rowid DESC
        LIMIT 1
        """,
        (recording_id,),
    ).fetchone()


def _create_draft_auto_debrief(
    conn: sqlite3.Connection,
    recording_row: sqlite3.Row,
    profile: dict[str, Any],
    segments: list[dict[str, Any]],
) -> sqlite3.Row:
    speaker_labels = _safe_json_loads(recording_row["speaker_labels_json"], {})
    if not isinstance(speaker_labels, dict):
        speaker_labels = {}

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
    draft = generate_auto_debrief(
        segments, speaker_labels, open_items, profile, usage_out=llm_usage
    )

    resolved_ids: list[str] = []
    for cid in draft.get("resolved_item_ids") or []:
        if cid in valid_open_ids and cid not in resolved_ids:
            resolved_ids.append(cid)

    new_items = _serialize_new_items(draft.get("new_open_items") or [])
    new_memories = [
        str(m).strip() for m in (draft.get("new_memories") or []) if str(m).strip()
    ]
    plain_transcript = format_diarized_transcript_text(segments, speaker_labels)

    debrief_id = str(uuid.uuid4())
    now = utc_now_iso()
    with conn:
        if llm_usage:
            record_event(
                conn,
                layer=3,
                product_pillar="llm",
                model_id=llm_usage.get("model_id", "sarvam-105b"),
                operation="generate_auto_debrief",
                units={
                    "input_tokens": llm_usage.get("input_tokens", 0),
                    "output_tokens": llm_usage.get("output_tokens", 0),
                    "cached_input_tokens": llm_usage.get("cached_input_tokens", 0),
                    "attempts": llm_usage.get("attempts", 1),
                    "used_fallback_format": bool(llm_usage.get("used_fallback_format", False)),
                },
                estimated_inr=llm_usage.get("estimated_inr", 0.0),
                latency_ms=llm_usage.get("latency_ms"),
                cache_hit=False,
                status="ok",
                commit=False,
            )
        conn.execute(
            """
            INSERT INTO debriefs (
                id, profile_id, call_card_id, call_recording_id, input_kind,
                source, status, raw_input, summary_en, summary_te,
                resolved_item_ids_json, created_item_ids_json, new_items_json,
                new_memories_json, created_at, applied_at
            ) VALUES (?, ?, NULL, ?, 'audio', 'auto_diarized', 'draft', ?, ?, ?, ?, '[]', ?, ?, ?, NULL)
            """,
            (
                debrief_id,
                profile["id"],
                recording_row["id"],
                plain_transcript,
                draft["summary_en"],
                draft.get("summary_te") or draft.get("summary_local"),
                json.dumps(resolved_ids),
                json.dumps(new_items, ensure_ascii=False),
                json.dumps(new_memories, ensure_ascii=False),
                now,
            ),
        )

    created = conn.execute(
        "SELECT * FROM debriefs WHERE id = ?", (debrief_id,)
    ).fetchone()
    assert created is not None
    return created


class RenameSpeakersRequest(BaseModel):
    labels: dict[str, str]


class ApplyNewItem(BaseModel):
    title_en: str = Field(min_length=1, max_length=240)
    title_te: str | None = Field(default=None, max_length=320)
    title_local: str | None = Field(default=None, max_length=320)
    item_kind: str = "follow_up"
    due_hint: str | None = Field(default=None, max_length=120)


class ApplyDebriefRequest(BaseModel):
    summary_en: str | None = Field(default=None, max_length=1000)
    summary_local: str | None = Field(default=None, max_length=1400)
    summary_te: str | None = Field(default=None, max_length=1400)
    resolved_item_ids: list[str] | None = None
    new_items: list[ApplyNewItem] | None = None
    new_memories: list[str] | None = None


class LoadSampleCallRequest(BaseModel):
    sample_key: str
    profile_id: str | None = None
    consent_confirmed: bool = False
    delete_audio_after: bool | None = None
    consent_note: str = ""


def _ingest_call_recording_bytes(
    conn: sqlite3.Connection,
    *,
    profile: dict[str, Any],
    payload: bytes,
    ext: str,
    lang_code: str,
    mode: str,
    num_speakers_hint: int,
    delete_audio_after: bool,
    consent_note: str,
    is_sample: bool,
) -> Any:
    profile_lang = profile["language_code"] or DEFAULT_LANGUAGE_CODE
    recording_id = str(uuid.uuid4())
    calls_dir = get_calls_dir()
    raw_path = calls_dir / f"raw_{recording_id}{ext}"
    wav_path = calls_dir / f"call_{recording_id}.wav"

    raw_path.write_bytes(payload)
    try:
        wav_path, duration_sec = prepare_call_audio_wav(raw_path, wav_path)
    except MediaValidationError as exc:
        _safe_unlink(raw_path)
        _safe_unlink(wav_path)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    finally:
        _safe_unlink(raw_path)

    settings = get_settings(require_api_key=False)
    if (
        settings.demo_mode
        and duration_sec is not None
        and duration_sec > settings.demo_max_call_seconds
    ):
        _safe_unlink(wav_path)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Hosted demo caps call recordings at {int(settings.demo_max_call_seconds)} seconds. "
                "Trim the clip or run locally with your own key."
            ),
        )

    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO call_recordings (
            id, profile_id, consent_confirmed, consent_confirmed_at, consent_note,
            delete_audio_after, audio_path, audio_deleted_at, duration_sec,
            num_speakers_hint, provider_job_id, job_status, error_message,
            stt_model, speaker_labels_json, is_sample, created_at, completed_at
        ) VALUES (?, ?, 1, ?, ?, ?, ?, NULL, ?, ?, NULL, 'uploaded', NULL, ?, '{}', ?, ?, NULL)
        """,
        (
            recording_id,
            profile["id"],
            now,
            consent_note,
            1 if delete_audio_after else 0,
            str(wav_path),
            duration_sec,
            num_speakers_hint,
            STT_MODEL_ID,
            1 if is_sample else 0,
            now,
        ),
    )
    conn.commit()

    try:
        provider_job_id = submit_diarization_job(
            wav_path,
            language_code=lang_code,
            mode=mode,
            num_speakers=num_speakers_hint,
        )
    except Exception as exc:
        err_msg = _sanitize_error_message(
            exc, "Could not submit call recording for Batch STT diarization."
        )
        with conn:
            conn.execute(
                "UPDATE call_recordings SET job_status = 'failed', error_message = ? WHERE id = ?",
                (err_msg, recording_id),
            )
            record_event(
                conn,
                layer=3,
                product_pillar="stt_batch",
                model_id=STT_MODEL_ID,
                operation="submit_diarization_job",
                units={"seconds": duration_sec or 0.0, "mode": mode},
                estimated_inr=0.0,
                cache_hit=False,
                status="error",
                error_code=type(exc).__name__,
                commit=False,
            )
        failed_row = conn.execute(
            "SELECT * FROM call_recordings WHERE id = ?", (recording_id,)
        ).fetchone()
        return JSONResponse(
            status_code=status.HTTP_502_BAD_GATEWAY,
            content={
                "detail": err_msg,
                "recording": _serialize_recording(
                    failed_row, language_code=profile_lang
                ),
            },
        )

    conn.execute(
        """
        UPDATE call_recordings
        SET provider_job_id = ?, job_status = 'submitted', error_message = NULL
        WHERE id = ?
        """,
        (provider_job_id, recording_id),
    )
    conn.commit()
    _mark_polled_now(recording_id)

    row = conn.execute(
        "SELECT * FROM call_recordings WHERE id = ?", (recording_id,)
    ).fetchone()
    return _serialize_recording(row, language_code=profile_lang)


@router.post("/call-recordings", status_code=status.HTTP_201_CREATED)
async def create_call_recording(
    request: Request,
    conn: sqlite3.Connection = Depends(get_db),
) -> Any:
    """Accept a consented call recording, normalize to 16 kHz mono WAV, submit Batch STT."""
    form = await request.form()

    # Non-negotiable consent gate BEFORE touching disk or DB.
    if not _is_truthy(form.get("consent_confirmed")):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Explicit two-party verbal consent is required before uploading or "
                "processing a call recording."
            ),
        )

    profile_id = str(form.get("profile_id") or "").strip() or None
    profile = resolve_profile(conn, profile_id)
    profile_lang = profile["language_code"] or DEFAULT_LANGUAGE_CODE

    raw_lang = str(form.get("language_code") or "").strip() or profile_lang
    lang_code = validate_language_code(raw_lang, allow_unknown=True)

    mode = str(form.get("mode") or "codemix").strip().lower()
    if mode not in ALLOWED_STT_MODES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported STT mode '{mode}'.",
        )

    default_delete = get_settings(require_api_key=False).delete_audio_default
    delete_audio_after = _parse_bool_default(
        form.get("delete_audio_after"), default=default_delete
    )
    is_sample = _is_truthy(form.get("is_sample"))

    consent_note = str(form.get("consent_note") or "").strip()
    if len(consent_note) > 300:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="consent_note must be 300 characters or fewer.",
        )

    speakers_raw = str(form.get("num_speakers_hint") or "").strip()
    if speakers_raw:
        try:
            num_speakers_hint = int(speakers_raw)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="num_speakers_hint must be an integer between 1 and 20.",
            ) from exc
        if not (1 <= num_speakers_hint <= 20):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="num_speakers_hint must be between 1 and 20.",
            )
    else:
        num_speakers_hint = 2

    upload = form.get("audio")
    if upload is None or not hasattr(upload, "read"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please attach a consented call audio file ('audio').",
        )

    filename = Path(getattr(upload, "filename", None) or "call.webm").name
    ext = Path(filename).suffix.lower() or ".webm"
    if ext not in SUPPORTED_AUDIO_EXTENSIONS:
        allowed = ", ".join(sorted(SUPPORTED_AUDIO_EXTENSIONS))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported audio format '{ext}'. Allowed formats: {allowed}.",
        )

    try:
        payload = await _read_upload_bounded(upload, MAX_CALL_AUDIO_BYTES)
    except MediaValidationError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    if not payload:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded audio file is empty.",
        )

    return _ingest_call_recording_bytes(
        conn,
        profile=profile,
        payload=payload,
        ext=ext,
        lang_code=lang_code,
        mode=mode,
        num_speakers_hint=num_speakers_hint,
        delete_audio_after=delete_audio_after,
        consent_note=consent_note,
        is_sample=is_sample,
    )


@router.post("/call-recordings/load-sample", status_code=status.HTTP_201_CREATED)
def load_sample_call_recording(
    body: LoadSampleCallRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> Any:
    """Submit a synthetic 2-speaker call clip from `sample_data/audio/` for diarization."""
    if not body.consent_confirmed:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Explicit two-party verbal consent is required before uploading or "
                "processing a call recording."
            ),
        )

    sample_key = (body.sample_key or "").strip().lower()
    spec = SAMPLE_CALL_RECORDINGS.get(sample_key)
    if spec is None:
        allowed = ", ".join(sorted(SAMPLE_CALL_RECORDINGS))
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

    consent_note = (body.consent_note or "Synthetic sample call").strip()
    if len(consent_note) > 300:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="consent_note must be 300 characters or fewer.",
        )

    default_delete = get_settings(require_api_key=False).delete_audio_default
    delete_audio_after = (
        default_delete if body.delete_audio_after is None else bool(body.delete_audio_after)
    )
    profile = resolve_profile(conn, body.profile_id)
    return _ingest_call_recording_bytes(
        conn,
        profile=profile,
        payload=sample_path.read_bytes(),
        ext=sample_path.suffix.lower() or ".mp3",
        lang_code=spec["language_code"],
        mode=spec["mode"],
        num_speakers_hint=int(spec["num_speakers_hint"]),
        delete_audio_after=delete_audio_after,
        consent_note=consent_note,
        is_sample=True,
    )


@router.get("/call-recordings")
def list_call_recordings(
    profile_id: str | None = Query(default=None),
    conn: sqlite3.Connection = Depends(get_db),
) -> list[dict[str, Any]]:
    """List consented call recordings newest-first with segment and debrief summary."""
    params: list[Any] = []
    where_sql = ""
    if profile_id:
        where_sql = "WHERE cr.profile_id = ?"
        params.append(profile_id)

    rows = conn.execute(
        f"""
        SELECT cr.*,
               fp.language_code AS profile_language_code,
               (SELECT COUNT(*) FROM transcript_segments ts WHERE ts.call_recording_id = cr.id) AS segment_count,
               (SELECT COUNT(DISTINCT ts.speaker_raw_id) FROM transcript_segments ts WHERE ts.call_recording_id = cr.id) AS speaker_count,
               (SELECT d.id FROM debriefs d WHERE d.call_recording_id = cr.id ORDER BY d.created_at DESC, d.rowid DESC LIMIT 1) AS debrief_id,
               (SELECT d.status FROM debriefs d WHERE d.call_recording_id = cr.id ORDER BY d.created_at DESC, d.rowid DESC LIMIT 1) AS debrief_status
        FROM call_recordings cr
        JOIN family_profiles fp ON fp.id = cr.profile_id
        {where_sql}
        ORDER BY cr.created_at DESC, cr.rowid DESC
        """,
        params,
    ).fetchall()

    return [
        _serialize_recording(
            row,
            language_code=row["profile_language_code"] or DEFAULT_LANGUAGE_CODE,
            segment_count=int(row["segment_count"] or 0),
            speaker_count=int(row["speaker_count"] or 0),
            debrief_id=row["debrief_id"],
            debrief_status=row["debrief_status"],
        )
        for row in rows
    ]


@router.get("/call-recordings/{recording_id}")
def get_call_recording(
    recording_id: str,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Fetch a call recording, polling Batch STT safely (>=3s cooldown) while in progress."""
    row, profile = _fetch_recording_and_profile(conn, recording_id)
    profile_lang = profile["language_code"] or DEFAULT_LANGUAGE_CODE
    poll_error: str | None = None
    debrief_error: str | None = None

    if row["job_status"] in {"submitted", "processing"} and row["provider_job_id"]:
        if _can_poll_now(recording_id):
            try:
                poll_res = poll_and_fetch_diarization(row["provider_job_id"])
            except Exception as exc:
                poll_error = _sanitize_error_message(
                    exc, "Temporary error checking transcription status. Retrying shortly."
                )
            else:
                if poll_res.job_status == "processing":
                    if row["job_status"] != "processing":
                        conn.execute(
                            "UPDATE call_recordings SET job_status = 'processing' WHERE id = ?",
                            (recording_id,),
                        )
                        conn.commit()
                elif poll_res.job_status == "failed":
                    now = utc_now_iso()
                    err_msg = poll_res.error_message or "Batch diarization job failed."
                    with conn:
                        conn.execute(
                            """
                            UPDATE call_recordings
                            SET job_status = 'failed', error_message = ?, completed_at = ?
                            WHERE id = ?
                            """,
                            (err_msg, now, recording_id),
                        )
                        record_event(
                            conn,
                            layer=3,
                            product_pillar="stt_batch",
                            model_id=STT_MODEL_ID,
                            operation="diarize_call",
                            units={
                                "seconds": row["duration_sec"] or 0.0,
                                "job_state": poll_res.raw_state,
                            },
                            estimated_inr=0.0,
                            cache_hit=False,
                            status="error",
                            error_code="JobFailed",
                            commit=False,
                        )
                    _clear_poll_state(recording_id)
                elif poll_res.job_status in {"completed", "partially_completed"}:
                    now = utc_now_iso()
                    existing_labels = _safe_json_loads(row["speaker_labels_json"], {})
                    if not isinstance(existing_labels, dict):
                        existing_labels = {}
                    speaker_ids = _sort_speaker_ids(
                        {seg.speaker_raw_id for seg in poll_res.segments}
                    )
                    if not existing_labels and speaker_ids:
                        existing_labels = _default_speaker_labels(speaker_ids)

                    new_audio_path = row["audio_path"]
                    audio_deleted_at = row["audio_deleted_at"]
                    if int(row["delete_audio_after"]) == 1:
                        if not row["audio_path"]:
                            audio_deleted_at = audio_deleted_at or now
                            new_audio_path = None
                        elif _unlink_call_audio_if_safe(row["audio_path"]):
                            audio_deleted_at = now
                            new_audio_path = None
                        elif not Path(row["audio_path"]).exists():
                            audio_deleted_at = audio_deleted_at or now
                            new_audio_path = None

                    duration_sec = row["duration_sec"]
                    with conn:
                        conn.execute(
                            "DELETE FROM transcript_segments WHERE call_recording_id = ?",
                            (recording_id,),
                        )
                        for idx, seg in enumerate(poll_res.segments):
                            conn.execute(
                                """
                                INSERT INTO transcript_segments (
                                    id, call_recording_id, segment_index, speaker_raw_id,
                                    start_sec, end_sec, text, language_code
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                                """,
                                (
                                    str(uuid.uuid4()),
                                    recording_id,
                                    idx,
                                    seg.speaker_raw_id,
                                    seg.start_sec,
                                    seg.end_sec,
                                    seg.text,
                                    seg.language_code or profile_lang,
                                ),
                            )
                        conn.execute(
                            """
                            UPDATE call_recordings
                            SET job_status = ?, error_message = ?, speaker_labels_json = ?,
                                audio_path = ?, audio_deleted_at = ?, completed_at = ?
                            WHERE id = ?
                            """,
                            (
                                poll_res.job_status,
                                poll_res.error_message,
                                json.dumps(existing_labels, ensure_ascii=False),
                                new_audio_path,
                                audio_deleted_at,
                                now,
                                recording_id,
                            ),
                        )
                        record_event(
                            conn,
                            layer=3,
                            product_pillar="stt_batch",
                            model_id=poll_res.model or STT_MODEL_ID,
                            operation="diarize_call",
                            units={
                                "seconds": duration_sec or 0.0,
                                "segments": len(poll_res.segments),
                                "speakers": len(speaker_ids),
                                "job_state": poll_res.raw_state,
                            },
                            estimated_inr=estimate_stt_diarized_inr(duration_sec),
                            cache_hit=False,
                            status="ok",
                            commit=False,
                        )
                    _clear_poll_state(recording_id)

                    row = conn.execute(
                        "SELECT * FROM call_recordings WHERE id = ?", (recording_id,)
                    ).fetchone()
                    saved_segments = _fetch_segments(conn, recording_id)
                    existing_debrief = _fetch_linked_debrief_row(conn, recording_id)
                    if saved_segments and existing_debrief is None:
                        try:
                            _create_draft_auto_debrief(conn, row, profile, saved_segments)
                        except (LLMOutputError, Exception) as exc:
                            debrief_error = _sanitize_error_message(
                                exc,
                                "Transcript saved, but draft auto-debrief generation failed. You can retry.",
                            )

    row, profile = _fetch_recording_and_profile(conn, recording_id)
    segments = _fetch_segments(conn, recording_id)
    speaker_count = len({seg["speaker_raw_id"] for seg in segments})
    debrief_row = _fetch_linked_debrief_row(conn, recording_id)
    debrief_data = (
        _serialize_recording_debrief(debrief_row, language_code=profile_lang)
        if debrief_row is not None
        else None
    )

    data = _serialize_recording(
        row,
        language_code=profile_lang,
        segment_count=len(segments),
        speaker_count=speaker_count,
        debrief_id=debrief_data["id"] if debrief_data else None,
        debrief_status=debrief_data["status"] if debrief_data else None,
    )
    data["segments"] = segments
    data["debrief"] = debrief_data
    data["debrief_error"] = debrief_error
    data["poll_error"] = poll_error
    return data


@router.patch("/call-recordings/{recording_id}/speakers")
def rename_recording_speakers(
    recording_id: str,
    body: RenameSpeakersRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Update custom human-readable speaker labels (e.g., `{'0': 'Me', '1': 'Amma'}`)."""
    row, profile = _fetch_recording_and_profile(conn, recording_id)
    profile_lang = profile["language_code"] or DEFAULT_LANGUAGE_CODE

    if not body.labels:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provide at least one speaker label mapping.",
        )

    existing = _safe_json_loads(row["speaker_labels_json"], {})
    if not isinstance(existing, dict):
        existing = {}
    merged = {str(k): str(v) for k, v in existing.items()}

    for raw_key, raw_val in body.labels.items():
        key = str(raw_key).strip()
        val = str(raw_val).strip()
        if not key or len(key) > 16:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Speaker IDs must be non-empty strings up to 16 characters.",
            )
        if not val:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Speaker labels must not be empty.",
            )
        if len(val) > 40:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Speaker labels must be 40 characters or fewer.",
            )
        merged[key] = val

    conn.execute(
        "UPDATE call_recordings SET speaker_labels_json = ? WHERE id = ?",
        (json.dumps(merged, ensure_ascii=False), recording_id),
    )
    conn.commit()

    updated = conn.execute(
        "SELECT * FROM call_recordings WHERE id = ?", (recording_id,)
    ).fetchone()
    segments = _fetch_segments(conn, recording_id)
    debrief_row = _fetch_linked_debrief_row(conn, recording_id)
    return _serialize_recording(
        updated,
        language_code=profile_lang,
        segment_count=len(segments),
        speaker_count=len({s["speaker_raw_id"] for s in segments}),
        debrief_id=debrief_row["id"] if debrief_row else None,
        debrief_status=debrief_row["status"] if debrief_row else None,
    )


@router.post("/call-recordings/{recording_id}/debrief/retry")
def retry_recording_debrief(
    recording_id: str,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Retry draft auto-debrief generation after a completed diarized transcript."""
    row, profile = _fetch_recording_and_profile(conn, recording_id)
    profile_lang = profile["language_code"] or DEFAULT_LANGUAGE_CODE

    if row["job_status"] not in {"completed", "partially_completed"}:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Transcript must complete before generating a debrief.",
        )

    segments = _fetch_segments(conn, recording_id)
    if not segments:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No transcript segments are available to debrief.",
        )

    existing_debrief = _fetch_linked_debrief_row(conn, recording_id)
    if existing_debrief is not None:
        if existing_debrief["status"] == "applied":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This debrief has already been applied.",
            )
        conn.execute("DELETE FROM debriefs WHERE id = ?", (existing_debrief["id"],))
        conn.commit()

    try:
        created = _create_draft_auto_debrief(conn, row, profile, segments)
    except LLMOutputError:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=_sanitize_error_message(exc, "Failed to generate draft debrief."),
        ) from exc

    return {
        "debrief": _serialize_recording_debrief(created, language_code=profile_lang)
    }


@router.post("/call-recordings/{recording_id}/debrief/apply")
def apply_recording_debrief(
    recording_id: str,
    body: ApplyDebriefRequest | None = None,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Atomically apply a reviewed draft auto-debrief (idempotent on repeat calls)."""
    row, profile = _fetch_recording_and_profile(conn, recording_id)
    profile_lang = profile["language_code"] or DEFAULT_LANGUAGE_CODE
    profile_id = profile["id"]
    req = body or ApplyDebriefRequest()

    conn.execute("BEGIN IMMEDIATE")
    try:
        debrief_row = _fetch_linked_debrief_row(conn, recording_id)
        if debrief_row is None:
            conn.rollback()
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="No debrief exists for this call recording.",
            )

        debrief_id = debrief_row["id"]
        if debrief_row["status"] == "applied":
            latest_profile = conn.execute(
                "SELECT last_call_at FROM family_profiles WHERE id = ?", (profile_id,)
            ).fetchone()
            conn.rollback()
            return {
                "debrief": _serialize_recording_debrief(
                    debrief_row, language_code=profile_lang
                ),
                "already_applied": True,
                "resolved_item_ids": _safe_json_loads(
                    debrief_row["resolved_item_ids_json"], []
                ),
                "created_items": [],
                "added_memories": [],
                "last_call_at": latest_profile["last_call_at"] if latest_profile else None,
            }

        summary_en = (
            req.summary_en.strip()
            if req.summary_en is not None and req.summary_en.strip()
            else debrief_row["summary_en"]
        )
        raw_local_summary = (
            req.summary_local if req.summary_local is not None else req.summary_te
        )
        summary_te = (
            raw_local_summary.strip()
            if raw_local_summary is not None
            else debrief_row["summary_te"]
        )

        # Resolve target items strictly scoped to profile_id; reject cross-profile IDs.
        requested_resolved = (
            req.resolved_item_ids
            if req.resolved_item_ids is not None
            else _safe_json_loads(debrief_row["resolved_item_ids_json"], [])
        )
        deduped_resolved: list[str] = []
        for raw_id in requested_resolved:
            cid = str(raw_id or "").strip()
            if cid and cid not in deduped_resolved:
                deduped_resolved.append(cid)

        valid_to_resolve: list[str] = []
        if deduped_resolved:
            placeholders = ",".join("?" for _ in deduped_resolved)
            found_rows = conn.execute(
                f"SELECT id, profile_id, status FROM open_items WHERE id IN ({placeholders})",
                deduped_resolved,
            ).fetchall()
            found_by_id = {r["id"]: r for r in found_rows}
            for cid in deduped_resolved:
                found = found_by_id.get(cid)
                if found is None or found["profile_id"] != profile_id:
                    conn.rollback()
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=f"Open item '{cid}' does not belong to this family profile.",
                    )
                if found["status"] == "open":
                    valid_to_resolve.append(cid)

        if req.new_items is not None:
            approved_items = _serialize_new_items(
                [item.model_dump() for item in req.new_items]
            )
        else:
            approved_items = _serialize_new_items(
                _safe_json_loads(debrief_row["new_items_json"], [])
            )

        requested_memories = (
            req.new_memories
            if req.new_memories is not None
            else _safe_json_loads(debrief_row["new_memories_json"], [])
        )

        now = utc_now_iso()
        for rid in valid_to_resolve:
            conn.execute(
                """
                UPDATE open_items
                SET status = 'resolved', resolved_by_debrief = ?, resolved_at = ?
                WHERE id = ? AND profile_id = ?
                """,
                (debrief_id, now, rid, profile_id),
            )

        created_item_ids: list[str] = []
        created_items: list[dict[str, Any]] = []
        for item in approved_items:
            item_id = str(uuid.uuid4())
            conn.execute(
                """
                INSERT INTO open_items (
                    id, profile_id, title_en, title_te, item_kind, status,
                    source_type, source_id, resolved_by_debrief, due_hint,
                    created_at, resolved_at
                ) VALUES (?, ?, ?, ?, ?, 'open', 'call_recording', ?, NULL, ?, ?, NULL)
                """,
                (
                    item_id,
                    profile_id,
                    item["title_en"],
                    item["title_local"],
                    item["item_kind"],
                    recording_id,
                    item["due_hint"],
                    now,
                ),
            )
            created_item_ids.append(item_id)
            created_row = conn.execute(
                "SELECT * FROM open_items WHERE id = ?", (item_id,)
            ).fetchone()
            if created_row is not None:
                created_items.append(
                    _serialize_open_item(created_row, language_code=profile_lang)
                )

        # Dedupe and append approved memory snippets.
        prof_row = conn.execute(
            "SELECT memory_snippets_json FROM family_profiles WHERE id = ?",
            (profile_id,),
        ).fetchone()
        existing_memories = _safe_json_loads(
            prof_row["memory_snippets_json"] if prof_row else "[]", []
        )
        if not isinstance(existing_memories, list):
            existing_memories = []

        existing_keys = {
            str(m.get("text") if isinstance(m, dict) else m).strip().lower()
            for m in existing_memories
            if str(m.get("text") if isinstance(m, dict) else m).strip()
        }
        added_memories: list[dict[str, Any]] = []
        approved_mem_texts: list[str] = []
        for raw_mem in requested_memories:
            text = str(raw_mem or "").strip()
            if not text or len(text) > 400:
                continue
            key = text.lower()
            if key in existing_keys:
                continue
            existing_keys.add(key)
            mem_entry = {
                "id": str(uuid.uuid4()),
                "text": text,
                "created_at": now,
                "source_ref": f"call:{recording_id}",
            }
            existing_memories.append(mem_entry)
            added_memories.append(mem_entry)
            approved_mem_texts.append(text)

        conn.execute(
            """
            UPDATE family_profiles
            SET memory_snippets_json = ?, last_call_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (json.dumps(existing_memories, ensure_ascii=False), now, now, profile_id),
        )
        conn.execute(
            """
            UPDATE debriefs
            SET summary_en = ?, summary_te = ?, resolved_item_ids_json = ?,
                created_item_ids_json = ?, new_items_json = ?, new_memories_json = ?,
                status = 'applied', applied_at = ?
            WHERE id = ?
            """,
            (
                summary_en,
                summary_te,
                json.dumps(valid_to_resolve),
                json.dumps(created_item_ids),
                json.dumps(approved_items, ensure_ascii=False),
                json.dumps(approved_mem_texts, ensure_ascii=False),
                now,
                debrief_id,
            ),
        )
        conn.commit()
    except HTTPException:
        raise
    except Exception:
        conn.rollback()
        raise

    compute_progress(conn, profile_id=profile_id, prune_unearned=False)
    updated_debrief = conn.execute(
        "SELECT * FROM debriefs WHERE id = ?", (debrief_id,)
    ).fetchone()
    return {
        "debrief": _serialize_recording_debrief(
            updated_debrief, language_code=profile_lang
        ),
        "already_applied": False,
        "resolved_item_ids": valid_to_resolve,
        "created_items": created_items,
        "added_memories": added_memories,
        "last_call_at": now,
    }


@router.post("/call-recordings/{recording_id}/debrief/discard")
def discard_recording_debrief(
    recording_id: str,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Discard a draft auto-debrief without mutating open items, memories, or transcript."""
    _fetch_recording_and_profile(conn, recording_id)
    debrief_row = _fetch_linked_debrief_row(conn, recording_id)
    if debrief_row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No debrief exists for this call recording.",
        )
    if debrief_row["status"] == "applied":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Applied debriefs cannot be discarded.",
        )

    conn.execute("DELETE FROM debriefs WHERE id = ?", (debrief_row["id"],))
    conn.commit()
    return {
        "discarded": True,
        "call_recording_id": recording_id,
        "debrief_id": debrief_row["id"],
    }


@router.delete("/call-recordings/{recording_id}")
def delete_call_recording(
    recording_id: str,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Hard-delete a call recording, its local audio, segments, and draft debrief.

    Already-applied debrief history is preserved with `call_recording_id = NULL`.
    """
    row = conn.execute(
        "SELECT id, audio_path FROM call_recordings WHERE id = ?", (recording_id,)
    ).fetchone()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Call recording not found.",
        )

    _unlink_call_audio_if_safe(row["audio_path"])
    _clear_poll_state(recording_id)

    with conn:
        conn.execute(
            "DELETE FROM debriefs WHERE call_recording_id = ? AND status = 'draft'",
            (recording_id,),
        )
        conn.execute("DELETE FROM call_recordings WHERE id = ?", (recording_id,))

    return {"deleted": True, "id": recording_id}

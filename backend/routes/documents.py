"""Layer 4 REST routes: bill/notice upload, SHA-256 caching, Doc AI, explanation, and read-aloud."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field

from backend.config import REPO_ROOT, get_settings
from backend.db import get_db, utc_now_iso
from backend.languages import (
    DEFAULT_LANGUAGE_CODE,
    get_default_speaker,
    get_language,
    get_speaker_meta,
    has_target_script,
    is_valid_speaker_for_language,
    validate_language_code,
    validate_speaker_for_language,
)
from backend.routes.core_loop import get_audio_dir
from backend.routes.health import SAFE_BETA_LABEL
from backend.routes.profiles import resolve_profile
from backend.sarvam.doc_ai import (
    DOC_AI_MODEL,
    MIN_DOC_AI_POLL_INTERVAL_SEC,
    content_type_for_doc_kind,
    poll_and_fetch_doc_parse,
    submit_doc_parse_job,
)
from backend.sarvam.llm import explain_document
from backend.sarvam.translate import translate_text
from backend.sarvam.tts_provider import TTSRequest, get_tts_provider
from backend.telemetry import estimate_doc_ai_parse_inr, record_event

router = APIRouter(prefix="/api", tags=["layer4"])

DISCLAIMER_TEXT = (
    "AI reading aid only — verify amounts, due dates, account details, and medicine "
    "dosages directly against the original document, bank, utility, or doctor."
)

ALLOWED_EXTS: frozenset[str] = frozenset(
    {".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".docx"}
)
ALLOWED_DOC_KINDS: frozenset[str] = frozenset(
    {"electricity", "water", "bank", "hospital", "prescription", "other"}
)
MAX_DOC_BYTES = 20 * 1024 * 1024  # 20 MB

_TRUTHY_FORM_VALUES: frozenset[str] = frozenset({"1", "true", "yes", "on"})

SAMPLE_DOCUMENTS: dict[str, dict[str, str]] = {
    "electricity": {
        "filename": "sample_electricity_bill.png",
        "doc_kind": "electricity",
    },
    "prescription": {
        "filename": "sample_clinic_prescription.png",
        "doc_kind": "prescription",
    },
}

_POLL_LOCK = threading.Lock()
_LAST_POLL_MONOTONIC: dict[str, float] = {}


def get_uploads_dir() -> Path:
    """Return directory for uploaded bill/notice files (gitignored)."""
    custom = (os.getenv("GHARLINE_UPLOADS_DIR") or "").strip()
    base = Path(custom) if custom else (REPO_ROOT / "data" / "uploads")
    base.mkdir(parents=True, exist_ok=True)
    return base.resolve()


def _safe_json_loads(raw: str | None, fallback: Any) -> Any:
    if not raw:
        return fallback
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return fallback


def _is_truthy(raw: Any) -> bool:
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, (int, float)):
        return raw == 1
    if raw is None:
        return False
    return str(raw).strip().lower() in _TRUTHY_FORM_VALUES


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


def _safe_unlink_within(path_raw: str | None, root_dir: Path) -> None:
    if not path_raw:
        return
    try:
        candidate = Path(path_raw).resolve()
        candidate.relative_to(root_dir.resolve())
        if candidate.is_file():
            candidate.unlink()
    except (ValueError, OSError):
        pass


def _can_poll_now(doc_id: str) -> bool:
    now = time.monotonic()
    with _POLL_LOCK:
        last = _LAST_POLL_MONOTONIC.get(doc_id)
        if last is not None and (now - last) < MIN_DOC_AI_POLL_INTERVAL_SEC:
            return False
        _LAST_POLL_MONOTONIC[doc_id] = now
        return True


def _mark_polled_now(doc_id: str) -> None:
    with _POLL_LOCK:
        _LAST_POLL_MONOTONIC[doc_id] = time.monotonic()


def _clear_poll_state(doc_id: str) -> None:
    with _POLL_LOCK:
        _LAST_POLL_MONOTONIC.pop(doc_id, None)


def _fallback_warning_if_needed(speaker: str, language_code: str) -> list[str]:
    meta = get_speaker_meta(speaker, language_code)
    if meta and meta.get("is_fallback"):
        lang_info = get_language(language_code)
        return [
            f"No native {lang_info['name']} speaker persona exists in SDK 0.1.52; "
            f"using cross-lingual fallback voice '{speaker}'."
        ]
    return []


def _audio_url_for_doc(row: sqlite3.Row | dict[str, Any]) -> str | None:
    audio_path_raw = row["tts_audio_path"]
    if not audio_path_raw:
        return None
    p = Path(audio_path_raw)
    if not p.is_file():
        return None
    version = p.stem.split("_")[-1] if "_" in p.stem else "1"
    return f"/api/documents/{row['id']}/audio?v={version}"


def _serialize_document(
    row: sqlite3.Row | dict[str, Any],
    *,
    cache_hit: bool | None = None,
    estimated_inr: float | None = None,
) -> dict[str, Any]:
    extracted = _safe_json_loads(row["extracted_fields_json"], {})
    if not isinstance(extracted, dict):
        extracted = {}
    is_cache_hit = (
        bool(cache_hit)
        if cache_hit is not None
        else str(row["provider_job_id"] or "").startswith("cached:")
    )
    explanation_local = row["explanation_te"]
    disclaimer = (row["disclaimer_text"] or "").strip() or DISCLAIMER_TEXT
    payload: dict[str, Any] = {
        "id": row["id"],
        "profile_id": row["profile_id"],
        "language_code": row["language_code"] or DEFAULT_LANGUAGE_CODE,
        "doc_kind": row["doc_kind"],
        "original_filename": row["original_filename"],
        "file_sha256": row["file_sha256"],
        "provider_job_id": row["provider_job_id"],
        "job_status": row["job_status"],
        "page_count": row["page_count"],
        "raw_ocr_text": row["raw_ocr_text"],
        "explanation_en": row["explanation_en"],
        "explanation_te": explanation_local,
        "explanation_local": explanation_local,
        "extracted_fields": extracted,
        "doc_ai_model": row["doc_ai_model"],
        "translation_model": row["translation_model"],
        "tts_model": row["tts_model"],
        "tts_speaker": row["tts_speaker"],
        "audio_url": _audio_url_for_doc(row),
        "tts_audio_mime": row["tts_audio_mime"],
        "disclaimer_text": disclaimer,
        "is_sample": bool(row["is_sample"]),
        "cache_hit": is_cache_hit,
        "error_message": row["error_message"],
        "created_at": row["created_at"],
        "completed_at": row["completed_at"],
    }
    if estimated_inr is not None:
        payload["estimated_inr"] = float(estimated_inr)
    return payload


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


async def _read_upload_bounded(upload: Any, max_bytes: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await upload.read(65536)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Document exceeds the 20 MB upload limit.",
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _find_cached_document(
    conn: sqlite3.Connection, file_sha256: str, language_code: str
) -> sqlite3.Row | None:
    return conn.execute(
        """
        SELECT * FROM documents
        WHERE file_sha256 = ? AND language_code = ? AND job_status = 'completed'
        ORDER BY completed_at DESC, rowid DESC
        LIMIT 1
        """,
        (file_sha256, language_code),
    ).fetchone()


def _create_or_submit_document(
    conn: sqlite3.Connection,
    *,
    payload: bytes,
    original_filename: str,
    doc_kind: str,
    profile: dict[str, Any] | None,
    target_lang: str,
    is_sample: bool,
) -> tuple[dict[str, Any], int]:
    """Handle SHA-256 cache lookup, upload persistence, and Doc AI submission."""
    safe_name = Path(original_filename or "document").name
    ext = Path(safe_name).suffix.lower()
    if ext not in ALLOWED_EXTS:
        allowed = ", ".join(sorted(ALLOWED_EXTS))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported file type '{ext or '(none)'}'. Allowed: {allowed}.",
        )
    if not payload:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded document is empty.",
        )
    if len(payload) > MAX_DOC_BYTES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Document exceeds the 20 MB upload limit.",
        )

    normalized_kind = (doc_kind or "electricity").strip().lower()
    if normalized_kind not in ALLOWED_DOC_KINDS:
        allowed = ", ".join(sorted(ALLOWED_DOC_KINDS))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported doc_kind '{doc_kind}'. Allowed: {allowed}.",
        )

    file_sha256 = hashlib.sha256(payload).hexdigest()
    profile_id = profile["id"] if profile is not None else None

    cached = _find_cached_document(conn, file_sha256, target_lang)
    if cached is not None:
        record_event(
            conn,
            layer=4,
            product_pillar="doc_ai",
            model_id=cached["doc_ai_model"] or DOC_AI_MODEL,
            operation="parse_document",
            units={
                "file_sha256": file_sha256[:16],
                "pages": cached["page_count"] or 0,
                "language_code": target_lang,
                "doc_kind": normalized_kind,
            },
            estimated_inr=0.0,
            latency_ms=0,
            cache_hit=True,
            status="ok",
            commit=True,
        )
        if cached["profile_id"] == profile_id:
            return (
                _serialize_document(cached, cache_hit=True, estimated_inr=0.0),
                status.HTTP_200_OK,
            )

        # Clone into the requested profile so list views & DELETE stay isolated.
        clone_id = str(uuid.uuid4())
        uploads_dir = get_uploads_dir()
        clone_file = uploads_dir / f"doc_{clone_id}{ext}"
        clone_file.write_bytes(payload)

        clone_audio_path: str | None = None
        if cached["tts_audio_path"]:
            src_audio = Path(cached["tts_audio_path"])
            if src_audio.is_file():
                audio_dir = get_audio_dir()
                suffix_hash = src_audio.stem.split("_")[-1] if "_" in src_audio.stem else "cached"
                dst_audio = audio_dir / f"doc_{clone_id}_{suffix_hash}.mp3"
                shutil.copy2(src_audio, dst_audio)
                clone_audio_path = str(dst_audio)

        now = utc_now_iso()
        conn.execute(
            """
            INSERT INTO documents (
                id, profile_id, doc_kind, original_filename, file_sha256, file_path,
                provider_job_id, job_status, page_count, raw_ocr_text, explanation_en,
                explanation_te, extracted_fields_json, doc_ai_model, translation_model,
                disclaimer_text, is_sample, error_message, tts_audio_path, tts_audio_mime,
                tts_model, tts_speaker, language_code, created_at, completed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                clone_id,
                profile_id,
                normalized_kind,
                safe_name,
                file_sha256,
                str(clone_file),
                f"cached:{cached['id']}",
                cached["page_count"],
                cached["raw_ocr_text"],
                cached["explanation_en"],
                cached["explanation_te"],
                cached["extracted_fields_json"],
                cached["doc_ai_model"],
                cached["translation_model"],
                DISCLAIMER_TEXT,
                1 if (is_sample or bool(cached["is_sample"])) else 0,
                clone_audio_path,
                cached["tts_audio_mime"] if clone_audio_path else None,
                cached["tts_model"] if clone_audio_path else None,
                cached["tts_speaker"] if clone_audio_path else None,
                target_lang,
                now,
                now,
            ),
        )
        conn.commit()
        cloned_row = conn.execute(
            "SELECT * FROM documents WHERE id = ?", (clone_id,)
        ).fetchone()
        return (
            _serialize_document(cloned_row, cache_hit=True, estimated_inr=0.0),
            status.HTTP_200_OK,
        )

    doc_id = str(uuid.uuid4())
    uploads_dir = get_uploads_dir()
    file_path = uploads_dir / f"doc_{doc_id}{ext}"
    file_path.write_bytes(payload)

    now = utc_now_iso()
    content_type = content_type_for_doc_kind(normalized_kind)

    conn.execute(
        """
        INSERT INTO documents (
            id, profile_id, doc_kind, original_filename, file_sha256, file_path,
            provider_job_id, job_status, page_count, raw_ocr_text, explanation_en,
            explanation_te, extracted_fields_json, doc_ai_model, translation_model,
            disclaimer_text, is_sample, error_message, tts_audio_path, tts_audio_mime,
            tts_model, tts_speaker, language_code, created_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, 'uploaded', NULL, NULL, NULL, NULL, '{}', ?, NULL, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, NULL)
        """,
        (
            doc_id,
            profile_id,
            normalized_kind,
            safe_name,
            file_sha256,
            str(file_path),
            DOC_AI_MODEL,
            DISCLAIMER_TEXT,
            1 if is_sample else 0,
            target_lang,
            now,
        ),
    )
    conn.commit()

    try:
        job_id = submit_doc_parse_job(
            file_path,
            language="indic",
            content_type=content_type,
        )
    except Exception as exc:
        err_msg = _sanitize_error_message(
            exc, "Could not submit document to Document AI."
        )
        with conn:
            conn.execute(
                "UPDATE documents SET job_status = 'failed', error_message = ? WHERE id = ?",
                (err_msg, doc_id),
            )
            record_event(
                conn,
                layer=4,
                product_pillar="doc_ai",
                model_id=DOC_AI_MODEL,
                operation="submit_doc_parse_job",
                units={"doc_kind": normalized_kind, "content_type": content_type},
                estimated_inr=0.0,
                cache_hit=False,
                status="error",
                error_code=type(exc).__name__,
                commit=False,
            )
        failed_row = conn.execute(
            "SELECT * FROM documents WHERE id = ?", (doc_id,)
        ).fetchone()
        return (
            {
                "detail": err_msg,
                "document": _serialize_document(failed_row, cache_hit=False),
            },
            status.HTTP_502_BAD_GATEWAY,
        )

    conn.execute(
        """
        UPDATE documents
        SET provider_job_id = ?, job_status = 'processing', error_message = NULL
        WHERE id = ?
        """,
        (job_id, doc_id),
    )
    conn.commit()
    _mark_polled_now(doc_id)

    row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
    return (
        _serialize_document(row, cache_hit=False),
        status.HTTP_201_CREATED,
    )


def _explain_and_persist(
    conn: sqlite3.Connection,
    row: sqlite3.Row,
    profile_for_lang: dict[str, Any],
    raw_ocr_text: str,
) -> str | None:
    """Run `explain_document` (+ translation polish if needed) and persist results."""
    if not raw_ocr_text.strip():
        return "Document OCR returned no readable text."

    target_lang = validate_language_code(
        row["language_code"] or profile_for_lang.get("language_code") or DEFAULT_LANGUAGE_CODE
    )
    llm_profile = {**profile_for_lang, "language_code": target_lang}
    llm_usage: dict[str, Any] = {}
    try:
        explained = explain_document(
            raw_ocr_text,
            row["doc_kind"],
            llm_profile,
            usage_out=llm_usage,
        )
    except Exception as exc:
        return _sanitize_error_message(
            exc, "OCR finished, but plain-language explanation failed."
        )

    explanation_en = str(explained.get("explanation_en") or "").strip()
    explanation_local = str(explained.get("explanation_local") or "").strip()
    translation_model: str | None = None
    translate_event: dict[str, Any] | None = None

    if (
        target_lang != "en-IN"
        and explanation_en
        and (not explanation_local or not has_target_script(explanation_local, target_lang))
    ):
        try:
            tr = translate_text(
                explanation_en,
                source_language_code="en-IN",
                target_language_code=target_lang,
                mode="modern-colloquial",
            )
            explanation_local = tr.translated_text
            translation_model = tr.model
            translate_event = {
                "model_id": tr.model,
                "units": {"chars": tr.char_count, "chunks": tr.chunk_count, "mode": tr.mode},
                "estimated_inr": tr.estimated_inr,
                "latency_ms": tr.latency_ms,
            }
        except Exception:
            if not explanation_local:
                explanation_local = explanation_en

    extracted_fields = {
        "summary_title": str(explained.get("summary_title") or "").strip(),
        "issuer": str(explained.get("issuer") or "Unknown issuer").strip(),
        "amount_inr": explained.get("amount_inr"),
        "due_date": explained.get("due_date"),
        "account_ref": explained.get("account_ref"),
        "actions": list(explained.get("actions") or []),
        "red_flags": list(explained.get("red_flags") or []),
    }

    with conn:
        if llm_usage:
            record_event(
                conn,
                layer=4,
                product_pillar="llm",
                model_id=llm_usage.get("model_id", "sarvam-105b"),
                operation="explain_document",
                units={
                    "input_tokens": llm_usage.get("input_tokens", 0),
                    "output_tokens": llm_usage.get("output_tokens", 0),
                    "cached_input_tokens": llm_usage.get("cached_input_tokens", 0),
                    "attempts": llm_usage.get("attempts", 1),
                    "used_fallback_format": bool(llm_usage.get("used_fallback_format", False)),
                    "doc_kind": row["doc_kind"],
                },
                estimated_inr=llm_usage.get("estimated_inr", 0.0),
                latency_ms=llm_usage.get("latency_ms"),
                cache_hit=False,
                status="ok",
                commit=False,
            )
        if translate_event is not None:
            record_event(
                conn,
                layer=4,
                product_pillar="translate",
                model_id=translate_event["model_id"],
                operation="translate_document_explanation",
                units=translate_event["units"],
                estimated_inr=translate_event["estimated_inr"],
                latency_ms=translate_event["latency_ms"],
                cache_hit=False,
                status="ok",
                commit=False,
            )
        conn.execute(
            """
            UPDATE documents
            SET explanation_en = ?, explanation_te = ?, extracted_fields_json = ?,
                translation_model = ?, disclaimer_text = ?
            WHERE id = ?
            """,
            (
                explanation_en,
                explanation_local or explanation_en,
                json.dumps(extracted_fields, ensure_ascii=False),
                translation_model,
                DISCLAIMER_TEXT,
                row["id"],
            ),
        )
    return None


class LoadSampleRequest(BaseModel):
    sample_key: str
    profile_id: str | None = None
    language: str | None = None


class DocReadAloudRequest(BaseModel):
    speaker: str | None = None
    pace: float | None = Field(default=None, ge=0.5, le=2.0)


class AddFollowUpRequest(BaseModel):
    profile_id: str | None = None
    title_en: str | None = Field(default=None, max_length=240)
    title_local: str | None = Field(default=None, max_length=320)
    title_te: str | None = Field(default=None, max_length=320)
    due_hint: str | None = Field(default=None, max_length=120)


@router.post("/documents", status_code=status.HTTP_201_CREATED)
async def upload_document(
    request: Request,
    conn: sqlite3.Connection = Depends(get_db),
) -> Any:
    """Upload a bill/notice/prescription and submit it to Document AI (with SHA-256 caching)."""
    form = await request.form()
    upload = form.get("file")
    if upload is None or not hasattr(upload, "read"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please attach a document file ('file').",
        )

    filename = Path(getattr(upload, "filename", None) or "").name
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_EXTS:
        allowed = ", ".join(sorted(ALLOWED_EXTS))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported file type '{ext or '(none)'}'. Allowed: {allowed}.",
        )

    doc_kind = str(form.get("doc_kind") or "electricity").strip().lower()
    profile_id = str(form.get("profile_id") or "").strip() or None
    explicit_lang = str(form.get("language") or "").strip() or None
    is_sample = _is_truthy(form.get("is_sample"))

    profile = resolve_profile(conn, profile_id) if profile_id else None
    if profile is None:
        try:
            profile = resolve_profile(conn, None)
        except HTTPException:
            profile = None

    raw_lang = explicit_lang or (profile["language_code"] if profile else DEFAULT_LANGUAGE_CODE)
    target_lang = validate_language_code(raw_lang)

    payload = await _read_upload_bounded(upload, MAX_DOC_BYTES)
    body, code = _create_or_submit_document(
        conn,
        payload=payload,
        original_filename=filename,
        doc_kind=doc_kind,
        profile=profile,
        target_lang=target_lang,
        is_sample=is_sample,
    )
    return JSONResponse(status_code=code, content=body)


@router.post("/documents/load-sample", status_code=status.HTTP_201_CREATED)
def load_sample_document(
    body: LoadSampleRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> Any:
    """Load one of the synthetic watermarked sample documents from `sample_data/bills/`."""
    sample_key = (body.sample_key or "").strip().lower()
    spec = SAMPLE_DOCUMENTS.get(sample_key)
    if spec is None:
        allowed = ", ".join(sorted(SAMPLE_DOCUMENTS))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported sample_key '{body.sample_key}'. Allowed: {allowed}.",
        )

    sample_path = REPO_ROOT / "sample_data" / "bills" / spec["filename"]
    if not sample_path.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Sample file '{spec['filename']}' is missing.",
        )

    profile = resolve_profile(conn, body.profile_id) if body.profile_id else None
    if profile is None:
        try:
            profile = resolve_profile(conn, None)
        except HTTPException:
            profile = None

    raw_lang = (body.language or "").strip() or (
        profile["language_code"] if profile else DEFAULT_LANGUAGE_CODE
    )
    target_lang = validate_language_code(raw_lang)
    payload = sample_path.read_bytes()

    resp_body, code = _create_or_submit_document(
        conn,
        payload=payload,
        original_filename=spec["filename"],
        doc_kind=spec["doc_kind"],
        profile=profile,
        target_lang=target_lang,
        is_sample=True,
    )
    return JSONResponse(status_code=code, content=resp_body)


@router.get("/documents")
def list_documents(
    profile_id: str | None = Query(default=None),
    conn: sqlite3.Connection = Depends(get_db),
) -> list[dict[str, Any]]:
    """List documents newest-first, optionally scoped to a family profile."""
    if profile_id:
        rows = conn.execute(
            """
            SELECT * FROM documents
            WHERE profile_id = ?
            ORDER BY created_at DESC, rowid DESC
            """,
            (profile_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM documents ORDER BY created_at DESC, rowid DESC"
        ).fetchall()
    return [_serialize_document(row) for row in rows]


@router.get("/documents/{doc_id}")
def get_document(
    doc_id: str,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Fetch a document, polling Doc AI safely (>=3s cooldown) while processing."""
    row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Document not found.",
        )

    poll_error: str | None = None
    explanation_error: str | None = None

    if row["job_status"] == "processing" and row["provider_job_id"]:
        if _can_poll_now(doc_id):
            try:
                poll_res = poll_and_fetch_doc_parse(row["provider_job_id"])
            except Exception as exc:
                poll_error = _sanitize_error_message(
                    exc, "Temporary error checking document status. Retrying shortly."
                )
            else:
                if poll_res.job_status in {"failed", "rejected"}:
                    now = utc_now_iso()
                    err_msg = (
                        poll_res.error_message
                        or f"Document AI ended with status '{poll_res.job_status}'."
                    )
                    with conn:
                        conn.execute(
                            """
                            UPDATE documents
                            SET job_status = ?, error_message = ?, completed_at = ?
                            WHERE id = ?
                            """,
                            (poll_res.job_status, err_msg, now, doc_id),
                        )
                        record_event(
                            conn,
                            layer=4,
                            product_pillar="doc_ai",
                            model_id=DOC_AI_MODEL,
                            operation="parse_document",
                            units={
                                "pages": poll_res.page_count or 0,
                                "job_state": poll_res.raw_state,
                                "doc_kind": row["doc_kind"],
                            },
                            estimated_inr=0.0,
                            cache_hit=False,
                            status="error",
                            error_code=poll_res.job_status,
                            commit=False,
                        )
                    _clear_poll_state(doc_id)
                elif poll_res.job_status in {"completed", "partially_completed"}:
                    now = utc_now_iso()
                    page_count = poll_res.page_count or (1 if poll_res.raw_ocr_text else 0)
                    with conn:
                        conn.execute(
                            """
                            UPDATE documents
                            SET job_status = ?, page_count = ?, raw_ocr_text = ?,
                                doc_ai_model = ?, error_message = ?, disclaimer_text = ?,
                                completed_at = ?
                            WHERE id = ?
                            """,
                            (
                                poll_res.job_status,
                                page_count,
                                poll_res.raw_ocr_text,
                                poll_res.model or DOC_AI_MODEL,
                                poll_res.error_message,
                                DISCLAIMER_TEXT,
                                now,
                                doc_id,
                            ),
                        )
                        record_event(
                            conn,
                            layer=4,
                            product_pillar="doc_ai",
                            model_id=poll_res.model or DOC_AI_MODEL,
                            operation="parse_document",
                            units={
                                "pages": page_count,
                                "blocks": poll_res.blocks_count,
                                "job_state": poll_res.raw_state,
                                "doc_kind": row["doc_kind"],
                            },
                            estimated_inr=estimate_doc_ai_parse_inr(page_count),
                            cache_hit=False,
                            status="ok",
                            commit=False,
                        )
                    _clear_poll_state(doc_id)

                    updated_row = conn.execute(
                        "SELECT * FROM documents WHERE id = ?", (doc_id,)
                    ).fetchone()
                    if updated_row is not None and not updated_row["explanation_en"]:
                        prof: dict[str, Any]
                        if updated_row["profile_id"]:
                            try:
                                prof = resolve_profile(conn, updated_row["profile_id"])
                            except HTTPException:
                                prof = {"display_name": "family member", "language_code": updated_row["language_code"]}
                        else:
                            prof = {"display_name": "family member", "language_code": updated_row["language_code"]}
                        explanation_error = _explain_and_persist(
                            conn, updated_row, prof, poll_res.raw_ocr_text
                        )

    refreshed = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
    assert refreshed is not None
    data = _serialize_document(refreshed)
    if poll_error is not None:
        data["poll_error"] = poll_error
    if explanation_error is not None:
        data["explanation_error"] = explanation_error
    return data


@router.post("/documents/{doc_id}/read-aloud")
def read_document_aloud(
    doc_id: str,
    body: DocReadAloudRequest | None = None,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Synthesize the document's plain target-language explanation via active TTSProvider."""
    doc = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
    if doc is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Document not found.",
        )

    explanation_local = (doc["explanation_te"] or "").strip()
    if not explanation_local:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Document does not have a plain explanation ready to read aloud yet.",
        )

    target_lang = validate_language_code(doc["language_code"] or DEFAULT_LANGUAGE_CODE)
    req = body or DocReadAloudRequest()

    chosen_speaker = (req.speaker or "").strip()
    if not chosen_speaker and doc["profile_id"]:
        prof_row = conn.execute(
            "SELECT language_code, preferred_speaker FROM family_profiles WHERE id = ?",
            (doc["profile_id"],),
        ).fetchone()
        if prof_row and is_valid_speaker_for_language(prof_row["preferred_speaker"], target_lang):
            chosen_speaker = str(prof_row["preferred_speaker"])
    if not chosen_speaker:
        chosen_speaker = get_default_speaker(target_lang)
    speaker = validate_speaker_for_language(chosen_speaker, target_lang)
    pace = float(req.pace) if req.pace is not None else 1.0

    provider_mode = get_settings(require_api_key=False).tts_provider
    cache_key_src = (
        f"{provider_mode}|{target_lang}|{explanation_local}|{speaker}|{pace:.2f}|mp3|22050"
    )
    cache_hash = hashlib.sha256(cache_key_src.encode("utf-8")).hexdigest()[:16]
    audio_dir = get_audio_dir()
    cache_path = audio_dir / f"doc_{doc_id}_{cache_hash}.mp3"

    default_model_label = SAFE_BETA_LABEL if provider_mode == "beta" else "bulbul:v4-flash"

    if cache_path.is_file() and cache_path.stat().st_size > 0:
        model_label = doc["tts_model"] or default_model_label
        char_count = len(explanation_local)
        with conn:
            conn.execute(
                """
                UPDATE documents
                SET tts_model = ?, tts_speaker = ?, tts_audio_path = ?,
                    tts_audio_mime = 'audio/mpeg'
                WHERE id = ?
                """,
                (model_label, speaker, str(cache_path), doc_id),
            )
            record_event(
                conn,
                layer=4,
                product_pillar="tts",
                model_id=model_label,
                operation="read_document_aloud",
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
        updated = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        serialized = _serialize_document(updated)
        return {
            "document": serialized,
            "audio_url": serialized["audio_url"],
            "cache_hit": True,
            "model_label": model_label,
            "estimated_inr": 0.0,
            "latency_ms": 0,
            "warnings": _fallback_warning_if_needed(speaker, target_lang),
            "disclaimer_text": DISCLAIMER_TEXT,
        }

    provider = get_tts_provider()
    tts_result = provider.synthesize(
        TTSRequest(
            text=explanation_local,
            language_code=target_lang,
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
            UPDATE documents
            SET tts_model = ?, tts_speaker = ?, tts_audio_path = ?,
                tts_audio_mime = ?
            WHERE id = ?
            """,
            (safe_model_label, speaker, str(cache_path), tts_result.content_type, doc_id),
        )
        record_event(
            conn,
            layer=4,
            product_pillar="tts",
            model_id=safe_model_label,
            operation="read_document_aloud",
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

    updated = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
    serialized = _serialize_document(updated)
    return {
        "document": serialized,
        "audio_url": serialized["audio_url"],
        "cache_hit": False,
        "model_label": safe_model_label,
        "estimated_inr": tts_result.estimated_inr,
        "latency_ms": tts_result.latency_ms,
        "warnings": list(tts_result.warnings),
        "disclaimer_text": DISCLAIMER_TEXT,
    }


@router.get("/documents/{doc_id}/audio")
def stream_document_audio(
    doc_id: str,
    conn: sqlite3.Connection = Depends(get_db),
) -> FileResponse:
    """Stream cached document explanation audio."""
    row = conn.execute(
        "SELECT tts_audio_path, tts_audio_mime FROM documents WHERE id = ?",
        (doc_id,),
    ).fetchone()
    if row is None or not row["tts_audio_path"]:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Audio has not been generated for this document yet.",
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
            detail="Cached audio file is missing. Click Read explanation aloud to regenerate.",
        )

    return FileResponse(
        path=resolved,
        media_type=row["tts_audio_mime"] or "audio/mpeg",
        headers={"Cache-Control": "no-store"},
    )


@router.post("/documents/{doc_id}/add-follow-up", status_code=status.HTTP_201_CREATED)
def add_document_follow_up(
    doc_id: str,
    body: AddFollowUpRequest | None = None,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Create a `doc_check` open item linked to a document and chosen family profile."""
    doc = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
    if doc is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Document not found.",
        )

    req = body or AddFollowUpRequest()
    profile = resolve_profile(conn, req.profile_id or doc["profile_id"])
    profile_lang = profile["language_code"] or DEFAULT_LANGUAGE_CODE

    extracted = _safe_json_loads(doc["extracted_fields_json"], {})
    if not isinstance(extracted, dict):
        extracted = {}

    default_title_en = (
        str(extracted.get("summary_title") or "").strip()
        or f"Verify {doc['doc_kind']} document: {doc['original_filename']}"
    )
    if extracted.get("amount_inr") and str(extracted["amount_inr"]) not in default_title_en:
        default_title_en = f"Check {extracted.get('issuer') or doc['doc_kind']} ({extracted['amount_inr']})"

    title_en = (req.title_en or "").strip() or default_title_en
    title_en = title_en[:240]

    raw_local = req.title_local if req.title_local is not None else req.title_te
    title_local = (raw_local or "").strip() or None
    if title_local:
        title_local = title_local[:320]

    due_hint = (req.due_hint or "").strip() or (
        str(extracted.get("due_date") or "").strip() or None
    )
    if due_hint:
        due_hint = due_hint[:120]

    item_id = str(uuid.uuid4())
    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO open_items (
            id, profile_id, title_en, title_te, item_kind, status,
            source_type, source_id, resolved_by_debrief, due_hint,
            created_at, resolved_at
        ) VALUES (?, ?, ?, ?, 'doc_check', 'open', 'document', ?, NULL, ?, ?, NULL)
        """,
        (item_id, profile["id"], title_en, title_local, doc_id, due_hint, now),
    )
    conn.commit()

    item_row = conn.execute(
        "SELECT * FROM open_items WHERE id = ?", (item_id,)
    ).fetchone()
    return {
        "open_item": _serialize_open_item(item_row, language_code=profile_lang),
        "document_id": doc_id,
        "disclaimer_text": DISCLAIMER_TEXT,
    }


@router.delete("/documents/{doc_id}")
def delete_document(
    doc_id: str,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Delete a document record along with its uploaded file and cached read-aloud audio."""
    row = conn.execute(
        "SELECT id, file_path, tts_audio_path FROM documents WHERE id = ?",
        (doc_id,),
    ).fetchone()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Document not found.",
        )

    file_path = row["file_path"]
    tts_audio_path = row["tts_audio_path"]

    conn.execute("DELETE FROM documents WHERE id = ?", (doc_id,))
    conn.commit()
    _clear_poll_state(doc_id)

    uploads_dir = get_uploads_dir()
    audio_dir = get_audio_dir()

    if file_path:
        still_used = conn.execute(
            "SELECT 1 FROM documents WHERE file_path = ? LIMIT 1", (file_path,)
        ).fetchone()
        if still_used is None:
            _safe_unlink_within(file_path, uploads_dir)

    if tts_audio_path:
        still_used_audio = conn.execute(
            "SELECT 1 FROM documents WHERE tts_audio_path = ? LIMIT 1", (tts_audio_path,)
        ).fetchone()
        if still_used_audio is None:
            _safe_unlink_within(tts_audio_path, audio_dir)

    for candidate in audio_dir.glob(f"doc_{doc_id}_*.mp3"):
        _safe_unlink_within(str(candidate), audio_dir)

    return {"deleted": True, "id": doc_id}

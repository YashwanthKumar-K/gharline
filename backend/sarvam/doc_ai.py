"""Document AI adapter using `client.doc_ai` (`sarvam-vision-v1`) on `sarvamai 0.1.52`."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from backend.sarvam.client import get_sarvam_client

DOC_AI_MODEL = "sarvam-vision-v1"
MIN_DOC_AI_POLL_INTERVAL_SEC = 3.0
TERMINAL_JOB_STATUSES: frozenset[str] = frozenset(
    {"completed", "partially_completed", "failed", "rejected"}
)
ALLOWED_CONTENT_TYPES: frozenset[str] = frozenset({"printed", "handwritten", "mixed"})

MIME_BY_EXT: dict[str, str] = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}


@dataclass(frozen=True)
class DocParsePollResult:
    """Normalized single-step status/result poll from `client.doc_ai`."""

    job_status: str
    raw_state: str
    raw_ocr_text: str = ""
    page_count: int | None = None
    blocks_count: int = 0
    model: str = DOC_AI_MODEL
    error_message: str | None = None
    warnings: list[str] = field(default_factory=list)


def content_type_for_doc_kind(doc_kind: str) -> str:
    """Select `mixed` for medical/handwritten-prone docs and `printed` otherwise."""
    normalized = (doc_kind or "").strip().lower()
    if normalized in {"prescription", "hospital"}:
        return "mixed"
    return "printed"


def _mime_for_path(path: Path) -> str:
    return MIME_BY_EXT.get(path.suffix.lower(), "application/octet-stream")


def _safe_error_text(raw: Any, fallback: str = "Document parsing failed.") -> str:
    text = str(raw or "").strip()
    if not text or "sk_" in text or "SARVAM_API_KEY" in text:
        return fallback
    return text[:320]


def _extract_job_failure_message(status_resp: Any) -> str | None:
    err = getattr(status_resp, "error", None)
    if err is None:
        return None
    code = str(getattr(err, "code", "") or "").strip()
    msg = str(getattr(err, "message", "") or "").strip()
    if code and msg:
        return _safe_error_text(f"{code}: {msg}")
    if msg:
        return _safe_error_text(msg)
    if code:
        return _safe_error_text(code)
    return None


def _extract_page_count_from_usage(obj: Any) -> int | None:
    usage = getattr(obj, "usage", None)
    if usage is None:
        return None
    for attr in ("pages_succeeded", "pages_total", "pages_processed"):
        val = getattr(usage, attr, None)
        if val is not None and int(val) > 0:
            return int(val)
    return None


def _extract_ordered_ocr(results_resp: Any) -> tuple[str, int | None, int, list[str]]:
    """Extract ordered OCR text from `documents[].pages[].blocks[]` sorted by `reading_order`.

    Note: Table blocks can contain HTML `<table>` tags; keep raw text verbatim and
    never assume downstream UI renders it as raw HTML.
    """
    documents = getattr(results_resp, "documents", None) or []
    warnings: list[str] = []
    page_sections: list[tuple[int | None, str]] = []
    blocks_count = 0
    doc_page_sum = 0

    for doc in documents:
        doc_pages = getattr(doc, "pages", None) or []
        raw_pc = getattr(doc, "page_count", None)
        if raw_pc is not None and int(raw_pc) > 0:
            doc_page_sum += int(raw_pc)
        elif doc_pages:
            doc_page_sum += len(doc_pages)

        doc_warnings = getattr(doc, "warnings", None) or []
        for w in doc_warnings:
            w_txt = str(w or "").strip()
            if w_txt:
                warnings.append(w_txt[:240])

        indexed_pages = list(enumerate(doc_pages))
        indexed_pages.sort(
            key=lambda pair: (
                getattr(pair[1], "page_num", None) is None,
                int(getattr(pair[1], "page_num", 0) or 0),
                pair[0],
            )
        )

        for p_idx, page in indexed_pages:
            page_num = getattr(page, "page_num", None)
            if page_num is None:
                page_num = p_idx + 1
            blocks = getattr(page, "blocks", None) or []
            indexed_blocks = list(enumerate(blocks))
            indexed_blocks.sort(
                key=lambda pair: (
                    getattr(pair[1], "reading_order", None) is None,
                    int(getattr(pair[1], "reading_order", 0) or 0),
                    pair[0],
                )
            )
            block_texts: list[str] = []
            for _b_idx, block in indexed_blocks:
                text = (getattr(block, "text", None) or "").strip()
                if text:
                    block_texts.append(text)
                    blocks_count += 1
            if block_texts:
                page_sections.append((int(page_num), "\n\n".join(block_texts)))

    usage_pages = _extract_page_count_from_usage(results_resp)
    page_count: int | None
    if doc_page_sum > 0 and usage_pages is not None:
        page_count = max(doc_page_sum, usage_pages)
    elif doc_page_sum > 0:
        page_count = doc_page_sum
    elif usage_pages is not None:
        page_count = usage_pages
    elif page_sections:
        page_count = len(page_sections)
    else:
        page_count = None

    if len(page_sections) > 1:
        raw_ocr_text = "\n\n".join(
            f"--- Page {p_num} ---\n{content}" for p_num, content in page_sections
        )
    elif page_sections:
        raw_ocr_text = page_sections[0][1]
    else:
        raw_ocr_text = ""

    return raw_ocr_text, page_count, blocks_count, warnings


def submit_doc_parse_job(
    file_path: Path | str,
    *,
    language: str = "indic",
    content_type: str = "printed",
    model: str | None = DOC_AI_MODEL,
) -> str:
    """Submit a document parse job via `client.doc_ai.parse` and return `job_id`.

    Strictly uses `output_format="md"` (never `"markdown"`) and `"sarvam-vision-v1"`
    or omitted `model` (never legacy `"sarvam-vision"`).
    """
    path = Path(file_path)
    if not path.is_file():
        raise FileNotFoundError(f"Document file not found: {path.name}")

    ct = (content_type or "printed").strip().lower()
    if ct not in ALLOWED_CONTENT_TYPES:
        raise ValueError(
            f"Unsupported content_type {content_type!r}. Choose printed, handwritten, or mixed."
        )

    if model is not None:
        cleaned_model = model.strip()
        if cleaned_model == "sarvam-vision":
            raise ValueError(
                "Invalid Doc AI model 'sarvam-vision'; use 'sarvam-vision-v1' or omit model."
            )
    else:
        cleaned_model = None

    mime = _mime_for_path(path)
    lang = (language or "indic").strip() or "indic"
    client = get_sarvam_client(timeout=120.0)

    kwargs: dict[str, Any] = {
        "language": lang,
        "content_type": ct,
        "output_format": "md",
        "auto_orient": True,
    }
    if cleaned_model:
        kwargs["model"] = cleaned_model

    with path.open("rb") as fh:
        resp = client.doc_ai.parse(file=[(path.name, fh, mime)], **kwargs)

    job_id = str(getattr(resp, "job_id", "") or "").strip()
    if not job_id:
        raise RuntimeError("Doc AI parse did not return a job_id.")
    return job_id


def poll_and_fetch_doc_parse(job_id: str) -> DocParsePollResult:
    """Check Doc AI job status once and fetch JSON results when terminal and successful."""
    cleaned_job_id = (job_id or "").strip()
    if not cleaned_job_id:
        raise ValueError("job_id must not be empty.")

    client = get_sarvam_client(timeout=60.0)
    status_resp = client.doc_ai.get_status(cleaned_job_id)
    raw_state = str(getattr(status_resp, "status", "") or "").strip()
    state_lower = raw_state.lower()

    if state_lower not in TERMINAL_JOB_STATUSES:
        return DocParsePollResult(
            job_status="processing",
            raw_state=raw_state or "pending",
            page_count=_extract_page_count_from_usage(status_resp),
        )

    if state_lower in {"failed", "rejected"}:
        return DocParsePollResult(
            job_status=state_lower,
            raw_state=raw_state,
            page_count=_extract_page_count_from_usage(status_resp),
            error_message=_extract_job_failure_message(status_resp)
            or f"Document AI job ended with status '{state_lower}'.",
        )

    results_resp = client.doc_ai.get_results(cleaned_job_id)
    raw_ocr_text, page_count, blocks_count, warnings = _extract_ordered_ocr(results_resp)
    if page_count is None:
        page_count = _extract_page_count_from_usage(status_resp)

    error_message = (
        _extract_job_failure_message(status_resp)
        if state_lower == "partially_completed"
        else None
    )
    return DocParsePollResult(
        job_status=state_lower,
        raw_state=raw_state,
        raw_ocr_text=raw_ocr_text,
        page_count=page_count,
        blocks_count=blocks_count,
        model=DOC_AI_MODEL,
        error_message=error_message,
        warnings=warnings,
    )


def get_doc_ai_capabilities() -> dict[str, Any]:
    """Return Doc AI account capabilities and limits as a plain dict."""
    client = get_sarvam_client(timeout=30.0)
    resp = client.doc_ai.get_capabilities()
    if hasattr(resp, "model_dump"):
        return dict(resp.model_dump(exclude_none=True))
    if isinstance(resp, dict):
        return dict(resp)
    return {"raw": str(resp)}

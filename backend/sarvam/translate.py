"""Text translation adapter (`mayura:v1` with >1,000-char chunking or formal fallback)."""

from __future__ import annotations

import time
from dataclasses import dataclass

from backend.languages import validate_language_code
from backend.sarvam.client import get_sarvam_client
from backend.sarvam.tts_provider import split_text_for_tts
from backend.telemetry import estimate_translate_inr

MAYURA_MODEL = "mayura:v1"
SARVAM_TRANSLATE_MODEL = "sarvam-translate:v1"
MAYURA_MAX_CHARS = 1000
SARVAM_TRANSLATE_MAX_CHARS = 2000


@dataclass(frozen=True)
class TranslateResult:
    translated_text: str
    source_language_code: str
    target_language_code: str
    model: str
    mode: str
    char_count: int
    chunk_count: int
    latency_ms: int
    request_ids: list[str]
    estimated_inr: float


def translate_text(
    text: str,
    *,
    source_language_code: str = "en-IN",
    target_language_code: str = "te-IN",
    mode: str = "modern-colloquial",
) -> TranslateResult:
    """Translate text across the 11 verified Sarvam languages using `mayura:v1` (<=1,000 chars/req).

    For texts >1,000 chars:
    - Uses `sarvam-translate:v1` (<=2,000 chars, formal only, explicit source code)
      when `mode == "formal"` and `source_language_code != "auto"`.
    - Otherwise splits on sentence boundaries into <=950-char chunks via `mayura:v1`.
    """
    cleaned = (text or "").strip()
    if not cleaned:
        raise ValueError("Cannot translate empty text.")

    validated_source = validate_language_code(source_language_code, allow_auto=True)
    validated_target = validate_language_code(target_language_code)

    client = get_sarvam_client(timeout=60.0)
    started = time.perf_counter()
    request_ids: list[str] = []

    use_sarvam_translate = (
        len(cleaned) > MAYURA_MAX_CHARS
        and len(cleaned) <= SARVAM_TRANSLATE_MAX_CHARS
        and mode == "formal"
        and validated_source != "auto"
    )

    if use_sarvam_translate:
        resp = client.text.translate(
            input=cleaned,
            source_language_code=validated_source,
            target_language_code=validated_target,
            model=SARVAM_TRANSLATE_MODEL,
            mode="formal",
            numerals_format="international",
        )
        translated = (getattr(resp, "translated_text", None) or "").strip()
        req_id = getattr(resp, "request_id", None)
        if req_id:
            request_ids.append(req_id)
        model_used = SARVAM_TRANSLATE_MODEL
        mode_used = "formal"
        chunk_count = 1
        resolved_source = getattr(resp, "source_language_code", validated_source)
    else:
        chunks = (
            [cleaned]
            if len(cleaned) <= MAYURA_MAX_CHARS
            else split_text_for_tts(cleaned, max_chars=950)
        )
        parts: list[str] = []
        resolved_source = validated_source
        for chunk in chunks:
            resp = client.text.translate(
                input=chunk,
                source_language_code=validated_source,
                target_language_code=validated_target,
                model=MAYURA_MODEL,
                mode=mode,
                numerals_format="international",
            )
            parts.append((getattr(resp, "translated_text", None) or "").strip())
            req_id = getattr(resp, "request_id", None)
            if req_id:
                request_ids.append(req_id)
            resolved_source = getattr(resp, "source_language_code", resolved_source)
        translated = " ".join(p for p in parts if p)
        model_used = MAYURA_MODEL
        mode_used = mode
        chunk_count = len(chunks)

    latency_ms = int(round((time.perf_counter() - started) * 1000))
    char_count = len(cleaned)

    return TranslateResult(
        translated_text=translated,
        source_language_code=resolved_source,
        target_language_code=validated_target,
        model=model_used,
        mode=mode_used,
        char_count=char_count,
        chunk_count=chunk_count,
        latency_ms=latency_ms,
        request_ids=request_ids,
        estimated_inr=estimate_translate_inr(char_count),
    )

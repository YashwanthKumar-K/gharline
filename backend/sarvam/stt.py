"""Layer 1 short-audio REST Speech-to-Text adapter (`saaras:v4`)."""

from __future__ import annotations

import time
from dataclasses import dataclass
from pathlib import Path

from backend.languages import validate_language_code
from backend.media import probe_audio_duration
from backend.sarvam.client import get_sarvam_client
from backend.telemetry import estimate_stt_inr

STT_MODEL_ID = "saaras:v4"


@dataclass(frozen=True)
class STTResult:
    transcript: str
    language_detected: str | None
    duration_sec: float | None
    latency_ms: int
    request_id: str | None
    estimated_inr: float
    model: str = STT_MODEL_ID
    mode: str = "codemix"


def transcribe_short_audio(
    file_path: str | Path,
    *,
    language_code: str = "te-IN",
    mode: str = "codemix",
    duration_sec: float | None = None,
) -> STTResult:
    """Transcribe <=30s audio via `saaras:v4`, omitting `keyterms` cleanly."""
    validated_lang = validate_language_code(language_code, allow_unknown=True)
    path = Path(file_path)
    measured_duration = (
        duration_sec if duration_sec is not None else probe_audio_duration(path)
    )

    client = get_sarvam_client(timeout=60.0)
    started = time.perf_counter()
    with path.open("rb") as audio_fh:
        response = client.speech_to_text.transcribe(
            file=(path.name, audio_fh),
            model=STT_MODEL_ID,
            mode=mode,
            language_code=validated_lang,
        )
    latency_ms = int(round((time.perf_counter() - started) * 1000))

    transcript = (getattr(response, "transcript", None) or "").strip()
    detected = getattr(response, "language_code", None) or validated_lang
    request_id = getattr(response, "request_id", None)

    return STTResult(
        transcript=transcript,
        language_detected=detected,
        duration_sec=measured_duration,
        latency_ms=latency_ms,
        request_id=request_id,
        estimated_inr=estimate_stt_inr(measured_duration),
        model=STT_MODEL_ID,
        mode=mode,
    )

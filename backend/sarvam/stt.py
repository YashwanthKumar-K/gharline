"""Layer 1 short-audio REST STT and Layer 3 Batch STT diarization adapters (`saaras:v4`)."""

from __future__ import annotations

import json
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from backend.languages import validate_language_code
from backend.media import probe_audio_duration
from backend.sarvam.client import get_sarvam_client
from backend.telemetry import estimate_stt_inr

STT_MODEL_ID = "saaras:v4"
MIN_BATCH_POLL_INTERVAL_SEC = 3.0
ALLOWED_STT_MODES: frozenset[str] = frozenset(
    {"codemix", "transcribe", "translate", "verbatim", "translit"}
)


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


@dataclass(frozen=True)
class DiarizedSegment:
    segment_index: int
    speaker_raw_id: str
    start_sec: float | None
    end_sec: float | None
    text: str
    language_code: str | None


@dataclass(frozen=True)
class DiarizationPollResult:
    job_id: str
    job_status: str
    raw_state: str
    segments: list[DiarizedSegment] = field(default_factory=list)
    transcript: str = ""
    language_code: str | None = None
    error_message: str | None = None
    model: str = STT_MODEL_ID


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


def _normalize_batch_job_state(raw_state: str | None) -> str:
    """Normalize Sarvam Batch STT job_state, handling `PartiallyCompleted` explicitly."""
    cleaned = (raw_state or "").strip().lower().replace("-", "_").replace(" ", "_")
    if cleaned == "completed":
        return "completed"
    if cleaned in {"partiallycompleted", "partially_completed"}:
        return "partially_completed"
    if cleaned == "failed":
        return "failed"
    return "processing"


def _is_timestamp_granularity_rejection(exc: Exception) -> bool:
    if isinstance(exc, TypeError) and "timestamp_granularity" in str(exc):
        return True
    status_code = getattr(exc, "status_code", None)
    msg = str(exc).lower()
    if status_code in {400, 422} and ("timestamp" in msg or "diarization" in msg):
        return True
    return "timestamp_granularity" in msg


def _clean_keyterms(keyterms: list[str] | None) -> list[str]:
    if not keyterms:
        return []
    cleaned: list[str] = []
    for raw in keyterms:
        term = str(raw or "").strip()
        if not term:
            continue
        if len(term) > 64:
            term = term[:64].strip()
        if term and term not in cleaned:
            cleaned.append(term)
        if len(cleaned) >= 50:
            break
    return cleaned


def _coerce_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return round(parsed, 3) if parsed >= 0 else None


def _parse_diarized_output_payload(
    payload: dict[str, Any],
    *,
    default_lang: str | None = None,
    start_index: int = 0,
) -> tuple[list[DiarizedSegment], str, str | None]:
    """Parse `<input>.json` from Batch STT into ordered `DiarizedSegment` objects."""
    full_transcript = str(payload.get("transcript") or "").strip()
    lang_code = payload.get("language_code") or default_lang
    diarized_obj = payload.get("diarized_transcript")
    entries = diarized_obj.get("entries") if isinstance(diarized_obj, dict) else None

    segments: list[DiarizedSegment] = []
    idx = start_index

    if isinstance(entries, list):
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            text = str(entry.get("transcript") or entry.get("text") or "").strip()
            if not text:
                continue
            raw_speaker = entry.get("speaker_id")
            speaker_id = (
                str(raw_speaker).strip() if raw_speaker is not None else "0"
            ) or "0"
            start_sec = _coerce_float(
                entry.get("start_time_seconds")
                if "start_time_seconds" in entry
                else entry.get("start_sec")
            )
            end_sec = _coerce_float(
                entry.get("end_time_seconds")
                if "end_time_seconds" in entry
                else entry.get("end_sec")
            )
            segments.append(
                DiarizedSegment(
                    segment_index=idx,
                    speaker_raw_id=speaker_id,
                    start_sec=start_sec,
                    end_sec=end_sec,
                    text=text,
                    language_code=str(lang_code) if lang_code else None,
                )
            )
            idx += 1

    if not segments and full_transcript:
        segments.append(
            DiarizedSegment(
                segment_index=idx,
                speaker_raw_id="0",
                start_sec=None,
                end_sec=None,
                text=full_transcript,
                language_code=str(lang_code) if lang_code else None,
            )
        )

    if not full_transcript and segments:
        full_transcript = " ".join(seg.text for seg in segments)

    return segments, full_transcript, (str(lang_code) if lang_code else None)


def submit_diarization_job(
    wav_path: str | Path,
    *,
    language_code: str = "te-IN",
    mode: str = "codemix",
    num_speakers: int | None = 2,
    keyterms: list[str] | None = None,
) -> str:
    """Create, upload a 16 kHz mono WAV, and start a `saaras:v4` Batch STT diarization job."""
    validated_lang = validate_language_code(language_code, allow_unknown=True)
    normalized_mode = (mode or "codemix").strip().lower()
    if normalized_mode not in ALLOWED_STT_MODES:
        raise ValueError(f"Unsupported STT mode {mode!r}.")
    if num_speakers is not None and not (1 <= int(num_speakers) <= 20):
        raise ValueError("num_speakers must be between 1 and 20.")

    path = Path(wav_path)
    if not path.is_file() or path.stat().st_size == 0:
        raise ValueError("Call audio WAV file is missing or empty.")

    client = get_sarvam_client(timeout=60.0)
    kwargs: dict[str, Any] = {
        "model": STT_MODEL_ID,
        "mode": normalized_mode,
        "with_diarization": True,
        "timestamp_granularity": "segment",
        "language_code": validated_lang,
    }
    if num_speakers is not None:
        kwargs["num_speakers"] = int(num_speakers)
    cleaned_terms = _clean_keyterms(keyterms)
    if cleaned_terms:
        kwargs["keyterms"] = cleaned_terms

    # Verified live on 2026-12-27: saaras:v4 accepts with_diarization=True + timestamp_granularity="segment".
    try:
        job = client.speech_to_text_job.create_job(**kwargs)
    except Exception as exc:
        if not _is_timestamp_granularity_rejection(exc):
            raise
        # Fallback when SDK/server rejects `timestamp_granularity` alongside `with_diarization=True`.
        kwargs.pop("timestamp_granularity", None)
        job = client.speech_to_text_job.create_job(**kwargs)

    job.upload_files([str(path)], timeout=180.0)
    job.start()
    return str(job.job_id)


def poll_and_fetch_diarization(job_id: str) -> DiarizationPollResult:
    """Perform a single non-blocking status check and download outputs on terminal success.

    Avoids SDK `wait_until_complete()`, which misses `PartiallyCompleted` terminal state.
    """
    client = get_sarvam_client(timeout=60.0)
    job = client.speech_to_text_job.get_job(job_id)
    status_resp = job.get_status()
    raw_state = str(getattr(status_resp, "job_state", "") or "")
    normalized_state = _normalize_batch_job_state(raw_state)

    if normalized_state == "processing":
        return DiarizationPollResult(
            job_id=job_id,
            job_status="processing",
            raw_state=raw_state,
        )

    if normalized_state == "failed":
        err = getattr(status_resp, "error_message", None)
        return DiarizationPollResult(
            job_id=job_id,
            job_status="failed",
            raw_state=raw_state,
            error_message=str(err).strip() if err else "Batch diarization job failed.",
        )

    all_segments: list[DiarizedSegment] = []
    transcript_parts: list[str] = []
    detected_lang: str | None = None

    with tempfile.TemporaryDirectory(prefix="gharline_stt_job_") as tmp_dir:
        mappings = job.get_output_mappings()
        if mappings:
            job.download_outputs(tmp_dir)
            json_files = sorted(Path(tmp_dir).glob("*.json"))
            for json_file in json_files:
                payload = json.loads(json_file.read_text(encoding="utf-8"))
                if not isinstance(payload, dict):
                    continue
                segs, txt, lang = _parse_diarized_output_payload(
                    payload,
                    default_lang=detected_lang,
                    start_index=len(all_segments),
                )
                all_segments.extend(segs)
                if txt:
                    transcript_parts.append(txt)
                if lang and not detected_lang:
                    detected_lang = lang

    partial_error = None
    if normalized_state == "partially_completed":
        raw_err = getattr(status_resp, "error_message", None)
        partial_error = (
            str(raw_err).strip()
            if raw_err
            else "Batch diarization completed partially; please review transcript carefully."
        )

    return DiarizationPollResult(
        job_id=job_id,
        job_status=normalized_state,
        raw_state=raw_state,
        segments=all_segments,
        transcript="\n".join(transcript_parts).strip(),
        language_code=detected_lang,
        error_message=partial_error,
    )


def wait_for_diarization(
    job_id: str,
    *,
    poll_interval: float = 3.5,
    timeout: float = 300.0,
) -> DiarizationPollResult:
    """Poll a Batch STT diarization job until terminal state, respecting >=3s PAYG cadence."""
    if poll_interval < MIN_BATCH_POLL_INTERVAL_SEC:
        raise ValueError(
            f"poll_interval must be >= {MIN_BATCH_POLL_INTERVAL_SEC} seconds "
            "to respect Batch STT PAYG rate limits (20 req/min)."
        )
    deadline = time.monotonic() + float(timeout)
    while True:
        result = poll_and_fetch_diarization(job_id)
        if result.job_status in {"completed", "partially_completed", "failed"}:
            return result
        if time.monotonic() >= deadline:
            raise TimeoutError(
                f"Batch STT job {job_id} did not finish within {timeout:.0f}s "
                f"(last state: {result.raw_state or result.job_status})."
            )
        remaining = deadline - time.monotonic()
        time.sleep(min(float(poll_interval), max(0.0, remaining)))

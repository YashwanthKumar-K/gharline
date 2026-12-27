"""Safe ffmpeg/ffprobe media inspection and normalization helpers."""

from __future__ import annotations

import re
import shutil
import subprocess
import wave
from pathlib import Path

MAX_REST_STT_SECONDS = 30.0
MAX_REST_STT_BYTES = 10_000_000
MAX_CALL_AUDIO_SECONDS = 7200.0
MAX_CALL_AUDIO_BYTES = 250_000_000

SUPPORTED_AUDIO_EXTENSIONS: frozenset[str] = frozenset(
    {".wav", ".mp3", ".aac", ".ogg", ".opus", ".flac", ".mp4", ".m4a", ".webm"}
)
NORMALIZE_EXTENSIONS: frozenset[str] = frozenset(
    {".webm", ".mp4", ".m4a", ".ogg", ".opus", ".aac", ".flac"}
)

_DURATION_RE = re.compile(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)")
_TIME_RE = re.compile(r"time=(\d+):(\d+):(\d+(?:\.\d+)?)")


class MediaValidationError(ValueError):
    """Raised when uploaded audio violates Layer 1 format, size, or duration limits."""


def ffmpeg_available() -> bool:
    return shutil.which("ffmpeg") is not None


def ffprobe_available() -> bool:
    return shutil.which("ffprobe") is not None


def _hms_to_seconds(hours: str, minutes: str, seconds: str) -> float:
    return int(hours) * 3600.0 + int(minutes) * 60.0 + float(seconds)


def _wav_duration_fallback(path: Path) -> float | None:
    if path.suffix.lower() != ".wav":
        return None
    try:
        with wave.open(str(path), "rb") as wav_file:
            rate = wav_file.getframerate()
            frames = wav_file.getnframes()
            if rate <= 0:
                return None
            return round(frames / float(rate), 3)
    except (wave.Error, OSError):
        return None


def probe_audio_duration(path: Path) -> float | None:
    """Return audio duration in seconds using ffprobe, ffmpeg fallback, or stdlib wave."""
    ffprobe_bin = shutil.which("ffprobe")
    if ffprobe_bin:
        try:
            proc = subprocess.run(
                [
                    ffprobe_bin,
                    "-v",
                    "error",
                    "-show_entries",
                    "format=duration",
                    "-of",
                    "default=noprint_wrappers=1:nokey=1",
                    str(path),
                ],
                capture_output=True,
                text=True,
                timeout=30,
                check=False,
            )
            raw = proc.stdout.strip()
            if proc.returncode == 0 and raw and raw.upper() != "N/A":
                value = float(raw)
                if value >= 0:
                    return round(value, 3)
        except (subprocess.SubprocessError, OSError, ValueError):
            pass

    ffmpeg_bin = shutil.which("ffmpeg")
    if ffmpeg_bin:
        try:
            proc = subprocess.run(
                [ffmpeg_bin, "-hide_banner", "-i", str(path), "-f", "null", "-"],
                capture_output=True,
                text=True,
                timeout=30,
                check=False,
            )
            matches = _TIME_RE.findall(proc.stderr)
            if matches:
                return round(_hms_to_seconds(*matches[-1]), 3)
            dur_match = _DURATION_RE.search(proc.stderr)
            if dur_match:
                return round(_hms_to_seconds(*dur_match.groups()), 3)
        except (subprocess.SubprocessError, OSError, ValueError):
            pass

    return _wav_duration_fallback(path)


def validate_rest_audio(path: Path, *, max_seconds: float = MAX_REST_STT_SECONDS) -> float | None:
    """Validate audio extension, byte limit, and <=30s REST STT duration limit."""
    ext = path.suffix.lower()
    if ext not in SUPPORTED_AUDIO_EXTENSIONS:
        allowed = ", ".join(sorted(SUPPORTED_AUDIO_EXTENSIONS))
        raise MediaValidationError(
            f"Unsupported audio format '{ext or 'unknown'}'. Allowed formats: {allowed}."
        )

    size_bytes = path.stat().st_size
    if size_bytes == 0:
        raise MediaValidationError("Uploaded audio file is empty.")
    if size_bytes > MAX_REST_STT_BYTES:
        raise MediaValidationError(
            "Audio file exceeds the 10 MB REST limit. Trim it to 30 seconds or less."
        )

    duration = probe_audio_duration(path)
    if duration is not None and duration > max_seconds:
        raise MediaValidationError(
            f"Audio is {duration:.1f}s long, which exceeds the {int(max_seconds)}s limit "
            "for Layer 1 voice notes. Please trim to 30 seconds or less."
        )
    return duration


def normalize_to_wav_16k(src_path: Path, dst_path: Path | None = None) -> Path:
    """Normalize browser/container audio to 16 kHz mono PCM WAV when needed and possible."""
    ext = src_path.suffix.lower()
    if ext not in NORMALIZE_EXTENSIONS:
        return src_path

    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        return src_path

    target = dst_path if dst_path is not None else src_path.with_suffix(".norm16k.wav")
    target.parent.mkdir(parents=True, exist_ok=True)
    proc = subprocess.run(
        [
            ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(src_path),
            "-ac",
            "1",
            "-ar",
            "16000",
            "-sample_fmt",
            "s16",
            str(target),
        ],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    if proc.returncode != 0 or not target.is_file() or target.stat().st_size == 0:
        raise MediaValidationError(
            "Could not decode the uploaded audio file. Try recording again or uploading a WAV/MP3 clip."
        )
    return target


def prepare_call_audio_wav(
    input_path: Path,
    output_path: Path | None = None,
    *,
    max_seconds: float = MAX_CALL_AUDIO_SECONDS,
) -> tuple[Path, float | None]:
    """Transcode a consented call recording (up to 2 hours) to 16 kHz mono PCM WAV.

    Always produces a true WAV file to work around the `sarvamai 0.1.52` sync
    `SpeechToTextJob.upload_files` bug that hardcodes `Content-Type: audio/wav`.
    """
    ext = input_path.suffix.lower()
    if ext not in SUPPORTED_AUDIO_EXTENSIONS:
        allowed = ", ".join(sorted(SUPPORTED_AUDIO_EXTENSIONS))
        raise MediaValidationError(
            f"Unsupported audio format '{ext or 'unknown'}'. Allowed formats: {allowed}."
        )
    if not input_path.is_file():
        raise MediaValidationError("Uploaded audio file is missing.")

    size_bytes = input_path.stat().st_size
    if size_bytes == 0:
        raise MediaValidationError("Uploaded audio file is empty.")
    if size_bytes > MAX_CALL_AUDIO_BYTES:
        raise MediaValidationError(
            "Call recording exceeds the 250 MB upload limit. Please compress or split it."
        )

    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise MediaValidationError(
            "ffmpeg is required on the server to convert call audio into 16 kHz mono WAV."
        )

    target = output_path if output_path is not None else input_path.with_suffix(".call16k.wav")
    target.parent.mkdir(parents=True, exist_ok=True)
    proc = subprocess.run(
        [
            ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(input_path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-sample_fmt",
            "s16",
            "-f",
            "wav",
            str(target),
        ],
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )
    if proc.returncode != 0 or not target.is_file() or target.stat().st_size == 0:
        try:
            if target.is_file():
                target.unlink()
        except OSError:
            pass
        raise MediaValidationError(
            "Could not decode the uploaded call audio. Please upload a valid WAV, MP3, M4A, MP4, OGG, Opus, FLAC, AAC, or WebM recording."
        )

    duration = probe_audio_duration(target)
    if duration is not None and duration <= 0:
        try:
            target.unlink()
        except OSError:
            pass
        raise MediaValidationError("Uploaded audio file contains no playable duration.")
    if duration is not None and duration > max_seconds:
        try:
            target.unlink()
        except OSError:
            pass
        raise MediaValidationError(
            f"Call audio is {duration / 60.0:.1f} minutes long, exceeding the "
            f"{int(max_seconds // 60)}-minute Batch STT limit."
        )
    return target, duration

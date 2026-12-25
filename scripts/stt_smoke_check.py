"""Minimal Day 1 smoke check for Sarvam `saaras:v4` Speech-to-Text."""

from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
import time
import wave
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from backend.sarvam.client import get_sarvam_client

STT_MODEL = "saaras:v4"
STT_INR_PER_MIN = 0.49


def _configure_utf8_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")


def _probe_duration_seconds(audio_path: Path) -> float | None:
    if audio_path.suffix.lower() == ".wav":
        try:
            with wave.open(str(audio_path), "rb") as wav_file:
                frames = wav_file.getnframes()
                rate = wav_file.getframerate()
                return (frames / rate) if rate > 0 else None
        except (wave.Error, OSError):
            return None

    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return None

    try:
        result = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(audio_path),
            ],
            capture_output=True,
            text=True,
            check=True,
            timeout=10,
        )
        duration = float(result.stdout.strip())
        return duration if duration >= 0 else None
    except (subprocess.SubprocessError, ValueError, OSError):
        return None


def main() -> int:
    _configure_utf8_stdio()

    parser = argparse.ArgumentParser(
        description="Run a minimal saaras:v4 STT smoke check on a local audio file."
    )
    parser.add_argument("--file", required=True, help="Path to local audio file.")
    parser.add_argument(
        "--mode",
        default="codemix",
        choices=("transcribe", "translate", "verbatim", "translit", "codemix"),
        help="saaras:v4 transcription mode (default: codemix).",
    )
    parser.add_argument(
        "--language-code",
        default="unknown",
        help="BCP-47 language code or 'unknown' for auto-detect (default: unknown).",
    )
    args = parser.parse_args()

    audio_path = Path(args.file)
    if not audio_path.is_file():
        print(f"error: audio file not found: {audio_path}", file=sys.stderr)
        return 1

    client = get_sarvam_client()
    started = time.perf_counter()
    with audio_path.open("rb") as audio_file:
        # Intentionally omit `keyterms` to confirm SDK omission avoids keyterms="null".
        response = client.speech_to_text.transcribe(
            file=audio_file,
            model=STT_MODEL,
            mode=args.mode,
            language_code=args.language_code,
        )
    elapsed_ms = int((time.perf_counter() - started) * 1000)

    duration_s = _probe_duration_seconds(audio_path)
    if duration_s is not None:
        estimated_inr = (duration_s / 60.0) * STT_INR_PER_MIN
        duration_display = f"{duration_s:.2f}"
        cost_display = f"₹{estimated_inr:.4f}"
    else:
        duration_display = "unknown"
        cost_display = "unknown"

    print(f"model: {STT_MODEL}")
    print(f"mode: {args.mode}")
    print(f"language_code: {response.language_code or 'unknown'}")
    print(f"request_id: {response.request_id or 'none'}")
    print(f"elapsed_ms: {elapsed_ms}")
    print(f"audio_seconds: {duration_display}")
    print(f"estimated_inr: {cost_display}")
    print(f"transcript: {response.transcript}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

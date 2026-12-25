"""Minimal TTS smoke check using the configured TTSProvider adapter."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from backend.sarvam.tts_provider import TTSRequest, get_tts_provider

DEFAULT_TEXT = (
    "అమ్మా, ఈ ఆదివారం సాయంత్రం ఏడున్నరకు కాల్ చేస్తాను. "
    "బీపీ మందులు సమయానికి వేసుకుంటున్నారా?"
)


def _configure_utf8_console() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Run a short Telugu TTS smoke check via TTSProvider."
    )
    parser.add_argument(
        "--provider",
        choices=("public", "beta"),
        default=None,
        help="Override TTS_PROVIDER from .env (default: env value or 'public').",
    )
    parser.add_argument(
        "--text",
        default=DEFAULT_TEXT,
        help="Short text to synthesize.",
    )
    parser.add_argument(
        "--language-code",
        default="te-IN",
        help="BCP-47 language code (default: te-IN).",
    )
    parser.add_argument(
        "--speaker",
        default=None,
        help="Speaker ID (default: provider-appropriate Telugu voice).",
    )
    parser.add_argument(
        "--out",
        default="data/smoke_tts.mp3",
        help="Output audio file path (default: data/smoke_tts.mp3).",
    )
    parser.add_argument(
        "--codec",
        default="mp3",
        help="Output audio codec (default: mp3).",
    )
    parser.add_argument(
        "--sample-rate",
        type=int,
        default=22050,
        help="Speech sample rate in Hz (default: 22050).",
    )
    parser.add_argument(
        "--emotion-tag",
        default=None,
        help="Optional emotion tag name (used only by adapters that support it).",
    )
    parser.add_argument(
        "--pace",
        type=float,
        default=1.0,
        help="Speech pace between 0.5 and 2.0 (default: 1.0).",
    )
    parser.add_argument(
        "--pitch",
        type=float,
        default=0.0,
        help="Speech pitch between -0.5 and 0.5 (default: 0.0).",
    )
    parser.add_argument(
        "--loudness",
        type=float,
        default=1.0,
        help="Speech loudness between 0.1 and 2.5 (default: 1.0).",
    )
    return parser.parse_args()


def main() -> int:
    _configure_utf8_console()
    args = parse_args()

    provider = get_tts_provider(args.provider)
    speaker = args.speaker
    if not speaker:
        speaker = (
            "kavitha_te_narration"
            if args.provider == "beta"
            else "kavitha_te_conversation"
        )

    request = TTSRequest(
        text=args.text,
        language_code=args.language_code,
        speaker=speaker,
        output_audio_codec=args.codec,
        speech_sample_rate=args.sample_rate,
        pace=args.pace,
        pitch=args.pitch,
        loudness=args.loudness,
        emotion_tag=args.emotion_tag,
    )

    result = provider.synthesize(request)
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(result.audio_bytes)

    summary = {
        "provider_label": result.provider_label,
        "model_label": result.model_label,
        "latency_ms": result.latency_ms,
        "bytes": len(result.audio_bytes),
        "chunk_count": result.chunk_count,
        "warnings_count": len(result.warnings),
        "estimated_inr": result.estimated_inr,
        "out": str(out_path),
    }
    print(json.dumps(summary, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        _configure_utf8_console()
        print(f"TTS smoke check failed: {exc}", file=sys.stderr)
        raise SystemExit(1)

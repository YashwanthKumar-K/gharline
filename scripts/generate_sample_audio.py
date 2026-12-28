"""Generate synthetic sample voice notes and a 2-speaker call clip via `bulbul:v4-flash`.

All scripts are 100% fabricated placeholder scenarios containing zero real PII.
Requires `SARVAM_API_KEY` in `.env` (or environment) and `ffmpeg` on PATH.
"""

from __future__ import annotations

import argparse
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from backend.sarvam.tts_provider import TTSRequest  # noqa: E402
from backend.sarvam.tts_public import PublicTTSProvider  # noqa: E402

OUT_DIR = REPO_ROOT / "sample_data" / "audio"

SINGLE_NOTE_SPECS: list[dict[str, str]] = [
    {
        "filename": "sample_voice_note_tenglish.mp3",
        "language_code": "te-IN",
        "speaker": "kavitha_te_conversation",
        "text": (
            "అమ్మా, ఆదివారం సాయంత్రం నాలుగు గంటలకు కరెంట్ బిల్లు కట్టాలి. "
            "మీ బీపీ టాబ్లెట్స్ ఇంకా ఉన్నాయా? నాన్న కళ్లద్దాల రిపేర్ అయిందా అని కూడా అడగాలి."
        ),
    },
    {
        "filename": "sample_voice_note_hinglish.mp3",
        "language_code": "hi-IN",
        "speaker": "roopa_hi_conversational",
        "text": (
            "मम्मी, रविवार शाम चार बजे बिजली का बिल भरना है। "
            "आपकी शुगर की दवाई खत्म तो नहीं हुई? और डॉक्टर का अगला अपॉइंटमेंट भी पूछना है।"
        ),
    },
]

TWO_SPEAKER_TURNS: list[dict[str, str]] = [
    {
        "speaker": "aparna_en_companion",
        "text": (
            "Hi, just checking in on Sunday evening. "
            "Did the sample electricity bill arrive this week?"
        ),
    },
    {
        "speaker": "dev_en_conversational",
        "text": (
            "Yes, it is one thousand four hundred twenty eight rupees, due on fifth January. "
            "Also please remind me to refill the morning blood pressure tablets."
        ),
    },
    {
        "speaker": "aparna_en_companion",
        "text": (
            "Got it, I will pay the bill tomorrow morning and call the pharmacy before Tuesday."
        ),
    },
    {
        "speaker": "dev_en_conversational",
        "text": (
            "Thanks. Oh, and cousin Ravi is visiting next Friday evening for dinner."
        ),
    },
]


def _normalize_mp3(src: Path, dst: Path) -> None:
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(src),
            "-ac",
            "1",
            "-ar",
            "16000",
            "-b:a",
            "48k",
            str(dst),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def _generate_single_note(
    provider: PublicTTSProvider, spec: dict[str, str], *, force: bool
) -> float:
    out_path = OUT_DIR / spec["filename"]
    if out_path.is_file() and not force:
        print(f"skip (exists): {out_path.name}")
        return 0.0

    result = provider.synthesize(
        TTSRequest(
            text=spec["text"],
            language_code=spec["language_code"],
            speaker=spec["speaker"],
            output_audio_codec="mp3",
            speech_sample_rate=22050,
            pace=1.0,
        )
    )
    with tempfile.TemporaryDirectory() as tmp:
        raw_path = Path(tmp) / "raw.mp3"
        raw_path.write_bytes(result.audio_bytes)
        _normalize_mp3(raw_path, out_path)
    print(
        f"created: {out_path.name} ({out_path.stat().st_size} bytes, "
        f"est INR {result.estimated_inr:.4f})"
    )
    return float(result.estimated_inr or 0.0)


def _generate_two_speaker_call(provider: PublicTTSProvider, *, force: bool) -> float:
    out_path = OUT_DIR / "sample_call_2speaker_en.mp3"
    if out_path.is_file() and not force:
        print(f"skip (exists): {out_path.name}")
        return 0.0

    total_inr = 0.0
    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        silence_wav = tmp_dir / "silence.wav"
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "anullsrc=r=16000:cl=mono",
                "-t",
                "0.55",
                str(silence_wav),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        concat_parts: list[Path] = []
        for idx, turn in enumerate(TWO_SPEAKER_TURNS):
            result = provider.synthesize(
                TTSRequest(
                    text=turn["text"],
                    language_code="en-IN",
                    speaker=turn["speaker"],
                    output_audio_codec="mp3",
                    speech_sample_rate=22050,
                    pace=1.0,
                )
            )
            total_inr += float(result.estimated_inr or 0.0)
            raw_mp3 = tmp_dir / f"turn_{idx}.mp3"
            turn_wav = tmp_dir / f"turn_{idx}.wav"
            raw_mp3.write_bytes(result.audio_bytes)
            subprocess.run(
                [
                    "ffmpeg",
                    "-y",
                    "-i",
                    str(raw_mp3),
                    "-ac",
                    "1",
                    "-ar",
                    "16000",
                    "-c:a",
                    "pcm_s16le",
                    str(turn_wav),
                ],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            concat_parts.append(turn_wav)
            if idx < len(TWO_SPEAKER_TURNS) - 1:
                concat_parts.append(silence_wav)

        list_file = tmp_dir / "concat.txt"
        list_file.write_text(
            "\n".join(f"file '{p.as_posix()}'" for p in concat_parts),
            encoding="utf-8",
        )
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(list_file),
                "-ac",
                "1",
                "-ar",
                "16000",
                "-b:a",
                "48k",
                str(out_path),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

    print(
        f"created: {out_path.name} ({out_path.stat().st_size} bytes, "
        f"est INR {total_inr:.4f})"
    )
    return total_inr


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate synthetic sample audio clips.")
    parser.add_argument(
        "--force", action="store_true", help="Regenerate files even if they exist."
    )
    args = parser.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    provider = PublicTTSProvider()

    spent = 0.0
    for spec in SINGLE_NOTE_SPECS:
        spent += _generate_single_note(provider, spec, force=args.force)
    spent += _generate_two_speaker_call(provider, force=args.force)

    print(f"done: total estimated spend INR {spent:.4f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

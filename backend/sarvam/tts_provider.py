"""Shared Text-to-Speech provider interface and helpers for GharLine.

Supports the default public model (`bulbul:v4-flash`) and an optional local,
gitignored adapter for Sarvam's latest TTS model.
"""

from __future__ import annotations

import importlib
import io
import re
import wave
from dataclasses import dataclass
from typing import Protocol, runtime_checkable

from backend.config import get_settings

VERIFIED_PUBLIC_TE_SPEAKERS: tuple[str, ...] = (
    "kavitha_te_conversation",
    "kavitha_te_narration",
    "pooja_te_conversation",
    "tarun_te_narration",
)

SUPPORTED_CODECS: dict[str, str] = {
    "mp3": "audio/mpeg",
    "wav": "audio/wav",
    "aac": "audio/aac",
    "flac": "audio/flac",
    "opus": "audio/opus",
    "linear16": "audio/L16",
    "mulaw": "audio/basic",
    "alaw": "audio/basic",
}

OPUS_ALLOWED_SAMPLE_RATES: tuple[int, ...] = (8000, 16000, 24000, 48000)

_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.?!।\u0965])\s+")
_CLAUSE_SPLIT_RE = re.compile(r"(?<=[,;:])\s+")


@dataclass(frozen=True)
class TTSRequest:
    """Normalized synthesis request accepted by every TTSProvider."""

    text: str
    language_code: str = "te-IN"
    speaker: str = "kavitha_te_conversation"
    output_audio_codec: str = "mp3"
    speech_sample_rate: int = 22050
    pace: float = 1.0
    pitch: float = 0.0
    loudness: float = 1.0
    emotion_tag: str | None = None
    dict_id: str | None = None


@dataclass(frozen=True)
class TTSResult:
    """Normalized synthesis result returned by every TTSProvider."""

    audio_bytes: bytes
    content_type: str
    codec: str
    sample_rate: int
    provider_label: str
    model_label: str
    latency_ms: int
    char_count: int
    chunk_count: int
    estimated_inr: float | None
    request_ids: list[str]
    warnings: list[str]


@runtime_checkable
class TTSProvider(Protocol):
    """Protocol implemented by public and local TTS adapters."""

    def synthesize(self, request: TTSRequest) -> TTSResult:
        """Synthesize `request` and return audio bytes plus safe metadata."""
        ...


def validate_codec_and_sample_rate(codec: str, sample_rate: int) -> str:
    """Validate audio codec and guard the `opus` + `22050` Hz rejection."""
    normalized = (codec or "").strip().lower()
    if normalized not in SUPPORTED_CODECS:
        allowed = ", ".join(sorted(SUPPORTED_CODECS))
        raise ValueError(
            f"Unsupported output_audio_codec {codec!r}. Choose one of: {allowed}."
        )
    if normalized == "opus" and sample_rate == 22050:
        raise ValueError(
            "Codec 'opus' fails at speech_sample_rate=22050 Hz. "
            "Use 8000, 16000, or 24000 Hz (48000 Hz is REST-only)."
        )
    return normalized


def _pack_units(units: list[str], max_chars: int) -> list[str]:
    chunks: list[str] = []
    current = ""
    for raw in units:
        unit = raw.strip()
        if not unit:
            continue
        if len(unit) > max_chars:
            if current:
                chunks.append(current)
                current = ""
            chunks.extend(_split_oversized_unit(unit, max_chars))
            continue
        candidate = f"{current} {unit}" if current else unit
        if len(candidate) <= max_chars:
            current = candidate
        else:
            chunks.append(current)
            current = unit
    if current:
        chunks.append(current)
    return chunks


def _split_oversized_unit(unit: str, max_chars: int) -> list[str]:
    clauses = [c.strip() for c in _CLAUSE_SPLIT_RE.split(unit) if c.strip()]
    if len(clauses) > 1:
        packed: list[str] = []
        current = ""
        for clause in clauses:
            if len(clause) > max_chars:
                if current:
                    packed.append(current)
                    current = ""
                packed.extend(_split_by_words(clause, max_chars))
                continue
            candidate = f"{current} {clause}" if current else clause
            if len(candidate) <= max_chars:
                current = candidate
            else:
                packed.append(current)
                current = clause
        if current:
            packed.append(current)
        return packed
    return _split_by_words(unit, max_chars)


def _split_by_words(text: str, max_chars: int) -> list[str]:
    words = text.split()
    chunks: list[str] = []
    current = ""
    for word in words:
        if len(word) > max_chars:
            if current:
                chunks.append(current)
                current = ""
            for i in range(0, len(word), max_chars):
                chunks.append(word[i : i + max_chars])
            continue
        candidate = f"{current} {word}" if current else word
        if len(candidate) <= max_chars:
            current = candidate
        else:
            chunks.append(current)
            current = word
    if current:
        chunks.append(current)
    return chunks


def split_text_for_tts(text: str, max_chars: int = 500) -> list[str]:
    """Split text on sentence boundaries into chunks of at most `max_chars`.

    Respects newlines, `.`, `?`, `!`, and Telugu/Indic danda `।`, falling back
    to commas/semicolons/colons and then whitespace when a single clause exceeds
    `max_chars`.
    """
    if max_chars < 1:
        raise ValueError("max_chars must be >= 1.")
    cleaned = (text or "").strip()
    if not cleaned:
        return []

    units: list[str] = []
    for paragraph in cleaned.splitlines():
        line = paragraph.strip()
        if not line:
            continue
        parts = [p.strip() for p in _SENTENCE_SPLIT_RE.split(line) if p.strip()]
        units.extend(parts)

    return _pack_units(units, max_chars)


def _strip_id3v2_header(data: bytes) -> bytes:
    """Strip a leading ID3v2 tag before concatenating secondary MP3 chunks."""
    if len(data) < 10 or data[:3] != b"ID3":
        return data
    size = (
        ((data[6] & 0x7F) << 21)
        | ((data[7] & 0x7F) << 14)
        | ((data[8] & 0x7F) << 7)
        | (data[9] & 0x7F)
    )
    offset = 10 + size
    return data[offset:] if offset < len(data) else data


def join_audio_chunks(chunks: list[bytes], codec: str) -> bytes:
    """Concatenate synthesized audio chunks safely for `mp3`, `wav`, or raw PCM."""
    if not chunks:
        raise ValueError("No audio chunks to join.")
    if len(chunks) == 1:
        return chunks[0]

    normalized = codec.strip().lower()
    if normalized == "wav":
        buf = io.BytesIO()
        params = None
        with wave.open(buf, "wb") as out_wav:
            for idx, chunk in enumerate(chunks):
                with wave.open(io.BytesIO(chunk), "rb") as in_wav:
                    cur_params = (
                        in_wav.getnchannels(),
                        in_wav.getsampwidth(),
                        in_wav.getframerate(),
                    )
                    if params is None:
                        params = cur_params
                        out_wav.setnchannels(cur_params[0])
                        out_wav.setsampwidth(cur_params[1])
                        out_wav.setframerate(cur_params[2])
                    elif cur_params != params:
                        raise ValueError(
                            f"WAV chunk {idx} format mismatch: {cur_params} != {params}."
                        )
                    out_wav.writeframes(in_wav.readframes(in_wav.getnframes()))
        return buf.getvalue()

    if normalized == "mp3":
        parts = [chunks[0]]
        parts.extend(_strip_id3v2_header(c) for c in chunks[1:])
        return b"".join(parts)

    if normalized in {"linear16", "mulaw", "alaw"}:
        return b"".join(chunks)

    raise ValueError(
        f"Multi-chunk concatenation is not supported for codec {normalized!r}. "
        "Use 'mp3' or 'wav'."
    )


def get_tts_provider(provider: str | None = None) -> TTSProvider:
    """Return the active TTSProvider selected by `provider` or `TTS_PROVIDER`.

    Defaults to `"public"`. Selecting `"beta"` dynamically imports
    `backend.sarvam.tts_beta_local.BetaTTSProvider` and raises a clear
    `RuntimeError` when missing instead of silently switching models.
    """
    selected = (
        provider
        if provider is not None
        else get_settings(require_api_key=False).tts_provider
    ).strip().lower()

    if selected == "public":
        from backend.sarvam.tts_public import PublicTTSProvider

        return PublicTTSProvider()

    if selected == "beta":
        try:
            module = importlib.import_module("backend.sarvam.tts_beta_local")
        except ModuleNotFoundError as exc:
            if exc.name in {"backend.sarvam.tts_beta_local", "tts_beta_local"}:
                raise RuntimeError(
                    "TTS_PROVIDER='beta' requires local gitignored adapter "
                    "'backend/sarvam/tts_beta_local.py'. Copy "
                    "'backend/sarvam/tts_beta.example.py' to "
                    "'backend/sarvam/tts_beta_local.py' and wire Sarvam's "
                    "latest TTS model locally."
                ) from exc
            raise
        provider_cls = getattr(module, "BetaTTSProvider", None)
        if provider_cls is None:
            raise RuntimeError(
                "backend.sarvam.tts_beta_local must define 'BetaTTSProvider'."
            )
        return provider_cls()

    raise ValueError(
        f"Unsupported TTS_PROVIDER {selected!r}. Expected 'public' or 'beta'."
    )

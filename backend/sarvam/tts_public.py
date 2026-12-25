"""Public `bulbul:v4-flash` TTSProvider adapter using `sarvamai` SDK."""

from __future__ import annotations

import base64
import time

from backend.languages import (
    get_language,
    get_speaker_ids_for_language,
    get_speaker_meta,
    validate_language_code,
    validate_speaker_for_language,
)
from backend.sarvam.client import get_sarvam_client
from backend.sarvam.tts_provider import (
    SUPPORTED_CODECS,
    VERIFIED_PUBLIC_TE_SPEAKERS,
    TTSRequest,
    TTSResult,
    join_audio_chunks,
    split_text_for_tts,
    validate_codec_and_sample_rate,
)

PUBLIC_TTS_MODEL = "bulbul:v4-flash"
PUBLIC_TTS_RATE_INR_PER_1K_CHARS = 2.00
PUBLIC_TTS_MAX_CHARS = 2400


class PublicTTSProvider:
    """TTSProvider backed by Sarvam's public `bulbul:v4-flash` model."""

    provider_label = "public"
    model_label = PUBLIC_TTS_MODEL

    def __init__(self, *, allow_unlisted_speakers: bool = False) -> None:
        self._allow_unlisted_speakers = allow_unlisted_speakers

    def synthesize(self, request: TTSRequest) -> TTSResult:
        """Synthesize `request` via `bulbul:v4-flash` (always passed explicitly)."""
        text = (request.text or "").strip()
        if not text:
            raise ValueError("TTS request text must not be empty.")

        language_code = validate_language_code(request.language_code)
        lang_info = get_language(language_code)
        speaker = (request.speaker or "").strip()
        if not speaker:
            allowed_str = ", ".join(get_speaker_ids_for_language(language_code))
            raise ValueError(
                f"TTS speaker must not be empty. Verified speakers for {language_code}: "
                + allowed_str
            )
        if not self._allow_unlisted_speakers:
            validate_speaker_for_language(speaker, language_code)

        codec = validate_codec_and_sample_rate(
            request.output_audio_codec, request.speech_sample_rate
        )
        chunks = split_text_for_tts(text, max_chars=PUBLIC_TTS_MAX_CHARS)
        warnings: list[str] = []
        speaker_meta = get_speaker_meta(speaker, language_code)
        if speaker_meta and speaker_meta.get("is_fallback"):
            warnings.append(
                f"No native {lang_info['name']} speaker persona exists in SDK 0.1.52; "
                f"using cross-lingual fallback voice '{speaker}'."
            )
        if request.emotion_tag:
            warnings.append(
                "emotion_tag is not supported on bulbul:v4-flash and was ignored."
            )

        client = get_sarvam_client(timeout=60.0)
        audio_parts: list[bytes] = []
        request_ids: list[str] = []
        started = time.perf_counter()

        for chunk in chunks:
            kwargs: dict[str, object] = {
                "text": chunk,
                "language_code": language_code,
                "model": PUBLIC_TTS_MODEL,
                "speaker": speaker,
                "output_audio_codec": codec,
                "speech_sample_rate": request.speech_sample_rate,
                "pace": request.pace,
                "pitch": request.pitch,
                "loudness": request.loudness,
                "enable_preprocessing": True,
            }
            if request.dict_id:
                kwargs["dict_id"] = request.dict_id

            response = client.text_to_speech.convert(**kwargs)  # type: ignore[arg-type]
            if not response.audios:
                raise RuntimeError("Public TTS returned no audio data.")
            audio_parts.append(base64.b64decode(response.audios[0]))
            if getattr(response, "request_id", None):
                request_ids.append(str(response.request_id))
            extra_warnings = getattr(response, "warnings", None)
            if extra_warnings:
                warnings.extend(str(item) for item in extra_warnings)

        latency_ms = int((time.perf_counter() - started) * 1000)
        combined = join_audio_chunks(audio_parts, codec)
        char_count = sum(len(chunk) for chunk in chunks)
        estimated_inr = round(
            (char_count / 1000.0) * PUBLIC_TTS_RATE_INR_PER_1K_CHARS, 4
        )

        return TTSResult(
            audio_bytes=combined,
            content_type=SUPPORTED_CODECS[codec],
            codec=codec,
            sample_rate=request.speech_sample_rate,
            provider_label=self.provider_label,
            model_label=self.model_label,
            latency_ms=latency_ms,
            char_count=char_count,
            chunk_count=len(chunks),
            estimated_inr=estimated_inr,
            request_ids=request_ids,
            warnings=warnings,
        )

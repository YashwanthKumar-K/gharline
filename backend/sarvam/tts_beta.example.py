"""Template stub for a local, gitignored TTS adapter.

Copy this file to `backend/sarvam/tts_beta_local.py` (gitignored) to wire
Sarvam's latest TTS model locally behind the shared `TTSProvider` interface.
"""

from __future__ import annotations

from backend.sarvam.tts_provider import TTSRequest, TTSResult


class BetaTTSProvider:
    """Placeholder implementation for Sarvam's latest TTS model."""

    provider_label = "beta"
    model_label = "Sarvam's latest TTS model"

    def synthesize(self, request: TTSRequest) -> TTSResult:
        """Copy to `tts_beta_local.py` (gitignored) to wire Sarvam's latest TTS model locally."""
        raise NotImplementedError(
            "Copy backend/sarvam/tts_beta.example.py to "
            "backend/sarvam/tts_beta_local.py (gitignored) to wire "
            "Sarvam's latest TTS model locally."
        )

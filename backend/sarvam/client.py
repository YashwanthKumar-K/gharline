"""Explicit SarvamAI client factory.

Constructs `SarvamAI` only after `backend.config` loads `.env`, avoiding the
`sarvamai` 0.1.52 import-time `os.getenv` binding pitfall.
"""

from __future__ import annotations

from sarvamai import SarvamAI

from backend.config import get_settings


def get_sarvam_client(*, timeout: float = 60.0) -> SarvamAI:
    """Return a configured `SarvamAI` client with explicit API key and timeout."""
    settings = get_settings(require_api_key=True)
    return SarvamAI(
        api_subscription_key=settings.sarvam_api_key,
        timeout=timeout,
    )

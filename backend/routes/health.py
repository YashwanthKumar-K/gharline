"""Health check and telemetry summary endpoints."""

from __future__ import annotations

import sqlite3
from typing import Any

from fastapi import APIRouter, Depends

from backend.config import get_settings
from backend.db import get_db, get_schema_version
from backend.demo_guard import get_total_estimated_spend_inr
from backend.media import ffmpeg_available, ffprobe_available
from backend.telemetry import CREDIT_BUDGET_INR, get_telemetry_summary

router = APIRouter(prefix="/api", tags=["health"])

SAFE_BETA_LABEL = "Sarvam's latest TTS model"


def _safe_tts_labels() -> tuple[str, str]:
    provider = get_settings(require_api_key=False).tts_provider
    if provider == "beta":
        return "beta", SAFE_BETA_LABEL
    return "public", "bulbul:v4-flash"


@router.get("/health")
def health(conn: sqlite3.Connection = Depends(get_db)) -> dict[str, Any]:
    """Return service health without exposing secrets or confidential model IDs."""
    settings = get_settings(require_api_key=False)
    tts_provider, tts_model_label = _safe_tts_labels()
    payload: dict[str, Any] = {
        "status": "ok",
        "db_schema_version": get_schema_version(conn),
        "ffmpeg_available": ffmpeg_available(),
        "ffprobe_available": ffprobe_available(),
        "api_key_configured": bool(settings.sarvam_api_key),
        "tts_provider": tts_provider,
        "tts_model_label": tts_model_label,
        "demo_mode": settings.demo_mode,
        "demo_passcode_required": bool(settings.demo_mode and settings.demo_passcode),
    }
    if settings.demo_mode:
        payload["demo_max_spend_inr"] = settings.demo_max_spend_inr
        payload["demo_spend_inr"] = round(get_total_estimated_spend_inr(conn), 4)
        payload["demo_rate_limit_per_hour"] = settings.demo_rate_limit_per_hour
    return payload


@router.get("/telemetry/summary")
def telemetry_summary(conn: sqlite3.Connection = Depends(get_db)) -> dict[str, Any]:
    """Return estimated INR spend against the active budget (demo cap or 1,000 credits)."""
    settings = get_settings(require_api_key=False)
    budget_inr = settings.demo_max_spend_inr if settings.demo_mode else CREDIT_BUDGET_INR
    return get_telemetry_summary(conn, budget_inr=budget_inr)

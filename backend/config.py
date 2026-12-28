"""Environment configuration loader for GharLine.

Loads `.env` before reading environment variables so SDK clients never rely on
import-time environment bindings.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

REPO_ROOT = Path(__file__).resolve().parent.parent
DOTENV_PATH = REPO_ROOT / ".env"

# Load `.env` immediately on import while preserving explicit shell overrides.
load_dotenv(dotenv_path=DOTENV_PATH, override=False)

_TRUE_VALUES = {"1", "true", "yes", "on"}
_FALSE_VALUES = {"0", "false", "no", "off"}


def _parse_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    normalized = raw.strip().lower()
    if normalized in _TRUE_VALUES:
        return True
    if normalized in _FALSE_VALUES:
        return False
    raise ValueError(f"Invalid boolean value for {name}; expected true or false.")


def _parse_float(name: str, default: float, *, minimum: float = 0.0) -> float:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = float(raw.strip())
    except ValueError as exc:
        raise ValueError(f"Invalid numeric value for {name}.") from exc
    if value < minimum:
        raise ValueError(f"{name} must be >= {minimum}.")
    return value


def _parse_int(name: str, default: int, *, minimum: int = 1) -> int:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw.strip())
    except ValueError as exc:
        raise ValueError(f"Invalid integer value for {name}.") from exc
    if value < minimum:
        raise ValueError(f"{name} must be >= {minimum}.")
    return value


def _parse_origins(name: str) -> tuple[str, ...]:
    raw = os.getenv(name) or ""
    items: list[str] = []
    for part in raw.split(","):
        cleaned = part.strip().rstrip("/")
        if cleaned:
            items.append(cleaned)
    return tuple(items)


@dataclass(frozen=True)
class Settings:
    """Validated runtime settings for GharLine."""

    sarvam_api_key: str = field(repr=False)
    tts_provider: str = "public"
    db_path: Path = Path("data/gharline.db")
    delete_audio_default: bool = True
    enable_eval_lab: bool = False
    demo_mode: bool = False
    demo_max_spend_inr: float = 150.0
    demo_rate_limit_per_hour: int = 20
    demo_passcode: str = field(default="", repr=False)
    demo_max_call_seconds: float = 90.0
    allowed_origins: tuple[str, ...] = ()


def get_settings(*, require_api_key: bool = True) -> Settings:
    """Load `.env` (non-overriding) and return current runtime settings."""
    load_dotenv(dotenv_path=DOTENV_PATH, override=False)

    api_key = (os.getenv("SARVAM_API_KEY") or "").strip()
    if require_api_key and not api_key:
        raise ValueError(
            "SARVAM_API_KEY is missing or empty. Set it in .env or your environment."
        )

    demo_mode = _parse_bool("DEMO_MODE", False)
    tts_provider = (os.getenv("TTS_PROVIDER") or "public").strip().lower()
    # Public hosted demos must never invoke a private/local beta adapter.
    if demo_mode:
        tts_provider = "public"
    db_path_raw = (os.getenv("GHARLINE_DB_PATH") or "data/gharline.db").strip()

    return Settings(
        sarvam_api_key=api_key,
        tts_provider=tts_provider,
        db_path=Path(db_path_raw),
        delete_audio_default=_parse_bool("GHARLINE_DELETE_AUDIO_DEFAULT", True),
        enable_eval_lab=_parse_bool("ENABLE_EVAL_LAB", False),
        demo_mode=demo_mode,
        demo_max_spend_inr=_parse_float("DEMO_MAX_SPEND_INR", 150.0, minimum=0.0),
        demo_rate_limit_per_hour=_parse_int("DEMO_RATE_LIMIT_PER_HOUR", 20, minimum=1),
        demo_passcode=(os.getenv("DEMO_PASSCODE") or "").strip(),
        demo_max_call_seconds=_parse_float("DEMO_MAX_CALL_SECONDS", 90.0, minimum=10.0),
        allowed_origins=_parse_origins("GHARLINE_ALLOWED_ORIGINS"),
    )

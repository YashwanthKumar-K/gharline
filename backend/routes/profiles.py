"""Layer 2 routes: 11-language registry, speakers, family profiles, and memory snippets."""

from __future__ import annotations

import json
import os
import re
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel

from backend.config import REPO_ROOT, get_settings
from backend.db import DEFAULT_PROFILE_ID, get_db, utc_now_iso
from backend.languages import (
    DEFAULT_LANGUAGE_CODE,
    get_default_speaker,
    get_language,
    get_speakers_for_language,
    is_valid_speaker_for_language,
    list_languages,
    validate_language_code,
    validate_speaker_for_language,
    validate_tone_pref,
)
from backend.progress import (
    DEFAULT_CALL_GOAL_DAYS,
    DEFAULT_TIMEZONE,
    compute_progress,
    parse_local_date,
    require_local_date,
    resolve_progress_tz,
    validate_call_goal_days,
)
from backend.routes.health import SAFE_BETA_LABEL
from backend.sarvam.llm import (
    LLM_MODEL_ID,
    generate_daily_nudge,
    generate_profile_comment,
)
from backend.telemetry import record_event

router = APIRouter(prefix="/api", tags=["layer2"])


def _safe_json_loads(raw: str | None, fallback: Any) -> Any:
    if not raw:
        return fallback
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return fallback


def _get_audio_dir() -> Path:
    custom = (os.getenv("GHARLINE_AUDIO_DIR") or "").strip()
    base = Path(custom) if custom else (REPO_ROOT / "data" / "audio")
    base.mkdir(parents=True, exist_ok=True)
    return base.resolve()


def _cleanup_profile_audio(conn: sqlite3.Connection, profile_id: str) -> None:
    rows = conn.execute(
        "SELECT id FROM call_cards WHERE profile_id = ?", (profile_id,)
    ).fetchall()
    if not rows:
        return
    audio_dir = _get_audio_dir()
    for row in rows:
        for candidate in audio_dir.glob(f"call_card_{row['id']}_*.mp3"):
            try:
                if candidate.is_file():
                    candidate.unlink()
            except OSError:
                pass


def resolve_profile(conn: sqlite3.Connection, profile_id: str | None) -> dict[str, Any]:
    """Fetch a profile by ID or fall back to seeded Amma / earliest profile."""
    target_id = (profile_id or "").strip()
    if target_id:
        row = conn.execute(
            "SELECT * FROM family_profiles WHERE id = ?", (target_id,)
        ).fetchone()
        if row is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Family profile not found.",
            )
        return dict(row)

    row = conn.execute(
        "SELECT * FROM family_profiles WHERE id = ?", (DEFAULT_PROFILE_ID,)
    ).fetchone()
    if row is None:
        row = conn.execute(
            "SELECT * FROM family_profiles ORDER BY created_at ASC, rowid ASC LIMIT 1"
        ).fetchone()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No family profile exists yet.",
        )
    return dict(row)


def serialize_profile(row: sqlite3.Row | dict[str, Any], open_item_count: int) -> dict[str, Any]:
    """Serialize a family_profiles row with language metadata and memory count."""
    lang_code = row["language_code"] or DEFAULT_LANGUAGE_CODE
    lang_info = get_language(lang_code)
    memories = _safe_json_loads(row["memory_snippets_json"], [])
    if not isinstance(memories, list):
        memories = []
    return {
        "id": row["id"],
        "display_name": row["display_name"],
        "relationship": row["relationship"],
        "language_code": lang_info["code"],
        "language_name": lang_info["name"],
        "native_name": lang_info["native_name"],
        "mix_label": lang_info["mix_label"],
        "tone_pref": row["tone_pref"],
        "preferred_speaker": row["preferred_speaker"],
        "phone_number": row["phone_number"] if "phone_number" in row.keys() else "",
        "call_goal_days": (
            int(row["call_goal_days"])
            if "call_goal_days" in row.keys() and row["call_goal_days"] is not None
            else DEFAULT_CALL_GOAL_DAYS
        ),
        "memory_snippets": memories,
        "memory_count": len(memories),
        "last_call_at": row["last_call_at"],
        "is_sample": bool(row["is_sample"]),
        "open_item_count": open_item_count,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _fetch_profile_with_count(conn: sqlite3.Connection, profile_id: str) -> dict[str, Any]:
    row = conn.execute(
        """
        SELECT fp.*,
               COALESCE(SUM(CASE WHEN oi.status = 'open' THEN 1 ELSE 0 END), 0) AS open_item_count
        FROM family_profiles fp
        LEFT JOIN open_items oi ON oi.profile_id = fp.id
        WHERE fp.id = ?
        GROUP BY fp.id
        """,
        (profile_id,),
    ).fetchone()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Family profile not found.",
        )
    return serialize_profile(row, int(row["open_item_count"]))


def _validate_display_name(raw: str) -> str:
    cleaned = (raw or "").strip()
    if not cleaned:
        raise ValueError("display_name must not be empty.")
    if len(cleaned) > 80:
        raise ValueError("display_name must be 80 characters or fewer.")
    return cleaned


def _validate_relationship(raw: str | None) -> str:
    cleaned = (raw or "").strip()
    if len(cleaned) > 60:
        raise ValueError("relationship must be 60 characters or fewer.")
    return cleaned


_PHONE_ALLOWED_RE = re.compile(r"^\+?[\d\s\-()]+$")


def normalize_phone_number(raw: str | None) -> tuple[str, str]:
    """Validate optional contact phone number and return (display, match_digits)."""
    cleaned = (raw or "").strip()
    if not cleaned:
        return "", ""
    if len(cleaned) > 32:
        raise ValueError("phone_number must be 32 characters or fewer.")
    if not _PHONE_ALLOWED_RE.match(cleaned):
        raise ValueError(
            "phone_number may contain only digits, spaces, hyphens, parentheses, and a leading +."
        )
    digits = "".join(ch for ch in cleaned if ch.isdigit())
    if len(digits) < 7 or len(digits) > 15:
        raise ValueError("phone_number must contain between 7 and 15 digits.")
    match_digits = digits[-10:] if len(digits) >= 10 else digits
    return cleaned, match_digits


class CreateProfileRequest(BaseModel):
    display_name: str
    relationship: str = ""
    language_code: str = DEFAULT_LANGUAGE_CODE
    tone_pref: str = "warm_respectful"
    preferred_speaker: str | None = None
    phone_number: str = ""
    call_goal_days: int = DEFAULT_CALL_GOAL_DAYS
    is_sample: bool = False


class UpdateProfileRequest(BaseModel):
    display_name: str | None = None
    relationship: str | None = None
    language_code: str | None = None
    tone_pref: str | None = None
    preferred_speaker: str | None = None
    phone_number: str | None = None
    call_goal_days: int | None = None
    is_sample: bool | None = None


class AddMemoryRequest(BaseModel):
    text: str


@router.get("/languages")
def get_languages() -> list[dict[str, Any]]:
    """Return metadata, native-speaker flag, and curated speakers for all 11 languages."""
    return list_languages()


@router.get("/speakers")
def list_speakers(
    language_code: str | None = Query(default=None),
) -> dict[str, Any]:
    """Return verified speakers (or explicit fallbacks) for the requested language."""
    target_lang = validate_language_code(
        language_code if language_code and language_code.strip() else DEFAULT_LANGUAGE_CODE
    )
    lang_info = get_language(target_lang)
    provider = get_settings(require_api_key=False).tts_provider
    if provider == "beta":
        safe_provider_label = SAFE_BETA_LABEL
        safe_model_label = SAFE_BETA_LABEL
    else:
        safe_provider_label = "public"
        safe_model_label = "bulbul:v4-flash"

    return {
        "language_code": target_lang,
        "has_native_speakers": bool(lang_info["has_native_speakers"]),
        "speakers": get_speakers_for_language(target_lang),
        "tts_provider": safe_provider_label,
        "model_label": safe_model_label,
    }


@router.get("/profiles")
def list_profiles(conn: sqlite3.Connection = Depends(get_db)) -> list[dict[str, Any]]:
    """List all family profiles with open item count, memory count, and language names."""
    rows = conn.execute(
        """
        SELECT fp.*,
               COALESCE(SUM(CASE WHEN oi.status = 'open' THEN 1 ELSE 0 END), 0) AS open_item_count
        FROM family_profiles fp
        LEFT JOIN open_items oi ON oi.profile_id = fp.id
        GROUP BY fp.id
        ORDER BY fp.created_at ASC, fp.rowid ASC
        """
    ).fetchall()
    return [serialize_profile(row, int(row["open_item_count"])) for row in rows]


@router.post("/profiles", status_code=status.HTTP_201_CREATED)
def create_profile(
    body: CreateProfileRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Create a new family profile with validated language, tone, and speaker."""
    display_name = _validate_display_name(body.display_name)
    relationship = _validate_relationship(body.relationship)
    language_code = validate_language_code(body.language_code)
    tone_pref = validate_tone_pref(body.tone_pref)

    if body.preferred_speaker and body.preferred_speaker.strip():
        preferred_speaker = validate_speaker_for_language(
            body.preferred_speaker, language_code
        )
    else:
        preferred_speaker = get_default_speaker(language_code)

    phone_number, phone_match_digits = normalize_phone_number(body.phone_number)
    call_goal_days = validate_call_goal_days(body.call_goal_days)

    profile_id = str(uuid.uuid4())
    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO family_profiles (
            id, display_name, relationship, language_code, tone_pref,
            preferred_speaker, phone_number, phone_match_digits,
            call_goal_days, memory_snippets_json, last_call_at,
            is_sample, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', NULL, ?, ?, ?)
        """,
        (
            profile_id,
            display_name,
            relationship,
            language_code,
            tone_pref,
            preferred_speaker,
            phone_number,
            phone_match_digits,
            call_goal_days,
            1 if body.is_sample else 0,
            now,
            now,
        ),
    )
    conn.commit()
    return _fetch_profile_with_count(conn, profile_id)


@router.patch("/profiles/{profile_id}")
def update_profile(
    profile_id: str,
    body: UpdateProfileRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Update a family profile; auto-switch speaker when changing language if needed."""
    existing = conn.execute(
        "SELECT * FROM family_profiles WHERE id = ?", (profile_id,)
    ).fetchone()
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Family profile not found.",
        )

    updates = body.model_dump(exclude_unset=True)
    if not updates:
        return _fetch_profile_with_count(conn, profile_id)

    display_name = existing["display_name"]
    if "display_name" in updates:
        display_name = _validate_display_name(updates["display_name"] or "")

    relationship = existing["relationship"]
    if "relationship" in updates:
        relationship = _validate_relationship(updates["relationship"])

    new_language_code = existing["language_code"]
    if "language_code" in updates:
        new_language_code = validate_language_code(updates["language_code"] or "")

    tone_pref = existing["tone_pref"]
    if "tone_pref" in updates:
        tone_pref = validate_tone_pref(updates["tone_pref"] or "")

    if "preferred_speaker" in updates and updates["preferred_speaker"] is not None:
        preferred_speaker = validate_speaker_for_language(
            updates["preferred_speaker"], new_language_code
        )
    elif new_language_code != existing["language_code"]:
        current_speaker = existing["preferred_speaker"]
        if is_valid_speaker_for_language(current_speaker, new_language_code):
            preferred_speaker = current_speaker
        else:
            preferred_speaker = get_default_speaker(new_language_code)
    else:
        preferred_speaker = existing["preferred_speaker"]

    is_sample = existing["is_sample"]
    if "is_sample" in updates and updates["is_sample"] is not None:
        is_sample = 1 if updates["is_sample"] else 0

    phone_number = existing["phone_number"] if "phone_number" in existing.keys() else ""
    phone_match_digits = (
        existing["phone_match_digits"] if "phone_match_digits" in existing.keys() else ""
    )
    if "phone_number" in updates:
        phone_number, phone_match_digits = normalize_phone_number(updates["phone_number"])

    call_goal_days = (
        int(existing["call_goal_days"])
        if "call_goal_days" in existing.keys() and existing["call_goal_days"] is not None
        else DEFAULT_CALL_GOAL_DAYS
    )
    if "call_goal_days" in updates:
        call_goal_days = validate_call_goal_days(updates["call_goal_days"])

    now = utc_now_iso()
    conn.execute(
        """
        UPDATE family_profiles
        SET display_name = ?, relationship = ?, language_code = ?, tone_pref = ?,
            preferred_speaker = ?, phone_number = ?, phone_match_digits = ?,
            call_goal_days = ?, is_sample = ?, updated_at = ?
        WHERE id = ?
        """,
        (
            display_name,
            relationship,
            new_language_code,
            tone_pref,
            preferred_speaker,
            phone_number,
            phone_match_digits,
            call_goal_days,
            is_sample,
            now,
            profile_id,
        ),
    )
    conn.commit()
    return _fetch_profile_with_count(conn, profile_id)


@router.delete("/profiles/{profile_id}")
def delete_profile(
    profile_id: str,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Delete a family profile and cascade-delete all linked notes, items, cards, and debriefs."""
    existing = conn.execute(
        "SELECT id FROM family_profiles WHERE id = ?", (profile_id,)
    ).fetchone()
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Family profile not found.",
        )

    _cleanup_profile_audio(conn, profile_id)
    conn.execute("DELETE FROM family_profiles WHERE id = ?", (profile_id,))
    conn.commit()
    compute_progress(conn, profile_id=None, prune_unearned=True)
    return {"deleted": True, "id": profile_id}


@router.post("/profiles/{profile_id}/memories", status_code=status.HTTP_201_CREATED)
def add_memory(
    profile_id: str,
    body: AddMemoryRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Append a manual memory snippet to a family profile."""
    existing = conn.execute(
        "SELECT memory_snippets_json FROM family_profiles WHERE id = ?",
        (profile_id,),
    ).fetchone()
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Family profile not found.",
        )

    cleaned = (body.text or "").strip()
    if not cleaned:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Memory text must not be empty.",
        )
    if len(cleaned) > 400:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Memory text must be 400 characters or fewer.",
        )

    memories = _safe_json_loads(existing["memory_snippets_json"], [])
    if not isinstance(memories, list):
        memories = []

    now = utc_now_iso()
    new_memory = {
        "id": str(uuid.uuid4()),
        "text": cleaned,
        "created_at": now,
        "source_ref": "manual",
    }
    memories.append(new_memory)

    conn.execute(
        "UPDATE family_profiles SET memory_snippets_json = ?, updated_at = ? WHERE id = ?",
        (json.dumps(memories, ensure_ascii=False), now, profile_id),
    )
    conn.commit()
    return {
        "memory": new_memory,
        "profile": _fetch_profile_with_count(conn, profile_id),
    }


@router.delete("/profiles/{profile_id}/memories/{mem_id}")
def delete_memory(
    profile_id: str,
    mem_id: str,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Remove a memory snippet from a family profile by ID."""
    existing = conn.execute(
        "SELECT memory_snippets_json FROM family_profiles WHERE id = ?",
        (profile_id,),
    ).fetchone()
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Family profile not found.",
        )

    memories = _safe_json_loads(existing["memory_snippets_json"], [])
    if not isinstance(memories, list):
        memories = []

    filtered = [
        m for m in memories if not (isinstance(m, dict) and str(m.get("id")) == mem_id)
    ]
    if len(filtered) == len(memories):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Memory snippet not found.",
        )

    now = utc_now_iso()
    conn.execute(
        "UPDATE family_profiles SET memory_snippets_json = ?, updated_at = ? WHERE id = ?",
        (json.dumps(filtered, ensure_ascii=False), now, profile_id),
    )
    conn.commit()
    return {
        "deleted": True,
        "memory_id": mem_id,
        "profile": _fetch_profile_with_count(conn, profile_id),
    }


class DailyNudgeRequest(BaseModel):
    refresh: bool = False
    local_date: str | None = None
    tz: str | None = None


def _plain_nudge_reminder(display_name: str) -> str:
    return f"Check in with {display_name} when you have a few minutes today."


def _sanitize_nudge_error(
    exc: Exception, default_message: str = "Daily nudge is temporarily unavailable."
) -> str:
    text = str(exc).strip()
    if (
        not text
        or "sk_" in text
        or "SARVAM_API_KEY" in text
        or "api-subscription-key" in text.lower()
    ):
        return default_message
    return text[:200]


def _resolve_nudge_date(local_date: str | None, tz: str | None) -> tuple[str, str]:
    tz_info, tz_name = resolve_progress_tz(tz)
    if local_date is not None and local_date.strip():
        return require_local_date(local_date, field_name="local_date"), tz_name
    return datetime.now(timezone.utc).astimezone(tz_info).date().isoformat(), tz_name


def _serialize_cached_nudge(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    return {
        "profile_id": row["profile_id"],
        "nudge_date": row["nudge_date"],
        "nudge": row["nudge"],
        "opener": row["opener"],
        "cache_hit": True,
        "fallback": False,
        "model_id": row["model_id"],
        "created_at": row["created_at"],
        "error": None,
    }


def _build_nudge_payload(
    conn: sqlite3.Connection,
    profile: dict[str, Any],
    progress: dict[str, Any],
    nudge_date: str,
) -> dict[str, Any]:
    lang_info = get_language(profile["language_code"] or DEFAULT_LANGUAGE_CODE)
    open_rows = conn.execute(
        """
        SELECT title_en FROM open_items
        WHERE profile_id = ? AND status = 'open'
        ORDER BY created_at DESC, rowid DESC
        LIMIT 5
        """,
        (profile["id"],),
    ).fetchall()
    open_items = [
        str(row["title_en"]).strip()
        for row in open_rows
        if str(row["title_en"] or "").strip()
    ]

    raw_memories = _safe_json_loads(profile["memory_snippets_json"], [])
    memories: list[str] = []
    if isinstance(raw_memories, list):
        for entry in raw_memories:
            text = (
                str(entry.get("text") or "").strip()
                if isinstance(entry, dict)
                else str(entry or "").strip()
            )
            if text:
                memories.append(text)
            if len(memories) >= 5:
                break

    return {
        "name": profile["display_name"],
        "relationship": profile["relationship"],
        "language": lang_info["name"],
        "days_since_call": progress["streak"]["days_since_call"],
        "streak": progress["streak"]["current"],
        "open_items": open_items,
        "memories": memories,
        "today": nudge_date,
    }


@router.get("/profiles/{profile_id}/nudge")
def get_daily_nudge(
    profile_id: str,
    local_date: str | None = Query(default=None),
    tz: str = Query(default=DEFAULT_TIMEZONE),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any] | None:
    """Read today's cached daily nudge without ever invoking the LLM."""
    resolve_profile(conn, profile_id)
    nudge_date, _ = _resolve_nudge_date(local_date, tz)
    row = conn.execute(
        "SELECT * FROM daily_nudges WHERE profile_id = ? AND nudge_date = ?",
        (profile_id, nudge_date),
    ).fetchone()
    if row is None:
        return None
    return _serialize_cached_nudge(row)


@router.post("/profiles/{profile_id}/nudge")
def create_or_get_daily_nudge(
    profile_id: str,
    body: DailyNudgeRequest | None = None,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Return cached daily nudge or generate one via LLM (falling back to plain reminder on error)."""
    profile = resolve_profile(conn, profile_id)
    req = body or DailyNudgeRequest()
    nudge_date, tz_name = _resolve_nudge_date(req.local_date, req.tz)

    if not req.refresh:
        cached = conn.execute(
            "SELECT * FROM daily_nudges WHERE profile_id = ? AND nudge_date = ?",
            (profile_id, nudge_date),
        ).fetchone()
        if cached is not None:
            record_event(
                conn,
                layer=2,
                product_pillar="llm",
                model_id=str(cached["model_id"]),
                operation="daily_nudge",
                units={
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "cached_input_tokens": 0,
                },
                estimated_inr=0.0,
                latency_ms=0,
                cache_hit=True,
                status="ok",
                commit=True,
            )
            return _serialize_cached_nudge(cached)

    today_override = parse_local_date(nudge_date)
    progress = compute_progress(
        conn,
        profile_id=profile_id,
        tz_name=tz_name,
        today_override=today_override,
        prune_unearned=False,
    )
    payload = _build_nudge_payload(conn, profile, progress, nudge_date)
    llm_usage: dict[str, Any] = {}

    try:
        result = generate_daily_nudge(payload, usage_out=llm_usage)
    except Exception as exc:
        record_event(
            conn,
            layer=2,
            product_pillar="llm",
            model_id=LLM_MODEL_ID,
            operation="daily_nudge",
            units={},
            estimated_inr=0.0,
            cache_hit=False,
            status="error",
            error_code=type(exc).__name__,
            commit=True,
        )
        return {
            "profile_id": profile_id,
            "nudge_date": nudge_date,
            "nudge": _plain_nudge_reminder(profile["display_name"]),
            "opener": "",
            "cache_hit": False,
            "fallback": True,
            "model_id": None,
            "created_at": None,
            "error": _sanitize_nudge_error(exc),
        }

    model_id = str(llm_usage.get("model_id") or LLM_MODEL_ID)
    now = utc_now_iso()
    with conn:
        conn.execute(
            """
            INSERT INTO daily_nudges (profile_id, nudge_date, nudge, opener, model_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(profile_id, nudge_date) DO UPDATE SET
                nudge = excluded.nudge,
                opener = excluded.opener,
                model_id = excluded.model_id,
                created_at = excluded.created_at
            """,
            (profile_id, nudge_date, result["nudge"], result["opener"], model_id, now),
        )
        record_event(
            conn,
            layer=2,
            product_pillar="llm",
            model_id=model_id,
            operation="daily_nudge",
            units={
                "input_tokens": llm_usage.get("input_tokens", 0),
                "output_tokens": llm_usage.get("output_tokens", 0),
                "cached_input_tokens": llm_usage.get("cached_input_tokens", 0),
                "attempts": llm_usage.get("attempts", 1),
                "used_fallback_format": bool(llm_usage.get("used_fallback_format", False)),
            },
            estimated_inr=llm_usage.get("estimated_inr", 0.0),
            latency_ms=llm_usage.get("latency_ms"),
            cache_hit=False,
            status="ok",
            commit=False,
        )

    return {
        "profile_id": profile_id,
        "nudge_date": nudge_date,
        "nudge": result["nudge"],
        "opener": result["opener"],
        "cache_hit": False,
        "fallback": False,
        "model_id": model_id,
        "created_at": now,
        "error": None,
    }


class ProfileCommentRequest(BaseModel):
    refresh: bool = False
    local_date: str | None = None
    tz: str | None = None


def _plain_profile_comment(
    total_calls: int, earned_count: int, stories_saved: int
) -> str:
    if total_calls == 0:
        return "Log your first call to start your family calling streak and badges."
    call_word = "call" if total_calls == 1 else "calls"
    story_word = "story" if stories_saved == 1 else "stories"
    return (
        f"{total_calls} {call_word} logged, {earned_count} of 7 badges earned, "
        f"and {stories_saved} {story_word} saved."
    )


def _serialize_cached_profile_comment(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    return {
        "comment_date": row["comment_date"],
        "comment": row["comment"],
        "cache_hit": True,
        "fallback": False,
        "model_id": row["model_id"],
        "created_at": row["created_at"],
        "error": None,
    }


def _build_profile_comment_payload(
    progress: dict[str, Any], comment_date: str
) -> dict[str, Any]:
    counts = progress["counts"]
    earned_badges = [b["name"] for b in progress["badges"] if b.get("earned")]
    return {
        "profiles_count": int(counts["profiles_count"]),
        "total_calls": int(counts["total_calls_household"]),
        "best_streak": int(counts["best_streak_household"]),
        "active_streak": int(counts["active_streak_household"]),
        "resolved_items": int(counts["resolved_items_household"]),
        "stories_saved": int(counts["stories_household"]),
        "earned_badges": earned_badges,
        "today": comment_date,
    }


@router.get("/profile/comment")
def get_profile_comment(
    local_date: str | None = Query(default=None),
    tz: str = Query(default=DEFAULT_TIMEZONE),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any] | None:
    """Read today's cached household profile comment without ever invoking the LLM."""
    comment_date, _ = _resolve_nudge_date(local_date, tz)
    row = conn.execute(
        "SELECT * FROM profile_comments WHERE comment_date = ?",
        (comment_date,),
    ).fetchone()
    if row is None:
        return None
    return _serialize_cached_profile_comment(row)


@router.post("/profile/comment")
def create_or_get_profile_comment(
    body: ProfileCommentRequest | None = None,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Return cached household profile comment or generate one via LLM with factual fallback."""
    req = body or ProfileCommentRequest()
    comment_date, tz_name = _resolve_nudge_date(req.local_date, req.tz)

    if not req.refresh:
        cached = conn.execute(
            "SELECT * FROM profile_comments WHERE comment_date = ?",
            (comment_date,),
        ).fetchone()
        if cached is not None:
            record_event(
                conn,
                layer=2,
                product_pillar="llm",
                model_id=str(cached["model_id"]),
                operation="profile_comment",
                units={
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "cached_input_tokens": 0,
                },
                estimated_inr=0.0,
                latency_ms=0,
                cache_hit=True,
                status="ok",
                commit=True,
            )
            return _serialize_cached_profile_comment(cached)

    today_override = parse_local_date(comment_date)
    progress = compute_progress(
        conn,
        profile_id=None,
        tz_name=tz_name,
        today_override=today_override,
        prune_unearned=False,
    )
    payload = _build_profile_comment_payload(progress, comment_date)
    llm_usage: dict[str, Any] = {}

    try:
        result = generate_profile_comment(payload, usage_out=llm_usage)
    except Exception as exc:
        record_event(
            conn,
            layer=2,
            product_pillar="llm",
            model_id=LLM_MODEL_ID,
            operation="profile_comment",
            units={},
            estimated_inr=0.0,
            cache_hit=False,
            status="error",
            error_code=type(exc).__name__,
            commit=True,
        )
        return {
            "comment_date": comment_date,
            "comment": _plain_profile_comment(
                payload["total_calls"],
                len(payload["earned_badges"]),
                payload["stories_saved"],
            ),
            "cache_hit": False,
            "fallback": True,
            "model_id": None,
            "created_at": None,
            "error": _sanitize_nudge_error(
                exc, default_message="Profile note is temporarily unavailable."
            ),
        }

    model_id = str(llm_usage.get("model_id") or LLM_MODEL_ID)
    now = utc_now_iso()
    with conn:
        conn.execute(
            """
            INSERT INTO profile_comments (comment_date, comment, model_id, created_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(comment_date) DO UPDATE SET
                comment = excluded.comment,
                model_id = excluded.model_id,
                created_at = excluded.created_at
            """,
            (comment_date, result["comment"], model_id, now),
        )
        record_event(
            conn,
            layer=2,
            product_pillar="llm",
            model_id=model_id,
            operation="profile_comment",
            units={
                "input_tokens": llm_usage.get("input_tokens", 0),
                "output_tokens": llm_usage.get("output_tokens", 0),
                "cached_input_tokens": llm_usage.get("cached_input_tokens", 0),
                "attempts": llm_usage.get("attempts", 1),
                "used_fallback_format": bool(llm_usage.get("used_fallback_format", False)),
            },
            estimated_inr=llm_usage.get("estimated_inr", 0.0),
            latency_ms=llm_usage.get("latency_ms"),
            cache_hit=False,
            status="ok",
            commit=False,
        )

    return {
        "comment_date": comment_date,
        "comment": result["comment"],
        "cache_hit": False,
        "fallback": False,
        "model_id": model_id,
        "created_at": now,
        "error": None,
    }

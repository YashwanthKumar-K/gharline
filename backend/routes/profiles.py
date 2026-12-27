"""Layer 2 routes: 11-language registry, speakers, family profiles, and memory snippets."""

from __future__ import annotations

import json
import os
import re
import sqlite3
import uuid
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
from backend.routes.health import SAFE_BETA_LABEL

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
    is_sample: bool = False


class UpdateProfileRequest(BaseModel):
    display_name: str | None = None
    relationship: str | None = None
    language_code: str | None = None
    tone_pref: str | None = None
    preferred_speaker: str | None = None
    phone_number: str | None = None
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

    profile_id = str(uuid.uuid4())
    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO family_profiles (
            id, display_name, relationship, language_code, tone_pref,
            preferred_speaker, phone_number, phone_match_digits,
            memory_snippets_json, last_call_at,
            is_sample, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', NULL, ?, ?, ?)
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

    now = utc_now_iso()
    conn.execute(
        """
        UPDATE family_profiles
        SET display_name = ?, relationship = ?, language_code = ?, tone_pref = ?,
            preferred_speaker = ?, phone_number = ?, phone_match_digits = ?,
            is_sample = ?, updated_at = ?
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

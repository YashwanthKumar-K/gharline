"""Layer 5 REST routes: honest reminders and RFC 5545 (.ics) calendar export."""

from __future__ import annotations

import sqlite3
import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel

from backend.db import get_db, utc_now_iso
from backend.languages import DEFAULT_LANGUAGE_CODE, get_language
from backend.services.ics_export import (
    DEFAULT_TIMEZONE,
    build_reminder_ics,
    compute_next_occurrence_iso,
    ics_filename,
    parse_scheduled_datetime,
    resolve_tz,
)

router = APIRouter(prefix="/api", tags=["layer5"])

ALLOWED_RECURRENCES: frozenset[str] = frozenset({"once", "weekly"})
ALLOWED_CHANNEL_PREFS: frozenset[str] = frozenset({"ics_calendar", "in_app_notice"})

_REMINDER_SELECT_SQL = """
    SELECT r.*,
           fp.display_name AS profile_display_name,
           fp.language_code AS profile_language_code,
           fp.tone_pref AS profile_tone_pref
    FROM reminders r
    JOIN family_profiles fp ON fp.id = r.profile_id
"""


class CreateReminderRequest(BaseModel):
    profile_id: str
    title: str
    scheduled_at_iso: str
    timezone: str = DEFAULT_TIMEZONE
    recurrence: str = "weekly"
    channel_pref: str = "ics_calendar"
    notes: str = ""


class UpdateReminderRequest(BaseModel):
    title: str | None = None
    scheduled_at_iso: str | None = None
    timezone: str | None = None
    recurrence: str | None = None
    channel_pref: str | None = None
    notes: str | None = None
    is_active: bool | None = None
    last_notified_at: str | None = None


def _validate_title(raw: str) -> str:
    cleaned = (raw or "").strip()
    if not cleaned:
        raise ValueError("title must not be empty.")
    if len(cleaned) > 160:
        raise ValueError("title must be 160 characters or fewer.")
    return cleaned


def _validate_notes(raw: str | None) -> str:
    cleaned = (raw or "").strip()
    if len(cleaned) > 1000:
        raise ValueError("notes must be 1000 characters or fewer.")
    return cleaned


def _validate_recurrence(raw: str) -> str:
    cleaned = (raw or "").strip().lower()
    if cleaned not in ALLOWED_RECURRENCES:
        raise ValueError("recurrence must be 'once' or 'weekly'.")
    return cleaned


def _validate_channel_pref(raw: str) -> str:
    cleaned = (raw or "").strip().lower()
    if cleaned not in ALLOWED_CHANNEL_PREFS:
        raise ValueError("channel_pref must be 'ics_calendar' or 'in_app_notice'.")
    return cleaned


def _validate_optional_iso(raw: str | None, tz_name: str) -> str | None:
    if raw is None:
        return None
    cleaned = raw.strip()
    if not cleaned:
        return None
    return parse_scheduled_datetime(cleaned, tz_name).isoformat()


def _serialize_reminder(row: sqlite3.Row) -> dict[str, Any]:
    lang_code = row["profile_language_code"] or DEFAULT_LANGUAGE_CODE
    lang_info = get_language(lang_code)
    next_occ = compute_next_occurrence_iso(
        row["scheduled_at_iso"],
        row["timezone"],
        row["recurrence"],
    )
    return {
        "id": row["id"],
        "profile_id": row["profile_id"],
        "display_name": row["profile_display_name"],
        "language_code": lang_info["code"],
        "language_name": lang_info["name"],
        "tone_pref": row["profile_tone_pref"],
        "title": row["title"],
        "scheduled_at_iso": row["scheduled_at_iso"],
        "next_occurrence_iso": next_occ,
        "timezone": row["timezone"],
        "recurrence": row["recurrence"],
        "channel_pref": row["channel_pref"],
        "notes": row["notes"],
        "is_active": bool(row["is_active"]),
        "last_notified_at": row["last_notified_at"],
        "ics_url": f"/api/reminders/{row['id']}/calendar.ics",
        "created_at": row["created_at"],
    }


def _fetch_reminder_row(conn: sqlite3.Connection, reminder_id: str) -> sqlite3.Row:
    row = conn.execute(
        f"{_REMINDER_SELECT_SQL} WHERE r.id = ?",
        (reminder_id,),
    ).fetchone()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Reminder not found.",
        )
    return row


@router.get("/reminders")
def list_reminders(
    profile_id: str | None = Query(default=None),
    conn: sqlite3.Connection = Depends(get_db),
) -> list[dict[str, Any]]:
    """List reminders joined with profile info and server-computed next occurrence."""
    if profile_id and profile_id.strip():
        rows = conn.execute(
            f"{_REMINDER_SELECT_SQL} WHERE r.profile_id = ? "
            "ORDER BY r.is_active DESC, r.scheduled_at_iso ASC, r.rowid ASC",
            (profile_id.strip(),),
        ).fetchall()
    else:
        rows = conn.execute(
            f"{_REMINDER_SELECT_SQL} "
            "ORDER BY r.is_active DESC, r.scheduled_at_iso ASC, r.rowid ASC"
        ).fetchall()
    return [_serialize_reminder(row) for row in rows]


@router.post("/reminders", status_code=status.HTTP_201_CREATED)
def create_reminder(
    body: CreateReminderRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Create a family call reminder after validating profile, datetime, timezone, and enums."""
    profile_id = (body.profile_id or "").strip()
    profile = conn.execute(
        "SELECT id FROM family_profiles WHERE id = ?",
        (profile_id,),
    ).fetchone()
    if profile is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Family profile not found.",
        )

    title = _validate_title(body.title)
    tz_name = (body.timezone or DEFAULT_TIMEZONE).strip()
    resolve_tz(tz_name)
    scheduled_dt = parse_scheduled_datetime(body.scheduled_at_iso, tz_name)
    recurrence = _validate_recurrence(body.recurrence)
    channel_pref = _validate_channel_pref(body.channel_pref)
    notes = _validate_notes(body.notes)

    reminder_id = str(uuid.uuid4())
    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO reminders (
            id, profile_id, title, scheduled_at_iso, timezone,
            recurrence, channel_pref, notes, is_active, last_notified_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?)
        """,
        (
            reminder_id,
            profile_id,
            title,
            scheduled_dt.isoformat(),
            tz_name,
            recurrence,
            channel_pref,
            notes,
            now,
        ),
    )
    conn.commit()
    return _serialize_reminder(_fetch_reminder_row(conn, reminder_id))


@router.patch("/reminders/{reminder_id}")
def update_reminder(
    reminder_id: str,
    body: UpdateReminderRequest,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Update fields on an existing reminder."""
    existing = _fetch_reminder_row(conn, reminder_id)
    updates = body.model_dump(exclude_unset=True)
    if not updates:
        return _serialize_reminder(existing)

    title = existing["title"]
    if "title" in updates:
        title = _validate_title(updates["title"] or "")

    tz_name = existing["timezone"]
    if "timezone" in updates:
        tz_name = (updates["timezone"] or "").strip()
        resolve_tz(tz_name)

    scheduled_at_iso = existing["scheduled_at_iso"]
    if "scheduled_at_iso" in updates:
        if updates["scheduled_at_iso"] is None:
            raise ValueError("scheduled_at_iso must not be null.")
        scheduled_at_iso = parse_scheduled_datetime(
            str(updates["scheduled_at_iso"]), tz_name
        ).isoformat()
    elif "timezone" in updates:
        scheduled_at_iso = parse_scheduled_datetime(
            existing["scheduled_at_iso"], tz_name
        ).isoformat()

    recurrence = existing["recurrence"]
    if "recurrence" in updates:
        recurrence = _validate_recurrence(updates["recurrence"] or "")

    channel_pref = existing["channel_pref"]
    if "channel_pref" in updates:
        channel_pref = _validate_channel_pref(updates["channel_pref"] or "")

    notes = existing["notes"]
    if "notes" in updates:
        notes = _validate_notes(updates["notes"])

    is_active = existing["is_active"]
    if "is_active" in updates:
        if updates["is_active"] is None:
            raise ValueError("is_active must be a boolean.")
        is_active = 1 if updates["is_active"] else 0

    last_notified_at = existing["last_notified_at"]
    if "last_notified_at" in updates:
        last_notified_at = _validate_optional_iso(updates["last_notified_at"], tz_name)

    conn.execute(
        """
        UPDATE reminders
        SET title = ?, scheduled_at_iso = ?, timezone = ?, recurrence = ?,
            channel_pref = ?, notes = ?, is_active = ?, last_notified_at = ?
        WHERE id = ?
        """,
        (
            title,
            scheduled_at_iso,
            tz_name,
            recurrence,
            channel_pref,
            notes,
            is_active,
            last_notified_at,
            reminder_id,
        ),
    )
    conn.commit()
    return _serialize_reminder(_fetch_reminder_row(conn, reminder_id))


@router.delete("/reminders/{reminder_id}")
def delete_reminder(
    reminder_id: str,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Delete a reminder by ID."""
    existing = conn.execute(
        "SELECT id FROM reminders WHERE id = ?",
        (reminder_id,),
    ).fetchone()
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Reminder not found.",
        )
    conn.execute("DELETE FROM reminders WHERE id = ?", (reminder_id,))
    conn.commit()
    return {"deleted": True, "id": reminder_id}


@router.get("/reminders/{reminder_id}/calendar.ics")
def export_reminder_ics(
    reminder_id: str,
    conn: sqlite3.Connection = Depends(get_db),
) -> Response:
    """Export a reminder as a strict RFC 5545 .ics calendar file."""
    row = _fetch_reminder_row(conn, reminder_id)
    reminder_dict = dict(row)
    profile_dict = {
        "display_name": row["profile_display_name"],
        "language_code": row["profile_language_code"],
        "tone_pref": row["profile_tone_pref"],
    }
    ics_payload = build_reminder_ics(reminder_dict, profile_dict)
    filename = ics_filename(reminder_dict, profile_dict)
    return Response(
        content=ics_payload.encode("utf-8"),
        media_type="text/calendar; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


@router.post("/reminders/{reminder_id}/mark-notified")
def mark_reminder_notified(
    reminder_id: str,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Record that an open-tab notification was displayed for this reminder."""
    _fetch_reminder_row(conn, reminder_id)
    now = utc_now_iso()
    conn.execute(
        "UPDATE reminders SET last_notified_at = ? WHERE id = ?",
        (now, reminder_id),
    )
    conn.commit()
    return _serialize_reminder(_fetch_reminder_row(conn, reminder_id))

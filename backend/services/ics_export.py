"""Pure-stdlib RFC 5545 (.ics) generator and timezone helpers for call reminders."""

from __future__ import annotations

import re
from collections.abc import Mapping
from datetime import datetime, timedelta, timezone, tzinfo
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

DEFAULT_TIMEZONE = "Asia/Kolkata"
DEFAULT_DURATION_MINUTES = 15
DEFAULT_ALARM_OFFSET = "-PT10M"
ICS_PRODID = "-//GharLine//Family Call Reminders//EN"
MAX_ICS_LINE_OCTETS = 75

_FALLBACK_TIMEZONES: dict[str, tzinfo] = {
    "UTC": timezone.utc,
    "Asia/Kolkata": timezone(timedelta(hours=5, minutes=30), name="Asia/Kolkata"),
}

_NON_ASCII_SLUG_RE = re.compile(r"[^a-z0-9]+")
_NON_ALNUM_RE = re.compile(r"[^a-zA-Z0-9]+")
_CTRL_CHARS_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def resolve_tz(tz_name: str) -> tzinfo:
    """Validate and resolve an IANA timezone name with safe Windows fallback for IST/UTC."""
    cleaned = (tz_name or "").strip()
    if not cleaned or len(cleaned) > 64 or any(ch.isspace() for ch in cleaned):
        raise ValueError("Invalid IANA timezone.")
    if ".." in cleaned or cleaned.startswith("/"):
        raise ValueError("Invalid IANA timezone.")
    try:
        return ZoneInfo(cleaned)
    except (ZoneInfoNotFoundError, KeyError, ValueError):
        fallback = _FALLBACK_TIMEZONES.get(cleaned)
        if fallback is not None:
            return fallback
        raise ValueError(f"Unsupported or unknown timezone: {cleaned}") from None


def parse_scheduled_datetime(iso_str: str, tz_name: str = DEFAULT_TIMEZONE) -> datetime:
    """Parse an ISO-8601 datetime string (requiring date and time) in the target timezone."""
    tz = resolve_tz(tz_name)
    raw = (iso_str or "").strip()
    if not raw or ("T" not in raw and "t" not in raw and " " not in raw):
        raise ValueError("scheduled_at_iso must be a full ISO-8601 date and time.")

    try:
        parsed = datetime.fromisoformat(raw)
    except ValueError as exc:
        raise ValueError("scheduled_at_iso must be a valid ISO-8601 datetime.") from exc

    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=tz, microsecond=0)
    return parsed.astimezone(tz).replace(microsecond=0)


def compute_next_occurrence_iso(
    scheduled_at_iso: str,
    tz_name: str,
    recurrence: str,
    *,
    now: datetime | None = None,
) -> str:
    """Compute the next scheduled ISO-8601 timestamp in the reminder's timezone."""
    tz = resolve_tz(tz_name)
    start_dt = parse_scheduled_datetime(scheduled_at_iso, tz_name)
    if recurrence != "weekly":
        return start_dt.isoformat()

    ref_now = (now or datetime.now(timezone.utc)).astimezone(tz)
    if start_dt >= ref_now:
        return start_dt.isoformat()

    delta_days = (ref_now.date() - start_dt.date()).days
    weeks = max(0, delta_days // 7)
    candidate = start_dt + timedelta(days=weeks * 7)
    if candidate < ref_now:
        candidate = candidate + timedelta(days=7)
    return candidate.replace(microsecond=0).isoformat()


def escape_ics_text(value: str) -> str:
    """Escape text values strictly per RFC 5545 Section 3.3.11."""
    normalized = (value or "").replace("\r\n", "\n").replace("\r", "\n")
    normalized = _CTRL_CHARS_RE.sub("", normalized)
    return (
        normalized.replace("\\", "\\\\")
        .replace(";", "\\;")
        .replace(",", "\\,")
        .replace("\n", "\\n")
    )


def fold_ics_line(line: str, max_octets: int = MAX_ICS_LINE_OCTETS) -> str:
    """Fold a content line at max_octets without ever splitting a UTF-8 character."""
    if len(line.encode("utf-8")) <= max_octets:
        return line

    parts: list[str] = []
    current: list[str] = []
    current_octets = 0
    limit = max_octets

    for ch in line:
        ch_octets = len(ch.encode("utf-8"))
        if current and current_octets + ch_octets > limit:
            parts.append("".join(current))
            current = [ch]
            current_octets = ch_octets
            # Continuation lines carry a single leading space (1 octet).
            limit = max_octets - 1
        else:
            current.append(ch)
            current_octets += ch_octets

    if current:
        parts.append("".join(current))

    return "\r\n ".join(parts)


def format_ics_utc(dt: datetime) -> str:
    """Format a timezone-aware datetime as RFC 5545 UTC timestamp (YYYYMMDDTHHMMSSZ)."""
    return dt.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def _slugify_ascii(text: str, max_len: int = 40) -> str:
    slug = _NON_ASCII_SLUG_RE.sub("-", (text or "").lower()).strip("-")
    if len(slug) > max_len:
        slug = slug[:max_len].rstrip("-")
    return slug


def ics_filename(reminder: Mapping[str, Any], profile: Mapping[str, Any]) -> str:
    """Build a safe, ASCII-only attachment filename with zero path traversal characters."""
    display_name = str(profile.get("display_name") or "")
    title = str(reminder.get("title") or "")
    combined_slug = _slugify_ascii(f"{display_name} {title}", max_len=40)
    raw_id = _NON_ALNUM_RE.sub("", str(reminder.get("id") or "reminder")).lower()
    short_id = raw_id[:8] or "call"
    if not combined_slug:
        return f"gharline-reminder-{short_id}.ics"
    return f"gharline-{combined_slug}-{short_id}.ics"


def build_reminder_ics(
    reminder: Mapping[str, Any],
    profile: Mapping[str, Any],
    *,
    dtstamp: datetime | None = None,
) -> str:
    """Generate a strict RFC 5545 .ics calendar file for a GharLine call reminder."""
    reminder_id = _NON_ALNUM_RE.sub("-", str(reminder.get("id") or "reminder")).strip("-")
    if not reminder_id:
        reminder_id = "reminder"

    tz_name = str(reminder.get("timezone") or DEFAULT_TIMEZONE)
    start_dt = parse_scheduled_datetime(str(reminder.get("scheduled_at_iso") or ""), tz_name)
    end_dt = start_dt + timedelta(minutes=DEFAULT_DURATION_MINUTES)
    stamp_dt = dtstamp.astimezone(timezone.utc) if dtstamp is not None else datetime.now(timezone.utc)

    display_name = str(profile.get("display_name") or "Family member").strip()
    language_code = str(profile.get("language_code") or "").strip()
    tone_pref = str(profile.get("tone_pref") or "").strip().replace("_", " ")
    notes = str(reminder.get("notes") or "").strip()
    recurrence = str(reminder.get("recurrence") or "once").strip().lower()

    title = str(reminder.get("title") or "").strip() or f"Call {display_name}"

    desc_lines = [f"Family member: {display_name}"]
    if language_code or tone_pref:
        hint_parts = [p for p in (language_code, f"tone: {tone_pref}" if tone_pref else "") if p]
        desc_lines.append(f"Language / tone hint: {', '.join(hint_parts)}")
    if notes:
        desc_lines.append(f"Notes: {notes}")
    desc_lines.append(
        "GharLine call reminder (exported locally as an .ics calendar event; no background push server)."
    )
    description = "\n".join(desc_lines)
    alarm_desc = f"Upcoming call: {title}"

    raw_lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        f"PRODID:{ICS_PRODID}",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        "BEGIN:VEVENT",
        f"UID:gharline-{reminder_id}@local",
        f"DTSTAMP:{format_ics_utc(stamp_dt)}",
        f"DTSTART:{format_ics_utc(start_dt)}",
        f"DTEND:{format_ics_utc(end_dt)}",
    ]
    if recurrence == "weekly":
        raw_lines.append("RRULE:FREQ=WEEKLY")
    raw_lines.extend(
        [
            f"SUMMARY:{escape_ics_text(title)}",
            f"DESCRIPTION:{escape_ics_text(description)}",
            "BEGIN:VALARM",
            "ACTION:DISPLAY",
            f"TRIGGER:{DEFAULT_ALARM_OFFSET}",
            f"DESCRIPTION:{escape_ics_text(alarm_desc)}",
            "END:VALARM",
            "END:VEVENT",
            "END:VCALENDAR",
        ]
    )

    folded = [fold_ics_line(line) for line in raw_lines]
    return "\r\n".join(folded) + "\r\n"

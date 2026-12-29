"""Deterministic call-goal streak, household badge, and last_call_at calculations."""

from __future__ import annotations

import logging
import re
import sqlite3
from datetime import date, datetime, timedelta, timezone, tzinfo
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from backend.db import DEFAULT_PROFILE_ID, utc_now_iso

logger = logging.getLogger("gharline")

DEFAULT_TIMEZONE = "Asia/Kolkata"
DEFAULT_CALL_GOAL_DAYS = 2
MIN_CALL_GOAL_DAYS = 1
MAX_CALL_GOAL_DAYS = 30
COMEBACK_GAP_DAYS = 14
LAST_CALL_DEDUPE_SECONDS = 5.0

_IST = timezone(timedelta(hours=5, minutes=30), name="Asia/Kolkata")
_FALLBACK_TIMEZONES: dict[str, tzinfo] = {
    "Asia/Kolkata": _IST,
    "Asia/Calcutta": _IST,
    "UTC": timezone.utc,
}
_LOCAL_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

BADGE_SPECS: tuple[tuple[str, str, str], ...] = (
    ("first_ring", "First Ring", "Log your first call across the household."),
    ("regular", "Regular", "Reach a 5-goal call streak with any family member."),
    ("never_far", "Never Far", "Reach a 15-goal call streak with any family member."),
    ("promise_kept", "Promise Kept", "Resolve 5 open items after calls."),
    ("story_keeper", "Story Keeper", "Save 3 family stories."),
    ("full_house", "Full House", "Call every family member in the same Mon–Sun week."),
    ("comeback", "Comeback", "Reconnect after a gap of 14 days or more."),
)


def resolve_progress_tz(tz_name: str | None = DEFAULT_TIMEZONE) -> tuple[tzinfo, str]:
    """Resolve an IANA timezone with safe fallback when tzdata is unavailable."""
    cleaned = (tz_name or "").strip() or DEFAULT_TIMEZONE
    if len(cleaned) > 64 or any(ch.isspace() for ch in cleaned) or ".." in cleaned or cleaned.startswith("/"):
        logger.warning("Invalid timezone '%s'; falling back to %s.", cleaned, DEFAULT_TIMEZONE)
        return _IST, DEFAULT_TIMEZONE

    try:
        return ZoneInfo(cleaned), cleaned
    except (ZoneInfoNotFoundError, KeyError, ValueError):
        fallback = _FALLBACK_TIMEZONES.get(cleaned)
        if fallback is not None:
            return fallback, cleaned
        logger.warning(
            "Timezone '%s' unavailable; falling back to %s.", cleaned, DEFAULT_TIMEZONE
        )
        return _IST, DEFAULT_TIMEZONE


def validate_call_goal_days(value: Any) -> int:
    """Validate per-profile call cadence goal in days (integer 1..30)."""
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(
            f"call_goal_days must be an integer between {MIN_CALL_GOAL_DAYS} and {MAX_CALL_GOAL_DAYS}."
        )
    if not (MIN_CALL_GOAL_DAYS <= value <= MAX_CALL_GOAL_DAYS):
        raise ValueError(
            f"call_goal_days must be between {MIN_CALL_GOAL_DAYS} and {MAX_CALL_GOAL_DAYS}."
        )
    return value


def parse_iso_datetime(raw: str | None) -> datetime | None:
    """Parse an ISO-8601 timestamp into UTC-aware datetime, or None if invalid."""
    text = (raw or "").strip()
    if not text:
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def require_iso_datetime(raw: str) -> str:
    """Validate an ISO-8601 datetime string and return UTC ISO-8601 string."""
    text = (raw or "").strip()
    if "T" not in text and "t" not in text and " " not in text:
        raise ValueError("called_at must be a valid ISO-8601 date and time.")
    dt = parse_iso_datetime(text)
    if dt is None:
        raise ValueError("called_at must be a valid ISO-8601 date and time.")
    return dt.replace(microsecond=0).isoformat()


def parse_local_date(raw: str | None) -> date | None:
    """Parse a strict YYYY-MM-DD local date string, or return None if invalid."""
    text = (raw or "").strip()
    if not _LOCAL_DATE_RE.match(text):
        return None
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def require_local_date(raw: str, field_name: str = "date") -> str:
    """Validate a strict YYYY-MM-DD date string."""
    parsed = parse_local_date(raw)
    if parsed is None:
        raise ValueError(f"{field_name} must be a valid YYYY-MM-DD date.")
    return parsed.isoformat()


def local_date_for_timestamp(iso_ts: str, tz_info: tzinfo) -> date | None:
    """Convert an ISO-8601 timestamp to a local calendar date in tz_info."""
    dt = parse_iso_datetime(iso_ts)
    if dt is None:
        return None
    return dt.astimezone(tz_info).date()


def today_in_tz(tz_name: str | None = DEFAULT_TIMEZONE) -> date:
    """Return today's calendar date in the requested timezone."""
    tz_info, _ = resolve_progress_tz(tz_name)
    return datetime.now(timezone.utc).astimezone(tz_info).date()


def _profile_goal_days(row: sqlite3.Row | dict[str, Any]) -> int:
    keys = row.keys() if hasattr(row, "keys") else ()
    raw = row["call_goal_days"] if "call_goal_days" in keys else None
    if raw is None:
        return DEFAULT_CALL_GOAL_DAYS
    try:
        val = int(raw)
    except (TypeError, ValueError):
        return DEFAULT_CALL_GOAL_DAYS
    if MIN_CALL_GOAL_DAYS <= val <= MAX_CALL_GOAL_DAYS:
        return val
    return DEFAULT_CALL_GOAL_DAYS


def collect_profile_calls(
    conn: sqlite3.Connection,
    profile_row: sqlite3.Row | dict[str, Any],
    tz_info: tzinfo,
) -> tuple[list[date], int]:
    """Return (call_dates_per_event, total_calls) merging logs, applied debriefs, and legacy last_call_at."""
    profile_id = str(profile_row["id"])
    known_timestamps: list[datetime] = []
    call_dates: list[date] = []
    total_calls = 0

    log_rows = conn.execute(
        "SELECT called_at, local_date FROM call_logs WHERE profile_id = ?",
        (profile_id,),
    ).fetchall()
    for row in log_rows:
        dt = parse_iso_datetime(row["called_at"])
        if dt is not None:
            known_timestamps.append(dt)
        ld = parse_local_date(row["local_date"])
        if ld is None and dt is not None:
            ld = dt.astimezone(tz_info).date()
        if ld is not None:
            call_dates.append(ld)
            total_calls += 1

    debrief_rows = conn.execute(
        """
        SELECT applied_at, created_at FROM debriefs
        WHERE profile_id = ? AND status = 'applied'
        """,
        (profile_id,),
    ).fetchall()
    for row in debrief_rows:
        dt = parse_iso_datetime(row["applied_at"]) or parse_iso_datetime(row["created_at"])
        if dt is not None:
            known_timestamps.append(dt)
            call_dates.append(dt.astimezone(tz_info).date())
            total_calls += 1

    last_call_raw = profile_row["last_call_at"]
    last_dt = parse_iso_datetime(last_call_raw)
    if last_dt is not None:
        is_duplicate = any(
            abs((last_dt - seen_dt).total_seconds()) <= LAST_CALL_DEDUPE_SECONDS
            for seen_dt in known_timestamps
        )
        if not is_duplicate:
            call_dates.append(last_dt.astimezone(tz_info).date())
            total_calls += 1

    return call_dates, total_calls


def compute_goal_streak(
    all_call_dates: list[date],
    *,
    goal_days: int,
    today: date,
    total_calls: int | None = None,
) -> dict[str, Any]:
    """Compute N-day call goal streak and comeback flag from call dates."""
    goal = validate_call_goal_days(goal_days)
    unique_dates = sorted({d for d in all_call_dates if d <= today})
    effective_total = len(all_call_dates) if total_calls is None else int(total_calls)

    if not unique_dates:
        return {
            "goal_days": goal,
            "current": 0,
            "best": 0,
            "days_since_call": None,
            "last_call_date": None,
            "next_due_date": None,
            "is_overdue": False,
            "calls_in_current_window": 0,
            "goal_met_current_period": False,
            "unique_call_days": 0,
            "total_calls": effective_total,
            "call_dates": [],
            "_has_comeback": False,
        }

    streak = 1
    best = 1
    anchor = unique_dates[0]
    last = unique_dates[0]
    has_comeback = False

    for prev_d, d in zip(unique_dates, unique_dates[1:]):
        if (d - prev_d).days >= COMEBACK_GAP_DAYS:
            has_comeback = True
        if (d - last).days <= goal:
            if (d - anchor).days >= goal:
                streak += 1
                anchor = d
            last = d
        else:
            streak = 1
            anchor = d
            last = d
        if streak > best:
            best = streak

    days_since_call = (today - last).days
    is_overdue = days_since_call > goal
    goal_met_current_period = days_since_call <= goal
    current = 0 if is_overdue else streak
    next_due_date = last + timedelta(days=goal)
    calls_in_current_window = sum(
        1 for d in unique_dates if 0 <= (today - d).days <= goal
    )

    return {
        "goal_days": goal,
        "current": current,
        "best": best,
        "days_since_call": days_since_call,
        "last_call_date": last.isoformat(),
        "next_due_date": next_due_date.isoformat(),
        "is_overdue": is_overdue,
        "calls_in_current_window": calls_in_current_window,
        "goal_met_current_period": goal_met_current_period,
        "unique_call_days": len(unique_dates),
        "total_calls": effective_total,
        "call_dates": [d.isoformat() for d in unique_dates],
        "_has_comeback": has_comeback,
    }


def _strip_internal_streak_fields(streak: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in streak.items() if not k.startswith("_")}


def recompute_profile_last_call_at(
    conn: sqlite3.Connection,
    profile_id: str,
    *,
    commit: bool = False,
) -> str | None:
    """Recompute family_profiles.last_call_at from remaining call_logs and applied debriefs."""
    candidates: list[tuple[datetime, str]] = []

    for row in conn.execute(
        "SELECT called_at FROM call_logs WHERE profile_id = ?", (profile_id,)
    ).fetchall():
        raw = str(row["called_at"] or "").strip()
        dt = parse_iso_datetime(raw)
        if dt is not None:
            candidates.append((dt, raw))

    for row in conn.execute(
        """
        SELECT applied_at, created_at FROM debriefs
        WHERE profile_id = ? AND status = 'applied'
        """,
        (profile_id,),
    ).fetchall():
        raw = str(row["applied_at"] or row["created_at"] or "").strip()
        dt = parse_iso_datetime(raw)
        if dt is not None:
            candidates.append((dt, raw))

    new_last = max(candidates, key=lambda pair: pair[0])[1] if candidates else None
    now = utc_now_iso()
    conn.execute(
        "UPDATE family_profiles SET last_call_at = ?, updated_at = ? WHERE id = ?",
        (new_last, now, profile_id),
    )
    if commit:
        conn.commit()
    return new_last


def _resolve_target_profile_id(
    conn: sqlite3.Connection,
    profile_rows: list[sqlite3.Row],
    profile_id: str | None,
) -> str | None:
    if not profile_rows:
        return None
    available_ids = {str(r["id"]) for r in profile_rows}
    if profile_id and profile_id.strip():
        cleaned = profile_id.strip()
        if cleaned in available_ids:
            return cleaned
        return cleaned
    if DEFAULT_PROFILE_ID in available_ids:
        return DEFAULT_PROFILE_ID
    return str(profile_rows[0]["id"])


def compute_progress(
    conn: sqlite3.Connection,
    profile_id: str | None = None,
    tz_name: str = DEFAULT_TIMEZONE,
    *,
    today_override: date | None = None,
    prune_unearned: bool = False,
) -> dict[str, Any]:
    """Compute per-profile N-day streak and household-wide badges, syncing earned_badges."""
    tz_info, resolved_tz = resolve_progress_tz(tz_name)
    today = today_override or datetime.now(timezone.utc).astimezone(tz_info).date()

    profile_rows = conn.execute(
        "SELECT id, call_goal_days, last_call_at FROM family_profiles ORDER BY created_at ASC, rowid ASC"
    ).fetchall()
    profiles_count = len(profile_rows)
    target_profile_id = _resolve_target_profile_id(conn, profile_rows, profile_id)

    total_calls_household = 0
    best_streak_household = 0
    active_streak_household = 0
    any_comeback = False
    week_to_profiles: dict[tuple[int, int], set[str]] = {}
    selected_streak: dict[str, Any] | None = None

    for row in profile_rows:
        pid = str(row["id"])
        goal_days = _profile_goal_days(row)
        call_dates, total_calls = collect_profile_calls(conn, row, tz_info)
        total_calls_household += total_calls

        streak_info = compute_goal_streak(
            call_dates,
            goal_days=goal_days,
            today=today,
            total_calls=total_calls,
        )
        if streak_info["best"] > best_streak_household:
            best_streak_household = streak_info["best"]
        if streak_info["current"] > active_streak_household:
            active_streak_household = streak_info["current"]
        if streak_info["_has_comeback"]:
            any_comeback = True

        for d in set(call_dates):
            iso_key = (d.isocalendar().year, d.isocalendar().week)
            week_to_profiles.setdefault(iso_key, set()).add(pid)

        if pid == target_profile_id:
            selected_streak = streak_info

    if selected_streak is None:
        selected_streak = compute_goal_streak(
            [],
            goal_days=DEFAULT_CALL_GOAL_DAYS,
            today=today,
            total_calls=0,
        )

    resolved_items_household = int(
        conn.execute(
            "SELECT COUNT(*) FROM open_items WHERE status = 'resolved'"
        ).fetchone()[0]
    )
    stories_household = int(conn.execute("SELECT COUNT(*) FROM stories").fetchone()[0])
    max_profiles_in_week = max(
        (len(pids) for pids in week_to_profiles.values()), default=0
    )

    badge_evals: dict[str, tuple[bool, int, int]] = {
        "first_ring": (total_calls_household >= 1, total_calls_household, 1),
        "regular": (best_streak_household >= 5, best_streak_household, 5),
        "never_far": (best_streak_household >= 15, best_streak_household, 15),
        "promise_kept": (resolved_items_household >= 5, resolved_items_household, 5),
        "story_keeper": (stories_household >= 3, stories_household, 3),
        "full_house": (
            profiles_count > 0 and max_profiles_in_week == profiles_count,
            max_profiles_in_week,
            profiles_count,
        ),
        "comeback": (any_comeback, 1 if any_comeback else 0, 1),
    }

    stored_rows = conn.execute("SELECT badge_id, earned_at FROM earned_badges").fetchall()
    stored: dict[str, str] = {str(r["badge_id"]): str(r["earned_at"]) for r in stored_rows}
    now = utc_now_iso()
    db_changed = False

    badges: list[dict[str, Any]] = []
    for badge_id, name, rule in BADGE_SPECS:
        earned_now, current, target = badge_evals[badge_id]
        if earned_now:
            if badge_id not in stored:
                conn.execute(
                    "INSERT OR IGNORE INTO earned_badges (badge_id, earned_at) VALUES (?, ?)",
                    (badge_id, now),
                )
                stored[badge_id] = now
                db_changed = True
            earned = True
            earned_at: str | None = stored[badge_id]
        elif prune_unearned:
            if badge_id in stored:
                conn.execute("DELETE FROM earned_badges WHERE badge_id = ?", (badge_id,))
                del stored[badge_id]
                db_changed = True
            earned = False
            earned_at = None
        else:
            earned = badge_id in stored
            earned_at = stored.get(badge_id)

        badges.append(
            {
                "id": badge_id,
                "name": name,
                "rule": rule,
                "earned": earned,
                "earned_at": earned_at,
                "current": current,
                "target": target,
            }
        )

    if db_changed:
        conn.commit()

    return {
        "profile_id": target_profile_id if target_profile_id is not None else None,
        "timezone": resolved_tz,
        "today": today.isoformat(),
        "streak": _strip_internal_streak_fields(selected_streak),
        "badges": badges,
        "counts": {
            "total_calls_household": total_calls_household,
            "resolved_items_household": resolved_items_household,
            "stories_household": stories_household,
            "profiles_count": profiles_count,
            "best_streak_household": best_streak_household,
            "active_streak_household": active_streak_household,
        },
    }

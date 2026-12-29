"""Deterministic Layer 5 tests: v5 migration, RFC 5545 .ics export, and reminders API."""

from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfoNotFoundError

import pytest
from fastapi.testclient import TestClient

from backend.db import (
    DEFAULT_PROFILE_ID,
    _apply_v1,
    _apply_v2,
    _apply_v3,
    _apply_v4,
    _seed_default_profile,
    connect_db,
    get_schema_version,
    init_db,
)
from backend.main import app
from backend.services import ics_export


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_path = tmp_path / "gharline_l5.db"
    audio_dir = tmp_path / "audio_l5"
    uploads_dir = tmp_path / "uploads_l5"
    calls_dir = tmp_path / "calls_l5"
    for d in (audio_dir, uploads_dir, calls_dir):
        d.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("GHARLINE_DB_PATH", str(db_path))
    monkeypatch.setenv("GHARLINE_AUDIO_DIR", str(audio_dir))
    monkeypatch.setenv("GHARLINE_UPLOADS_DIR", str(uploads_dir))
    monkeypatch.setenv("GHARLINE_CALLS_DIR", str(calls_dir))
    monkeypatch.setenv("TTS_PROVIDER", "public")
    monkeypatch.setenv("SARVAM_API_KEY", "dummy-api-key-not-real")
    init_db(db_path)
    with TestClient(app) as tc:
        yield tc, db_path


def _unfold_ics(ics_text: str) -> list[str]:
    return ics_text.replace("\r\n ", "").split("\r\n")


def test_v4_to_v5_migration_is_idempotent_and_preserves_existing_rows(
    tmp_path: Path,
) -> None:
    db_file = tmp_path / "upgrade_v5.db"
    conn = connect_db(db_file)
    try:
        _apply_v1(conn)
        _apply_v2(conn)
        _apply_v3(conn)
        _apply_v4(conn)
        _seed_default_profile(conn)
        conn.execute(
            """
            INSERT INTO open_items (
                id, profile_id, title_en, item_kind, status, source_type, created_at
            ) VALUES ('oi-pre-v5', ?, 'Pre-v5 follow-up', 'follow_up', 'open', 'manual', '2026-12-27T00:00:00+00:00')
            """,
            (DEFAULT_PROFILE_ID,),
        )
        conn.commit()
        assert get_schema_version(conn) == 4
    finally:
        conn.close()

    assert init_db(db_file) == 8
    assert init_db(db_file) == 8

    conn = connect_db(db_file)
    try:
        assert get_schema_version(conn) == 8
        versions = [
            row[0]
            for row in conn.execute(
                "SELECT version FROM schema_migrations ORDER BY version"
            ).fetchall()
        ]
        assert versions == [1, 2, 3, 4, 5, 6, 7, 8]

        cols = {row[1] for row in conn.execute("PRAGMA table_info(reminders)").fetchall()}
        assert {
            "id",
            "profile_id",
            "title",
            "scheduled_at_iso",
            "timezone",
            "recurrence",
            "channel_pref",
            "notes",
            "is_active",
            "last_notified_at",
            "created_at",
        }.issubset(cols)

        indexes = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='reminders'"
            ).fetchall()
        }
        assert "idx_reminders_profile" in indexes

        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                """
                INSERT INTO reminders (
                    id, profile_id, title, scheduled_at_iso, recurrence, created_at
                ) VALUES ('bad-rec', ?, 'Call', '2027-01-03T19:00:00+05:30', 'daily', '2026-12-27T00:00:00+00:00')
                """,
                (DEFAULT_PROFILE_ID,),
            )

        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                """
                INSERT INTO reminders (
                    id, profile_id, title, scheduled_at_iso, channel_pref, created_at
                ) VALUES ('bad-ch', ?, 'Call', '2027-01-03T19:00:00+05:30', 'sms_push', '2026-12-27T00:00:00+00:00')
                """,
                (DEFAULT_PROFILE_ID,),
            )

        preserved = conn.execute(
            "SELECT title_en FROM open_items WHERE id = 'oi-pre-v5'"
        ).fetchone()
        assert preserved is not None and preserved["title_en"] == "Pre-v5 follow-up"
    finally:
        conn.close()


def test_build_reminder_ics_rfc5545_weekly_once_and_escaping() -> None:
    stamp = datetime(2026, 12, 27, 13, 0, 0, tzinfo=timezone.utc)
    weekly_rem = {
        "id": "rem-1234-abcd",
        "title": "Call Amma, ask; check\\bills",
        "scheduled_at_iso": "2027-01-03T19:00:00",
        "timezone": "Asia/Kolkata",
        "recurrence": "weekly",
        "notes": "Line 1, test; path\\dir\nLine 2: check BP tablets",
    }
    profile = {
        "display_name": "Amma",
        "language_code": "te-IN",
        "tone_pref": "warm_respectful",
    }

    ics_weekly = ics_export.build_reminder_ics(weekly_rem, profile, dtstamp=stamp)

    # Strict CRLF endings only (zero bare LF or bare CR)
    assert ics_weekly.endswith("\r\n")
    stripped = ics_weekly.replace("\r\n", "")
    assert "\n" not in stripped and "\r" not in stripped

    # Every physical line obeys 75-octet limit and stays valid UTF-8
    for phys_line in ics_weekly.split("\r\n"):
        assert len(phys_line.encode("utf-8")) <= 75

    unfolded = _unfold_ics(ics_weekly)
    assert "BEGIN:VCALENDAR" in unfolded
    assert "VERSION:2.0" in unfolded
    assert "PRODID:-//GharLine//Family Call Reminders//EN" in unfolded
    assert "CALSCALE:GREGORIAN" in unfolded
    assert "METHOD:PUBLISH" in unfolded
    assert "BEGIN:VEVENT" in unfolded
    assert "UID:gharline-rem-1234-abcd@local" in unfolded
    assert "DTSTAMP:20261227T130000Z" in unfolded
    # Sunday 19:00 IST (UTC+05:30) == Sunday 13:30 UTC; DTEND is +15 min
    assert "DTSTART:20270103T133000Z" in unfolded
    assert "DTEND:20270103T134500Z" in unfolded
    assert "RRULE:FREQ=WEEKLY" in unfolded
    assert "SUMMARY:Call Amma\\, ask\\; check\\\\bills" in unfolded

    desc_line = next(line for line in unfolded if line.startswith("DESCRIPTION:"))
    assert "te-IN" in desc_line
    assert "warm respectful" in desc_line
    assert "Line 1\\, test\\; path\\\\dir\\nLine 2: check BP tablets" in desc_line
    assert "no background push server" in desc_line

    assert "BEGIN:VALARM" in unfolded
    assert "ACTION:DISPLAY" in unfolded
    assert "TRIGGER:-PT10M" in unfolded
    assert "END:VALARM" in unfolded
    assert "END:VEVENT" in unfolded
    assert "END:VCALENDAR" in unfolded

    # Once recurrence omits RRULE
    once_rem = dict(weekly_rem, recurrence="once")
    ics_once = ics_export.build_reminder_ics(once_rem, profile, dtstamp=stamp)
    assert not any(line.startswith("RRULE:") for line in _unfold_ics(ics_once))


def test_ics_folding_utf8_safe_for_telugu_and_hindi() -> None:
    telugu_title = (
        "అమ్మకు ఆదివారం సాయంత్రం ఫోన్ చేసి ఆరోగ్యం, BP మందులు, కరెంట్ బిల్లు గురించి ప్రేమగా మాట్లాడాలి"
    )
    hindi_notes = (
        "माँ से रविवार शाम बात करनी है; बिजली का बिल, दवाई और डॉक्टर की अपॉइंटमेंट पूछनी है, और घर की खबर बतानी है।"
    )
    ics = ics_export.build_reminder_ics(
        {
            "id": "utf8-fold-test-01",
            "title": telugu_title,
            "scheduled_at_iso": "2027-01-03T19:00:00+05:30",
            "timezone": "Asia/Kolkata",
            "recurrence": "weekly",
            "notes": hindi_notes,
        },
        {"display_name": "అమ్మ", "language_code": "te-IN", "tone_pref": "warm_respectful"},
    )

    # Confirm folded lines obey RFC 5545 75-octet limit and remain valid UTF-8
    physical_lines = ics.split("\r\n")
    assert any(line.startswith(" ") for line in physical_lines), "Expected long Indic line to fold"
    for phys in physical_lines:
        raw = phys.encode("utf-8")
        assert len(raw) <= 75
        assert raw.decode("utf-8") == phys

    # Confirm unfolding reconstructs exact original Telugu & Hindi strings losslessly
    unfolded = _unfold_ics(ics)
    summary_line = next(line for line in unfolded if line.startswith("SUMMARY:"))
    desc_line = next(line for line in unfolded if line.startswith("DESCRIPTION:"))
    assert summary_line == f"SUMMARY:{ics_export.escape_ics_text(telugu_title)}"
    assert ics_export.escape_ics_text(hindi_notes) in desc_line


def test_ics_filename_ascii_safe_and_timezone_helpers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Non-ASCII name + traversal characters -> pure ASCII filename
    fname = ics_export.ics_filename(
        {"id": "a1b2c3d4-9999", "title": "../../etc/passwd\r\n\"evil\""},
        {"display_name": "అమ్మ"},
    )
    assert fname.isascii()
    assert fname.endswith(".ics")
    assert ".." not in fname
    assert "/" not in fname and "\\" not in fname
    assert '"' not in fname and "\r" not in fname and "\n" not in fname

    pure_indic = ics_export.ics_filename(
        {"id": "ff00aa11-2222", "title": "ఆదివారం ఫోన్"},
        {"display_name": "అమ్మ"},
    )
    assert pure_indic == "gharline-reminder-ff00aa11.ics"

    # Weekly next occurrence advances past timestamps while preserving IST wall-clock time
    now_after = datetime(2026, 12, 27, 13, 35, 0, tzinfo=timezone.utc)  # 19:05 IST
    next_occ = ics_export.compute_next_occurrence_iso(
        "2026-12-20T19:00:00+05:30",
        "Asia/Kolkata",
        "weekly",
        now=now_after,
    )
    assert next_occ == "2027-01-03T19:00:00+05:30"

    once_occ = ics_export.compute_next_occurrence_iso(
        "2026-12-20T19:00:00+05:30",
        "Asia/Kolkata",
        "once",
        now=now_after,
    )
    assert once_occ == "2026-12-20T19:00:00+05:30"

    # Fallback when tzdata/ZoneInfo is unavailable on minimal Windows installs
    def _missing_zone(_key: str):
        raise ZoneInfoNotFoundError("no tzdata")

    monkeypatch.setattr(ics_export, "ZoneInfo", _missing_zone)
    ist = ics_export.resolve_tz("Asia/Kolkata")
    assert datetime(2027, 1, 3, 19, 0, tzinfo=ist).astimezone(timezone.utc).hour == 13
    assert datetime(2027, 1, 3, 19, 0, tzinfo=ist).astimezone(timezone.utc).minute == 30
    assert ics_export.resolve_tz("UTC") == timezone.utc
    with pytest.raises(ValueError, match="Unsupported or unknown timezone"):
        ics_export.resolve_tz("Mars/Olympus")


def test_reminders_crud_validation_ics_headers_and_cascade(
    client: tuple[TestClient, Path],
) -> None:
    tc, _db_path = client

    # Missing profile -> 404
    missing_prof = tc.post(
        "/api/reminders",
        json={
            "profile_id": "nonexistent-profile-id",
            "title": "Call Amma",
            "scheduled_at_iso": "2027-01-03T19:00:00",
        },
    )
    assert missing_prof.status_code == 404

    # Invalid datetime, date-only, timezone, recurrence, channel_pref, empty title -> 400
    bad_payloads = [
        {"scheduled_at_iso": "not-a-date"},
        {"scheduled_at_iso": "2027-01-03"},
        {"timezone": "Invalid/Nowhere"},
        {"recurrence": "daily"},
        {"channel_pref": "web_push"},
        {"title": "   "},
    ]
    for override in bad_payloads:
        payload = {
            "profile_id": DEFAULT_PROFILE_ID,
            "title": "Sunday call",
            "scheduled_at_iso": "2027-01-03T19:00:00",
        }
        payload.update(override)
        res = tc.post("/api/reminders", json=payload)
        assert res.status_code == 400, f"Expected 400 for {override}, got {res.status_code}: {res.text}"

    # Create weekly IST reminder for Amma (201)
    created = tc.post(
        "/api/reminders",
        json={
            "profile_id": DEFAULT_PROFILE_ID,
            "title": "Call Amma — ఆదివారం మాట్లాడాలి",
            "scheduled_at_iso": "2027-01-03T19:00:00",
            "notes": "Ask about BP tablets, electricity bill; say hello to everyone.",
        },
    )
    assert created.status_code == 201
    rem = created.json()
    rem_id = rem["id"]
    assert rem["profile_id"] == DEFAULT_PROFILE_ID
    assert rem["display_name"] == "Amma"
    assert rem["language_code"] == "te-IN"
    assert rem["timezone"] == "Asia/Kolkata"
    assert rem["recurrence"] == "weekly"
    assert rem["channel_pref"] == "ics_calendar"
    assert rem["is_active"] is True
    assert rem["last_notified_at"] is None
    assert rem["scheduled_at_iso"] == "2027-01-03T19:00:00+05:30"
    assert rem["next_occurrence_iso"] == "2027-01-03T19:00:00+05:30"
    assert rem["ics_url"] == f"/api/reminders/{rem_id}/calendar.ics"

    # Second profile to verify filtering + profile delete cascade
    nanna = tc.post(
        "/api/profiles",
        json={"display_name": "Nanna", "relationship": "Father", "language_code": "te-IN"},
    ).json()
    nanna_rem = tc.post(
        "/api/reminders",
        json={
            "profile_id": nanna["id"],
            "title": "Call Nanna",
            "scheduled_at_iso": "2027-01-04T20:00:00",
            "recurrence": "once",
            "channel_pref": "in_app_notice",
        },
    ).json()

    all_rems = tc.get("/api/reminders").json()
    assert len(all_rems) == 2
    amma_only = tc.get(f"/api/reminders?profile_id={DEFAULT_PROFILE_ID}").json()
    assert [r["id"] for r in amma_only] == [rem_id]

    # Export .ics headers + RFC 5545 content
    ics_resp = tc.get(f"/api/reminders/{rem_id}/calendar.ics")
    assert ics_resp.status_code == 200
    assert ics_resp.headers["content-type"].startswith("text/calendar")
    assert "utf-8" in ics_resp.headers["content-type"].lower()
    disp = ics_resp.headers["content-disposition"]
    assert disp.startswith('attachment; filename="gharline-')
    assert disp.endswith('.ics"')
    ics_text = ics_resp.content.decode("utf-8")
    assert "DTSTART:20270103T133000Z\r\n" in ics_text
    assert "DTEND:20270103T134500Z\r\n" in ics_text
    assert "RRULE:FREQ=WEEKLY\r\n" in ics_text
    assert "BEGIN:VALARM\r\n" in ics_text

    # mark-notified sets UTC timestamp
    notified = tc.post(f"/api/reminders/{rem_id}/mark-notified")
    assert notified.status_code == 200
    ts = notified.json()["last_notified_at"]
    assert ts is not None and ts.endswith("+00:00")

    # PATCH updates fields cleanly
    patched = tc.patch(
        f"/api/reminders/{rem_id}",
        json={
            "title": "Call Amma Sunday evening",
            "scheduled_at_iso": "2027-01-03T19:30:00",
            "recurrence": "once",
            "channel_pref": "in_app_notice",
            "is_active": False,
            "last_notified_at": "2027-01-03T19:31:00+05:30",
        },
    )
    assert patched.status_code == 200
    p = patched.json()
    assert p["title"] == "Call Amma Sunday evening"
    assert p["scheduled_at_iso"] == "2027-01-03T19:30:00+05:30"
    assert p["recurrence"] == "once"
    assert p["channel_pref"] == "in_app_notice"
    assert p["is_active"] is False
    assert p["last_notified_at"] == "2027-01-03T19:31:00+05:30"

    # Delete reminder
    deleted = tc.delete(f"/api/reminders/{rem_id}")
    assert deleted.status_code == 200
    assert deleted.json() == {"deleted": True, "id": rem_id}
    assert tc.delete(f"/api/reminders/{rem_id}").status_code == 404
    assert tc.get(f"/api/reminders/{rem_id}/calendar.ics").status_code == 404
    assert tc.post(f"/api/reminders/{rem_id}/mark-notified").status_code == 404

    # Deleting Nanna's profile cascades to delete Nanna's reminder
    assert tc.get(f"/api/reminders?profile_id={nanna['id']}").json()[0]["id"] == nanna_rem["id"]
    assert tc.delete(f"/api/profiles/{nanna['id']}").status_code == 200
    assert tc.get(f"/api/reminders?profile_id={nanna['id']}").json() == []

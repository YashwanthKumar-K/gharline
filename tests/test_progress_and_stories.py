"""Deterministic Phase 1 tests: migration v7, N-day streaks, badges, call logs, and stories."""

from __future__ import annotations

import json
import sqlite3
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.db import (
    DEFAULT_PROFILE_ID,
    _apply_v1,
    _apply_v2,
    _apply_v3,
    _apply_v4,
    _apply_v5,
    _apply_v6,
    connect_db,
    get_schema_version,
    init_db,
)
from backend.main import app
from backend.progress import (
    compute_goal_streak,
    compute_progress,
    resolve_progress_tz,
)


@pytest.fixture()
def client_and_db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_path = tmp_path / "gharline_v7.db"
    audio_dir = tmp_path / "audio_v7"
    audio_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("GHARLINE_DB_PATH", str(db_path))
    monkeypatch.setenv("GHARLINE_AUDIO_DIR", str(audio_dir))
    init_db(db_path)
    with TestClient(app) as tc:
        yield tc, db_path


def _insert_call_log(
    conn: sqlite3.Connection,
    log_id: str,
    profile_id: str,
    called_at: str,
    local_date: str,
    note: str = "",
) -> None:
    conn.execute(
        """
        INSERT INTO call_logs (id, profile_id, called_at, local_date, note, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (log_id, profile_id, called_at, local_date, note, called_at),
    )


def _insert_debrief(
    conn: sqlite3.Connection,
    debrief_id: str,
    profile_id: str,
    *,
    status: str = "applied",
    applied_at: str | None = "2026-12-20T10:00:00+00:00",
    created_at: str = "2026-12-20T10:00:00+00:00",
) -> None:
    conn.execute(
        """
        INSERT INTO debriefs (
            id, profile_id, input_kind, source, status, raw_input, summary_en,
            created_at, applied_at
        ) VALUES (?, ?, 'text', 'manual_text', ?, 'Talked', 'Good call', ?, ?)
        """,
        (debrief_id, profile_id, status, created_at, applied_at),
    )


def _badge_map(progress: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {b["id"]: b for b in progress["badges"]}


def test_migration_v6_to_v7_idempotent_check_and_cascade(tmp_path: Path) -> None:
    db_file = tmp_path / "v6_to_v7.db"
    conn = connect_db(db_file)
    try:
        _apply_v1(conn)
        _apply_v2(conn)
        _apply_v3(conn)
        _apply_v4(conn)
        _apply_v5(conn)
        _apply_v6(conn)
        conn.execute(
            """
            INSERT INTO family_profiles (
                id, display_name, relationship, language_code, tone_pref,
                preferred_speaker, memory_snippets_json, is_sample, created_at, updated_at
            ) VALUES (?, 'Amma', 'Mother', 'te-IN', 'warm_respectful',
                      'kavitha_te_conversation', '[]', 1,
                      '2026-12-25T00:00:00+00:00', '2026-12-25T00:00:00+00:00')
            """,
            (DEFAULT_PROFILE_ID,),
        )
        conn.commit()
        assert get_schema_version(conn) == 6
    finally:
        conn.close()

    assert init_db(db_file) == 8
    assert init_db(db_file) == 8

    conn = connect_db(db_file)
    try:
        assert get_schema_version(conn) == 8
        cols = {
            row[1] for row in conn.execute("PRAGMA table_info(family_profiles)").fetchall()
        }
        assert "call_goal_days" in cols
        amma = conn.execute(
            "SELECT display_name, call_goal_days FROM family_profiles WHERE id = ?",
            (DEFAULT_PROFILE_ID,),
        ).fetchone()
        assert amma is not None and amma["display_name"] == "Amma"
        assert amma["call_goal_days"] == 2

        # SQLite CHECK constraint enforces 1..30.
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "UPDATE family_profiles SET call_goal_days = 0 WHERE id = ?",
                (DEFAULT_PROFILE_ID,),
            )
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "UPDATE family_profiles SET call_goal_days = 31 WHERE id = ?",
                (DEFAULT_PROFILE_ID,),
            )
        conn.rollback()

        tables = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            ).fetchall()
        }
        assert {"call_logs", "stories", "earned_badges", "daily_nudges"}.issubset(tables)

        versions = [
            row[0]
            for row in conn.execute(
                "SELECT version FROM schema_migrations ORDER BY version"
            ).fetchall()
        ]
        assert versions == [1, 2, 3, 4, 5, 6, 7, 8]

        _insert_call_log(
            conn, "cl1", DEFAULT_PROFILE_ID, "2026-12-25T10:00:00+00:00", "2026-12-25"
        )
        conn.execute(
            """
            INSERT INTO stories (id, profile_id, question, answer, story_date, created_at, updated_at)
            VALUES ('st1', ?, 'First home?', 'Guntur house.', '2026-12-25',
                    '2026-12-25T10:00:00+00:00', '2026-12-25T10:00:00+00:00')
            """,
            (DEFAULT_PROFILE_ID,),
        )
        conn.execute(
            """
            INSERT INTO daily_nudges (profile_id, nudge_date, nudge, opener, model_id, created_at)
            VALUES (?, '2026-12-25', 'Say hi', 'How are you?', 'sarvam-105b',
                    '2026-12-25T10:00:00+00:00')
            """,
            (DEFAULT_PROFILE_ID,),
        )
        conn.commit()

        conn.execute("DELETE FROM family_profiles WHERE id = ?", (DEFAULT_PROFILE_ID,))
        conn.commit()
        for tbl in ("call_logs", "stories", "daily_nudges"):
            assert conn.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0] == 0
    finally:
        conn.close()


def test_streak_math_n1_n2_n3_early_gaps_duplicates_and_comeback() -> None:
    d0 = date(2026, 12, 1)

    # Empty history.
    empty = compute_goal_streak([], goal_days=2, today=d0)
    assert empty["current"] == 0
    assert empty["best"] == 0
    assert empty["days_since_call"] is None
    assert empty["last_call_date"] is None
    assert empty["next_due_date"] is None
    assert empty["is_overdue"] is False
    assert empty["goal_met_current_period"] is False
    assert empty["calls_in_current_window"] == 0
    assert empty["unique_call_days"] == 0
    assert empty["total_calls"] == 0
    assert empty["_has_comeback"] is False

    # N=2, calling daily for 5 days (d0..d4) increments at most once per 2-day period: d0(1), d2(2), d4(3).
    daily_5 = [d0 + timedelta(days=i) for i in range(5)]
    res_daily = compute_goal_streak(daily_5, goal_days=2, today=d0 + timedelta(days=4))
    assert res_daily["current"] == 3
    assert res_daily["best"] == 3
    assert res_daily["unique_call_days"] == 5
    assert res_daily["total_calls"] == 5
    assert res_daily["next_due_date"] == (d0 + timedelta(days=6)).isoformat()
    assert res_daily["goal_met_current_period"] is True
    assert res_daily["is_overdue"] is False
    assert res_daily["calls_in_current_window"] == 3  # d2, d3, d4 within [today-2, today]

    # N=2, multiple calls on same day count once for streak; future dates ignored.
    duped = [d0, d0, d0, d0 + timedelta(days=2), d0 + timedelta(days=2), d0 + timedelta(days=10)]
    res_dup = compute_goal_streak(duped, goal_days=2, today=d0 + timedelta(days=2))
    assert res_dup["current"] == 2
    assert res_dup["best"] == 2
    assert res_dup["unique_call_days"] == 2
    assert res_dup["call_dates"] == [d0.isoformat(), (d0 + timedelta(days=2)).isoformat()]

    # N=2, gap == N keeps & increments; today - last == N keeps current; today - last == N+1 resets current=0 while best stays.
    exact_gap = [d0, d0 + timedelta(days=2), d0 + timedelta(days=4)]
    assert compute_goal_streak(exact_gap, goal_days=2, today=d0 + timedelta(days=6))["current"] == 3
    assert compute_goal_streak(exact_gap, goal_days=2, today=d0 + timedelta(days=6))["is_overdue"] is False
    broken = compute_goal_streak(exact_gap, goal_days=2, today=d0 + timedelta(days=7))
    assert broken["current"] == 0
    assert broken["best"] == 3
    assert broken["days_since_call"] == 3
    assert broken["is_overdue"] is True
    assert broken["goal_met_current_period"] is False

    # N=2, gap == N+1 (3 days) resets streak to 1 while preserving best.
    reset_mid = [d0, d0 + timedelta(days=2), d0 + timedelta(days=4), d0 + timedelta(days=7)]
    res_reset = compute_goal_streak(reset_mid, goal_days=2, today=d0 + timedelta(days=7))
    assert res_reset["current"] == 1
    assert res_reset["best"] == 3

    # N=3, calling early (d0, d1, d4) keeps chain alive and increments once at d4.
    n3_early = [d0, d0 + timedelta(days=1), d0 + timedelta(days=4)]
    res_n3 = compute_goal_streak(n3_early, goal_days=3, today=d0 + timedelta(days=4))
    assert res_n3["current"] == 2
    assert res_n3["best"] == 2
    assert res_n3["next_due_date"] == (d0 + timedelta(days=7)).isoformat()

    # N=1 daily streak vs gap 2 reset.
    n1_ok = [d0, d0 + timedelta(days=1), d0 + timedelta(days=2)]
    assert compute_goal_streak(n1_ok, goal_days=1, today=d0 + timedelta(days=2))["current"] == 3
    n1_gap = [d0, d0 + timedelta(days=1), d0 + timedelta(days=3)]
    res_n1_gap = compute_goal_streak(n1_gap, goal_days=1, today=d0 + timedelta(days=3))
    assert res_n1_gap["current"] == 1
    assert res_n1_gap["best"] == 2

    # Comeback boundary: gap 13 -> False, gap 14 -> True.
    assert compute_goal_streak([d0, d0 + timedelta(days=13)], goal_days=2, today=d0 + timedelta(days=13))["_has_comeback"] is False
    assert compute_goal_streak([d0, d0 + timedelta(days=14)], goal_days=2, today=d0 + timedelta(days=14))["_has_comeback"] is True


def test_effective_calls_dedupe_and_timezone_boundaries(tmp_path: Path) -> None:
    db_file = tmp_path / "tz_dedupe.db"
    init_db(db_file)
    conn = connect_db(db_file)
    try:
        # Unknown tz falls back cleanly to Asia/Kolkata without raising.
        _, resolved = resolve_progress_tz("Invalid/ZoneName")
        assert resolved == "Asia/Kolkata"
        _, resolved_utc = resolve_progress_tz("UTC")
        assert resolved_utc == "UTC"

        # Applied debrief at 2026-12-25T19:00:00+00:00 is Dec 25 in UTC, Dec 26 00:30 in IST.
        _insert_debrief(
            conn,
            "d1",
            DEFAULT_PROFILE_ID,
            status="applied",
            applied_at="2026-12-25T19:00:00+00:00",
            created_at="2026-12-25T19:00:00+00:00",
        )
        # Draft debrief must NOT count.
        _insert_debrief(
            conn,
            "d_draft",
            DEFAULT_PROFILE_ID,
            status="draft",
            applied_at=None,
            created_at="2026-12-24T10:00:00+00:00",
        )
        # last_call_at within 5 seconds of applied debrief must NOT double-count.
        conn.execute(
            "UPDATE family_profiles SET last_call_at = ? WHERE id = ?",
            ("2026-12-25T19:00:04+00:00", DEFAULT_PROFILE_ID),
        )
        # Manual call_log on same IST day (2026-12-26) adds to total_calls, NOT unique_call_days in IST.
        _insert_call_log(
            conn, "c1", DEFAULT_PROFILE_ID, "2026-12-26T04:00:00+00:00", "2026-12-26"
        )
        conn.commit()

        p_utc = compute_progress(
            conn, DEFAULT_PROFILE_ID, "UTC", today_override=date(2026, 12, 26)
        )
        assert p_utc["timezone"] == "UTC"
        assert p_utc["streak"]["total_calls"] == 2
        assert p_utc["streak"]["unique_call_days"] == 2
        assert p_utc["streak"]["call_dates"] == ["2026-12-25", "2026-12-26"]

        p_ist = compute_progress(
            conn, DEFAULT_PROFILE_ID, "Asia/Kolkata", today_override=date(2026, 12, 26)
        )
        assert p_ist["timezone"] == "Asia/Kolkata"
        assert p_ist["streak"]["total_calls"] == 2
        assert p_ist["streak"]["unique_call_days"] == 1
        assert p_ist["streak"]["call_dates"] == ["2026-12-26"]

        # Legacy last_call_at > 5s away IS counted.
        conn.execute(
            "UPDATE family_profiles SET last_call_at = ? WHERE id = ?",
            ("2026-12-20T10:00:00+00:00", DEFAULT_PROFILE_ID),
        )
        conn.commit()
        p_legacy = compute_progress(
            conn, DEFAULT_PROFILE_ID, "UTC", today_override=date(2026, 12, 26)
        )
        assert p_legacy["streak"]["total_calls"] == 3
        assert "2026-12-20" in p_legacy["streak"]["call_dates"]
    finally:
        conn.close()


def test_all_seven_badges_boundaries_and_persistence_vs_prune(
    client_and_db: tuple[TestClient, Path],
) -> None:
    client, db_path = client_and_db

    # Empty roster edge case.
    conn = connect_db(db_path)
    try:
        # Check exact ProgressResponse shape.
        p0 = compute_progress(conn, DEFAULT_PROFILE_ID, "Asia/Kolkata", today_override=date(2026, 12, 1))
        assert set(p0.keys()) == {"profile_id", "timezone", "today", "streak", "badges", "counts"}
        assert set(p0["streak"].keys()) == {
            "goal_days",
            "current",
            "best",
            "days_since_call",
            "last_call_date",
            "next_due_date",
            "is_overdue",
            "calls_in_current_window",
            "goal_met_current_period",
            "unique_call_days",
            "total_calls",
            "call_dates",
        }
        assert set(p0["counts"].keys()) == {
            "total_calls_household",
            "resolved_items_household",
            "stories_household",
            "profiles_count",
            "best_streak_household",
            "active_streak_household",
        }
        assert [b["id"] for b in p0["badges"]] == [
            "first_ring",
            "regular",
            "never_far",
            "promise_kept",
            "story_keeper",
            "full_house",
            "comeback",
        ]
        assert all(b["earned"] is False for b in p0["badges"])

        # Add a second profile (Nanna).
        nanna = client.post(
            "/api/profiles",
            json={
                "display_name": "Nanna",
                "relationship": "Father",
                "language_code": "hi-IN",
                "call_goal_days": 2,
            },
        ).json()
        assert nanna["call_goal_days"] == 2

        # 4 goals -> regular NOT earned; 5th goal -> regular earned!
        d0 = date(2026, 11, 1)
        for i in range(4):
            d = d0 + timedelta(days=i * 2)
            _insert_call_log(
                conn, f"r{i}", DEFAULT_PROFILE_ID, f"{d.isoformat()}T09:00:00+00:00", d.isoformat()
            )
        conn.commit()
        p4 = compute_progress(conn, DEFAULT_PROFILE_ID, "UTC", today_override=d0 + timedelta(days=6))
        assert _badge_map(p4)["first_ring"]["earned"] is True
        assert _badge_map(p4)["regular"]["earned"] is False
        assert _badge_map(p4)["regular"]["current"] == 4
        assert _badge_map(p4)["regular"]["target"] == 5

        d4 = d0 + timedelta(days=8)
        _insert_call_log(
            conn, "r4", DEFAULT_PROFILE_ID, f"{d4.isoformat()}T09:00:00+00:00", d4.isoformat()
        )
        conn.commit()
        p5 = compute_progress(conn, DEFAULT_PROFILE_ID, "UTC", today_override=d4)
        assert _badge_map(p5)["regular"]["earned"] is True
        assert _badge_map(p5)["regular"]["earned_at"] is not None

        # Streak breaks when time advances past N days, BUT earned badge stays earned!
        p_later = compute_progress(
            conn, DEFAULT_PROFILE_ID, "UTC", today_override=d4 + timedelta(days=10)
        )
        assert p_later["streak"]["current"] == 0
        assert p_later["streak"]["is_overdue"] is True
        assert _badge_map(p_later)["regular"]["earned"] is True

        # 14 goals -> never_far NOT earned; 15th goal -> never_far earned!
        for i in range(5, 14):
            d = d0 + timedelta(days=i * 2)
            _insert_call_log(
                conn, f"r{i}", DEFAULT_PROFILE_ID, f"{d.isoformat()}T09:00:00+00:00", d.isoformat()
            )
        conn.commit()
        p14 = compute_progress(conn, DEFAULT_PROFILE_ID, "UTC", today_override=d0 + timedelta(days=26))
        assert _badge_map(p14)["never_far"]["earned"] is False
        assert _badge_map(p14)["never_far"]["current"] == 14

        d14 = d0 + timedelta(days=28)
        _insert_call_log(
            conn, "r14", DEFAULT_PROFILE_ID, f"{d14.isoformat()}T09:00:00+00:00", d14.isoformat()
        )
        conn.commit()
        p15 = compute_progress(conn, DEFAULT_PROFILE_ID, "UTC", today_override=d14)
        assert _badge_map(p15)["never_far"]["earned"] is True

        # Full House across Sun (2026-12-27) & Mon (2026-12-28) -> NOT earned (1/2).
        _insert_call_log(
            conn, "fh_a", DEFAULT_PROFILE_ID, "2026-12-27T10:00:00+00:00", "2026-12-27"
        )
        _insert_call_log(
            conn, "fh_b", nanna["id"], "2026-12-28T10:00:00+00:00", "2026-12-28"
        )
        conn.commit()
        p_diff_week = compute_progress(conn, DEFAULT_PROFILE_ID, "UTC", today_override=date(2026, 12, 28))
        fh = _badge_map(p_diff_week)["full_house"]
        assert fh["earned"] is False
        assert fh["current"] == 1
        assert fh["target"] == 2

        # Same ISO week across year boundary: Mon 2026-12-28 (Nanna) & Sun 2027-01-03 (Amma) -> earned (2/2)!
        _insert_call_log(
            conn, "fh_c", DEFAULT_PROFILE_ID, "2027-01-03T10:00:00+00:00", "2027-01-03"
        )
        conn.commit()
        p_same_week = compute_progress(conn, DEFAULT_PROFILE_ID, "UTC", today_override=date(2027, 1, 3))
        fh2 = _badge_map(p_same_week)["full_house"]
        assert fh2["earned"] is True
        assert fh2["current"] == 2
        assert fh2["target"] == 2

        # Comeback check: Amma had calls up to 2026-11-29 (d14), then 2026-12-27 (gap 28 >= 14).
        assert _badge_map(p_same_week)["comeback"]["earned"] is True
        assert _badge_map(p_same_week)["comeback"]["current"] == 1
        assert _badge_map(p_same_week)["comeback"]["target"] == 1
    finally:
        conn.close()

    # Promise Kept: 4 resolved -> False, 5 resolved -> True, move back to open -> pruned!
    item_ids = []
    for i in range(5):
        item = client.post(
            "/api/open-items",
            json={"profile_id": DEFAULT_PROFILE_ID, "title_en": f"Item {i}"},
        ).json()
        item_ids.append(item["id"])
    for iid in item_ids[:4]:
        client.patch(f"/api/open-items/{iid}", json={"status": "resolved"})
    pk4 = _badge_map(client.get(f"/api/progress?profile_id={DEFAULT_PROFILE_ID}").json())["promise_kept"]
    assert pk4["earned"] is False and pk4["current"] == 4

    client.patch(f"/api/open-items/{item_ids[4]}", json={"status": "resolved"})
    pk5 = _badge_map(client.get(f"/api/progress?profile_id={DEFAULT_PROFILE_ID}").json())["promise_kept"]
    assert pk5["earned"] is True and pk5["current"] == 5

    # Undo 5th resolved item -> deferred prunes promise_kept!
    client.patch(f"/api/open-items/{item_ids[4]}", json={"status": "deferred"})
    pk_pruned = _badge_map(client.get(f"/api/progress?profile_id={DEFAULT_PROFILE_ID}").json())["promise_kept"]
    assert pk_pruned["earned"] is False and pk_pruned["earned_at"] is None


def test_call_log_undo_restores_last_call_at_and_prunes_badges(
    client_and_db: tuple[TestClient, Path],
) -> None:
    client, db_path = client_and_db

    # Log first call -> earns first_ring and sets last_call_at.
    r1 = client.post(
        "/api/call-logs",
        json={
            "profile_id": DEFAULT_PROFILE_ID,
            "called_at": "2026-12-10T08:00:00+00:00",
            "tz": "Asia/Kolkata",
            "note": "Morning check-in",
        },
    )
    assert r1.status_code == 201
    log1 = r1.json()["call_log"]
    assert log1["local_date"] == "2026-12-10"
    assert _badge_map(r1.json()["progress"])["first_ring"]["earned"] is True

    # Log second call 14 days later -> earns comeback and updates last_call_at.
    r2 = client.post(
        "/api/call-logs",
        json={
            "profile_id": DEFAULT_PROFILE_ID,
            "called_at": "2026-12-24T08:00:00+00:00",
            "tz": "Asia/Kolkata",
        },
    )
    assert r2.status_code == 201
    log2 = r2.json()["call_log"]
    assert _badge_map(r2.json()["progress"])["comeback"]["earned"] is True

    # Backdated log does not overwrite newer last_call_at.
    r_old = client.post(
        "/api/call-logs",
        json={
            "profile_id": DEFAULT_PROFILE_ID,
            "called_at": "2026-12-09T08:00:00+00:00",
            "tz": "Asia/Kolkata",
        },
    )
    assert r_old.status_code == 201
    profiles = client.get("/api/profiles").json()
    assert profiles[0]["last_call_at"] == "2026-12-24T08:00:00+00:00"

    # Undo log2 -> prunes comeback, restores last_call_at to log1.
    d2 = client.delete(f"/api/call-logs/{log2['id']}?tz=Asia/Kolkata")
    assert d2.status_code == 200
    assert d2.json()["deleted"] is True
    assert d2.json()["last_call_at"] == "2026-12-10T08:00:00+00:00"
    assert _badge_map(d2.json()["progress"])["comeback"]["earned"] is False
    assert _badge_map(d2.json()["progress"])["first_ring"]["earned"] is True

    # Undo remaining logs -> last_call_at is None and first_ring is pruned.
    client.delete(f"/api/call-logs/{log1['id']}?tz=Asia/Kolkata")
    d_last = client.delete(f"/api/call-logs/{r_old.json()['call_log']['id']}?tz=Asia/Kolkata")
    assert d_last.status_code == 200
    assert d_last.json()["last_call_at"] is None
    assert _badge_map(d_last.json()["progress"])["first_ring"]["earned"] is False
    assert client.get(f"/api/call-logs?profile_id={DEFAULT_PROFILE_ID}").json() == []

    # When an applied debrief exists, deleting a newer manual call_log restores debrief's timestamp.
    conn = connect_db(db_path)
    try:
        _insert_debrief(
            conn,
            "deb_1",
            DEFAULT_PROFILE_ID,
            status="applied",
            applied_at="2026-12-15T11:30:00+00:00",
            created_at="2026-12-15T11:30:00+00:00",
        )
        conn.commit()
    finally:
        conn.close()
    r3 = client.post(
        "/api/call-logs",
        json={"profile_id": DEFAULT_PROFILE_ID, "called_at": "2026-12-20T09:00:00+00:00"},
    ).json()
    d3 = client.delete(f"/api/call-logs/{r3['call_log']['id']}").json()
    assert d3["last_call_at"] == "2026-12-15T11:30:00+00:00"


def test_stories_crud_memory_isolation_and_profile_delete_prune(
    client_and_db: tuple[TestClient, Path],
) -> None:
    client, _db_path = client_and_db

    # Add a memory snippet first to verify stories never touch memory_snippets_json.
    mem = client.post(
        f"/api/profiles/{DEFAULT_PROFILE_ID}/memories",
        json={"text": "Loves jasmine flowers"},
    )
    assert mem.status_code == 201

    nanna = client.post(
        "/api/profiles",
        json={"display_name": "Nanna", "relationship": "Father", "call_goal_days": 1},
    ).json()
    assert nanna["call_goal_days"] == 1
    assert client.post("/api/profiles", json={"display_name": "Bad", "call_goal_days": 0}).status_code == 400
    assert client.post("/api/profiles", json={"display_name": "Bad", "call_goal_days": 31}).status_code == 400
    assert client.patch(f"/api/profiles/{nanna['id']}", json={"call_goal_days": 30}).status_code == 200
    assert client.patch(f"/api/profiles/{nanna['id']}", json={"call_goal_days": 31}).status_code == 400

    # Create 2 stories on Amma, 1 story on Nanna -> Story Keeper earned (3/3).
    s1 = client.post(
        "/api/stories",
        json={
            "profile_id": DEFAULT_PROFILE_ID,
            "question": "What was your first train trip?",
            "answer": "Vijayawada to Madras in 1978.",
            "story_date": "2026-12-01",
        },
    )
    assert s1.status_code == 201
    assert _badge_map(s1.json()["progress"])["story_keeper"]["earned"] is False

    s2 = client.post(
        "/api/stories",
        json={
            "profile_id": DEFAULT_PROFILE_ID,
            "question": "Favorite monsoon dish?",
            "answer": "Hot mirchi bajji.",
            "story_date": "2026-12-12",
        },
    )
    assert s2.status_code == 201
    assert _badge_map(s2.json()["progress"])["story_keeper"]["current"] == 2

    s3 = client.post(
        "/api/stories",
        json={
            "profile_id": nanna["id"],
            "question": "First job?",
            "answer": "Clerk at Hyderabad post office.",
            "story_date": "2026-12-15",
        },
    )
    assert s3.status_code == 201
    assert _badge_map(s3.json()["progress"])["story_keeper"]["earned"] is True

    # Listing orders newest story_date first.
    amma_stories = client.get(f"/api/stories?profile_id={DEFAULT_PROFILE_ID}").json()
    assert [s["id"] for s in amma_stories] == [s2.json()["story"]["id"], s1.json()["story"]["id"]]

    # Memory snippets remain untouched.
    amma_profile = [p for p in client.get("/api/profiles").json() if p["id"] == DEFAULT_PROFILE_ID][0]
    assert amma_profile["memory_count"] == 1
    assert amma_profile["memory_snippets"][0]["text"] == "Loves jasmine flowers"

    # PATCH story updates text & date; empty question returns 400.
    sid = s1.json()["story"]["id"]
    patched = client.patch(
        f"/api/stories/{sid}",
        json={"answer": "Vijayawada to Madras in 1979.", "story_date": "2026-12-20"},
    )
    assert patched.status_code == 200
    assert patched.json()["answer"] == "Vijayawada to Madras in 1979."
    assert patched.json()["story_date"] == "2026-12-20"
    assert client.patch(f"/api/stories/{sid}", json={"question": "   "}).status_code == 400
    assert client.patch("/api/stories/missing-id", json={"answer": "x"}).status_code == 404

    # Deleting Nanna cascades Nanna's story AND prunes Story Keeper (2/3)!
    del_nanna = client.delete(f"/api/profiles/{nanna['id']}")
    assert del_nanna.status_code == 200
    sk = _badge_map(client.get(f"/api/progress?profile_id={DEFAULT_PROFILE_ID}").json())["story_keeper"]
    assert sk["earned"] is False
    assert sk["current"] == 2
    assert client.get(f"/api/stories?profile_id={nanna['id']}").json() == []

    # Delete a story directly -> 200 with updated progress.
    del_s = client.delete(f"/api/stories/{sid}")
    assert del_s.status_code == 200
    assert _badge_map(del_s.json()["progress"])["story_keeper"]["current"] == 1


def test_debrief_and_recording_apply_sync_badges(
    client_and_db: tuple[TestClient, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, db_path = client_and_db

    # Mock parse_debrief for POST /api/debriefs -> immediately earns first_ring.
    monkeypatch.setattr(
        "backend.routes.core_loop.parse_debrief",
        lambda *_a, **_kw: {
            "summary_en": "Talked about health.",
            "summary_te": "ఆరోగ్యం గురించి మాట్లాడాము.",
            "resolved_item_ids": [],
            "new_open_items": [],
        },
    )
    resp = client.post(
        "/api/debriefs",
        json={"profile_id": DEFAULT_PROFILE_ID, "text": "Called Amma today"},
    )
    assert resp.status_code == 201
    conn = connect_db(db_path)
    try:
        earned = {
            r["badge_id"]
            for r in conn.execute("SELECT badge_id FROM earned_badges").fetchall()
        }
        assert "first_ring" in earned

        # Clear earned_badges and test recording auto-debrief apply hook.
        conn.execute("DELETE FROM earned_badges")
        conn.execute("DELETE FROM debriefs")
        conn.execute(
            """
            INSERT INTO call_recordings (
                id, profile_id, consent_confirmed, consent_confirmed_at,
                job_status, created_at
            ) VALUES ('rec1', ?, 1, '2026-12-25T10:00:00+00:00', 'completed',
                      '2026-12-25T10:00:00+00:00')
            """,
            (DEFAULT_PROFILE_ID,),
        )
        conn.execute(
            """
            INSERT INTO debriefs (
                id, profile_id, call_recording_id, input_kind, source, status,
                raw_input, summary_en, resolved_item_ids_json, created_item_ids_json,
                new_items_json, new_memories_json, created_at, applied_at
            ) VALUES ('d_rec1', ?, 'rec1', 'audio', 'auto_diarized', 'draft',
                      'Hi Amma', 'Nice call', '[]', '[]', '[]', '[]',
                      '2026-12-25T10:05:00+00:00', NULL)
            """,
            (DEFAULT_PROFILE_ID,),
        )
        conn.commit()
    finally:
        conn.close()

    apply_resp = client.post("/api/call-recordings/rec1/debrief/apply", json={})
    assert apply_resp.status_code == 200
    assert apply_resp.json()["already_applied"] is False

    conn = connect_db(db_path)
    try:
        earned = {
            r["badge_id"]
            for r in conn.execute("SELECT badge_id FROM earned_badges").fetchall()
        }
        assert "first_ring" in earned
    finally:
        conn.close()


def test_full_house_zero_profiles_edge_case(tmp_path: Path) -> None:
    db_file = tmp_path / "empty_roster.db"
    init_db(db_file)
    conn = connect_db(db_file)
    try:
        conn.execute("DELETE FROM family_profiles")
        conn.commit()
        p = compute_progress(conn, profile_id=None, tz_name="Asia/Kolkata", today_override=date(2026, 12, 29))
        assert p["profile_id"] is None
        assert p["counts"]["profiles_count"] == 0
        fh = _badge_map(p)["full_house"]
        assert fh["earned"] is False
        assert fh["current"] == 0
        assert fh["target"] == 0
    finally:
        conn.close()

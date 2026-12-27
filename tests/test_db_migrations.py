"""Tests for SQLite schema v1 migrations, FK cascades, seed idempotency, and leak rules."""

from __future__ import annotations

import importlib.util
from pathlib import Path

from backend.db import DEFAULT_PROFILE_ID, connect_db, get_schema_version, init_db
from backend.telemetry import get_telemetry_summary, record_event


def _load_leak_scan_module():
    script_path = Path(__file__).resolve().parent.parent / "scripts" / "leak_scan.py"
    spec = importlib.util.spec_from_file_location("leak_scan", script_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_migrations_and_seed_are_idempotent(tmp_path: Path) -> None:
    db_file = tmp_path / "test.db"

    assert init_db(db_file) == 6
    assert init_db(db_file) == 6

    conn = connect_db(db_file)
    try:
        assert get_schema_version(conn) == 6
        journal_mode = conn.execute("PRAGMA journal_mode;").fetchone()[0]
        assert str(journal_mode).lower() == "wal"
        fk_enabled = conn.execute("PRAGMA foreign_keys;").fetchone()[0]
        assert fk_enabled == 1

        tables = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            ).fetchall()
        }
        assert {
            "schema_migrations",
            "family_profiles",
            "voice_notes",
            "open_items",
            "call_cards",
            "call_recordings",
            "transcript_segments",
            "debriefs",
            "reminders",
            "telemetry_events",
        }.issubset(tables)

        debrief_cols = {
            row[1] for row in conn.execute("PRAGMA table_info(debriefs)").fetchall()
        }
        assert {
            "id",
            "profile_id",
            "call_recording_id",
            "summary_en",
            "summary_te",
            "resolved_item_ids_json",
            "created_item_ids_json",
            "raw_input",
            "input_kind",
            "created_at",
        }.issubset(debrief_cols)

        migrations = conn.execute("SELECT COUNT(*) FROM schema_migrations").fetchone()[0]
        assert migrations == 6

        profiles = conn.execute("SELECT * FROM family_profiles").fetchall()
        assert len(profiles) == 1
        amma = profiles[0]
        assert amma["id"] == DEFAULT_PROFILE_ID
        assert amma["display_name"] == "Amma"
        assert amma["relationship"] == "Mother"
        assert amma["language_code"] == "te-IN"
        assert amma["tone_pref"] == "warm_respectful"
        assert amma["preferred_speaker"] == "kavitha_te_conversation"
        assert amma["is_sample"] == 1
    finally:
        conn.close()


def test_foreign_key_cascades_delete_profile_children(tmp_path: Path) -> None:
    db_file = tmp_path / "cascade.db"
    init_db(db_file)
    conn = connect_db(db_file)
    try:
        conn.execute(
            """
            INSERT INTO voice_notes (
                id, profile_id, input_kind, transcript_raw, created_at
            ) VALUES ('vn1', ?, 'text', 'Test note', '2026-12-25T00:00:00+00:00')
            """,
            (DEFAULT_PROFILE_ID,),
        )
        conn.execute(
            """
            INSERT INTO open_items (
                id, profile_id, title_en, item_kind, source_type, created_at
            ) VALUES ('oi1', ?, 'Ask about medicines', 'follow_up', 'voice_note', '2026-12-25T00:00:00+00:00')
            """,
            (DEFAULT_PROFILE_ID,),
        )
        conn.execute(
            """
            INSERT INTO call_cards (
                id, profile_id, title, openers_json, script_en, script_te, created_at
            ) VALUES ('cc1', ?, 'Call card', '[]', 'Hello', 'నమస్కారం', '2026-12-25T00:00:00+00:00')
            """,
            (DEFAULT_PROFILE_ID,),
        )
        conn.execute(
            """
            INSERT INTO debriefs (
                id, profile_id, input_kind, raw_input, summary_en, created_at
            ) VALUES ('db1', ?, 'text', 'Talked well', 'Good call', '2026-12-25T00:00:00+00:00')
            """,
            (DEFAULT_PROFILE_ID,),
        )
        conn.commit()

        conn.execute("DELETE FROM family_profiles WHERE id = ?", (DEFAULT_PROFILE_ID,))
        conn.commit()

        for table in ("voice_notes", "open_items", "call_cards", "debriefs"):
            count = conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            assert count == 0, f"Expected cascade delete on {table}"
    finally:
        conn.close()


def test_telemetry_handles_beta_none_and_cache_hits(tmp_path: Path) -> None:
    db_file = tmp_path / "telemetry.db"
    init_db(db_file)
    conn = connect_db(db_file)
    try:
        record_event(
            conn,
            layer=1,
            product_pillar="tts",
            model_id="bulbul:v4-flash",
            operation="read_aloud",
            units={"chars": 500},
            estimated_inr=1.0,
            latency_ms=420,
            cache_hit=False,
        )
        record_event(
            conn,
            layer=1,
            product_pillar="tts",
            model_id="bulbul:v4-flash",
            operation="read_aloud",
            units={"chars": 500},
            estimated_inr=1.0,
            latency_ms=0,
            cache_hit=True,
        )
        record_event(
            conn,
            layer=1,
            product_pillar="tts",
            model_id="Sarvam's latest TTS model",
            operation="read_aloud",
            units={"chars": 200},
            estimated_inr=None,
            latency_ms=900,
            cache_hit=False,
        )

        summary = get_telemetry_summary(conn)
        assert summary["total_inr"] == 1.0
        assert summary["remaining_inr"] == 999.0
        assert summary["unpriced_events"] == 1
        tts_stats = summary["by_pillar"]["tts"]
        assert tts_stats["count"] == 3
        assert tts_stats["cache_hits"] == 1
        assert tts_stats["estimated_inr"] == 1.0
        assert tts_stats["unpriced_count"] == 1
    finally:
        conn.close()


def test_leak_scan_detects_forward_and_backslash_windows_user_paths() -> None:
    leak_scan = _load_leak_scan_module()
    rules = dict(leak_scan.BUILTIN_RULES)
    pattern = rules["windows_user_path"]
    users_seg = "U" + "sers"
    backslash_sample = "C:" + "\\" + users_seg + "\\example\\file.txt"
    slash_sample = "c:" + "/" + users_seg + "/example/file.txt"
    assert pattern.search(backslash_sample)
    assert pattern.search(slash_sample)
    assert not pattern.search("/app/data/file.txt")

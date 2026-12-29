"""SQLite WAL connection helper and additive schema migrations for GharLine."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

from backend.config import REPO_ROOT, get_settings

DEFAULT_PROFILE_ID = "00000000-0000-4000-8000-000000000001"
CURRENT_SCHEMA_VERSION = 8


def utc_now_iso() -> str:
    """Return current UTC timestamp in ISO-8601 format."""
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def resolve_db_path(db_path: Path | str | None = None) -> Path:
    """Resolve configured SQLite path relative to the repository root."""
    raw = Path(db_path) if db_path is not None else get_settings(require_api_key=False).db_path
    if not raw.is_absolute():
        return REPO_ROOT / raw
    return raw


def connect_db(db_path: Path | str | None = None) -> sqlite3.Connection:
    """Open a SQLite connection configured with WAL, foreign keys, and busy timeout."""
    resolved = resolve_db_path(db_path)
    resolved.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(resolved), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn


_V1_DDL = """
CREATE TABLE IF NOT EXISTS schema_migrations (
    version     INTEGER PRIMARY KEY,
    applied_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS family_profiles (
    id                    TEXT PRIMARY KEY,
    display_name          TEXT NOT NULL,
    relationship          TEXT NOT NULL DEFAULT '',
    language_code         TEXT NOT NULL DEFAULT 'te-IN',
    tone_pref             TEXT NOT NULL DEFAULT 'warm_respectful',
    preferred_speaker     TEXT NOT NULL DEFAULT 'kavitha_te_conversation',
    memory_snippets_json  TEXT NOT NULL DEFAULT '[]',
    last_call_at          TEXT,
    is_sample             INTEGER NOT NULL DEFAULT 0,
    created_at            TEXT NOT NULL,
    updated_at            TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS voice_notes (
    id                TEXT PRIMARY KEY,
    profile_id        TEXT NOT NULL REFERENCES family_profiles(id) ON DELETE CASCADE,
    input_kind        TEXT NOT NULL CHECK (input_kind IN ('audio', 'text')),
    audio_path        TEXT,
    duration_sec      REAL,
    transcript_raw    TEXT NOT NULL,
    stt_model         TEXT,
    stt_mode          TEXT,
    language_detected TEXT,
    moments_json      TEXT NOT NULL DEFAULT '[]',
    is_sample         INTEGER NOT NULL DEFAULT 0,
    created_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_voice_notes_profile
    ON voice_notes(profile_id, created_at DESC);

CREATE TABLE IF NOT EXISTS open_items (
    id                  TEXT PRIMARY KEY,
    profile_id          TEXT NOT NULL REFERENCES family_profiles(id) ON DELETE CASCADE,
    title_en            TEXT NOT NULL,
    title_te            TEXT,
    item_kind           TEXT NOT NULL CHECK (item_kind IN ('follow_up', 'share_update', 'question', 'doc_check')),
    status              TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'deferred')) DEFAULT 'open',
    source_type         TEXT NOT NULL CHECK (source_type IN ('voice_note', 'debrief', 'call_recording', 'document', 'manual')),
    source_id           TEXT,
    resolved_by_debrief TEXT,
    due_hint            TEXT,
    created_at          TEXT NOT NULL,
    resolved_at         TEXT
);
CREATE INDEX IF NOT EXISTS idx_open_items_profile_status
    ON open_items(profile_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS call_cards (
    id                     TEXT PRIMARY KEY,
    profile_id             TEXT NOT NULL REFERENCES family_profiles(id) ON DELETE CASCADE,
    title                  TEXT NOT NULL,
    openers_json           TEXT NOT NULL,
    script_en              TEXT NOT NULL,
    script_te              TEXT NOT NULL,
    translation_model      TEXT,
    tts_model              TEXT,
    tts_speaker            TEXT,
    tts_audio_path         TEXT,
    tts_audio_mime         TEXT,
    tts_char_count         INTEGER,
    included_item_ids_json TEXT NOT NULL DEFAULT '[]',
    created_at             TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_call_cards_profile
    ON call_cards(profile_id, created_at DESC);

CREATE TABLE IF NOT EXISTS debriefs (
    id                      TEXT PRIMARY KEY,
    profile_id              TEXT NOT NULL REFERENCES family_profiles(id) ON DELETE CASCADE,
    call_card_id            TEXT REFERENCES call_cards(id) ON DELETE SET NULL,
    input_kind              TEXT NOT NULL CHECK (input_kind IN ('text', 'audio')) DEFAULT 'text',
    source                  TEXT NOT NULL CHECK (source IN ('manual_text', 'manual_voice', 'auto_diarized')) DEFAULT 'manual_text',
    status                  TEXT NOT NULL CHECK (status IN ('draft', 'applied')) DEFAULT 'applied',
    raw_input               TEXT NOT NULL,
    summary_en              TEXT NOT NULL,
    summary_te              TEXT,
    resolved_item_ids_json  TEXT NOT NULL DEFAULT '[]',
    created_item_ids_json   TEXT NOT NULL DEFAULT '[]',
    new_items_json          TEXT NOT NULL DEFAULT '[]',
    new_memories_json       TEXT NOT NULL DEFAULT '[]',
    created_at              TEXT NOT NULL,
    applied_at              TEXT
);
CREATE INDEX IF NOT EXISTS idx_debriefs_profile
    ON debriefs(profile_id, created_at DESC);

CREATE TABLE IF NOT EXISTS telemetry_events (
    id              TEXT PRIMARY KEY,
    layer           INTEGER NOT NULL CHECK (layer BETWEEN 1 AND 5),
    product_pillar  TEXT NOT NULL,
    model_id        TEXT NOT NULL,
    operation       TEXT NOT NULL,
    units_json      TEXT NOT NULL,
    estimated_inr   REAL,
    latency_ms      INTEGER,
    cache_hit       INTEGER NOT NULL DEFAULT 0,
    status          TEXT NOT NULL CHECK (status IN ('ok', 'error')) DEFAULT 'ok',
    error_code      TEXT,
    created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_telemetry_created
    ON telemetry_events(created_at DESC);
"""


def _apply_v1(conn: sqlite3.Connection) -> None:
    conn.executescript(_V1_DDL)
    now = utc_now_iso()
    conn.execute(
        "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)",
        (1, now),
    )


_V3_DDL = """
CREATE TABLE IF NOT EXISTS call_recordings (
    id                     TEXT PRIMARY KEY,
    profile_id             TEXT NOT NULL REFERENCES family_profiles(id) ON DELETE CASCADE,
    consent_confirmed      INTEGER NOT NULL CHECK (consent_confirmed = 1),
    consent_confirmed_at   TEXT NOT NULL,
    consent_note           TEXT NOT NULL DEFAULT '',
    delete_audio_after     INTEGER NOT NULL DEFAULT 1,
    audio_path             TEXT,
    audio_deleted_at       TEXT,
    duration_sec           REAL,
    num_speakers_hint      INTEGER,
    provider_job_id        TEXT,
    job_status             TEXT NOT NULL CHECK (job_status IN ('uploaded', 'submitted', 'processing', 'completed', 'partially_completed', 'failed')) DEFAULT 'uploaded',
    error_message          TEXT,
    stt_model              TEXT,
    speaker_labels_json    TEXT NOT NULL DEFAULT '{}',
    is_sample              INTEGER NOT NULL DEFAULT 0,
    created_at             TEXT NOT NULL,
    completed_at           TEXT
);
CREATE INDEX IF NOT EXISTS idx_call_recordings_profile
    ON call_recordings(profile_id, created_at DESC);

CREATE TABLE IF NOT EXISTS transcript_segments (
    id                 TEXT PRIMARY KEY,
    call_recording_id  TEXT NOT NULL REFERENCES call_recordings(id) ON DELETE CASCADE,
    segment_index      INTEGER NOT NULL,
    speaker_raw_id     TEXT NOT NULL,
    start_sec          REAL,
    end_sec            REAL,
    text               TEXT NOT NULL,
    language_code      TEXT,
    UNIQUE(call_recording_id, segment_index)
);
"""


def _apply_v2(conn: sqlite3.Connection) -> None:
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_family_profiles_name ON family_profiles(display_name);"
    )
    now = utc_now_iso()
    conn.execute(
        "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)",
        (2, now),
    )


def _apply_v3(conn: sqlite3.Connection) -> None:
    conn.executescript(_V3_DDL)
    debrief_cols = {
        row[1] for row in conn.execute("PRAGMA table_info(debriefs)").fetchall()
    }
    if "call_recording_id" not in debrief_cols:
        conn.execute(
            "ALTER TABLE debriefs ADD COLUMN call_recording_id TEXT "
            "REFERENCES call_recordings(id) ON DELETE SET NULL;"
        )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_debriefs_recording ON debriefs(call_recording_id);"
    )
    now = utc_now_iso()
    conn.execute(
        "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)",
        (3, now),
    )


_V4_DDL = """
CREATE TABLE IF NOT EXISTS documents (
    id                    TEXT PRIMARY KEY,
    profile_id            TEXT REFERENCES family_profiles(id) ON DELETE SET NULL,
    doc_kind              TEXT NOT NULL CHECK (doc_kind IN ('electricity','water','bank','hospital','prescription','other')),
    original_filename     TEXT NOT NULL,
    file_sha256           TEXT NOT NULL,
    file_path             TEXT,
    provider_job_id       TEXT,
    job_status            TEXT NOT NULL CHECK (job_status IN ('uploaded','processing','completed','partially_completed','failed','rejected')) DEFAULT 'uploaded',
    page_count            INTEGER,
    raw_ocr_text          TEXT,
    explanation_en        TEXT,
    explanation_te        TEXT,
    extracted_fields_json TEXT NOT NULL DEFAULT '{}',
    doc_ai_model          TEXT,
    translation_model     TEXT,
    disclaimer_text       TEXT NOT NULL,
    is_sample             INTEGER NOT NULL DEFAULT 0,
    error_message         TEXT,
    tts_audio_path        TEXT,
    tts_audio_mime        TEXT,
    tts_model             TEXT,
    tts_speaker           TEXT,
    language_code         TEXT NOT NULL DEFAULT 'te-IN',
    created_at            TEXT NOT NULL,
    completed_at          TEXT
);
CREATE INDEX IF NOT EXISTS idx_documents_sha
    ON documents(file_sha256);
CREATE INDEX IF NOT EXISTS idx_documents_profile
    ON documents(profile_id, created_at DESC);
"""


def _apply_v4(conn: sqlite3.Connection) -> None:
    conn.executescript(_V4_DDL)
    now = utc_now_iso()
    conn.execute(
        "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)",
        (4, now),
    )


_V5_DDL = """
CREATE TABLE IF NOT EXISTS reminders (
    id                TEXT PRIMARY KEY,
    profile_id        TEXT NOT NULL REFERENCES family_profiles(id) ON DELETE CASCADE,
    title             TEXT NOT NULL,
    scheduled_at_iso  TEXT NOT NULL,
    timezone          TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    recurrence        TEXT NOT NULL CHECK (recurrence IN ('once', 'weekly')) DEFAULT 'weekly',
    channel_pref      TEXT NOT NULL CHECK (channel_pref IN ('ics_calendar', 'in_app_notice')) DEFAULT 'ics_calendar',
    notes             TEXT NOT NULL DEFAULT '',
    is_active         INTEGER NOT NULL DEFAULT 1,
    last_notified_at  TEXT,
    created_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reminders_profile
    ON reminders(profile_id, is_active, scheduled_at_iso ASC);
"""


def _apply_v5(conn: sqlite3.Connection) -> None:
    conn.executescript(_V5_DDL)
    now = utc_now_iso()
    conn.execute(
        "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)",
        (5, now),
    )


def _apply_v6(conn: sqlite3.Connection) -> None:
    existing_cols = {
        row[1] for row in conn.execute("PRAGMA table_info(family_profiles)").fetchall()
    }
    if "phone_number" not in existing_cols:
        conn.execute(
            "ALTER TABLE family_profiles ADD COLUMN phone_number TEXT NOT NULL DEFAULT ''"
        )
    if "phone_match_digits" not in existing_cols:
        conn.execute(
            "ALTER TABLE family_profiles ADD COLUMN phone_match_digits TEXT NOT NULL DEFAULT ''"
        )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_family_profiles_phone_digits ON family_profiles(phone_match_digits);"
    )
    now = utc_now_iso()
    conn.execute(
        "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)",
        (6, now),
    )


_V7_DDL = """
CREATE TABLE IF NOT EXISTS call_logs (
    id          TEXT PRIMARY KEY,
    profile_id  TEXT NOT NULL REFERENCES family_profiles(id) ON DELETE CASCADE,
    called_at   TEXT NOT NULL,
    local_date  TEXT NOT NULL,
    note        TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_call_logs_profile
    ON call_logs(profile_id, called_at DESC);

CREATE TABLE IF NOT EXISTS stories (
    id          TEXT PRIMARY KEY,
    profile_id  TEXT NOT NULL REFERENCES family_profiles(id) ON DELETE CASCADE,
    question    TEXT NOT NULL,
    answer      TEXT NOT NULL,
    story_date  TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stories_profile
    ON stories(profile_id, story_date DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS earned_badges (
    badge_id   TEXT PRIMARY KEY,
    earned_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_nudges (
    profile_id  TEXT NOT NULL REFERENCES family_profiles(id) ON DELETE CASCADE,
    nudge_date  TEXT NOT NULL,
    nudge       TEXT NOT NULL,
    opener      TEXT NOT NULL,
    model_id    TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    PRIMARY KEY (profile_id, nudge_date)
);
"""


def _apply_v7(conn: sqlite3.Connection) -> None:
    existing_cols = {
        row[1] for row in conn.execute("PRAGMA table_info(family_profiles)").fetchall()
    }
    if "call_goal_days" not in existing_cols:
        conn.execute(
            "ALTER TABLE family_profiles ADD COLUMN call_goal_days "
            "INTEGER NOT NULL DEFAULT 2 CHECK (call_goal_days BETWEEN 1 AND 30)"
        )
    conn.executescript(_V7_DDL)
    now = utc_now_iso()
    conn.execute(
        "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)",
        (7, now),
    )


_V8_DDL = """
CREATE TABLE IF NOT EXISTS profile_comments (
    comment_date TEXT PRIMARY KEY,
    comment      TEXT NOT NULL,
    model_id     TEXT NOT NULL,
    created_at   TEXT NOT NULL
);
"""


def _apply_v8(conn: sqlite3.Connection) -> None:
    conn.executescript(_V8_DDL)
    now = utc_now_iso()
    conn.execute(
        "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)",
        (8, now),
    )


def _seed_default_profile(conn: sqlite3.Connection) -> None:
    row = conn.execute("SELECT id FROM family_profiles LIMIT 1").fetchone()
    if row is not None:
        return
    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO family_profiles (
            id, display_name, relationship, language_code, tone_pref,
            preferred_speaker, memory_snippets_json, last_call_at,
            is_sample, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            DEFAULT_PROFILE_ID,
            "Amma",
            "Mother",
            "te-IN",
            "warm_respectful",
            "kavitha_te_conversation",
            json.dumps([]),
            None,
            1,
            now,
            now,
        ),
    )


def get_schema_version(conn: sqlite3.Connection) -> int:
    """Return the highest applied schema version, or 0 if uninitialized."""
    exists = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'"
    ).fetchone()
    if exists is None:
        return 0
    row = conn.execute("SELECT MAX(version) AS v FROM schema_migrations").fetchone()
    return int(row["v"]) if row and row["v"] is not None else 0


def init_db(db_path: Path | str | None = None) -> int:
    """Initialize SQLite database, run pending migrations idempotently, and seed Amma."""
    conn = connect_db(db_path)
    try:
        version = get_schema_version(conn)
        if version < 1:
            _apply_v1(conn)
            conn.commit()
        if version < 2:
            _apply_v2(conn)
            conn.commit()
        if version < 3:
            _apply_v3(conn)
            conn.commit()
        if version < 4:
            _apply_v4(conn)
            conn.commit()
        if version < 5:
            _apply_v5(conn)
            conn.commit()
        if version < 6:
            _apply_v6(conn)
            conn.commit()
        if version < 7:
            _apply_v7(conn)
            conn.commit()
        if version < 8:
            _apply_v8(conn)
            conn.commit()
        _seed_default_profile(conn)
        conn.commit()
        return get_schema_version(conn)
    finally:
        conn.close()


def get_db() -> Iterator[sqlite3.Connection]:
    """FastAPI dependency yielding a configured SQLite connection."""
    conn = connect_db()
    try:
        yield conn
    finally:
        conn.close()

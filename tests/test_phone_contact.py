"""Tests for v6 optional contact phone number validation & normalization."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from backend.db import (
    DEFAULT_PROFILE_ID,
    _apply_v1,
    _apply_v2,
    _apply_v3,
    _apply_v4,
    _apply_v5,
    connect_db,
    get_schema_version,
    init_db,
)
from backend.main import app


def test_v5_to_v6_adds_phone_columns_idempotently(tmp_path: Path) -> None:
    db_file = tmp_path / "v5_to_v6.db"
    conn = connect_db(db_file)
    try:
        _apply_v1(conn)
        _apply_v2(conn)
        _apply_v3(conn)
        _apply_v4(conn)
        _apply_v5(conn)
        conn.execute(
            """
            INSERT INTO family_profiles (
                id, display_name, relationship, language_code, tone_pref,
                preferred_speaker, memory_snippets_json, is_sample, created_at, updated_at
            ) VALUES (?, 'Amma', 'Mother', 'te-IN', 'warm_respectful',
                      'kavitha_te_conversation', '[]', 1, '2026-12-25T00:00:00+00:00',
                      '2026-12-25T00:00:00+00:00')
            """,
            (DEFAULT_PROFILE_ID,),
        )
        conn.commit()
        assert get_schema_version(conn) == 5
    finally:
        conn.close()

    assert init_db(db_file) == 8
    assert init_db(db_file) == 8

    conn = connect_db(db_file)
    try:
        cols = {row[1] for row in conn.execute("PRAGMA table_info(family_profiles)").fetchall()}
        assert {"phone_number", "phone_match_digits"}.issubset(cols)
        amma = conn.execute(
            "SELECT display_name, phone_number, phone_match_digits FROM family_profiles WHERE id = ?",
            (DEFAULT_PROFILE_ID,),
        ).fetchone()
        assert amma is not None and amma["display_name"] == "Amma"
        assert amma["phone_number"] == "" and amma["phone_match_digits"] == ""
    finally:
        conn.close()


def test_phone_number_validation_and_normalization(tmp_path: Path, monkeypatch) -> None:
    db_file = tmp_path / "phone.db"
    monkeypatch.setenv("GHARLINE_DB_PATH", str(db_file))
    init_db(db_file)

    with TestClient(app) as client:
        r = client.post(
            "/api/profiles",
            json={
                "display_name": "Nanna",
                "relationship": "Father",
                "language_code": "hi-IN",
                "tone_pref": "warm_respectful",
                "phone_number": "+91 00000 00002",
            },
        )
        assert r.status_code == 201
        profile = r.json()
        assert profile["phone_number"] == "+91 00000 00002"

        conn = connect_db(db_file)
        try:
            row = conn.execute(
                "SELECT phone_match_digits FROM family_profiles WHERE id = ?",
                (profile["id"],),
            ).fetchone()
            assert row["phone_match_digits"] == "0000000002"
        finally:
            conn.close()

        assert client.patch(
            f"/api/profiles/{profile['id']}", json={"phone_number": "abc1234567"}
        ).status_code == 400
        assert client.patch(
            f"/api/profiles/{profile['id']}", json={"phone_number": "12345"}
        ).status_code == 400

        clr = client.patch(f"/api/profiles/{profile['id']}", json={"phone_number": ""})
        assert clr.status_code == 200 and clr.json()["phone_number"] == ""

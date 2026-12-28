"""Deterministic tests for sample audio loaders, demo guardrails, and SPA serving."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend import db, demo_guard, main
from backend.sarvam.stt import STTResult
from backend.telemetry import record_event


@pytest.fixture()
def isolated_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_path = tmp_path / "test_demo.db"
    audio_dir = tmp_path / "audio"
    calls_dir = tmp_path / "calls"
    uploads_dir = tmp_path / "uploads"
    monkeypatch.setenv("GHARLINE_DB_PATH", str(db_path))
    monkeypatch.setenv("GHARLINE_AUDIO_DIR", str(audio_dir))
    monkeypatch.setenv("GHARLINE_CALLS_DIR", str(calls_dir))
    monkeypatch.setenv("GHARLINE_UPLOADS_DIR", str(uploads_dir))
    monkeypatch.setenv("DEMO_MODE", "false")
    monkeypatch.delenv("DEMO_PASSCODE", raising=False)
    monkeypatch.delenv("DEMO_MAX_SPEND_INR", raising=False)
    monkeypatch.delenv("DEMO_RATE_LIMIT_PER_HOUR", raising=False)
    monkeypatch.delenv("DEMO_MAX_CALL_SECONDS", raising=False)
    demo_guard.reset_rate_limiter()
    db.init_db(db_path)
    with TestClient(main.app) as client:
        yield client, db_path
    demo_guard.reset_rate_limiter()


def test_sample_voice_note_loader_uses_sample_audio_and_sets_is_sample(
    isolated_client, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = isolated_client

    monkeypatch.setattr(
        "backend.routes.core_loop.transcribe_short_audio",
        lambda *_a, **_kw: STTResult(
            transcript="Need to pay electricity bill on Sunday.",
            language_detected="te-IN",
            duration_sec=9.9,
            latency_ms=42,
            request_id="req-sample-1",
            estimated_inr=0.08,
            model="saaras:v4",
            mode="codemix",
        ),
    )
    monkeypatch.setattr(
        "backend.routes.core_loop.extract_moments_and_items",
        lambda *_a, **_kw: {
            "moments": ["Pay electricity bill Sunday"],
            "open_items": [
                {
                    "title_en": "Pay electricity bill",
                    "title_te": "కరెంట్ బిల్లు కట్టాలి",
                    "item_kind": "follow_up",
                    "due_hint": "Sunday",
                }
            ],
        },
    )

    bad = client.post("/api/voice-notes/load-sample", json={"sample_key": "missing"})
    assert bad.status_code == 400

    resp = client.post("/api/voice-notes/load-sample", json={"sample_key": "tenglish"})
    assert resp.status_code == 201, resp.text
    data = resp.json()
    assert data["voice_note"]["is_sample"] is True
    assert data["voice_note"]["input_kind"] == "audio"
    assert len(data["open_items"]) == 1


def test_sample_call_recording_requires_explicit_consent(
    isolated_client, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = isolated_client
    submitted = {"called": False}

    def fake_submit(*_a, **_kw) -> str:
        submitted["called"] = True
        return "job-sample-123"

    monkeypatch.setattr("backend.routes.recordings.submit_diarization_job", fake_submit)

    denied = client.post(
        "/api/call-recordings/load-sample",
        json={"sample_key": "two_speaker_en", "consent_confirmed": False},
    )
    assert denied.status_code == 400
    assert submitted["called"] is False

    allowed = client.post(
        "/api/call-recordings/load-sample",
        json={"sample_key": "two_speaker_en", "consent_confirmed": True},
    )
    assert allowed.status_code == 201, allowed.text
    rec = allowed.json()
    assert rec["consent_confirmed"] is True
    assert rec["is_sample"] is True
    assert rec["provider_job_id"] == "job-sample-123"
    assert submitted["called"] is True


def test_demo_mode_forces_public_tts_and_enforces_passcode_spend_and_rate_limit(
    isolated_client, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, db_path = isolated_client
    monkeypatch.setenv("DEMO_MODE", "true")
    monkeypatch.setenv("TTS_PROVIDER", "beta")
    monkeypatch.setenv("DEMO_PASSCODE", "secret-demo-code")
    monkeypatch.setenv("DEMO_MAX_SPEND_INR", "10")
    monkeypatch.setenv("DEMO_RATE_LIMIT_PER_HOUR", "2")

    health = client.get("/api/health")
    assert health.status_code == 200
    hdata = health.json()
    assert hdata["demo_mode"] is True
    assert hdata["demo_passcode_required"] is True
    assert hdata["tts_provider"] == "public"
    assert hdata["tts_model_label"] == "bulbul:v4-flash"
    assert "secret-demo-code" not in health.text

    # Missing or wrong passcode returns 401
    unauth = client.post("/api/voice-notes", json={"text": "hello"})
    assert unauth.status_code == 401

    wrong = client.post(
        "/api/voice-notes",
        json={"text": "hello"},
        headers={"X-Demo-Passcode": "wrong"},
    )
    assert wrong.status_code == 401

    # Mock LLM so valid requests pass guardrails cleanly
    monkeypatch.setattr(
        "backend.routes.core_loop.extract_moments_and_items",
        lambda *_a, **_kw: {"moments": [], "open_items": []},
    )
    ok_headers = {"X-Demo-Passcode": "secret-demo-code"}
    assert client.post("/api/voice-notes", json={"text": "one"}, headers=ok_headers).status_code == 201
    assert client.post("/api/voice-notes", json={"text": "two"}, headers=ok_headers).status_code == 201

    # Third call in same hour hits rate limit
    limited = client.post("/api/voice-notes", json={"text": "three"}, headers=ok_headers)
    assert limited.status_code == 429
    assert "rate limit" in limited.json()["detail"].lower()

    # Spend cap check triggers even after resetting rate limiter
    demo_guard.reset_rate_limiter()
    conn = db.connect_db(db_path)
    try:
        record_event(
            conn,
            layer=1,
            product_pillar="llm",
            model_id="sarvam-105b",
            operation="test_spend",
            units={},
            estimated_inr=12.0,
        )
    finally:
        conn.close()

    capped = client.post("/api/voice-notes", json={"text": "four"}, headers=ok_headers)
    assert capped.status_code == 429
    assert "spend cap" in capped.json()["detail"].lower()


def test_demo_mode_caps_call_recording_duration(
    isolated_client, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = isolated_client
    monkeypatch.setenv("DEMO_MODE", "true")
    monkeypatch.setenv("DEMO_MAX_CALL_SECONDS", "15")

    resp = client.post(
        "/api/call-recordings/load-sample",
        json={"sample_key": "two_speaker_en", "consent_confirmed": True},
    )
    assert resp.status_code == 400
    assert "15 seconds" in resp.json()["detail"]


def test_spa_fallback_returns_index_and_api_404_stays_json(
    isolated_client, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = isolated_client
    dist_dir = tmp_path / "dist"
    dist_dir.mkdir()
    (dist_dir / "index.html").write_text("<html><body>GharLine SPA</body></html>", encoding="utf-8")
    monkeypatch.setattr(main, "FRONTEND_DIST_DIR", dist_dir.resolve())

    spa_resp = client.get("/some/deep/route")
    assert spa_resp.status_code == 200
    assert "GharLine SPA" in spa_resp.text

    api_404 = client.get("/api/does-not-exist")
    assert api_404.status_code == 404
    assert api_404.json() == {"detail": "API endpoint not found."}


def test_telemetry_budget_matches_demo_cap(
    isolated_client, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = isolated_client
    monkeypatch.setenv("DEMO_MODE", "true")
    monkeypatch.setenv("DEMO_MAX_SPEND_INR", "120")

    summary = client.get("/api/telemetry/summary")
    assert summary.status_code == 200
    assert summary.json()["budget_inr"] == 120.0
    assert summary.json()["remaining_inr"] == 120.0


def test_voice_note_deduplicates_matching_open_items(
    isolated_client, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = isolated_client
    monkeypatch.setattr(
        "backend.routes.core_loop.extract_moments_and_items",
        lambda *_a, **_kw: {
            "moments": ["Pay electricity bill Sunday"],
            "open_items": [
                {
                    "title_en": "Check the electricity bill",
                    "title_te": "కరెంట్ బిల్లు చూడాలి",
                    "item_kind": "follow_up",
                    "due_hint": "Sunday",
                },
                {
                    "title_en": "Ask about electricity bill",
                    "title_te": "కరెంట్ బిల్లు గురించి అడగాలి",
                    "item_kind": "question",
                    "due_hint": "Sunday",
                },
            ],
        },
    )

    first = client.post("/api/voice-notes", json={"text": "electricity bill Sunday"})
    assert first.status_code == 201, first.text
    assert len(first.json()["open_items"]) == 1
    assert first.json()["skipped_duplicates"] == 1

    second = client.post("/api/voice-notes", json={"text": "electricity bill Sunday"})
    assert second.status_code == 201, second.text
    assert len(second.json()["open_items"]) == 0
    assert second.json()["skipped_duplicates"] == 2


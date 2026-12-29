"""Deterministic Layer 3 tests: consent gate, v3 migration, Batch STT diarization, auto-debrief."""

from __future__ import annotations

import io
import json
import sqlite3
import wave
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.db import (
    DEFAULT_PROFILE_ID,
    _apply_v1,
    _apply_v2,
    _seed_default_profile,
    connect_db,
    get_schema_version,
    init_db,
)
from backend.main import app
from backend.media import MediaValidationError, prepare_call_audio_wav
from backend.routes import recordings as rec_routes
from backend.sarvam import llm as llm_mod
from backend.sarvam import stt as stt_mod
from backend.sarvam.stt import DiarizationPollResult, DiarizedSegment
from backend.telemetry import STT_BATCH_DIARIZED_RATE_PER_MIN, estimate_stt_diarized_inr


def _make_wav_bytes(duration_sec: float = 2.0, sample_rate: int = 8000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav_out:
        wav_out.setnchannels(1)
        wav_out.setsampwidth(2)
        wav_out.setframerate(sample_rate)
        wav_out.writeframes(b"\x00\x00" * int(duration_sec * sample_rate))
    return buf.getvalue()


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_path = tmp_path / "gharline_l3.db"
    audio_dir = tmp_path / "audio_l3"
    calls_dir = tmp_path / "calls_l3"
    audio_dir.mkdir(parents=True, exist_ok=True)
    calls_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("GHARLINE_DB_PATH", str(db_path))
    monkeypatch.setenv("GHARLINE_AUDIO_DIR", str(audio_dir))
    monkeypatch.setenv("GHARLINE_CALLS_DIR", str(calls_dir))
    monkeypatch.setenv("TTS_PROVIDER", "public")
    monkeypatch.setenv("SARVAM_API_KEY", "dummy-api-key-not-real")
    rec_routes._LAST_POLL_MONOTONIC.clear()
    init_db(db_path)
    with TestClient(app) as tc:
        yield tc, db_path, calls_dir
    rec_routes._LAST_POLL_MONOTONIC.clear()


def test_v2_to_v3_migration_is_idempotent_and_preserves_existing_rows(
    tmp_path: Path,
) -> None:
    db_file = tmp_path / "upgrade_v3.db"
    conn = connect_db(db_file)
    try:
        _apply_v1(conn)
        _apply_v2(conn)
        _seed_default_profile(conn)
        conn.execute(
            """
            INSERT INTO open_items (
                id, profile_id, title_en, item_kind, status, source_type, created_at
            ) VALUES ('oi-old', ?, 'Check BP refill', 'follow_up', 'open', 'manual', '2026-12-27T00:00:00+00:00')
            """,
            (DEFAULT_PROFILE_ID,),
        )
        conn.execute(
            """
            INSERT INTO debriefs (
                id, profile_id, input_kind, source, status, raw_input, summary_en, created_at, applied_at
            ) VALUES ('db-old', ?, 'text', 'manual_text', 'applied', 'Good talk', 'Old debrief', '2026-12-27T00:00:00+00:00', '2026-12-27T00:00:00+00:00')
            """,
            (DEFAULT_PROFILE_ID,),
        )
        conn.commit()
        assert get_schema_version(conn) == 2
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

        tables = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            ).fetchall()
        }
        assert {"call_recordings", "transcript_segments"}.issubset(tables)

        debrief_cols = {
            row[1] for row in conn.execute("PRAGMA table_info(debriefs)").fetchall()
        }
        assert "call_recording_id" in debrief_cols

        indexes = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='debriefs'"
            ).fetchall()
        }
        assert "idx_debriefs_recording" in indexes

        assert conn.execute("SELECT COUNT(*) FROM open_items WHERE id='oi-old'").fetchone()[0] == 1
        old_deb = conn.execute("SELECT * FROM debriefs WHERE id='db-old'").fetchone()
        assert old_deb is not None
        assert old_deb["summary_en"] == "Old debrief"
        assert old_deb["call_recording_id"] is None
    finally:
        conn.close()


def test_db_check_blocks_unconsented_recording_insert(tmp_path: Path) -> None:
    db_file = tmp_path / "consent_check.db"
    init_db(db_file)
    conn = connect_db(db_file)
    try:
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                """
                INSERT INTO call_recordings (
                    id, profile_id, consent_confirmed, consent_confirmed_at,
                    created_at
                ) VALUES ('bad-rec', ?, 0, '2026-12-27T00:00:00+00:00', '2026-12-27T00:00:00+00:00')
                """,
                (DEFAULT_PROFILE_ID,),
            )
            conn.commit()
    finally:
        conn.close()


def test_missing_or_false_consent_returns_400_with_zero_rows_and_files(client) -> None:
    tc, db_path, calls_dir = client
    wav_bytes = _make_wav_bytes(2.0)

    for consent_val in (None, "", "false", "0", "no"):
        data: dict[str, Any] = {"profile_id": DEFAULT_PROFILE_ID}
        if consent_val is not None:
            data["consent_confirmed"] = consent_val
        resp = tc.post(
            "/api/call-recordings",
            data=data,
            files={"audio": ("call.wav", wav_bytes, "audio/wav")},
        )
        assert resp.status_code == 400
        assert "consent" in resp.json()["detail"].lower()

    conn = connect_db(db_path)
    try:
        assert conn.execute("SELECT COUNT(*) FROM call_recordings").fetchone()[0] == 0
    finally:
        conn.close()
    assert list(calls_dir.iterdir()) == []


def test_prepare_call_audio_wav_allows_long_audio_and_rejects_bad_files(
    tmp_path: Path,
) -> None:
    empty_file = tmp_path / "empty.wav"
    empty_file.write_bytes(b"")
    with pytest.raises(MediaValidationError, match="empty"):
        prepare_call_audio_wav(empty_file, tmp_path / "out_empty.wav")

    bad_ext = tmp_path / "notes.txt"
    bad_ext.write_text("not audio", encoding="utf-8")
    with pytest.raises(MediaValidationError, match="Unsupported"):
        prepare_call_audio_wav(bad_ext, tmp_path / "out_ext.wav")

    corrupt = tmp_path / "corrupt.wav"
    corrupt.write_bytes(b"not-a-real-wav-payload")
    with pytest.raises(MediaValidationError):
        prepare_call_audio_wav(corrupt, tmp_path / "out_corrupt.wav")

    # 35-second clip exceeds Layer 1's 30s limit, must succeed for Layer 3.
    long_in = tmp_path / "long_call.wav"
    long_in.write_bytes(_make_wav_bytes(35.0, sample_rate=8000))
    out_wav, duration = prepare_call_audio_wav(long_in, tmp_path / "long_16k.wav")
    assert out_wav.is_file()
    assert duration is not None and 34.5 <= duration <= 35.5
    with wave.open(str(out_wav), "rb") as w:
        assert w.getnchannels() == 1
        assert w.getframerate() == 16000
        assert w.getsampwidth() == 2


def test_diarization_stt_helpers_parse_partially_completed_and_enforce_cadence(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert STT_BATCH_DIARIZED_RATE_PER_MIN == 0.59
    assert estimate_stt_diarized_inr(60.0) == 0.59
    assert estimate_stt_diarized_inr(0.0) == 0.0

    # Strictly enforce >= 3.0s polling interval
    with pytest.raises(ValueError, match="3.0"):
        stt_mod.wait_for_diarization("job-1", poll_interval=1.0)

    # Verify timestamp_granularity fallback when server rejects it with diarization
    wav_file = tmp_path / "sample.wav"
    wav_file.write_bytes(_make_wav_bytes(1.0))
    create_calls: list[dict[str, Any]] = []
    lifecycle: list[str] = []

    class FakeJob:
        job_id = "job-fallback-1"

        def upload_files(self, paths, timeout=60.0):
            lifecycle.append(f"upload:{Path(paths[0]).name}")
            return True

        def start(self):
            lifecycle.append("start")
            return SimpleNamespace(job_state="Pending")

    def fake_create_job(**kwargs):
        create_calls.append(dict(kwargs))
        if "timestamp_granularity" in kwargs:
            err = RuntimeError("timestamp_granularity not supported with diarization")
            setattr(err, "status_code", 400)
            raise err
        return FakeJob()

    monkeypatch.setattr(
        stt_mod,
        "get_sarvam_client",
        lambda timeout=60.0: SimpleNamespace(
            speech_to_text_job=SimpleNamespace(create_job=fake_create_job)
        ),
    )
    job_id = stt_mod.submit_diarization_job(wav_file, language_code="te-IN", num_speakers=2)
    assert job_id == "job-fallback-1"
    assert len(create_calls) == 2
    assert create_calls[0]["with_diarization"] is True
    assert create_calls[0]["timestamp_granularity"] == "segment"
    assert "timestamp_granularity" not in create_calls[1]
    assert lifecycle == ["upload:sample.wav", "start"]

    # Verify PartiallyCompleted terminal state and diarized_transcript.entries[] parsing
    sample_output = {
        "request_id": "req_1",
        "transcript": "అమ్మా, నమస్కారం. బాగున్నాను నాన్న.",
        "language_code": "te-IN",
        "diarized_transcript": {
            "entries": [
                {
                    "transcript": "అమ్మా, నమస్కారం. BP మందులు తీసుకున్నారా?",
                    "start_time_seconds": 0.0,
                    "end_time_seconds": 3.4,
                    "speaker_id": "0",
                },
                {
                    "transcript": "ఆ తీసుకున్నాను బాబు, సోమవారం చెకప్ ఉంది.",
                    "start_time_seconds": 3.6,
                    "end_time_seconds": 7.2,
                    "speaker_id": "1",
                },
            ]
        },
    }

    class FakePollJob:
        def get_status(self):
            return SimpleNamespace(job_state="PartiallyCompleted", error_message=None)

        def get_output_mappings(self):
            return [{"input_file": "sample.wav", "output_file": "0.json"}]

        def download_outputs(self, output_dir: str):
            (Path(output_dir) / "sample.wav.json").write_text(
                json.dumps(sample_output, ensure_ascii=False), encoding="utf-8"
            )
            return True

    monkeypatch.setattr(
        stt_mod,
        "get_sarvam_client",
        lambda timeout=60.0: SimpleNamespace(
            speech_to_text_job=SimpleNamespace(get_job=lambda _jid: FakePollJob())
        ),
    )
    poll_res = stt_mod.poll_and_fetch_diarization("job-partial")
    assert poll_res.job_status == "partially_completed"
    assert len(poll_res.segments) == 2
    assert [s.speaker_raw_id for s in poll_res.segments] == ["0", "1"]
    assert poll_res.segments[0].start_sec == 0.0
    assert poll_res.segments[1].end_sec == 7.2

    # Fallback when diarized_transcript is absent (transcript only)
    segs, txt, lang = stt_mod._parse_diarized_output_payload(
        {"transcript": "Only full transcript", "language_code": "hi-IN"}
    )
    assert len(segs) == 1
    assert segs[0].speaker_raw_id == "0"
    assert segs[0].text == "Only full transcript"
    assert txt == "Only full transcript"
    assert lang == "hi-IN"


def test_full_layer3_flow_partial_completion_audio_delete_speakers_apply_and_idempotency(
    client, monkeypatch: pytest.MonkeyPatch
) -> None:
    tc, db_path, calls_dir = client

    # Seed another profile & open items to test cross-profile rejection.
    nanna = tc.post(
        "/api/profiles",
        json={"display_name": "Nanna", "relationship": "Father", "language_code": "hi-IN"},
    ).json()
    nanna_item = tc.post(
        "/api/open-items",
        json={"profile_id": nanna["id"], "title_en": "Nanna train pass"},
    ).json()
    amma_item = tc.post(
        "/api/open-items",
        json={"profile_id": DEFAULT_PROFILE_ID, "title_en": "Confirm BP tablets"},
    ).json()

    monkeypatch.setattr(
        rec_routes, "submit_diarization_job", lambda *args, **kwargs: "batch-job-123"
    )

    upload_resp = tc.post(
        "/api/call-recordings",
        data={
            "profile_id": DEFAULT_PROFILE_ID,
            "consent_confirmed": "true",
            "consent_note": "Verbal OK at start of call",
            "delete_audio_after": "true",
            "num_speakers_hint": "2",
            "is_sample": "true",
        },
        files={"audio": ("synth_call.wav", _make_wav_bytes(4.0), "audio/wav")},
    )
    assert upload_resp.status_code == 201
    created = upload_resp.json()
    rec_id = created["id"]
    assert created["job_status"] == "submitted"
    assert created["consent_confirmed"] is True
    assert created["consent_note"] == "Verbal OK at start of call"
    assert created["delete_audio_after"] is True
    assert created["audio_deleted"] is False
    assert created["is_sample"] is True

    wav_files = list(calls_dir.glob("call_*.wav"))
    assert len(wav_files) == 1
    saved_wav_path = wav_files[0]

    # Cooldown guard: immediate GET does NOT poll upstream within 3s.
    poll_calls = 0

    def fake_poll(job_id: str) -> DiarizationPollResult:
        nonlocal poll_calls
        poll_calls += 1
        assert job_id == "batch-job-123"
        return DiarizationPollResult(
            job_id=job_id,
            job_status="partially_completed",
            raw_state="PartiallyCompleted",
            segments=[
                DiarizedSegment(0, "0", 0.0, 1.8, "అమ్మా BP మందులు వేసుకున్నారా?", "te-IN"),
                DiarizedSegment(1, "1", 2.0, 3.9, "ఆ తీసుకున్నాను. సోమవారం చెకప్ ఉంది.", "te-IN"),
            ],
            transcript="అమ్మా BP మందులు వేసుకున్నారా? ఆ తీసుకున్నాను. సోమవారం చెకప్ ఉంది.",
            language_code="te-IN",
            error_message="Completed partially.",
        )

    def fake_auto_debrief(segments, speaker_labels, open_items, profile, usage_out=None):
        assert len(segments) == 2
        assert speaker_labels == {"0": "Speaker 1", "1": "Speaker 2"}
        if usage_out is not None:
            usage_out.update(
                {
                    "model_id": "sarvam-105b",
                    "input_tokens": 500,
                    "output_tokens": 200,
                    "cached_input_tokens": 0,
                    "latency_ms": 150,
                    "attempts": 1,
                    "used_fallback_format": False,
                    "estimated_inr": 0.01,
                }
            )
        return {
            "summary_en": "Confirmed BP tablets and learned about Monday checkup.",
            "summary_te": "బీపీ మందులు తీసుకున్నారని తెలిసింది. సోమవారం చెకప్ ఉంది.",
            "summary_local": "బీపీ మందులు తీసుకున్నారని తెలిసింది. సోమవారం చెకప్ ఉంది.",
            "resolved_item_ids": [amma_item["id"], nanna_item["id"]],
            "new_open_items": [
                {
                    "title_en": "Check Monday doctor visit outcome",
                    "title_te": "సోమవారం డాక్టర్ చెకప్ గురించి అడగండి",
                    "title_local": "సోమవారం డాక్టర్ చెకప్ గురించి అడగండి",
                    "item_kind": "follow_up",
                    "due_hint": "Monday evening",
                }
            ],
            "new_memories": ["BP checkup is on Monday"],
        }

    monkeypatch.setattr(rec_routes, "poll_and_fetch_diarization", fake_poll)
    monkeypatch.setattr(rec_routes, "generate_auto_debrief", fake_auto_debrief)

    early = tc.get(f"/api/call-recordings/{rec_id}")
    assert early.status_code == 200
    assert poll_calls == 0
    assert early.json()["job_status"] == "submitted"

    # Simulate cooldown expiry so next GET polls and completes.
    rec_routes._LAST_POLL_MONOTONIC[rec_id] -= 4.0
    detail_resp = tc.get(f"/api/call-recordings/{rec_id}")
    assert detail_resp.status_code == 200
    detail = detail_resp.json()
    assert poll_calls == 1
    assert detail["job_status"] == "partially_completed"
    assert [s["speaker_raw_id"] for s in detail["segments"]] == ["0", "1"]
    assert detail["speaker_labels"] == {"0": "Speaker 1", "1": "Speaker 2"}

    # Raw audio physically deleted and audio_deleted_at recorded.
    assert not saved_wav_path.exists()
    assert detail["audio_deleted"] is True
    assert detail["audio_deleted_at"] is not None

    # Draft debrief filtered cross-profile item ID automatically.
    draft = detail["debrief"]
    assert draft is not None
    assert draft["status"] == "draft"
    assert draft["source"] == "auto_diarized"
    assert draft["resolved_item_ids"] == [amma_item["id"]]
    assert len(draft["new_items"]) == 1
    assert draft["new_memories"] == ["BP checkup is on Monday"]

    # Telemetry recorded both stt_batch and llm.
    summary = tc.get("/api/telemetry/summary").json()
    assert "stt_batch" in summary["by_pillar"]
    assert "llm" in summary["by_pillar"]
    assert summary["by_pillar"]["stt_batch"]["estimated_inr"] == pytest.approx(
        estimate_stt_diarized_inr(4.0), rel=1e-4
    )

    # Rename speakers and validate bad labels rejected.
    assert (
        tc.patch(
            f"/api/call-recordings/{rec_id}/speakers",
            json={"labels": {"0": "   "}},
        ).status_code
        == 400
    )
    assert (
        tc.patch(
            f"/api/call-recordings/{rec_id}/speakers",
            json={"labels": {"0": "x" * 41}},
        ).status_code
        == 400
    )
    renamed = tc.patch(
        f"/api/call-recordings/{rec_id}/speakers",
        json={"labels": {"0": "Me", "1": "Amma"}},
    )
    assert renamed.status_code == 200
    assert renamed.json()["speaker_labels"] == {"0": "Me", "1": "Amma"}

    # Explicit cross-profile item ID on /apply must return 400 and mutate NOTHING.
    bad_apply = tc.post(
        f"/api/call-recordings/{rec_id}/debrief/apply",
        json={"resolved_item_ids": [amma_item["id"], nanna_item["id"]]},
    )
    assert bad_apply.status_code == 400
    amma_still_open = tc.get(
        f"/api/open-items?profile_id={DEFAULT_PROFILE_ID}&status=open"
    ).json()
    assert [i["id"] for i in amma_still_open] == [amma_item["id"]]

    # Valid atomic /apply.
    apply_payload = {
        "summary_en": "Edited summary: BP tablets confirmed.",
        "summary_local": "బీపీ మందులు నిర్ధారించబడ్డాయి.",
        "resolved_item_ids": [amma_item["id"]],
        "new_items": [
            {
                "title_en": "Ask about Monday checkup",
                "title_local": "సోమవారం చెకప్ అడగండి",
                "item_kind": "follow_up",
                "due_hint": "Monday",
            }
        ],
        "new_memories": ["BP checkup is on Monday", "bp checkup is on monday"],
    }
    applied1 = tc.post(
        f"/api/call-recordings/{rec_id}/debrief/apply",
        json=apply_payload,
    )
    assert applied1.status_code == 200
    a1 = applied1.json()
    assert a1["already_applied"] is False
    assert a1["debrief"]["status"] == "applied"
    assert a1["resolved_item_ids"] == [amma_item["id"]]
    assert len(a1["created_items"]) == 1
    assert a1["created_items"][0]["source_type"] == "call_recording"
    assert a1["created_items"][0]["source_id"] == rec_id
    assert len(a1["added_memories"]) == 1
    assert a1["added_memories"][0]["source_ref"] == f"call:{rec_id}"
    assert a1["last_call_at"] is not None

    # Double-click idempotency: zero duplicate items or memories.
    applied2 = tc.post(
        f"/api/call-recordings/{rec_id}/debrief/apply",
        json=apply_payload,
    )
    assert applied2.status_code == 200
    a2 = applied2.json()
    assert a2["already_applied"] is True
    assert a2["created_items"] == []
    assert a2["added_memories"] == []

    # Check persisted state across endpoints.
    amma_open = tc.get(
        f"/api/open-items?profile_id={DEFAULT_PROFILE_ID}&status=open"
    ).json()
    assert len(amma_open) == 1
    assert amma_open[0]["title_en"] == "Ask about Monday checkup"
    amma_resolved = tc.get(
        f"/api/open-items?profile_id={DEFAULT_PROFILE_ID}&status=resolved"
    ).json()
    assert [i["id"] for i in amma_resolved] == [amma_item["id"]]

    profiles = {p["id"]: p for p in tc.get("/api/profiles").json()}
    assert profiles[DEFAULT_PROFILE_ID]["memory_count"] == 1
    assert profiles[DEFAULT_PROFILE_ID]["last_call_at"] == a1["last_call_at"]
    assert profiles[nanna["id"]]["open_item_count"] == 1

    # Applied debrief cannot be discarded.
    assert tc.post(f"/api/call-recordings/{rec_id}/debrief/discard").status_code == 409

    # DELETE recording removes row & segments, preserves applied debrief with call_recording_id=NULL.
    del_resp = tc.delete(f"/api/call-recordings/{rec_id}")
    assert del_resp.status_code == 200
    assert del_resp.json()["deleted"] is True

    conn = connect_db(db_path)
    try:
        assert conn.execute("SELECT COUNT(*) FROM call_recordings WHERE id = ?", (rec_id,)).fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM transcript_segments WHERE call_recording_id = ?", (rec_id,)).fetchone()[0] == 0
        preserved = conn.execute(
            "SELECT * FROM debriefs WHERE id = ?", (draft["id"],)
        ).fetchone()
        assert preserved is not None
        assert preserved["status"] == "applied"
        assert preserved["call_recording_id"] is None
    finally:
        conn.close()


def test_delete_keeps_audio_until_deleted_and_discard_removes_draft_only(
    client, monkeypatch: pytest.MonkeyPatch
) -> None:
    tc, db_path, calls_dir = client

    monkeypatch.setattr(
        rec_routes, "submit_diarization_job", lambda *args, **kwargs: "batch-job-draft"
    )
    upload = tc.post(
        "/api/call-recordings",
        data={
            "profile_id": DEFAULT_PROFILE_ID,
            "consent_confirmed": "1",
            "delete_audio_after": "false",
        },
        files={"audio": ("keep.wav", _make_wav_bytes(2.0), "audio/wav")},
    )
    assert upload.status_code == 201
    rec_id = upload.json()["id"]
    wav_path = next(calls_dir.glob("call_*.wav"))
    assert wav_path.is_file()

    monkeypatch.setattr(
        rec_routes,
        "poll_and_fetch_diarization",
        lambda jid: DiarizationPollResult(
            job_id=jid,
            job_status="completed",
            raw_state="Completed",
            segments=[DiarizedSegment(0, "0", 0.0, 2.0, "Hello Amma", "en-IN")],
            transcript="Hello Amma",
            language_code="en-IN",
        ),
    )
    monkeypatch.setattr(
        rec_routes,
        "generate_auto_debrief",
        lambda *args, **kwargs: {
            "summary_en": "Quick hello.",
            "summary_te": "హలో చెప్పారు.",
            "summary_local": "హలో చెప్పారు.",
            "resolved_item_ids": [],
            "new_open_items": [],
            "new_memories": ["Likes morning calls"],
        },
    )

    rec_routes._LAST_POLL_MONOTONIC[rec_id] -= 4.0
    detail = tc.get(f"/api/call-recordings/{rec_id}").json()
    assert detail["audio_deleted"] is False
    assert wav_path.is_file()
    assert detail["debrief"]["status"] == "draft"

    # Discard removes draft debrief while leaving transcript & audio intact.
    discard = tc.post(f"/api/call-recordings/{rec_id}/debrief/discard")
    assert discard.status_code == 200
    assert discard.json()["discarded"] is True
    after_discard = tc.get(f"/api/call-recordings/{rec_id}").json()
    assert after_discard["debrief"] is None
    assert len(after_discard["segments"]) == 1
    assert wav_path.is_file()

    # Retry recreates draft debrief.
    retried = tc.post(f"/api/call-recordings/{rec_id}/debrief/retry")
    assert retried.status_code == 200
    assert retried.json()["debrief"]["status"] == "draft"

    # DELETE recording deletes remaining audio file, segments, and draft debrief.
    del_resp = tc.delete(f"/api/call-recordings/{rec_id}")
    assert del_resp.status_code == 200
    assert not wav_path.exists()

    conn = connect_db(db_path)
    try:
        assert conn.execute("SELECT COUNT(*) FROM call_recordings WHERE id = ?", (rec_id,)).fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM transcript_segments WHERE call_recording_id = ?", (rec_id,)).fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM debriefs WHERE call_recording_id = ?", (rec_id,)).fetchone()[0] == 0
    finally:
        conn.close()


def test_generate_auto_debrief_uses_plain_text_speaker_transcript(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def fake_completions_v2(**kwargs: Any):
        captured["kwargs"] = kwargs
        return SimpleNamespace(
            id="req_auto_deb",
            choices=[
                SimpleNamespace(
                    message=SimpleNamespace(
                        content=json.dumps(
                            {
                                "summary_en": "Talked about BP tablets and Sunday visit.",
                                "summary_te": "బీపీ మందులు మరియు ఆదివారం గురించి మాట్లాడారు.",
                                "resolved_item_ids": ["ITEM-1"],
                                "new_open_items": [
                                    {
                                        "title_en": "Call Sunday evening",
                                        "title_te": "ఆదివారం సాయంత్రం కాల్ చేయండి",
                                        "item_kind": "follow_up",
                                        "due_hint": "Sunday",
                                    }
                                ],
                                "new_memories": ["Prefers Sunday evening calls"],
                            },
                            ensure_ascii=False,
                        )
                    )
                )
            ],
            usage=SimpleNamespace(
                prompt_tokens=300,
                completion_tokens=120,
                prompt_tokens_details=None,
            ),
        )

    monkeypatch.setattr(
        llm_mod,
        "get_sarvam_client",
        lambda timeout=60.0: SimpleNamespace(
            chat=SimpleNamespace(completions_v2=fake_completions_v2)
        ),
    )

    usage: dict[str, Any] = {}
    res = llm_mod.generate_auto_debrief(
        segments=[
            {"speaker_raw_id": "0", "start_sec": 0.0, "end_sec": 3.0, "text": "BP మందులు తీసుకున్నారా?"},
            {"speaker_raw_id": "1", "start_sec": 3.2, "end_sec": 6.0, "text": "ఆ తీసుకున్నాను."},
        ],
        speaker_labels={"0": "Me", "1": "Amma"},
        open_items=[{"id": "oi-1", "title_en": "Ask about BP tablets", "item_kind": "question"}],
        profile={"display_name": "Amma", "relationship": "Mother", "language_code": "te-IN"},
        usage_out=usage,
    )
    user_msg = captured["kwargs"]["messages"][1]["content"]
    assert "[00:00-00:03] Me: BP మందులు తీసుకున్నారా?" in user_msg
    assert "[00:03-00:06] Amma: ఆ తీసుకున్నాను." in user_msg
    assert '"speaker_raw_id"' not in user_msg
    assert res["summary_local"] == res["summary_te"]
    assert res["new_open_items"][0]["title_local"] == res["new_open_items"][0]["title_te"]
    assert res["new_memories"] == ["Prefers Sunday evening calls"]
    assert usage["input_tokens"] == 300


def test_llm_aliases_uuidv4_open_items_across_debrief_and_call_card(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    uuid1 = "bad87c6d-7c20-40ac-83d7-a02ae6bda5a5"
    uuid2 = "f12e9a40-1b3c-4e5f-9a8b-7c6d5e4f3a2b"
    prompts_seen: list[str] = []

    def fake_completions_v2(**kwargs: Any):
        sys_txt = kwargs["messages"][0]["content"]
        usr_txt = kwargs["messages"][1]["content"]
        prompts_seen.append(usr_txt)
        if "pre-call briefing card" in sys_txt.lower():
            return SimpleNamespace(
                id="req_cc_alias",
                choices=[
                    SimpleNamespace(
                        message=SimpleNamespace(
                            content=json.dumps(
                                {
                                    "title": "Call prep with Amma",
                                    "openers": [
                                        {
                                            "en": "Amma, did you take your BP tablets?",
                                            "te": "అమ్మా, బీపీ మందులు వేసుకున్నారా?",
                                            "open_item_id": "ITEM-1",
                                        },
                                        {
                                            "en": "I wanted to ask about the bill.",
                                            "te": "బిల్లు గురించి అడగాలనుకున్నాను.",
                                            "open_item_id": "bad87c6d-7c20-409ac-83d7-a02ae6bda5a5",
                                        },
                                    ],
                                    "script_en": "Ask about BP tablets and bill.",
                                    "script_te": "అమ్మా, బీపీ మందులు వేసుకున్నారా?",
                                },
                                ensure_ascii=False,
                            )
                        )
                    )
                ],
                usage=SimpleNamespace(prompt_tokens=200, completion_tokens=80, prompt_tokens_details=None),
            )
        return SimpleNamespace(
            id="req_deb_alias",
            choices=[
                SimpleNamespace(
                    message=SimpleNamespace(
                        content=json.dumps(
                            {
                                "summary_en": "BP confirmed.",
                                "summary_te": "బీపీ నిర్ధారించారు.",
                                "resolved_item_ids": [
                                    "ITEM-1",
                                    "item-99",
                                    "bad87c6d-7c20-409ac-83d7-a02ae6bda5a5",
                                ],
                                "new_open_items": [],
                                "new_memories": [],
                            },
                            ensure_ascii=False,
                        )
                    )
                )
            ],
            usage=SimpleNamespace(prompt_tokens=200, completion_tokens=60, prompt_tokens_details=None),
        )

    monkeypatch.setattr(
        llm_mod,
        "get_sarvam_client",
        lambda timeout=60.0: SimpleNamespace(
            chat=SimpleNamespace(completions_v2=fake_completions_v2)
        ),
    )

    items = [
        {"id": uuid1, "title_en": "Confirm BP tablets", "item_kind": "question"},
        {"id": uuid2, "title_en": "Electricity bill", "item_kind": "follow_up"},
    ]
    profile = {"display_name": "Amma", "relationship": "Mother", "language_code": "te-IN"}

    auto_res = llm_mod.generate_auto_debrief(
        [{"speaker_raw_id": "0", "start_sec": 0.0, "end_sec": 2.0, "text": "BP tablets ok?"}],
        {"0": "Me"},
        items,
        profile,
    )
    manual_res = llm_mod.parse_debrief("Confirmed BP tablets.", items, profile=profile)
    card_res = llm_mod.generate_call_card(profile, items, [])

    assert len(prompts_seen) == 3
    for prompt in prompts_seen:
        assert "ITEM-1" in prompt
        assert "ITEM-2" in prompt
        assert uuid1 not in prompt
        assert uuid2 not in prompt

    assert auto_res["resolved_item_ids"] == [uuid1]
    assert manual_res["resolved_item_ids"] == [uuid1]
    assert card_res["openers"][0]["open_item_id"] == uuid1
    assert card_res["openers"][1]["open_item_id"] is None

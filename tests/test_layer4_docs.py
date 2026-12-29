"""Deterministic Layer 4 tests: v4 migration, Doc AI contract, SHA-256 cache, read-aloud, follow-up."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.db import (
    DEFAULT_PROFILE_ID,
    _apply_v1,
    _apply_v2,
    _apply_v3,
    _seed_default_profile,
    connect_db,
    get_schema_version,
    init_db,
)
from backend.main import app
from backend.routes import documents as doc_routes
from backend.sarvam import doc_ai as doc_ai_mod
from backend.sarvam import llm as llm_mod
from backend.sarvam.doc_ai import DocParsePollResult
from backend.sarvam.translate import TranslateResult
from backend.sarvam.tts_provider import TTSRequest, TTSResult
from backend.telemetry import DOC_AI_PARSE_RATE_PER_PAGE, estimate_doc_ai_parse_inr


def _fake_llm_response(content: str, prompt_tokens: int = 500, completion_tokens: int = 200):
    return SimpleNamespace(
        id="req_llm_l4",
        choices=[SimpleNamespace(message=SimpleNamespace(content=content, reasoning_content=None))],
        usage=SimpleNamespace(
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            prompt_tokens_details=None,
        ),
    )


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_path = tmp_path / "gharline_l4.db"
    audio_dir = tmp_path / "audio_l4"
    uploads_dir = tmp_path / "uploads_l4"
    audio_dir.mkdir(parents=True, exist_ok=True)
    uploads_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("GHARLINE_DB_PATH", str(db_path))
    monkeypatch.setenv("GHARLINE_AUDIO_DIR", str(audio_dir))
    monkeypatch.setenv("GHARLINE_UPLOADS_DIR", str(uploads_dir))
    monkeypatch.setenv("TTS_PROVIDER", "public")
    monkeypatch.setenv("SARVAM_API_KEY", "dummy-api-key-not-real")
    doc_routes._LAST_POLL_MONOTONIC.clear()
    init_db(db_path)
    with TestClient(app) as tc:
        yield tc, db_path, uploads_dir, audio_dir
    doc_routes._LAST_POLL_MONOTONIC.clear()


def test_v3_to_v4_migration_is_idempotent_and_preserves_existing_rows(
    tmp_path: Path,
) -> None:
    db_file = tmp_path / "upgrade_v4.db"
    conn = connect_db(db_file)
    try:
        _apply_v1(conn)
        _apply_v2(conn)
        _apply_v3(conn)
        _seed_default_profile(conn)
        conn.execute(
            """
            INSERT INTO open_items (
                id, profile_id, title_en, item_kind, status, source_type, created_at
            ) VALUES ('oi-pre-v4', ?, 'Existing item', 'follow_up', 'open', 'manual', '2026-12-27T00:00:00+00:00')
            """,
            (DEFAULT_PROFILE_ID,),
        )
        conn.commit()
        assert get_schema_version(conn) == 3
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

        cols = {row[1] for row in conn.execute("PRAGMA table_info(documents)").fetchall()}
        assert {
            "id",
            "profile_id",
            "doc_kind",
            "original_filename",
            "file_sha256",
            "file_path",
            "provider_job_id",
            "job_status",
            "page_count",
            "raw_ocr_text",
            "explanation_en",
            "explanation_te",
            "extracted_fields_json",
            "doc_ai_model",
            "translation_model",
            "disclaimer_text",
            "is_sample",
            "error_message",
            "tts_audio_path",
            "tts_audio_mime",
            "tts_model",
            "tts_speaker",
            "language_code",
            "created_at",
            "completed_at",
        }.issubset(cols)

        indexes = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='documents'"
            ).fetchall()
        }
        assert {"idx_documents_sha", "idx_documents_profile"}.issubset(indexes)

        # Verify CHECK constraints on doc_kind and job_status
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                """
                INSERT INTO documents (
                    id, profile_id, doc_kind, original_filename, file_sha256,
                    job_status, disclaimer_text, created_at
                ) VALUES ('bad-kind', ?, 'tax_form', 'a.png', 'abc', 'uploaded', 'aid', '2026-12-27T00:00:00+00:00')
                """,
                (DEFAULT_PROFILE_ID,),
            )

        # Existing rows preserved
        old_item = conn.execute(
            "SELECT title_en FROM open_items WHERE id = 'oi-pre-v4'"
        ).fetchone()
        assert old_item is not None and old_item["title_en"] == "Existing item"

        # Profile delete sets documents.profile_id = NULL (does not delete document)
        conn.execute(
            """
            INSERT INTO documents (
                id, profile_id, doc_kind, original_filename, file_sha256,
                job_status, disclaimer_text, created_at
            ) VALUES ('doc-keep', ?, 'electricity', 'bill.png', 'sha1', 'uploaded', 'aid', '2026-12-27T00:00:00+00:00')
            """,
            (DEFAULT_PROFILE_ID,),
        )
        conn.commit()
        conn.execute("DELETE FROM family_profiles WHERE id = ?", (DEFAULT_PROFILE_ID,))
        conn.commit()
        kept = conn.execute(
            "SELECT profile_id FROM documents WHERE id = 'doc-keep'"
        ).fetchone()
        assert kept is not None and kept["profile_id"] is None
    finally:
        conn.close()


def test_doc_ai_parse_and_poll_contract(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    sample_png = tmp_path / "bill.png"
    sample_png.write_bytes(b"\x89PNG\r\n\x1a\nfake")

    parse_calls: list[dict[str, Any]] = []

    def fake_parse(**kwargs: Any):
        parse_calls.append(kwargs)
        return SimpleNamespace(job_id="job-doc-123", status="pending", run_id="run-1")

    def fake_get_status(job_id: str):
        assert job_id == "job-doc-123"
        return SimpleNamespace(
            job_id=job_id,
            status="PARTIALLY_COMPLETED",
            usage=SimpleNamespace(pages_total=2, pages_succeeded=2, pages_failed=0),
            error=None,
        )

    def fake_get_results(job_id: str):
        return SimpleNamespace(
            type="digitise",
            job_id=job_id,
            status="partially_completed",
            usage=SimpleNamespace(pages_total=2, pages_succeeded=2),
            documents=[
                SimpleNamespace(
                    filename="bill.png",
                    page_count=2,
                    warnings=["Low contrast on stamp"],
                    pages=[
                        SimpleNamespace(
                            page_num=2,
                            blocks=[
                                SimpleNamespace(reading_order=2, text="Due Date: 05 Jan 2027"),
                                SimpleNamespace(
                                    reading_order=1,
                                    text="<table><tr><td>Total</td><td>₹1,428.50</td></tr></table>",
                                ),
                            ],
                        ),
                        SimpleNamespace(
                            page_num=1,
                            blocks=[
                                SimpleNamespace(reading_order=1, text="DEMO POWER CORP (SAMPLE)")
                            ],
                        ),
                    ],
                )
            ],
        )

    fake_client = SimpleNamespace(
        doc_ai=SimpleNamespace(
            parse=fake_parse,
            get_status=fake_get_status,
            get_results=fake_get_results,
            get_capabilities=lambda: SimpleNamespace(
                model_dump=lambda exclude_none=True: {
                    "api_contract": "v1",
                    "limits": {"max_source_bytes": 20971520},
                }
            ),
        )
    )
    monkeypatch.setattr(doc_ai_mod, "get_sarvam_client", lambda timeout=120.0: fake_client)

    # Guard against legacy "sarvam-vision" model string
    with pytest.raises(ValueError, match="sarvam-vision-v1"):
        doc_ai_mod.submit_doc_parse_job(sample_png, model="sarvam-vision")

    assert doc_ai_mod.content_type_for_doc_kind("prescription") == "mixed"
    assert doc_ai_mod.content_type_for_doc_kind("hospital") == "mixed"
    assert doc_ai_mod.content_type_for_doc_kind("electricity") == "printed"
    assert doc_ai_mod.content_type_for_doc_kind("bank") == "printed"

    job_id = doc_ai_mod.submit_doc_parse_job(
        sample_png, language="indic", content_type="printed"
    )
    assert job_id == "job-doc-123"
    assert len(parse_calls) == 1
    call = parse_calls[0]
    assert call["output_format"] == "md"
    assert call["auto_orient"] is True
    assert call["language"] == "indic"
    assert call["content_type"] == "printed"
    assert call.get("model") in (None, "sarvam-vision-v1")
    assert call.get("model") != "sarvam-vision"

    # Case-insensitive terminal status + reading_order ordering + HTML table preserved verbatim
    poll_res = doc_ai_mod.poll_and_fetch_doc_parse("job-doc-123")
    assert poll_res.job_status == "partially_completed"
    assert poll_res.page_count == 2
    assert poll_res.blocks_count == 3
    assert "<table><tr><td>Total</td><td>₹1,428.50</td></tr></table>" in poll_res.raw_ocr_text
    assert poll_res.raw_ocr_text.index("DEMO POWER CORP") < poll_res.raw_ocr_text.index("<table>")
    assert poll_res.raw_ocr_text.index("<table>") < poll_res.raw_ocr_text.index("Due Date: 05 Jan 2027")

    # Rejected terminal state handled cleanly
    fake_client.doc_ai.get_status = lambda _jid: SimpleNamespace(
        job_id=_jid,
        status="REJECTED",
        usage=SimpleNamespace(pages_total=0, pages_succeeded=0),
        error=SimpleNamespace(code="DOCUMENT_UNREADABLE", message="Unsupported image"),
    )
    rejected = doc_ai_mod.poll_and_fetch_doc_parse("job-doc-123")
    assert rejected.job_status == "rejected"
    assert "DOCUMENT_UNREADABLE" in (rejected.error_message or "")

    caps = doc_ai_mod.get_doc_ai_capabilities()
    assert caps["api_contract"] == "v1"
    assert DOC_AI_PARSE_RATE_PER_PAGE == 0.50
    assert estimate_doc_ai_parse_inr(3) == 1.50
    assert estimate_doc_ai_parse_inr(3, cache_hit=True) == 0.0


def test_explain_document_prompt_and_schema_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[dict[str, Any]] = []

    def fake_completions_v2(**kwargs: Any):
        calls.append(kwargs)
        if len(calls) == 1:
            err = RuntimeError("json_schema rejected")
            err.status_code = 400  # type: ignore[attr-defined]
            raise err
        return _fake_llm_response(
            json.dumps(
                {
                    "summary_title": "Electricity bill due 05 Jan 2027",
                    "issuer": "DEMO POWER CORP (SAMPLE)",
                    "amount_inr": "1,428.50",
                    "due_date": "05 Jan 2027",
                    "account_ref": "DEMO-000-4821",
                    "actions": ["Pay ₹1,428.50 before 05 Jan 2027"],
                    "red_flags": ["Late fee ₹50 applies after due date"],
                    "explanation_en": "Electricity bill for 312 kWh totaling ₹1,428.50 due 05 Jan 2027.",
                    "explanation_local": "ఈ కరెంట్ బిల్లు ₹1,428.50. జనవరి 5 లోపు కట్టాలి.",
                },
                ensure_ascii=False,
            )
        )

    monkeypatch.setattr(
        llm_mod,
        "get_sarvam_client",
        lambda timeout=60.0: SimpleNamespace(
            chat=SimpleNamespace(completions_v2=fake_completions_v2)
        ),
    )

    usage: dict[str, Any] = {}
    res = llm_mod.explain_document(
        "DEMO POWER CORP 312 kWh ₹1,428.50 Due 05 Jan 2027",
        "electricity",
        {"display_name": "Amma", "language_code": "te-IN"},
        usage_out=usage,
    )
    assert len(calls) == 2
    assert calls[0]["max_tokens"] == 1536
    assert calls[0]["response_format"]["type"] == "json_schema"
    assert calls[1]["response_format"]["type"] == "json_object"
    assert res["amount_inr"] == "1,428.50"
    assert res["due_date"] == "05 Jan 2027"
    assert res["account_ref"] == "DEMO-000-4821"
    assert "₹1,428.50" in res["explanation_local"]
    assert usage["used_fallback_format"] is True


def test_upload_validation_rejects_bad_extensions_and_oversize(
    client: tuple[TestClient, Path, Path, Path],
) -> None:
    tc, _db, uploads_dir, _audio = client

    bad_ext = tc.post(
        "/api/documents",
        data={"doc_kind": "electricity"},
        files={"file": ("notes.txt", b"hello world", "text/plain")},
    )
    assert bad_ext.status_code == 400
    assert "unsupported" in bad_ext.json()["detail"].lower()

    bad_kind = tc.post(
        "/api/documents",
        data={"doc_kind": "passport"},
        files={"file": ("scan.png", b"\x89PNGfake", "image/png")},
    )
    assert bad_kind.status_code == 400

    oversize = tc.post(
        "/api/documents",
        data={"doc_kind": "electricity"},
        files={"file": ("big.pdf", b"0" * (20 * 1024 * 1024 + 1), "application/pdf")},
    )
    assert oversize.status_code == 400
    assert "20 mb" in oversize.json()["detail"].lower()
    assert list(uploads_dir.iterdir()) == []


def test_full_layer4_flow_cache_read_aloud_followup_and_delete(
    client: tuple[TestClient, Path, Path, Path],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tc, db_path, uploads_dir, audio_dir = client

    submit_calls: list[tuple[str, str]] = []
    poll_calls = 0
    translate_calls = 0
    tts_calls: list[TTSRequest] = []

    def fake_submit(file_path, *, language="indic", content_type="printed", model=None):
        submit_calls.append((language, content_type))
        return f"job-live-{len(submit_calls)}"

    def fake_poll(job_id: str) -> DocParsePollResult:
        nonlocal poll_calls
        poll_calls += 1
        return DocParsePollResult(
            job_status="completed",
            raw_state="completed",
            raw_ocr_text="DEMO POWER CORP (SAMPLE)\nConsumer ID: DEMO-000-4821\n312 kWh\n<table><tr><td>Total</td><td>₹1,428.50</td></tr></table>\nDue Date: 05 Jan 2027\nLate fee ₹50",
            page_count=2,
            blocks_count=4,
            model="sarvam-vision-v1",
        )

    def fake_explain(raw_ocr_text: str, doc_kind: str, profile: dict[str, Any], usage_out=None):
        if usage_out is not None:
            usage_out.update(
                {
                    "model_id": "sarvam-105b",
                    "input_tokens": 600,
                    "output_tokens": 220,
                    "cached_input_tokens": 0,
                    "latency_ms": 420,
                    "attempts": 1,
                    "used_fallback_format": False,
                    "estimated_inr": 0.0115,
                }
            )
        # Deliberately omit Telugu script to verify automatic translate_text polish + telemetry!
        return {
            "summary_title": "Electricity bill due 05 Jan 2027",
            "issuer": "DEMO POWER CORP (SAMPLE)",
            "amount_inr": "1,428.50",
            "due_date": "05 Jan 2027",
            "account_ref": "DEMO-000-4821",
            "actions": ["Verify DEMO-000-4821 and pay ₹1,428.50 before 05 Jan 2027"],
            "red_flags": ["₹50 late fee applies after due date"],
            "explanation_en": "Electricity bill for 312 kWh totaling ₹1,428.50, due 05 Jan 2027.",
            "explanation_local": "English only placeholder to trigger fallback translation.",
        }

    def fake_translate(text: str, *, source_language_code="en-IN", target_language_code="te-IN", mode="modern-colloquial"):
        nonlocal translate_calls
        translate_calls += 1
        return TranslateResult(
            translated_text="312 యూనిట్లకు కరెంట్ బిల్లు ₹1,428.50. జనవరి 5 లోపు కట్టాలి.",
            source_language_code=source_language_code,
            target_language_code=target_language_code,
            model="mayura:v1",
            mode=mode,
            char_count=len(text),
            chunk_count=1,
            latency_ms=190,
            request_ids=["req_tr_l4"],
            estimated_inr=round((len(text) / 1000.0) * 2.0, 6),
        )

    class FakeTTSProvider:
        def synthesize(self, request: TTSRequest) -> TTSResult:
            tts_calls.append(request)
            return TTSResult(
                audio_bytes=b"ID3" + b"\x01" * 128,
                content_type="audio/mpeg",
                codec="mp3",
                sample_rate=22050,
                provider_label="public",
                model_label="bulbul:v4-flash",
                latency_ms=300,
                char_count=len(request.text),
                chunk_count=1,
                estimated_inr=round((len(request.text) / 1000.0) * 2.0, 6),
                request_ids=["req_tts_l4"],
                warnings=[],
            )

    monkeypatch.setattr("backend.routes.documents.submit_doc_parse_job", fake_submit)
    monkeypatch.setattr("backend.routes.documents.poll_and_fetch_doc_parse", fake_poll)
    monkeypatch.setattr("backend.routes.documents.explain_document", fake_explain)
    monkeypatch.setattr("backend.routes.documents.translate_text", fake_translate)
    monkeypatch.setattr("backend.routes.documents.get_tts_provider", lambda: FakeTTSProvider())

    # 1. Load synthetic electricity sample
    up1 = tc.post(
        "/api/documents/load-sample",
        json={"sample_key": "electricity", "profile_id": DEFAULT_PROFILE_ID},
    )
    assert up1.status_code == 201
    d1 = up1.json()
    doc_id = d1["id"]
    assert d1["is_sample"] is True
    assert d1["job_status"] == "processing"
    assert d1["cache_hit"] is False
    assert d1["disclaimer_text"]
    assert submit_calls == [("indic", "printed")]

    # Immediate GET respects 3.0s poll cooldown (does not call poll yet)
    cool = tc.get(f"/api/documents/{doc_id}")
    assert cool.status_code == 200
    assert cool.json()["job_status"] == "processing"
    assert cool.json()["disclaimer_text"]
    assert poll_calls == 0

    # Advance past cooldown -> completes, runs explain_document + translate_text polish
    doc_routes._LAST_POLL_MONOTONIC[doc_id] -= 4.0
    done = tc.get(f"/api/documents/{doc_id}")
    assert done.status_code == 200
    dd = done.json()
    assert dd["job_status"] == "completed"
    assert dd["page_count"] == 2
    assert "₹1,428.50" in dd["raw_ocr_text"]
    assert "<table>" in dd["raw_ocr_text"]
    assert dd["extracted_fields"]["amount_inr"] == "1,428.50"
    assert dd["extracted_fields"]["due_date"] == "05 Jan 2027"
    assert dd["translation_model"] == "mayura:v1"
    assert "కరెంట్ బిల్లు" in dd["explanation_local"]
    assert dd["disclaimer_text"]
    assert poll_calls == 1
    assert translate_calls == 1

    # 2. Repeat load-sample for SAME profile & language -> SHA-256 cache hit, zero extra submit!
    up2 = tc.post(
        "/api/documents/load-sample",
        json={"sample_key": "electricity", "profile_id": DEFAULT_PROFILE_ID},
    )
    assert up2.status_code == 200
    d2 = up2.json()
    assert d2["id"] == doc_id
    assert d2["cache_hit"] is True
    assert d2["estimated_inr"] == 0.0
    assert d2["disclaimer_text"]
    assert len(submit_calls) == 1

    # 3. Read aloud via TTSProvider -> 1st live, 2nd cache hit at ₹0.00
    ra1 = tc.post(f"/api/documents/{doc_id}/read-aloud", json={"pace": 1.0})
    assert ra1.status_code == 200
    r1 = ra1.json()
    assert r1["cache_hit"] is False
    assert r1["model_label"] == "bulbul:v4-flash"
    assert r1["estimated_inr"] > 0
    assert r1["disclaimer_text"]
    assert r1["document"]["disclaimer_text"]
    assert len(tts_calls) == 1

    audio_resp = tc.get(f"/api/documents/{doc_id}/audio")
    assert audio_resp.status_code == 200
    assert audio_resp.headers["content-type"].startswith("audio/mpeg")

    ra2 = tc.post(f"/api/documents/{doc_id}/read-aloud", json={"pace": 1.0})
    assert ra2.status_code == 200
    r2 = ra2.json()
    assert r2["cache_hit"] is True
    assert r2["estimated_inr"] == 0.0
    assert len(tts_calls) == 1

    # 4. Cross-profile cache hit (same language te-IN) clones isolated row without extra Doc AI call
    second_te = tc.post(
        "/api/profiles",
        json={
            "display_name": "Nanna",
            "relationship": "Father",
            "language_code": "te-IN",
            "tone_pref": "warm_respectful",
        },
    ).json()
    up_clone = tc.post(
        "/api/documents/load-sample",
        json={"sample_key": "electricity", "profile_id": second_te["id"]},
    )
    assert up_clone.status_code == 200
    d_clone = up_clone.json()
    assert d_clone["id"] != doc_id
    assert d_clone["cache_hit"] is True
    assert d_clone["estimated_inr"] == 0.0
    assert d_clone["profile_id"] == second_te["id"]
    assert len(submit_calls) == 1

    # 5. Add follow-up creates `doc_check` open item linked to chosen profile
    fu = tc.post(
        f"/api/documents/{doc_id}/add-follow-up",
        json={"profile_id": second_te["id"], "due_hint": "05 Jan 2027"},
    )
    assert fu.status_code == 201
    fu_data = fu.json()
    assert fu_data["disclaimer_text"]
    oi = fu_data["open_item"]
    assert oi["item_kind"] == "doc_check"
    assert oi["source_type"] == "document"
    assert oi["source_id"] == doc_id
    assert oi["profile_id"] == second_te["id"]
    assert oi["due_hint"] == "05 Jan 2027"

    # List endpoint always includes non-empty disclaimer_text
    listed = tc.get("/api/documents").json()
    assert len(listed) == 2
    assert all(item["disclaimer_text"] for item in listed)

    # Telemetry check: doc_ai has 1 paid (2 pages = ₹1.00) + 2 cache hits (₹0.00)
    summary = tc.get("/api/telemetry/summary").json()
    assert set(summary["by_pillar"].keys()) == {"doc_ai", "llm", "translate", "tts"}
    assert summary["by_pillar"]["doc_ai"]["count"] == 3
    assert summary["by_pillar"]["doc_ai"]["cache_hits"] == 2
    assert summary["by_pillar"]["doc_ai"]["estimated_inr"] == pytest.approx(1.0, abs=1e-6)
    assert summary["by_pillar"]["tts"]["count"] == 2
    assert summary["by_pillar"]["tts"]["cache_hits"] == 1

    # 6. Deleting original doc removes its DB row, upload file, and cached audio, leaving clone intact
    orig_audio_files = list(audio_dir.glob(f"doc_{doc_id}_*.mp3"))
    assert len(orig_audio_files) == 1
    orig_upload_files = list(uploads_dir.glob(f"doc_{doc_id}.*"))
    assert len(orig_upload_files) == 1

    del_resp = tc.delete(f"/api/documents/{doc_id}")
    assert del_resp.status_code == 200
    assert del_resp.json()["deleted"] is True
    assert tc.get(f"/api/documents/{doc_id}").status_code == 404
    assert list(audio_dir.glob(f"doc_{doc_id}_*.mp3")) == []
    assert list(uploads_dir.glob(f"doc_{doc_id}.*")) == []
    assert tc.get(f"/api/documents/{d_clone['id']}").status_code == 200
    assert list(uploads_dir.glob(f"doc_{d_clone['id']}.*"))

    # Confirm deleting prescription sample submits content_type="mixed"
    rx_up = tc.post(
        "/api/documents/load-sample",
        json={"sample_key": "prescription", "profile_id": DEFAULT_PROFILE_ID},
    )
    assert rx_up.status_code == 201
    assert submit_calls[-1] == ("indic", "mixed")

    # Confirm DB has zero leaked api keys
    raw_db = db_path.read_bytes()
    assert b"dummy-api-key-not-real" not in raw_db

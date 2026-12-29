"""Deterministic Layer 1 backend loop tests with mocked Sarvam calls."""

from __future__ import annotations

import base64
import io
import json
import wave
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.db import DEFAULT_PROFILE_ID, init_db
from backend.main import app
from backend.sarvam import llm as llm_mod
from backend.sarvam import stt as stt_mod
from backend.sarvam import translate as tr_mod
from backend.sarvam.tts_provider import TTSRequest, TTSResult, VERIFIED_PUBLIC_TE_SPEAKERS
from backend.sarvam.tts_public import PublicTTSProvider


def _make_wav_bytes(duration_sec: float, sample_rate: int = 8000) -> bytes:
    buf = io.BytesIO()
    n_frames = int(duration_sec * sample_rate)
    with wave.open(buf, "wb") as wav_out:
        wav_out.setnchannels(1)
        wav_out.setsampwidth(2)
        wav_out.setframerate(sample_rate)
        wav_out.writeframes(b"\x00\x00" * n_frames)
    return buf.getvalue()


def _fake_llm_response(content: str, prompt_tokens: int = 1000, completion_tokens: int = 200):
    return SimpleNamespace(
        id="req_llm_test",
        choices=[SimpleNamespace(message=SimpleNamespace(content=content, reasoning_content=None))],
        usage=SimpleNamespace(
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            prompt_tokens_details=None,
        ),
    )


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_path = tmp_path / "gharline.db"
    audio_dir = tmp_path / "audio"
    audio_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("GHARLINE_DB_PATH", str(db_path))
    monkeypatch.setenv("GHARLINE_AUDIO_DIR", str(audio_dir))
    monkeypatch.setenv("TTS_PROVIDER", "public")
    monkeypatch.setenv("SARVAM_API_KEY", "dummy-api-key-not-real")
    init_db(db_path)
    with TestClient(app) as tc:
        yield tc


def test_health_profiles_and_speakers_labels(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    health = client.get("/api/health")
    assert health.status_code == 200
    h = health.json()
    assert h["status"] == "ok"
    assert h["db_schema_version"] == 8
    assert h["api_key_configured"] is True
    assert h["tts_provider"] == "public"
    assert h["tts_model_label"] == "bulbul:v4-flash"
    assert "sk_" not in health.text

    profiles = client.get("/api/profiles")
    assert profiles.status_code == 200
    plist = profiles.json()
    assert len(plist) == 1
    assert plist[0]["id"] == DEFAULT_PROFILE_ID
    assert plist[0]["display_name"] == "Amma"
    assert plist[0]["open_item_count"] == 0

    speakers = client.get("/api/speakers")
    assert speakers.status_code == 200
    sdata = speakers.json()
    assert [s["id"] for s in sdata["speakers"]] == list(VERIFIED_PUBLIC_TE_SPEAKERS)
    assert sdata["tts_provider"] == "public"
    assert sdata["model_label"] == "bulbul:v4-flash"

    monkeypatch.setenv("TTS_PROVIDER", "beta")
    beta_speakers = client.get("/api/speakers")
    assert beta_speakers.status_code == 200
    bdata = beta_speakers.json()
    assert bdata["tts_provider"] == "Sarvam's latest TTS model"
    assert bdata["model_label"] == "Sarvam's latest TTS model"


def test_llm_json_schema_fallback_and_retry(monkeypatch: pytest.MonkeyPatch) -> None:
    captured_calls: list[dict[str, Any]] = []

    def fake_completions_v2(**kwargs: Any):
        captured_calls.append(kwargs)
        if len(captured_calls) == 1:
            err = RuntimeError("response_format json_schema rejected")
            err.status_code = 400  # type: ignore[attr-defined]
            raise err
        return _fake_llm_response(
            json.dumps(
                {
                    "moments": ["Amma harvested curry leaves"],
                    "open_items": [
                        {
                            "title_en": "Ask about BP tablets",
                            "title_te": "BP మందులు ఉన్నాయా అని అడగండి",
                            "item_kind": "follow_up",
                            "due_hint": "This Sunday",
                        }
                    ],
                },
                ensure_ascii=False,
            )
        )

    fake_client = SimpleNamespace(chat=SimpleNamespace(completions_v2=fake_completions_v2))
    monkeypatch.setattr(llm_mod, "get_sarvam_client", lambda timeout=60.0: fake_client)

    usage: dict[str, Any] = {}
    out = llm_mod.extract_moments_and_items(
        "Amma BP tablets check cheyyali", {"display_name": "Amma"}, usage_out=usage
    )
    assert len(captured_calls) == 2
    assert captured_calls[0]["max_tokens"] == 1536
    assert captured_calls[0]["response_format"]["type"] == "json_schema"
    assert captured_calls[1]["response_format"]["type"] == "json_object"
    assert usage["used_fallback_format"] is True
    assert usage["attempts"] == 2
    assert len(out["open_items"]) == 1

    # Now verify retry when the model emits bad JSON on attempt 1.
    bad_then_good_calls = 0

    def fake_bad_then_good(**_kwargs: Any):
        nonlocal bad_then_good_calls
        bad_then_good_calls += 1
        if bad_then_good_calls == 1:
            return _fake_llm_response("{not valid json")
        return _fake_llm_response(
            json.dumps({"moments": ["Short catch-up"], "open_items": []})
        )

    monkeypatch.setattr(
        llm_mod,
        "get_sarvam_client",
        lambda timeout=60.0: SimpleNamespace(
            chat=SimpleNamespace(completions_v2=fake_bad_then_good)
        ),
    )
    usage2: dict[str, Any] = {}
    out2 = llm_mod.extract_moments_and_items("quick note", {"display_name": "Amma"}, usage_out=usage2)
    assert bad_then_good_calls == 2
    assert usage2["used_fallback_format"] is True
    assert out2["moments"] == ["Short catch-up"]


def test_parse_debrief_uses_plain_text_prompt_and_recovers_from_echoed_keys(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[dict[str, Any]] = []

    def fake_completions_v2(**kwargs: Any):
        calls.append(kwargs)
        if len(calls) == 1:
            return _fake_llm_response(
                json.dumps({"open_items": [], "debrief_text": "echoed input"})
            )
        return _fake_llm_response(
            json.dumps(
                {
                    "summary_en": "Confirmed BP medicine stock.",
                    "summary_te": "బీపీ మందులు ఉన్నాయని నిర్ధారించుకున్నాము.",
                    "resolved_item_ids": ["ITEM-1"],
                    "new_open_items": [
                        {
                            "title_en": "Share train time on Friday",
                            "title_te": "శుక్రవారం రైలు సమయం చెప్పండి",
                            "item_kind": "share_update",
                            "due_hint": "Friday",
                        }
                    ],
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
    parsed = llm_mod.parse_debrief(
        "BP medicines are stocked. Tell train time Friday.",
        [{"id": "item-1", "title_en": "Check BP tablets", "title_te": None, "item_kind": "follow_up", "due_hint": "Sunday"}],
        usage_out=usage,
    )
    assert len(calls) == 2
    user_msg = calls[0]["messages"][1]["content"]
    assert "Existing open items:" in user_msg
    assert "Post-call debrief note:" in user_msg
    assert not user_msg.lstrip().startswith("{")
    retry_sys = calls[1]["messages"][0]["content"]
    assert "summary_en" in retry_sys and "Do NOT echo" in retry_sys
    assert parsed["resolved_item_ids"] == ["item-1"]
    assert len(parsed["new_open_items"]) == 1
    assert usage["used_fallback_format"] is True

    # Exhausting both attempts yields HTTP 502 instead of 400.
    monkeypatch.setattr(
        llm_mod,
        "get_sarvam_client",
        lambda timeout=60.0: SimpleNamespace(
            chat=SimpleNamespace(
                completions_v2=lambda **_kw: _fake_llm_response(json.dumps({"wrong": 1}))
            )
        ),
    )
    err_resp = client.post(
        "/api/debriefs",
        json={"profile_id": DEFAULT_PROFILE_ID, "text": "quick call"},
    )
    assert err_resp.status_code == 502


def test_stt_omits_keyterms_and_translate_chunks_long_text(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    wav_path = tmp_path / "short.wav"
    wav_path.write_bytes(_make_wav_bytes(2.0))

    stt_kwargs: dict[str, Any] = {}

    def fake_transcribe(**kwargs: Any):
        stt_kwargs.update(kwargs)
        return SimpleNamespace(
            transcript="అమ్మా ఆదివారం కాల్ చేస్తాను",
            language_code="te-IN",
            request_id="req_stt_1",
        )

    monkeypatch.setattr(
        stt_mod,
        "get_sarvam_client",
        lambda timeout=60.0: SimpleNamespace(
            speech_to_text=SimpleNamespace(transcribe=fake_transcribe)
        ),
    )
    res = stt_mod.transcribe_short_audio(wav_path, language_code="te-IN", mode="codemix")
    assert "keyterms" not in stt_kwargs
    assert stt_kwargs["model"] == "saaras:v4"
    assert stt_kwargs["mode"] == "codemix"
    assert res.duration_sec == pytest.approx(2.0, abs=0.05)
    assert res.estimated_inr == pytest.approx((2.0 / 60.0) * 0.49, abs=1e-5)

    translate_calls: list[dict[str, Any]] = []

    def fake_translate(**kwargs: Any):
        translate_calls.append(kwargs)
        return SimpleNamespace(
            translated_text="తెలుగు అనువాదం",
            source_language_code="en-IN",
            request_id=f"req_tr_{len(translate_calls)}",
        )

    monkeypatch.setattr(
        tr_mod,
        "get_sarvam_client",
        lambda timeout=60.0: SimpleNamespace(text=SimpleNamespace(translate=fake_translate)),
    )

    long_colloquial = ("Please remind Amma about Sunday evening call. " * 26).strip()
    assert len(long_colloquial) > 1000
    tr_col = tr_mod.translate_text(long_colloquial, mode="modern-colloquial")
    assert tr_col.model == "mayura:v1"
    assert tr_col.chunk_count >= 2
    assert all(c["model"] == "mayura:v1" and c["numerals_format"] == "international" for c in translate_calls)

    translate_calls.clear()
    formal_1200 = ("Electricity bill due on Friday. " * 42).strip()
    assert 1000 < len(formal_1200) <= 2000
    tr_formal = tr_mod.translate_text(formal_1200, source_language_code="en-IN", mode="formal")
    assert tr_formal.model == "sarvam-translate:v1"
    assert tr_formal.chunk_count == 1
    assert translate_calls[0]["source_language_code"] == "en-IN"
    assert translate_calls[0]["mode"] == "formal"


def test_public_tts_provider_passes_explicit_v4_flash_and_te_speaker(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def fake_convert(**kwargs: Any):
        captured.update(kwargs)
        return SimpleNamespace(
            request_id="req_tts_1",
            audios=[base64.b64encode(b"ID3fake-mp3-bytes").decode("ascii")],
        )

    monkeypatch.setattr(
        "backend.sarvam.tts_public.get_sarvam_client",
        lambda timeout=60.0: SimpleNamespace(
            text_to_speech=SimpleNamespace(convert=fake_convert)
        ),
    )
    provider = PublicTTSProvider()
    result = provider.synthesize(
        TTSRequest(
            text="అమ్మా, ఈ ఆదివారం మాట్లాడదాం.",
            language_code="te-IN",
            speaker="kavitha_te_conversation",
            output_audio_codec="mp3",
            speech_sample_rate=22050,
            pace=1.0,
        )
    )
    assert captured["model"] == "bulbul:v4-flash"
    assert captured["speaker"] == "kavitha_te_conversation"
    assert captured["enable_preprocessing"] is True
    assert result.model_label == "bulbul:v4-flash"
    assert result.audio_bytes == b"ID3fake-mp3-bytes"


def test_rejects_audio_over_30_seconds(client: TestClient) -> None:
    long_wav = _make_wav_bytes(31.0)
    resp = client.post(
        "/api/voice-notes",
        data={"profile_id": DEFAULT_PROFILE_ID, "mode": "codemix"},
        files={"audio": ("too_long.wav", long_wav, "audio/wav")},
    )
    assert resp.status_code == 400
    assert "30" in resp.json()["detail"]


def test_full_layer1_loop_cache_invalidation_debrief_and_telemetry(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fake_stt(file_path, language_code="te-IN", mode="codemix", duration_sec=None):
        return stt_mod.STTResult(
            transcript="Amma ki BP tablets gurthu cheyyali, Sunday 7pm call chestanu.",
            language_detected="te-IN",
            duration_sec=duration_sec or 6.0,
            latency_ms=320,
            request_id="req_stt_loop",
            estimated_inr=round(((duration_sec or 6.0) / 60.0) * 0.49, 6),
            model="saaras:v4",
            mode=mode,
        )

    def fake_extract(transcript: str, profile: dict[str, Any], usage_out=None):
        if usage_out is not None:
            usage_out.update(
                {
                    "model_id": "sarvam-105b",
                    "input_tokens": 500,
                    "output_tokens": 150,
                    "cached_input_tokens": 0,
                    "latency_ms": 510,
                    "request_ids": ["req_llm_1"],
                    "used_fallback_format": False,
                    "attempts": 1,
                    "estimated_inr": 0.00875,
                }
            )
        return {
            "moments": ["Planning Sunday 7 PM call with Amma"],
            "open_items": [
                {
                    "title_en": "Check if BP tablets need refill",
                    "title_te": "BP మందులు అయిపోయాయా అని అడగండి",
                    "item_kind": "follow_up",
                    "due_hint": "This Sunday",
                }
            ],
        }

    def fake_card(profile, open_items, moments, usage_out=None):
        if usage_out is not None:
            usage_out.update(
                {
                    "model_id": "sarvam-105b",
                    "input_tokens": 600,
                    "output_tokens": 220,
                    "cached_input_tokens": 0,
                    "latency_ms": 620,
                    "request_ids": ["req_llm_2"],
                    "used_fallback_format": False,
                    "attempts": 1,
                    "estimated_inr": 0.0115,
                }
            )
        first_id = open_items[0]["id"] if open_items else None
        return {
            "title": "Sunday call prep — Amma",
            "openers": [
                {
                    "en": "How are you feeling today, Amma?",
                    "te": "అమ్మా, ఈరోజు ఎలా ఉన్నారు?",
                    "open_item_id": None,
                },
                {
                    "en": "Are your BP tablets still stocked?",
                    "te": "మీ BP మందులు ఇంకా ఉన్నాయా అమ్మా?",
                    "open_item_id": first_id,
                },
                {
                    "en": "I will call around 7 PM this Sunday.",
                    "te": "ఈ ఆదివారం సాయంత్రం 7 గంటలకు కాల్ చేస్తాను.",
                    "open_item_id": None,
                },
            ],
            "script_en": "Greet Amma warmly and ask about her BP tablet refill.",
            "script_te": "అమ్మా, నమస్కారం. ఈరోజు ఎలా ఉన్నారు? మీ BP మందులు సరిపోతున్నాయా అని అడగాలి.",
        }

    def fake_parse_debrief(
        debrief_text: str,
        open_items: list[dict[str, Any]],
        profile: dict[str, Any] | None = None,
        usage_out=None,
    ):
        if usage_out is not None:
            usage_out.update(
                {
                    "model_id": "sarvam-105b",
                    "input_tokens": 550,
                    "output_tokens": 180,
                    "cached_input_tokens": 0,
                    "latency_ms": 480,
                    "request_ids": ["req_llm_3"],
                    "used_fallback_format": False,
                    "attempts": 1,
                    "estimated_inr": 0.01,
                }
            )
        real_id = open_items[0]["id"]
        return {
            "summary_en": "BP refill confirmed; asked to check train tickets next week.",
            "summary_te": "BP మందుల విషయం మాట్లాడాము; వచ్చే వారం రైలు టిక్కెట్ల గురించి అడగాలి.",
            "resolved_item_ids": [real_id, "hallucinated-id-not-in-db"],
            "new_open_items": [
                {
                    "title_en": "Share Sankranti train ticket time",
                    "title_te": "సంక్రాంతి రైలు టిక్కెట్ సమయం చెప్పండి",
                    "item_kind": "share_update",
                    "due_hint": "Next Friday",
                }
            ],
        }

    tts_calls: list[TTSRequest] = []

    class FakeTTSProvider:
        def synthesize(self, request: TTSRequest) -> TTSResult:
            tts_calls.append(request)
            assert request.speaker == "kavitha_te_conversation"
            return TTSResult(
                audio_bytes=b"ID3" + b"\x00" * 128 + str(len(tts_calls)).encode("ascii"),
                content_type="audio/mpeg",
                codec="mp3",
                sample_rate=22050,
                provider_label="public",
                model_label="bulbul:v4-flash",
                latency_ms=400,
                char_count=len(request.text),
                chunk_count=1,
                estimated_inr=round((len(request.text) / 1000.0) * 2.0, 6),
                request_ids=[f"req_tts_{len(tts_calls)}"],
                warnings=[],
            )

    monkeypatch.setattr("backend.routes.core_loop.transcribe_short_audio", fake_stt)
    monkeypatch.setattr("backend.routes.core_loop.extract_moments_and_items", fake_extract)
    monkeypatch.setattr("backend.routes.core_loop.generate_call_card", fake_card)
    monkeypatch.setattr("backend.routes.core_loop.parse_debrief", fake_parse_debrief)
    monkeypatch.setattr("backend.routes.core_loop.get_tts_provider", lambda: FakeTTSProvider())

    # 1. Audio voice note (<=30s WAV)
    wav_bytes = _make_wav_bytes(6.0)
    vn_resp = client.post(
        "/api/voice-notes",
        data={"profile_id": DEFAULT_PROFILE_ID, "mode": "codemix"},
        files={"audio": ("note.wav", wav_bytes, "audio/wav")},
    )
    assert vn_resp.status_code == 201
    vn_data = vn_resp.json()
    assert vn_data["voice_note"]["input_kind"] == "audio"
    assert vn_data["voice_note"]["stt_model"] == "saaras:v4"
    assert len(vn_data["open_items"]) == 1
    item_id = vn_data["open_items"][0]["id"]

    # Manual open item + patch
    manual = client.post(
        "/api/open-items",
        json={"profile_id": DEFAULT_PROFILE_ID, "title_en": "Mention hostel mess food"},
    )
    assert manual.status_code == 201
    manual_id = manual.json()["id"]
    patched = client.patch(f"/api/open-items/{manual_id}", json={"status": "deferred"})
    assert patched.status_code == 200
    assert patched.json()["status"] == "deferred"

    # 2. Generate call card
    card_resp = client.post("/api/call-cards", json={"profile_id": DEFAULT_PROFILE_ID})
    assert card_resp.status_code == 201
    card = card_resp.json()
    card_id = card["id"]
    assert len(card["openers"]) == 3
    assert card["audio_url"] is None

    # 3. Read aloud twice -> second call hits cache at ₹0.00
    ra1 = client.post(
        f"/api/call-cards/{card_id}/read-aloud",
        json={"speaker": "kavitha_te_conversation", "pace": 1.0},
    )
    assert ra1.status_code == 200
    r1 = ra1.json()
    assert r1["cache_hit"] is False
    assert r1["model_label"] == "bulbul:v4-flash"
    assert r1["estimated_inr"] > 0
    assert len(tts_calls) == 1

    audio_stream = client.get(f"/api/call-cards/{card_id}/audio")
    assert audio_stream.status_code == 200
    assert audio_stream.headers["content-type"].startswith("audio/mpeg")
    first_audio_bytes = audio_stream.content

    ra2 = client.post(
        f"/api/call-cards/{card_id}/read-aloud",
        json={"speaker": "kavitha_te_conversation", "pace": 1.0},
    )
    assert ra2.status_code == 200
    r2 = ra2.json()
    assert r2["cache_hit"] is True
    assert r2["estimated_inr"] == 0.0
    assert len(tts_calls) == 1

    # 4. Inline script_te edit invalidates cached audio
    edit_resp = client.patch(
        f"/api/call-cards/{card_id}",
        json={"script_te": "అమ్మా, ఈ ఆదివారం సాయంత్రం మాట్లాడదాం. BP మందులు ఉన్నాయా?"},
    )
    assert edit_resp.status_code == 200
    assert edit_resp.json()["audio_url"] is None
    assert client.get(f"/api/call-cards/{card_id}/audio").status_code == 404

    ra3 = client.post(
        f"/api/call-cards/{card_id}/read-aloud",
        json={"speaker": "kavitha_te_conversation", "pace": 1.0},
    )
    assert ra3.status_code == 200
    assert ra3.json()["cache_hit"] is False
    assert len(tts_calls) == 2
    assert client.get(f"/api/call-cards/{card_id}/audio").content != first_audio_bytes

    # 5. Debrief resolves existing item (ignoring hallucinated ID), creates new item, updates last_call_at
    debrief_resp = client.post(
        "/api/debriefs",
        json={
            "profile_id": DEFAULT_PROFILE_ID,
            "call_card_id": card_id,
            "text": "BP tablets are stocked. Next Friday tell her train timing.",
        },
    )
    assert debrief_resp.status_code == 201
    deb = debrief_resp.json()
    assert deb["resolved_item_ids"] == [item_id]
    assert len(deb["created_items"]) == 1
    assert deb["debrief"]["input_kind"] == "text"
    assert deb["debrief"]["created_item_ids"] == [deb["created_items"][0]["id"]]

    resolved_list = client.get(f"/api/open-items?profile_id={DEFAULT_PROFILE_ID}&status=resolved")
    assert [i["id"] for i in resolved_list.json()] == [item_id]

    open_list = client.get(f"/api/open-items?profile_id={DEFAULT_PROFILE_ID}&status=open")
    assert [i["title_en"] for i in open_list.json()] == ["Share Sankranti train ticket time"]

    profiles_after = client.get("/api/profiles").json()
    assert profiles_after[0]["last_call_at"] is not None
    assert profiles_after[0]["open_item_count"] == 1

    # 6. Telemetry summary matches pillars and cache hit
    summary = client.get("/api/telemetry/summary").json()
    assert summary["unpriced_events"] == 0
    assert set(summary["by_pillar"].keys()) == {"stt_rest", "llm", "tts"}
    assert summary["by_pillar"]["tts"]["count"] == 3
    assert summary["by_pillar"]["tts"]["cache_hits"] == 1
    expected_total = round(
        0.049 + 0.00875 + 0.0115 + 0.01 + r1["estimated_inr"] + ra3.json()["estimated_inr"],
        6,
    )
    assert summary["total_inr"] == pytest.approx(expected_total, abs=1e-5)
    assert summary["remaining_inr"] == pytest.approx(1000.0 - expected_total, abs=1e-5)


def test_core_loop_upstream_failures_return_502_without_key_leak(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    fake_secret = "sk" + "_live_secret_123"

    def fail_secret(*_args: Any, **_kwargs: Any):
        raise RuntimeError(f"Upstream 401 with {fake_secret} and SARVAM_API_KEY")

    def fail_down(*_args: Any, **_kwargs: Any):
        raise ConnectionError("Sarvam upstream unreachable")

    # 1. Voice note audio upload -> STT failure returns 502, strips secrets, leaves no rows/files
    monkeypatch.setattr("backend.routes.core_loop.transcribe_short_audio", fail_secret)
    audio_resp = client.post(
        "/api/voice-notes",
        data={"profile_id": DEFAULT_PROFILE_ID, "mode": "codemix"},
        files={"audio": ("note.wav", _make_wav_bytes(3.0), "audio/wav")},
    )
    assert audio_resp.status_code == 502
    assert fake_secret not in audio_resp.text
    assert "SARVAM_API_KEY" not in audio_resp.text
    assert audio_resp.json()["detail"] == "Could not transcribe audio right now. Please try again."
    assert client.get("/api/voice-notes").json() == []
    assert list((tmp_path / "audio").glob("note_*")) == []

    # 2. Text note -> extract failure returns 502, leaves no rows
    monkeypatch.setattr("backend.routes.core_loop.extract_moments_and_items", fail_down)
    text_resp = client.post(
        "/api/voice-notes",
        json={"profile_id": DEFAULT_PROFILE_ID, "text": "Ask Amma about Sunday lunch"},
    )
    assert text_resp.status_code == 502
    assert "Sarvam upstream unreachable" in text_resp.json()["detail"]
    assert client.get("/api/voice-notes").json() == []

    # 3. Call card -> LLM failure returns 502, leaves no rows
    monkeypatch.setattr("backend.routes.core_loop.generate_call_card", fail_down)
    card_fail = client.post("/api/call-cards", json={"profile_id": DEFAULT_PROFILE_ID})
    assert card_fail.status_code == 502
    assert client.get("/api/call-cards").json() == []

    # 4. Call card -> Translate failure returns 502 when script lacks target script
    monkeypatch.setattr(
        "backend.routes.core_loop.generate_call_card",
        lambda *_a, **_kw: {
            "title": "Sunday Check-in",
            "openers": [{"en": "How are you?", "te": "How are you?", "open_item_id": None}],
            "script_en": "Hello Amma, how are you?",
            "script_te": "Hello Amma, how are you?",
        },
    )
    monkeypatch.setattr("backend.routes.core_loop.translate_text", fail_secret)
    tr_fail = client.post("/api/call-cards", json={"profile_id": DEFAULT_PROFILE_ID})
    assert tr_fail.status_code == 502
    assert fake_secret not in tr_fail.text
    assert tr_fail.json()["detail"] == "Could not translate call card right now. Please try again."
    assert client.get("/api/call-cards").json() == []

    # 5. Read-aloud -> TTS failure returns 502
    monkeypatch.setattr(
        "backend.routes.core_loop.generate_call_card",
        lambda *_a, **_kw: {
            "title": "Sunday Check-in",
            "openers": [{"en": "How are you?", "te": "ఎలా ఉన్నారు?", "open_item_id": None}],
            "script_en": "Hello Amma",
            "script_te": "నమస్కారం అమ్మా",
        },
    )
    card_ok = client.post("/api/call-cards", json={"profile_id": DEFAULT_PROFILE_ID})
    assert card_ok.status_code == 201
    card_id = card_ok.json()["id"]

    class BrokenTTS:
        def synthesize(self, _req: Any) -> Any:
            raise RuntimeError("TTS upstream failed with api-subscription-key=bad")

    monkeypatch.setattr("backend.routes.core_loop.get_tts_provider", lambda: BrokenTTS())
    tts_fail = client.post(f"/api/call-cards/{card_id}/read-aloud", json={})
    assert tts_fail.status_code == 502
    assert "api-subscription-key" not in tts_fail.text
    assert tts_fail.json()["detail"] == "Could not synthesize audio right now. Please try again."

    # 6. Debrief -> LLM failure returns 502, leaves no rows
    monkeypatch.setattr("backend.routes.core_loop.parse_debrief", fail_down)
    deb_fail = client.post(
        "/api/debriefs",
        json={"profile_id": DEFAULT_PROFILE_ID, "text": "Spoke for 10 mins"},
    )
    assert deb_fail.status_code == 502
    assert client.get("/api/debriefs").json() == []


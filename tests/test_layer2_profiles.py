"""Deterministic Layer 2 tests: 11 languages, profiles, memory, isolation, and v2 migration."""

from __future__ import annotations

import base64
import io
import json
import typing
import wave
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sarvamai.types import text_to_speech_speaker

from backend.db import (
    DEFAULT_PROFILE_ID,
    _apply_v1,
    _seed_default_profile,
    connect_db,
    get_schema_version,
    init_db,
)
from backend.languages import (
    SUPPORTED_LANGUAGE_CODES,
    get_default_speaker,
    list_languages,
)
from backend.main import app
from backend.sarvam import llm as llm_mod
from backend.sarvam import stt as stt_mod
from backend.sarvam import translate as tr_mod
from backend.sarvam.tts_provider import TTSRequest, TTSResult, VERIFIED_PUBLIC_TE_SPEAKERS
from backend.sarvam.tts_public import PublicTTSProvider


EXPECTED_11_LANGUAGES = (
    "te-IN",
    "hi-IN",
    "ta-IN",
    "kn-IN",
    "ml-IN",
    "bn-IN",
    "mr-IN",
    "gu-IN",
    "pa-IN",
    "od-IN",
    "en-IN",
)


def _fake_llm_response(content: str, prompt_tokens: int = 400, completion_tokens: int = 120):
    return SimpleNamespace(
        id="req_llm_l2",
        choices=[SimpleNamespace(message=SimpleNamespace(content=content, reasoning_content=None))],
        usage=SimpleNamespace(
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            prompt_tokens_details=None,
        ),
    )


def _make_wav_bytes(duration_sec: float = 1.0, sample_rate: int = 8000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav_out:
        wav_out.setnchannels(1)
        wav_out.setsampwidth(2)
        wav_out.setframerate(sample_rate)
        wav_out.writeframes(b"\x00\x00" * int(duration_sec * sample_rate))
    return buf.getvalue()


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_path = tmp_path / "gharline_l2.db"
    audio_dir = tmp_path / "audio_l2"
    audio_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("GHARLINE_DB_PATH", str(db_path))
    monkeypatch.setenv("GHARLINE_AUDIO_DIR", str(audio_dir))
    monkeypatch.setenv("TTS_PROVIDER", "public")
    monkeypatch.setenv("SARVAM_API_KEY", "dummy-api-key-not-real")
    init_db(db_path)
    with TestClient(app) as tc:
        yield tc


def test_v1_to_v2_migration_is_idempotent_and_preserves_amma(tmp_path: Path) -> None:
    db_file = tmp_path / "upgrade.db"
    conn = connect_db(db_file)
    try:
        _apply_v1(conn)
        _seed_default_profile(conn)
        conn.commit()
        assert get_schema_version(conn) == 1
    finally:
        conn.close()

    assert init_db(db_file) == 8
    assert init_db(db_file) == 8

    conn = connect_db(db_file)
    try:
        assert get_schema_version(conn) == 8
        indexes = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='family_profiles'"
            ).fetchall()
        }
        assert "idx_family_profiles_name" in indexes
        versions = [
            row[0]
            for row in conn.execute("SELECT version FROM schema_migrations ORDER BY version").fetchall()
        ]
        assert versions == [1, 2, 3, 4, 5, 6, 7, 8]
        amma = conn.execute(
            "SELECT * FROM family_profiles WHERE id = ?", (DEFAULT_PROFILE_ID,)
        ).fetchone()
        assert amma is not None
        assert amma["display_name"] == "Amma"
        assert amma["language_code"] == "te-IN"
        assert amma["preferred_speaker"] == "kavitha_te_conversation"
    finally:
        conn.close()


def test_eleven_language_registry_and_sdk_speakers(client: TestClient) -> None:
    assert SUPPORTED_LANGUAGE_CODES == EXPECTED_11_LANGUAGES
    assert "or-IN" not in SUPPORTED_LANGUAGE_CODES
    assert "od-IN" in SUPPORTED_LANGUAGE_CODES
    assert "kavitha_te_conversation" in VERIFIED_PUBLIC_TE_SPEAKERS

    sdk_speakers = set(
        typing.get_args(typing.get_args(text_to_speech_speaker.TextToSpeechSpeaker)[0])
    )
    resp = client.get("/api/languages")
    assert resp.status_code == 200
    langs = resp.json()
    assert [l["code"] for l in langs] == list(EXPECTED_11_LANGUAGES)

    by_code = {l["code"]: l for l in langs}
    for code, info in by_code.items():
        assert info["name"]
        assert info["native_name"]
        assert info["mix_label"]
        assert info["tone_note"]
        assert info["speakers"]
        speaker_ids = [s["id"] for s in info["speakers"]]
        assert info["default_speaker"] in speaker_ids
        for speaker in info["speakers"]:
            assert speaker["id"] in sdk_speakers, f"Unverified speaker {speaker['id']} for {code}"
            if code in {"ml-IN", "od-IN"}:
                assert speaker["is_fallback"] is True
            else:
                assert speaker["is_fallback"] is False
        assert info["has_native_speakers"] is (code not in {"ml-IN", "od-IN"})
        if code not in {"ml-IN", "od-IN"}:
            assert 3 <= len(info["speakers"]) <= 6

    # Default /api/speakers -> te-IN; explicit hi-IN -> Hindi; or-IN -> 400
    default_sp = client.get("/api/speakers")
    assert default_sp.status_code == 200
    assert default_sp.json()["language_code"] == "te-IN"
    assert default_sp.json()["has_native_speakers"] is True

    hi_sp = client.get("/api/speakers?language_code=hi-IN")
    assert hi_sp.status_code == 200
    assert hi_sp.json()["language_code"] == "hi-IN"
    assert all(s["language_code"] == "hi-IN" for s in hi_sp.json()["speakers"])

    ml_sp = client.get("/api/speakers?language_code=ml-IN")
    assert ml_sp.status_code == 200
    assert ml_sp.json()["has_native_speakers"] is False
    assert all(s["is_fallback"] is True for s in ml_sp.json()["speakers"])

    bad_sp = client.get("/api/speakers?language_code=or-IN")
    assert bad_sp.status_code == 400
    assert "od-IN" in bad_sp.json()["detail"]


def test_stt_translate_and_tts_language_validation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    wav_path = tmp_path / "clip.wav"
    wav_path.write_bytes(_make_wav_bytes(1.0))

    stt_langs: list[str] = []
    monkeypatch.setattr(
        stt_mod,
        "get_sarvam_client",
        lambda timeout=60.0: SimpleNamespace(
            speech_to_text=SimpleNamespace(
                transcribe=lambda **kw: (
                    stt_langs.append(kw["language_code"]),
                    SimpleNamespace(transcript="नमस्ते", language_code="hi-IN", request_id="r1"),
                )[1]
            )
        ),
    )
    stt_mod.transcribe_short_audio(wav_path, language_code="unknown")
    stt_mod.transcribe_short_audio(wav_path, language_code="od-IN")
    assert stt_langs == ["unknown", "od-IN"]
    with pytest.raises(ValueError, match="od-IN"):
        stt_mod.transcribe_short_audio(wav_path, language_code="or-IN")

    tr_calls: list[tuple[str, str]] = []
    monkeypatch.setattr(
        tr_mod,
        "get_sarvam_client",
        lambda timeout=60.0: SimpleNamespace(
            text=SimpleNamespace(
                translate=lambda **kw: (
                    tr_calls.append((kw["source_language_code"], kw["target_language_code"])),
                    SimpleNamespace(
                        translated_text="नमस्ते",
                        source_language_code="en-IN",
                        request_id="rt1",
                    ),
                )[1]
            )
        ),
    )
    tr_mod.translate_text("Hello", source_language_code="auto", target_language_code="od-IN")
    assert tr_calls == [("auto", "od-IN")]
    with pytest.raises(ValueError, match="od-IN"):
        tr_mod.translate_text("Hello", source_language_code="en-IN", target_language_code="or-IN")

    tts_calls: list[tuple[str, str]] = []
    monkeypatch.setattr(
        "backend.sarvam.tts_public.get_sarvam_client",
        lambda timeout=60.0: SimpleNamespace(
            text_to_speech=SimpleNamespace(
                convert=lambda **kw: (
                    tts_calls.append((kw["language_code"], kw["speaker"])),
                    SimpleNamespace(
                        request_id="r_tts",
                        audios=[base64.b64encode(b"ID3fake").decode("ascii")],
                    ),
                )[1]
            )
        ),
    )
    provider = PublicTTSProvider()
    for code in ("hi-IN", "ta-IN", "ml-IN", "od-IN"):
        res = provider.synthesize(
            TTSRequest(
                text="Test text",
                language_code=code,
                speaker=get_default_speaker(code),
            )
        )
        assert res.model_label == "bulbul:v4-flash"
        if code in {"ml-IN", "od-IN"}:
            assert any("fallback" in w.lower() for w in res.warnings)
        else:
            assert res.warnings == []

    with pytest.raises(ValueError):
        provider.synthesize(
            TTSRequest(
                text="Test text",
                language_code="hi-IN",
                speaker="kavitha_te_conversation",
            )
        )


def test_profile_crud_validation_language_switch_and_memories(client: TestClient) -> None:
    # Seeded Amma metadata includes Layer 2 fields
    initial = client.get("/api/profiles").json()
    assert len(initial) == 1
    assert initial[0]["language_name"] == "Telugu"
    assert initial[0]["native_name"] == "తెలుగు"
    assert initial[0]["memory_count"] == 0

    # Validation failures -> 400
    assert client.post("/api/profiles", json={"display_name": "   "}).status_code == 400
    assert (
        client.post(
            "/api/profiles",
            json={"display_name": "Bad Lang", "language_code": "or-IN"},
        ).status_code
        == 400
    )
    assert (
        client.post(
            "/api/profiles",
            json={"display_name": "Bad Tone", "tone_pref": "formal_robot"},
        ).status_code
        == 400
    )
    assert (
        client.post(
            "/api/profiles",
            json={
                "display_name": "Wrong Voice",
                "language_code": "hi-IN",
                "preferred_speaker": "kavitha_te_conversation",
            },
        ).status_code
        == 400
    )

    # Create Hindi profile (auto-picks default Hindi speaker)
    created = client.post(
        "/api/profiles",
        json={
            "display_name": "Nanna",
            "relationship": "Father",
            "language_code": "hi-IN",
            "tone_pref": "warm_respectful",
        },
    )
    assert created.status_code == 201
    nanna = created.json()
    assert nanna["preferred_speaker"] == "roopa_hi_conversational"
    assert nanna["language_name"] == "Hindi"
    assert nanna["native_name"] == "हिन्दी"

    # Switching language auto-switches invalid speaker to new default speaker
    switched = client.patch(
        f"/api/profiles/{nanna['id']}",
        json={"language_code": "ta-IN"},
    )
    assert switched.status_code == 200
    assert switched.json()["language_code"] == "ta-IN"
    assert switched.json()["preferred_speaker"] == "gokul_ta_narration"

    # Explicit invalid speaker while changing language returns 400
    bad_switch = client.patch(
        f"/api/profiles/{nanna['id']}",
        json={"language_code": "bn-IN", "preferred_speaker": "gokul_ta_narration"},
    )
    assert bad_switch.status_code == 400

    # Explicit valid speaker while switching back to hi-IN
    back_hi = client.patch(
        f"/api/profiles/{nanna['id']}",
        json={"language_code": "hi-IN", "preferred_speaker": "tarun_hi_conversational"},
    )
    assert back_hi.status_code == 200
    assert back_hi.json()["preferred_speaker"] == "tarun_hi_conversational"

    # Add & delete memory snippets
    assert (
        client.post(f"/api/profiles/{nanna['id']}/memories", json={"text": "   "}).status_code
        == 400
    )
    mem_resp = client.post(
        f"/api/profiles/{nanna['id']}/memories",
        json={"text": "Prefers calls after 7:30 PM"},
    )
    assert mem_resp.status_code == 201
    mem = mem_resp.json()["memory"]
    assert mem["source_ref"] == "manual"
    assert mem["text"] == "Prefers calls after 7:30 PM"
    assert mem_resp.json()["profile"]["memory_count"] == 1

    assert (
        client.delete(f"/api/profiles/{nanna['id']}/memories/missing-id").status_code == 404
    )
    del_mem = client.delete(f"/api/profiles/{nanna['id']}/memories/{mem['id']}")
    assert del_mem.status_code == 200
    assert del_mem.json()["profile"]["memory_count"] == 0


def test_llm_prompts_inject_language_memory_last_call_and_perspective_rule(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[dict[str, Any]] = []

    def fake_completions_v2(**kwargs: Any):
        calls.append(kwargs)
        sys_txt = kwargs["messages"][0]["content"]
        if "extract concise life moments" in sys_txt.lower():
            return _fake_llm_response(
                json.dumps(
                    {
                        "moments": ["Doctor shifted BP checkup"],
                        "open_items": [
                            {
                                "title_en": "Ask about Monday BP checkup",
                                "title_te": "सोमवार के बीपी चेकअप के बारे में पूछें",
                                "item_kind": "question",
                                "due_hint": "Monday",
                            }
                        ],
                    },
                    ensure_ascii=False,
                )
            )
        if "pre-call briefing card" in sys_txt.lower():
            return _fake_llm_response(
                json.dumps(
                    {
                        "title": "Evening call prep with Nanna",
                        "openers": [
                            {
                                "en": "Nanna, I wanted to check how you are feeling today.",
                                "te": "पापा, मैं पूछना चाहता था कि आज आपकी तबीयत कैसी है।",
                                "open_item_id": None,
                            },
                            {
                                "en": "Did the doctor confirm Monday for your BP checkup?",
                                "te": "क्या डॉक्टर ने सोमवार को बीपी चेकअप तय किया है?",
                                "open_item_id": "hi-item-1",
                            },
                            {
                                "en": "I will call you after 7:30 PM as you prefer.",
                                "te": "मैं आपको शाम 7:30 बजे के बाद कॉल करूँगा।",
                                "open_item_id": None,
                            },
                        ],
                        "script_en": "I will greet Nanna warmly after 7:30 PM and ask about his Monday BP checkup.",
                        "script_te": "पापा, नमस्ते। मैं शाम 7:30 बजे के बाद कॉल कर रहा हूँ ताकि आपके सोमवार के बीपी चेकअप के बारे में पूछ सकूँ।",
                    },
                    ensure_ascii=False,
                )
            )
        return _fake_llm_response(
            json.dumps(
                {
                    "summary_en": "Nanna confirmed Monday BP checkup.",
                    "summary_te": "पापा ने सोमवार के बीपी चेकअप की पुष्टि की।",
                    "resolved_item_ids": ["hi-item-1"],
                    "new_open_items": [],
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

    hi_profile = {
        "display_name": "Nanna",
        "relationship": "Father",
        "language_code": "hi-IN",
        "tone_pref": "warm_respectful",
        "last_call_at": "2026-12-20T14:00:00+00:00",
        "memory_snippets": [{"id": "m1", "text": "Prefers calls after 7:30 PM"}],
    }
    hi_items = [
        {
            "id": "hi-item-1",
            "title_en": "Ask about Monday BP checkup",
            "title_te": "सोमवार बीपी चेकअप",
            "item_kind": "question",
            "due_hint": "Monday",
        }
    ]

    llm_mod.extract_moments_and_items("Nanna BP checkup Monday", hi_profile)
    extract_sys = calls[0]["messages"][0]["content"]
    assert "Hindi" in extract_sys and "हिन्दी" in extract_sys and "Hinglish" in extract_sys
    assert "Devanagari" in extract_sys

    llm_mod.generate_call_card(hi_profile, hi_items, ["Doctor shifted checkup"])
    card_sys = calls[1]["messages"][0]["content"]
    card_usr = calls[1]["messages"][1]["content"]
    assert "Hindi" in card_sys and "Devanagari" in card_sys
    assert "first-person caller" in card_sys.lower()
    assert "never reverse perspective" in card_sys.lower()
    assert "Prefers calls after 7:30 PM" in card_usr
    assert "2026-12-20T14:00:00+00:00" in card_usr

    llm_mod.parse_debrief("Talked about Monday BP checkup", hi_items, profile=hi_profile)
    deb_sys = calls[2]["messages"][0]["content"]
    assert "Hindi" in deb_sys and "Devanagari" in deb_sys and "Hinglish" in deb_sys


def test_cross_profile_isolation_and_delete_cascade(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    nanna = client.post(
        "/api/profiles",
        json={
            "display_name": "Nanna",
            "relationship": "Father",
            "language_code": "hi-IN",
            "tone_pref": "concise",
        },
    ).json()
    paati = client.post(
        "/api/profiles",
        json={
            "display_name": "Paati",
            "relationship": "Grandmother",
            "language_code": "ta-IN",
            "tone_pref": "warm_respectful",
        },
    ).json()
    appu = client.post(
        "/api/profiles",
        json={
            "display_name": "Appu",
            "relationship": "Uncle",
            "language_code": "od-IN",
            "tone_pref": "casual",
        },
    ).json()

    client.post(
        f"/api/profiles/{nanna['id']}/memories",
        json={"text": "Nanna memory: likes evening walk"},
    )
    client.post(
        f"/api/profiles/{paati['id']}/memories",
        json={"text": "Paati memory: temple festival"},
    )

    amma_item = client.post(
        "/api/open-items",
        json={"profile_id": DEFAULT_PROFILE_ID, "title_en": "Amma BP tablets"},
    ).json()
    nanna_item = client.post(
        "/api/open-items",
        json={"profile_id": nanna["id"], "title_en": "Nanna train pass"},
    ).json()
    paati_item = client.post(
        "/api/open-items",
        json={"profile_id": paati["id"], "title_en": "Paati knee oil"},
    ).json()

    captured_card_args: list[tuple[dict[str, Any], list[dict[str, Any]]]] = []

    def fake_card(profile, open_items, moments, usage_out=None):
        captured_card_args.append((profile, open_items))
        if usage_out is not None:
            usage_out.update(
                {
                    "model_id": "sarvam-105b",
                    "input_tokens": 100,
                    "output_tokens": 50,
                    "cached_input_tokens": 0,
                    "latency_ms": 100,
                    "used_fallback_format": False,
                    "attempts": 1,
                    "estimated_inr": 0.00225,
                }
            )
        if profile["language_code"] == "hi-IN":
            return {
                "title": "Call prep with Nanna",
                "openers": [
                    {
                        "en": "Nanna, I wanted to ask about your train pass.",
                        "te": "पापा, मैं आपके ट्रेन पास के बारे में पूछना चाहता था।",
                        "open_item_id": open_items[0]["id"] if open_items else None,
                    }
                ],
                "script_en": "I will ask Nanna about his train pass.",
                "script_te": "पापा, मैं आपके ट्रेन पास के बारे में पूछना चाहता था।",
            }
        return {
            "title": "Call prep with Appu",
            "openers": [
                {
                    "en": "Appu, I wanted to say hello.",
                    "te": "ନମସ୍କାର, ମୁଁ କଥା ହେବାକୁ ଚାହୁଁଥିଲି।",
                    "open_item_id": None,
                }
            ],
            "script_en": "I will say hello to Appu.",
            "script_te": "ନମସ୍କାର, ମୁଁ କଥା ହେବାକୁ ଚାହୁଁଥିଲି।",
        }

    def fake_debrief(debrief_text, open_items, profile=None, usage_out=None):
        assert profile is not None and profile["language_code"] == "hi-IN"
        assert [i["id"] for i in open_items] == [nanna_item["id"]]
        if usage_out is not None:
            usage_out.update(
                {
                    "model_id": "sarvam-105b",
                    "input_tokens": 100,
                    "output_tokens": 40,
                    "cached_input_tokens": 0,
                    "latency_ms": 90,
                    "used_fallback_format": False,
                    "attempts": 1,
                    "estimated_inr": 0.002,
                }
            )
        return {
            "summary_en": "Train pass confirmed.",
            "summary_te": "ट्रेन पास की पुष्टि हुई।",
            "resolved_item_ids": [nanna_item["id"], amma_item["id"], paati_item["id"]],
            "new_open_items": [],
        }

    tts_seen: list[TTSRequest] = []

    class FakeTTS:
        def synthesize(self, request: TTSRequest) -> TTSResult:
            tts_seen.append(request)
            warnings = (
                ["Cross-lingual fallback active."]
                if request.language_code in {"ml-IN", "od-IN"}
                else []
            )
            return TTSResult(
                audio_bytes=b"ID3" + b"\x00" * 64,
                content_type="audio/mpeg",
                codec="mp3",
                sample_rate=22050,
                provider_label="public",
                model_label="bulbul:v4-flash",
                latency_ms=120,
                char_count=len(request.text),
                chunk_count=1,
                estimated_inr=0.05,
                request_ids=["req_tts_l2"],
                warnings=warnings,
            )

    monkeypatch.setattr("backend.routes.core_loop.generate_call_card", fake_card)
    monkeypatch.setattr("backend.routes.core_loop.parse_debrief", fake_debrief)
    monkeypatch.setattr("backend.routes.core_loop.get_tts_provider", lambda: FakeTTS())

    # Generate Nanna card -> only Nanna item + memory
    nanna_card = client.post("/api/call-cards", json={"profile_id": nanna["id"]}).json()
    assert nanna_card["language_code"] == "hi-IN"
    assert nanna_card["script_local"] == nanna_card["script_te"]
    assert nanna_card["openers"][0]["local"] == nanna_card["openers"][0]["te"]
    passed_profile, passed_items = captured_card_args[0]
    assert passed_profile["id"] == nanna["id"]
    assert [i["id"] for i in passed_items] == [nanna_item["id"]]
    assert "Nanna memory: likes evening walk" in passed_profile["memory_snippets_json"]
    assert "Paati" not in passed_profile["memory_snippets_json"]

    # Wrong-language speaker rejected with 400
    assert (
        client.post(
            f"/api/call-cards/{nanna_card['id']}/read-aloud",
            json={"speaker": "kavitha_te_conversation"},
        ).status_code
        == 400
    )

    # Read-aloud uses Nanna's hi-IN and default speaker
    ra_hi = client.post(f"/api/call-cards/{nanna_card['id']}/read-aloud", json={})
    assert ra_hi.status_code == 200
    assert tts_seen[0].language_code == "hi-IN"
    assert tts_seen[0].speaker == "roopa_hi_conversational"

    # Odia fallback card surfaces warning both live and on cache hit
    appu_card = client.post("/api/call-cards", json={"profile_id": appu["id"]}).json()
    ra_od1 = client.post(f"/api/call-cards/{appu_card['id']}/read-aloud", json={}).json()
    assert any("fallback" in w.lower() for w in ra_od1["warnings"])
    ra_od2 = client.post(f"/api/call-cards/{appu_card['id']}/read-aloud", json={}).json()
    assert ra_od2["cache_hit"] is True
    assert any("fallback" in w.lower() for w in ra_od2["warnings"])

    # Cross-profile debrief referencing Nanna's card under Amma's profile -> 404
    assert (
        client.post(
            "/api/debriefs",
            json={
                "profile_id": DEFAULT_PROFILE_ID,
                "call_card_id": nanna_card["id"],
                "text": "Should fail cross profile",
            },
        ).status_code
        == 404
    )

    # Valid Nanna debrief resolves ONLY Nanna's item, never Amma's or Paati's
    deb = client.post(
        "/api/debriefs",
        json={
            "profile_id": nanna["id"],
            "call_card_id": nanna_card["id"],
            "text": "Sorted the train pass.",
        },
    ).json()
    assert deb["resolved_item_ids"] == [nanna_item["id"]]
    assert deb["debrief"]["language_code"] == "hi-IN"
    assert deb["debrief"]["summary_local"] == deb["debrief"]["summary_te"]

    amma_open = client.get(f"/api/open-items?profile_id={DEFAULT_PROFILE_ID}&status=open").json()
    paati_open = client.get(f"/api/open-items?profile_id={paati['id']}&status=open").json()
    assert [i["id"] for i in amma_open] == [amma_item["id"]]
    assert [i["id"] for i in paati_open] == [paati_item["id"]]

    # Delete Nanna -> cascades children & removes cached audio file; others stay intact
    audio_dir = Path(tmp_path / "audio_l2")
    assert list(audio_dir.glob(f"call_card_{nanna_card['id']}_*.mp3"))
    del_resp = client.delete(f"/api/profiles/{nanna['id']}")
    assert del_resp.status_code == 200
    assert del_resp.json()["deleted"] is True
    assert list(audio_dir.glob(f"call_card_{nanna_card['id']}_*.mp3")) == []
    assert client.get(f"/api/open-items?profile_id={nanna['id']}").json() == []
    assert client.get(f"/api/call-cards?profile_id={nanna['id']}").json() == []
    assert client.get(f"/api/debriefs?profile_id={nanna['id']}").json() == []

    # Delete remaining profiles cleanly -> empty roster works
    for pid in (DEFAULT_PROFILE_ID, paati["id"], appu["id"]):
        assert client.delete(f"/api/profiles/{pid}").status_code == 200
    assert client.get("/api/profiles").json() == []
    assert len(list_languages()) == 11

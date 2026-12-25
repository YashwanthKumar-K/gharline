"""Structured JSON LLM adapter using `sarvam-105b` via `/v2/chat/completions`."""

from __future__ import annotations

import json
import re
import time
from typing import Any, Literal, TypeVar

from pydantic import BaseModel, Field, ValidationError

from backend.sarvam.client import get_sarvam_client
from backend.telemetry import estimate_llm_inr

LLM_MODEL_ID = "sarvam-105b"
DEFAULT_MAX_TOKENS = 1536

ItemKind = Literal["follow_up", "share_update", "question", "doc_check"]

_T = TypeVar("_T", bound=BaseModel)
_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)
_TELUGU_CHAR_RE = re.compile(r"[\u0C00-\u0C7F]")


class ExtractedOpenItem(BaseModel):
    title_en: str = Field(min_length=1, max_length=240)
    title_te: str | None = Field(default=None, max_length=320)
    item_kind: ItemKind = "follow_up"
    due_hint: str | None = Field(default=None, max_length=120)


class ExtractMomentsResult(BaseModel):
    moments: list[str] = Field(default_factory=list)
    open_items: list[ExtractedOpenItem] = Field(default_factory=list)


class CallCardOpener(BaseModel):
    en: str = Field(min_length=1, max_length=320)
    te: str = Field(min_length=1, max_length=420)
    open_item_id: str | None = None


class CallCardDraft(BaseModel):
    title: str = Field(min_length=1, max_length=140)
    openers: list[CallCardOpener] = Field(min_length=1, max_length=5)
    script_en: str = Field(min_length=1, max_length=1200)
    script_te: str = Field(min_length=1, max_length=1600)


class DebriefParseResult(BaseModel):
    summary_en: str = Field(min_length=1, max_length=800)
    summary_te: str = Field(min_length=1, max_length=1200)
    resolved_item_ids: list[str] = Field(default_factory=list)
    new_open_items: list[ExtractedOpenItem] = Field(default_factory=list)


_NULLABLE_STRING = {"anyOf": [{"type": "string"}, {"type": "null"}]}

_OPEN_ITEM_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "title_en": {"type": "string"},
        "title_te": _NULLABLE_STRING,
        "item_kind": {
            "type": "string",
            "enum": ["follow_up", "share_update", "question", "doc_check"],
        },
        "due_hint": _NULLABLE_STRING,
    },
    "required": ["title_en", "title_te", "item_kind", "due_hint"],
    "additionalProperties": False,
}

_EXTRACT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "moments": {"type": "array", "items": {"type": "string"}},
        "open_items": {"type": "array", "items": _OPEN_ITEM_SCHEMA},
    },
    "required": ["moments", "open_items"],
    "additionalProperties": False,
}

_CALL_CARD_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "title": {"type": "string"},
        "openers": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "en": {"type": "string"},
                    "te": {"type": "string"},
                    "open_item_id": _NULLABLE_STRING,
                },
                "required": ["en", "te", "open_item_id"],
                "additionalProperties": False,
            },
        },
        "script_en": {"type": "string"},
        "script_te": {"type": "string"},
    },
    "required": ["title", "openers", "script_en", "script_te"],
    "additionalProperties": False,
}

_DEBRIEF_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "summary_en": {"type": "string"},
        "summary_te": {"type": "string"},
        "resolved_item_ids": {"type": "array", "items": {"type": "string"}},
        "new_open_items": {"type": "array", "items": _OPEN_ITEM_SCHEMA},
    },
    "required": ["summary_en", "summary_te", "resolved_item_ids", "new_open_items"],
    "additionalProperties": False,
}


def _strip_json_fences(raw: str) -> str:
    cleaned = (raw or "").strip()
    if cleaned.startswith("```"):
        cleaned = _FENCE_RE.sub("", cleaned).strip()
    return cleaned


def _extract_usage(response: Any) -> tuple[int, int, int]:
    usage = getattr(response, "usage", None)
    if usage is None:
        return 0, 0, 0
    prompt_tokens = int(getattr(usage, "prompt_tokens", 0) or 0)
    completion_tokens = int(getattr(usage, "completion_tokens", 0) or 0)
    details = getattr(usage, "prompt_tokens_details", None)
    cached_tokens = int(getattr(details, "cached_tokens", 0) or 0) if details else 0
    return prompt_tokens, completion_tokens, cached_tokens


def _extract_content(response: Any) -> str:
    choices = getattr(response, "choices", None) or []
    if not choices:
        return ""
    message = getattr(choices[0], "message", None)
    if message is None:
        return ""
    return (getattr(message, "content", None) or "").strip()


def _is_schema_rejection_error(exc: Exception) -> bool:
    status_code = getattr(exc, "status_code", None)
    msg = str(exc).lower()
    if status_code in {400, 422}:
        return True
    keywords = ("response_format", "json_schema", "strict", "additionalproperties", "schema")
    return any(k in msg for k in keywords)


class LLMOutputError(RuntimeError):
    """Raised when the upstream LLM fails to produce valid structured output."""


def _call_structured_json(
    *,
    system_prompt: str,
    user_prompt: str,
    schema_name: str,
    json_schema: dict[str, Any],
    model_cls: type[_T],
    example_json: str | None = None,
    max_tokens: int = DEFAULT_MAX_TOKENS,
    temperature: float = 0.4,
    usage_out: dict[str, Any] | None = None,
) -> _T:
    """Invoke `sarvam-105b` via `completions_v2` with `json_schema` -> `json_object` fallback + 1 retry."""
    client = get_sarvam_client(timeout=60.0)
    started = time.perf_counter()

    total_in = 0
    total_out = 0
    total_cached = 0
    request_ids: list[str] = []
    used_fallback = False
    attempts = 0
    last_error: str | None = None

    schema_hint = json.dumps(json_schema, ensure_ascii=False)
    base_messages: list[dict[str, str]] = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]

    for attempt_idx in range(2):
        attempts += 1
        use_json_schema = attempt_idx == 0 and not used_fallback
        if use_json_schema:
            response_format: dict[str, Any] = {
                "type": "json_schema",
                "json_schema": {
                    "name": schema_name,
                    "schema": json_schema,
                    "strict": True,
                },
            }
            messages = base_messages
        else:
            used_fallback = True
            response_format = {"type": "json_object"}
            retry_parts = [
                "Return ONLY a single valid JSON object matching the required output format.",
                "Do NOT echo the user prompt or repeat input field names.",
            ]
            if example_json:
                retry_parts.append(f"Required output shape example: {example_json}")
            retry_parts.append(f"JSON Schema: {schema_hint}")
            if last_error:
                retry_parts.append(f"Fix the previous error: {last_error}")
            retry_note = "\n".join(retry_parts)
            messages = [
                {"role": "system", "content": f"{system_prompt}\n{retry_note}"},
                {"role": "user", "content": user_prompt},
            ]

        try:
            response = client.chat.completions_v2(
                model=LLM_MODEL_ID,
                messages=messages,
                response_format=response_format,
                max_tokens=max_tokens,
                temperature=temperature,
            )
        except Exception as exc:
            if use_json_schema and _is_schema_rejection_error(exc):
                used_fallback = True
                last_error = f"schema rejected: {type(exc).__name__}"
                continue
            raise

        p_tok, c_tok, cached_tok = _extract_usage(response)
        total_in += p_tok
        total_out += c_tok
        total_cached += cached_tok
        req_id = getattr(response, "id", None)
        if req_id:
            request_ids.append(req_id)

        raw_content = _strip_json_fences(_extract_content(response))
        if not raw_content:
            last_error = "empty JSON content (response may have hit max_tokens)"
            continue

        try:
            parsed = json.loads(raw_content)
            validated = model_cls.model_validate(parsed)
        except (json.JSONDecodeError, ValidationError) as exc:
            last_error = str(exc)[:300]
            continue

        if usage_out is not None:
            latency_ms = int(round((time.perf_counter() - started) * 1000))
            usage_out.update(
                {
                    "model_id": LLM_MODEL_ID,
                    "input_tokens": total_in,
                    "output_tokens": total_out,
                    "cached_input_tokens": total_cached,
                    "latency_ms": latency_ms,
                    "request_ids": request_ids,
                    "used_fallback_format": used_fallback,
                    "attempts": attempts,
                    "estimated_inr": estimate_llm_inr(total_in, total_out, total_cached),
                }
            )
        return validated

    raise LLMOutputError(
        f"sarvam-105b failed to return valid {schema_name} JSON after {attempts} attempts: {last_error}"
    )


def has_telugu_script(text: str) -> bool:
    return bool(_TELUGU_CHAR_RE.search(text or ""))


def _format_open_items_text(open_items: list[dict[str, Any]]) -> str:
    if not open_items:
        return "(none)"
    lines: list[str] = []
    for item in open_items:
        parts = [
            f"id={item.get('id') or 'none'}",
            f"title_en={item.get('title_en') or ''}",
            f"title_te={item.get('title_te') or 'null'}",
            f"item_kind={item.get('item_kind') or 'follow_up'}",
            f"due_hint={item.get('due_hint') or 'null'}",
        ]
        lines.append("- " + " | ".join(parts))
    return "\n".join(lines)


def extract_moments_and_items(
    transcript: str,
    profile: dict[str, Any],
    *,
    usage_out: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Extract life moments and actionable open items from a voice/text note."""
    name = profile.get("display_name") or "Amma"
    relationship = profile.get("relationship") or "Family member"
    tone_pref = profile.get("tone_pref") or "warm_respectful"

    example_json = (
        '{"moments":["short moment"],"open_items":'
        '[{"title_en":"concise task","title_te":"తెలుగు వాక్యం","item_kind":"follow_up","due_hint":"This Sunday"}]}'
    )
    system_prompt = (
        "You extract concise life moments and actionable call-prep open items from a student's "
        "messy note (Telugu, Tenglish, or English) about talking to family.\n"
        f"Family member: {name} ({relationship}), tone: {tone_pref}.\n"
        "Rules:\n"
        "- moments: 0 to 4 short factual life moments worth remembering or sharing.\n"
        "- open_items: 0 to 6 concrete things to ask, follow up on, share, or verify on the next call.\n"
        "- title_en: concise natural English (<=12 words).\n"
        "- title_te: natural spoken Telugu in Telugu script (matching warm respectful tone), or null if unclear.\n"
        "- item_kind: one of follow_up, share_update, question, doc_check.\n"
        "- due_hint: short timing hint mentioned in the note (e.g. 'This Sunday'), else null.\n"
        "- Never invent facts not grounded in the note.\n"
        f"Return ONLY a JSON object with exact keys: {example_json}"
    )
    user_prompt = f"Note transcript:\n{transcript.strip()}"

    result = _call_structured_json(
        system_prompt=system_prompt,
        user_prompt=user_prompt,
        schema_name="extract_moments_and_items",
        json_schema=_EXTRACT_SCHEMA,
        model_cls=ExtractMomentsResult,
        example_json=example_json,
        max_tokens=DEFAULT_MAX_TOKENS,
        temperature=0.3,
        usage_out=usage_out,
    )
    return result.model_dump()


def generate_call_card(
    profile: dict[str, Any],
    open_items: list[dict[str, Any]],
    moments: list[str],
    *,
    usage_out: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Generate a warm, respectful Telugu pre-call briefing card (NOT a postcard)."""
    name = profile.get("display_name") or "Amma"
    relationship = profile.get("relationship") or "Mother"
    tone_pref = profile.get("tone_pref") or "warm_respectful"

    example_json = (
        '{"title":"Sunday call prep with Amma","openers":'
        '[{"en":"English opener","te":"తెలుగు వాక్యం","open_item_id":null}],'
        '"script_en":"Short English briefing","script_te":"తెలుగు మాట్లాడే స్క్రిప్ట్"}'
    )
    system_prompt = (
        "You prepare a short, calm, private pre-call briefing card for a student living away from home "
        "before they phone their family member.\n"
        f"Calling: {name} ({relationship}). Tone preference: {tone_pref}.\n"
        "This is a private pre-call speaking guide to read aloud, NOT a voice postcard, "
        "NOT a greeting card to send, and NOT an AI phone call.\n"
        "Rules:\n"
        "- title: brief English title (e.g. 'Sunday call prep with Amma'). Avoid spaced em-dashes.\n"
        "- openers: exactly 3 warm, natural conversation openers grounded in the open items and moments. "
        "Each has en (English), te (natural spoken Telugu in Telugu script using respectful phrasing like మీరు/అమ్మా), "
        "and open_item_id (matching item id when applicable, else null).\n"
        "- script_en: calm 2-4 sentence English briefing of what to cover on the call.\n"
        "- script_te: natural, everyday spoken Telugu script (Telugu Unicode, 2-5 short sentences, <=700 chars) "
        "that sounds warm when read aloud before the call. Avoid stiff formal bookish Telugu.\n"
        "- Stick strictly to the supplied open items and moments; do not fabricate events.\n"
        f"Return ONLY a JSON object with exact keys: {example_json}"
    )
    moments_block = (
        "\n".join(f"- {m}" for m in moments[:8]) if moments[:8] else "(none)"
    )
    user_prompt = (
        f"Family member: {name} ({relationship}), tone preference: {tone_pref}\n\n"
        f"Active open items:\n{_format_open_items_text(open_items)}\n\n"
        f"Recent moments:\n{moments_block}"
    )

    result = _call_structured_json(
        system_prompt=system_prompt,
        user_prompt=user_prompt,
        schema_name="generate_call_card",
        json_schema=_CALL_CARD_SCHEMA,
        model_cls=CallCardDraft,
        example_json=example_json,
        max_tokens=DEFAULT_MAX_TOKENS,
        temperature=0.5,
        usage_out=usage_out,
    )
    return result.model_dump()


def parse_debrief(
    debrief_text: str,
    open_items: list[dict[str, Any]],
    *,
    usage_out: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Parse a post-call debrief to resolve discussed items and extract new follow-ups."""
    example_json = (
        '{"summary_en":"1-2 sentence English summary",'
        '"summary_te":"తెలుగు సారాంశం",'
        '"resolved_item_ids":["matching-item-id"],'
        '"new_open_items":[{"title_en":"follow-up","title_te":"తెలుగు వాక్యం","item_kind":"follow_up","due_hint":"Next Sunday"}]}'
    )
    system_prompt = (
        "You parse a student's short post-call debrief (English, Telugu, or Tenglish) against "
        "their existing open items.\n"
        "Rules:\n"
        "- summary_en: concise 1-2 sentence English summary of the call.\n"
        "- summary_te: concise 1-2 sentence natural spoken Telugu summary (Telugu script).\n"
        "- resolved_item_ids: ONLY include exact `id` values from the open items list that the debrief clearly confirms "
        "were discussed, answered, or completed. Do NOT invent IDs or guess.\n"
        "- new_open_items: 0 to 5 genuinely new follow-ups, updates, questions, or document checks mentioned "
        "for the next call (title_en, title_te in Telugu script or null, item_kind, due_hint or null).\n"
        "- Output ONLY the JSON object with keys summary_en, summary_te, resolved_item_ids, new_open_items. "
        "Do NOT repeat the input fields.\n"
        f"Exact output format example: {example_json}"
    )
    user_prompt = (
        f"Existing open items:\n{_format_open_items_text(open_items)}\n\n"
        f"Post-call debrief note:\n{debrief_text.strip()}"
    )

    result = _call_structured_json(
        system_prompt=system_prompt,
        user_prompt=user_prompt,
        schema_name="parse_debrief",
        json_schema=_DEBRIEF_SCHEMA,
        model_cls=DebriefParseResult,
        example_json=example_json,
        max_tokens=DEFAULT_MAX_TOKENS,
        temperature=0.3,
        usage_out=usage_out,
    )
    return result.model_dump()

"""Telemetry recording and INR cost estimation for GharLine."""

from __future__ import annotations

import json
import sqlite3
import uuid
from typing import Any

from backend.db import utc_now_iso

CREDIT_BUDGET_INR = 1000.0

# Primary PAYG rates (INR, excl. GST) from docs.sarvam.ai
STT_REST_RATE_PER_MIN = 0.49
STT_BATCH_DIARIZED_RATE_PER_MIN = 0.59
LLM_INPUT_RATE_PER_1M = 10.00
LLM_CACHED_INPUT_RATE_PER_1M = 0.25
LLM_OUTPUT_RATE_PER_1M = 25.00
TRANSLATE_RATE_PER_1K_CHARS = 2.00
TTS_V4_FLASH_RATE_PER_1K_CHARS = 2.00
DOC_AI_PARSE_RATE_PER_PAGE = 0.50


def estimate_stt_inr(duration_sec: float | None) -> float:
    if duration_sec is None or duration_sec <= 0:
        return 0.0
    return round((duration_sec / 60.0) * STT_REST_RATE_PER_MIN, 6)


def estimate_stt_diarized_inr(duration_sec: float | None) -> float:
    if duration_sec is None or duration_sec <= 0:
        return 0.0
    return round((duration_sec / 60.0) * STT_BATCH_DIARIZED_RATE_PER_MIN, 6)


def estimate_llm_inr(
    input_tokens: int,
    output_tokens: int,
    cached_input_tokens: int = 0,
) -> float:
    billable_in = max(0, input_tokens - max(0, cached_input_tokens))
    cached = max(0, min(cached_input_tokens, input_tokens))
    out = max(0, output_tokens)
    total = (
        (billable_in / 1_000_000.0) * LLM_INPUT_RATE_PER_1M
        + (cached / 1_000_000.0) * LLM_CACHED_INPUT_RATE_PER_1M
        + (out / 1_000_000.0) * LLM_OUTPUT_RATE_PER_1M
    )
    return round(total, 6)


def estimate_translate_inr(char_count: int) -> float:
    if char_count <= 0:
        return 0.0
    return round((char_count / 1000.0) * TRANSLATE_RATE_PER_1K_CHARS, 6)


def estimate_tts_inr(char_count: int, *, cache_hit: bool = False) -> float:
    if cache_hit or char_count <= 0:
        return 0.0
    return round((char_count / 1000.0) * TTS_V4_FLASH_RATE_PER_1K_CHARS, 6)


def estimate_doc_ai_parse_inr(
    page_count: int | None, *, cache_hit: bool = False
) -> float:
    if cache_hit or page_count is None or page_count <= 0:
        return 0.0
    return round(int(page_count) * DOC_AI_PARSE_RATE_PER_PAGE, 6)


def record_event(
    conn: sqlite3.Connection,
    *,
    layer: int,
    product_pillar: str,
    model_id: str,
    operation: str,
    units: dict[str, Any],
    estimated_inr: float | None,
    latency_ms: int | None = None,
    cache_hit: bool = False,
    status: str = "ok",
    error_code: str | None = None,
    commit: bool = True,
) -> str:
    """Persist a single telemetry row. Never pass secrets or API keys in any field."""
    event_id = str(uuid.uuid4())
    stored_inr: float | None = 0.0 if cache_hit else estimated_inr
    conn.execute(
        """
        INSERT INTO telemetry_events (
            id, layer, product_pillar, model_id, operation, units_json,
            estimated_inr, latency_ms, cache_hit, status, error_code, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            event_id,
            int(layer),
            product_pillar,
            model_id,
            operation,
            json.dumps(units, ensure_ascii=False),
            stored_inr,
            int(latency_ms) if latency_ms is not None else None,
            1 if cache_hit else 0,
            status,
            error_code,
            utc_now_iso(),
        ),
    )
    if commit:
        conn.commit()
    return event_id


def get_telemetry_summary(
    conn: sqlite3.Connection,
    *,
    budget_inr: float = CREDIT_BUDGET_INR,
    recent_limit: int = 25,
) -> dict[str, Any]:
    """Aggregate estimated INR spend, credit remainder, pillar breakdown, and recent events."""
    rows = conn.execute(
        """
        SELECT id, layer, product_pillar, model_id, operation, units_json,
               estimated_inr, latency_ms, cache_hit, status, error_code, created_at
        FROM telemetry_events
        ORDER BY created_at DESC, rowid DESC
        """
    ).fetchall()

    total_inr = 0.0
    unpriced_events = 0
    by_pillar: dict[str, dict[str, Any]] = {}

    for row in rows:
        pillar = row["product_pillar"]
        bucket = by_pillar.setdefault(
            pillar,
            {
                "count": 0,
                "cache_hits": 0,
                "estimated_inr": 0.0,
                "unpriced_count": 0,
            },
        )
        bucket["count"] += 1
        if row["cache_hit"]:
            bucket["cache_hits"] += 1

        inr = row["estimated_inr"]
        if inr is None:
            unpriced_events += 1
            bucket["unpriced_count"] += 1
        else:
            val = float(inr)
            total_inr += val
            bucket["estimated_inr"] += val

    for bucket in by_pillar.values():
        bucket["estimated_inr"] = round(bucket["estimated_inr"], 6)

    total_rounded = round(total_inr, 6)
    remaining_inr = round(max(budget_inr - total_rounded, 0.0), 6)

    recent_events: list[dict[str, Any]] = []
    for row in rows[:recent_limit]:
        try:
            units = json.loads(row["units_json"])
        except json.JSONDecodeError:
            units = {}
        recent_events.append(
            {
                "id": row["id"],
                "layer": row["layer"],
                "product_pillar": row["product_pillar"],
                "model_id": row["model_id"],
                "operation": row["operation"],
                "units": units,
                "estimated_inr": (
                    round(float(row["estimated_inr"]), 6)
                    if row["estimated_inr"] is not None
                    else None
                ),
                "latency_ms": row["latency_ms"],
                "cache_hit": bool(row["cache_hit"]),
                "status": row["status"],
                "error_code": row["error_code"],
                "created_at": row["created_at"],
            }
        )

    return {
        "total_inr": total_rounded,
        "budget_inr": float(budget_inr),
        "remaining_inr": remaining_inr,
        "unpriced_events": unpriced_events,
        "by_pillar": by_pillar,
        "recent_events": recent_events,
    }

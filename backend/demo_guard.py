"""Opt-in guardrails for public hosted demos (`DEMO_MODE=true`).

Enforces optional shared passcode, global INR spend cap from SQLite telemetry,
and per-IP sliding-window rate limiting on billable Sarvam-calling POST routes.
"""

from __future__ import annotations

import hmac
import math
import re
import sqlite3
import threading
import time
from collections import deque
from typing import Awaitable, Callable

from fastapi import Request, Response, status
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

from backend.config import get_settings
from backend.db import connect_db

WINDOW_SECONDS = 3600.0
MAX_TRACKED_IPS = 5000

_GUARDED_EXACT_PATHS: frozenset[str] = frozenset(
    {
        "/api/voice-notes",
        "/api/voice-notes/load-sample",
        "/api/call-cards",
        "/api/debriefs",
        "/api/call-recordings",
        "/api/call-recordings/load-sample",
        "/api/documents",
        "/api/documents/load-sample",
        "/api/profile/comment",
    }
)
_GUARDED_REGEX_PATHS: tuple[re.Pattern[str], ...] = (
    re.compile(r"^/api/call-cards/[^/]+/read-aloud$"),
    re.compile(r"^/api/documents/[^/]+/read-aloud$"),
    re.compile(r"^/api/profiles/[^/]+/nudge$"),
)

_RATE_LOCK = threading.Lock()
_REQUEST_BUCKETS: dict[str, deque[float]] = {}


def is_guarded_request(method: str, path: str) -> bool:
    """Return True if the request can trigger a billable Sarvam API call."""
    if method.upper() != "POST":
        return False
    clean = path.rstrip("/") or "/"
    if clean in _GUARDED_EXACT_PATHS:
        return True
    return any(pattern.match(clean) for pattern in _GUARDED_REGEX_PATHS)


def get_total_estimated_spend_inr(conn: sqlite3.Connection) -> float:
    """Return cumulative estimated INR recorded in SQLite telemetry."""
    try:
        row = conn.execute(
            "SELECT COALESCE(SUM(estimated_inr), 0.0) FROM telemetry_events "
            "WHERE estimated_inr IS NOT NULL"
        ).fetchone()
    except sqlite3.OperationalError:
        return 0.0
    if row is None or row[0] is None:
        return 0.0
    return float(row[0])


def _read_current_spend_inr() -> float:
    conn = connect_db()
    try:
        return get_total_estimated_spend_inr(conn)
    finally:
        conn.close()


def _client_ip(request: Request) -> str:
    forwarded = (request.headers.get("x-forwarded-for") or "").strip()
    if forwarded:
        first_hop = forwarded.split(",")[0].strip()
        if first_hop:
            return first_hop
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def _check_rate_limit(client_ip: str, limit_per_hour: int) -> int | None:
    """Record a hit for `client_ip`; return retry-after seconds if limited."""
    now = time.monotonic()
    cutoff = now - WINDOW_SECONDS
    with _RATE_LOCK:
        if len(_REQUEST_BUCKETS) > MAX_TRACKED_IPS:
            stale_keys = [
                key
                for key, dq in _REQUEST_BUCKETS.items()
                if not dq or dq[-1] <= cutoff
            ]
            for key in stale_keys:
                _REQUEST_BUCKETS.pop(key, None)

        bucket = _REQUEST_BUCKETS.setdefault(client_ip, deque())
        while bucket and bucket[0] <= cutoff:
            bucket.popleft()

        if len(bucket) >= limit_per_hour:
            retry_after = max(1, int(math.ceil(WINDOW_SECONDS - (now - bucket[0]))))
            return retry_after

        bucket.append(now)
        return None


def reset_rate_limiter() -> None:
    """Clear in-memory rate-limit buckets (used by tests)."""
    with _RATE_LOCK:
        _REQUEST_BUCKETS.clear()


class DemoGuardMiddleware(BaseHTTPMiddleware):
    """Protect hosted demo credits when `DEMO_MODE=true`."""

    async def dispatch(
        self,
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        settings = get_settings(require_api_key=False)
        if not settings.demo_mode or not is_guarded_request(
            request.method, request.url.path
        ):
            return await call_next(request)

        if settings.demo_passcode:
            supplied = (request.headers.get("x-demo-passcode") or "").strip()
            if not supplied or not hmac.compare_digest(supplied, settings.demo_passcode):
                return JSONResponse(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    content={
                        "detail": "Demo passcode required. Enter the passcode to run live AI actions."
                    },
                )

        spent_inr = _read_current_spend_inr()
        if spent_inr >= settings.demo_max_spend_inr:
            cap_label = f"{settings.demo_max_spend_inr:.0f}"
            return JSONResponse(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                content={
                    "detail": (
                        f"Hosted demo spend cap reached (₹{cap_label}). "
                        "Clone the repo and add your own SARVAM_API_KEY to continue."
                    )
                },
            )

        retry_after = _check_rate_limit(
            _client_ip(request), settings.demo_rate_limit_per_hour
        )
        if retry_after is not None:
            return JSONResponse(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                headers={"Retry-After": str(retry_after)},
                content={
                    "detail": (
                        f"Hosted demo rate limit reached ({settings.demo_rate_limit_per_hour} "
                        "live AI requests/hour per IP). Try again later."
                    )
                },
            )

        return await call_next(request)

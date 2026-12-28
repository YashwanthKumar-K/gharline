"""FastAPI entrypoint for GharLine (Layer 1 backend)."""

from __future__ import annotations

import logging
import mimetypes
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator, Awaitable, Callable

from fastapi import FastAPI, HTTPException, Request, Response, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

from backend.config import REPO_ROOT, get_settings
from backend.db import init_db
from backend.demo_guard import DemoGuardMiddleware
from backend.routes.core_loop import get_audio_dir
from backend.routes.core_loop import router as core_loop_router
from backend.routes.documents import get_uploads_dir
from backend.routes.documents import router as documents_router
from backend.routes.health import router as health_router
from backend.routes.profiles import router as profiles_router
from backend.routes.recordings import get_calls_dir
from backend.routes.recordings import router as recordings_router
from backend.routes.reminders import router as reminders_router
from backend.sarvam.llm import LLMOutputError

logger = logging.getLogger("gharline")
mimetypes.add_type("application/manifest+json", ".webmanifest")

FRONTEND_DIST_DIR = (REPO_ROOT / "frontend" / "dist").resolve()


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    init_db()
    get_audio_dir()
    get_calls_dir()
    get_uploads_dir()
    yield


app = FastAPI(
    title="GharLine API",
    version="0.6.0",
    description="Multilingual family call prep, read-aloud call cards, profiles, memory, consented diarized call recordings, bill/notice explainer, debriefs, and honest .ics reminders.",
    lifespan=lifespan,
)

_settings = get_settings(require_api_key=False)
_cors_origins = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    *_settings.allowed_origins,
]

app.add_middleware(DemoGuardMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(dict.fromkeys(_cors_origins)),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

_SECURITY_HEADERS: tuple[tuple[str, str], ...] = (
    ("X-Content-Type-Options", "nosniff"),
    ("X-Frame-Options", "DENY"),
    ("Referrer-Policy", "strict-origin-when-cross-origin"),
    ("Permissions-Policy", "microphone=(self), camera=(self), geolocation=()"),
)
_HSTS_VALUE = "max-age=31536000; includeSubDomains"


def _is_https_request(request: Request) -> bool:
    forwarded_proto = request.headers.get("x-forwarded-proto", "")
    first_proto = forwarded_proto.split(",", 1)[0].strip().lower()
    if first_proto == "https":
        return True
    return request.url.scheme.lower() == "https"


@app.middleware("http")
async def add_security_headers(
    request: Request,
    call_next: Callable[[Request], Awaitable[Response]],
) -> Response:
    response = await call_next(request)
    for header_name, header_value in _SECURITY_HEADERS:
        response.headers.setdefault(header_name, header_value)
    if _is_https_request(request):
        response.headers.setdefault("Strict-Transport-Security", _HSTS_VALUE)
    return response


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(
    _request: Request, exc: RequestValidationError
) -> JSONResponse:
    messages: list[str] = []
    for err in exc.errors()[:3]:
        loc = ".".join(str(p) for p in err.get("loc", []) if p != "body")
        msg = str(err.get("msg") or "Invalid input")
        messages.append(f"{loc}: {msg}" if loc else msg)
    detail = "; ".join(messages) if messages else "Invalid request payload."
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        content={"detail": detail},
    )


@app.exception_handler(LLMOutputError)
async def llm_output_error_handler(
    _request: Request, exc: LLMOutputError
) -> JSONResponse:
    logger.warning("Upstream LLM structured output error: %s", type(exc).__name__)
    return JSONResponse(
        status_code=status.HTTP_502_BAD_GATEWAY,
        content={"detail": str(exc)},
    )


@app.exception_handler(ValueError)
async def value_error_handler(_request: Request, exc: ValueError) -> JSONResponse:
    safe_msg = str(exc)
    if "sk_" in safe_msg or "SARVAM_API_KEY" in safe_msg:
        safe_msg = "Server configuration error. Please check environment setup."
    return JSONResponse(
        status_code=status.HTTP_400_BAD_REQUEST,
        content={"detail": safe_msg},
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(
    _request: Request, exc: Exception
) -> JSONResponse:
    # Log exception type only so credentials or sensitive payloads never appear in logs.
    logger.error("Unhandled server error: %s", type(exc).__name__)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"detail": "An internal error occurred while processing the request."},
    )


app.include_router(health_router)
app.include_router(profiles_router)
app.include_router(core_loop_router)
app.include_router(recordings_router)
app.include_router(documents_router)
app.include_router(reminders_router)


def _resolve_spa_file(full_path: str) -> Path | None:
    if not (FRONTEND_DIST_DIR / "index.html").is_file():
        return None
    rel = full_path.lstrip("/")
    if rel:
        candidate = (FRONTEND_DIST_DIR / rel).resolve()
        try:
            candidate.relative_to(FRONTEND_DIST_DIR)
        except ValueError:
            return None
        if candidate.is_file():
            return candidate
    return FRONTEND_DIST_DIR / "index.html"


@app.get("/{full_path:path}", include_in_schema=False)
def serve_spa(full_path: str) -> FileResponse:
    """Serve built `frontend/dist` from the same origin when present (e.g. Docker)."""
    if full_path == "api" or full_path.startswith("api/"):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="API endpoint not found."
        )
    target = _resolve_spa_file(full_path)
    if target is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Frontend build not found. Run `npm run build` in `frontend/`.",
        )
    return FileResponse(target)

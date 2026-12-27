"""FastAPI entrypoint for GharLine (Layer 1 backend)."""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from backend.db import init_db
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


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    init_db()
    get_audio_dir()
    get_calls_dir()
    get_uploads_dir()
    yield


app = FastAPI(
    title="GharLine API",
    version="0.5.0",
    description="Multilingual family call prep, read-aloud call cards, profiles, memory, consented diarized call recordings, bill/notice explainer, debriefs, and honest .ics reminders.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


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

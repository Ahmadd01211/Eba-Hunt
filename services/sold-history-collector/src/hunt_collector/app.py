"""Internal authenticated HTTP entry point for sold-history collection."""

from __future__ import annotations

import asyncio
import hmac
import logging
import math
import os
import random
from contextlib import asynccontextmanager

import httpx
import redis.asyncio as redis
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from hunt_contracts.models import CollectionRequest, CollectionResult
from redis.exceptions import RedisError

from .collector import HttpxHistoryFetcher, SystemClock, collect
from .config import CollectorSettings
from .controls import RedisControls
from .storage import PrivateHtmlStore

logger = logging.getLogger(__name__)


async def _run_collection(request: CollectionRequest) -> CollectionResult:
    settings = CollectorSettings.from_env()
    client = redis.from_url(settings.redis_url, decode_responses=True)
    store = PrivateHtmlStore(settings.storage_dir)
    try:
        await client.ping()
        await store.purge_expired()
        async with httpx.AsyncClient(
            timeout=settings.request_timeout_seconds,
            follow_redirects=False,
            headers={"Accept": "text/html,application/xhtml+xml"},
        ) as http:
            fetcher = HttpxHistoryFetcher(http, max_bytes=settings.max_response_bytes)
            return await collect(
                request,
                fetcher,
                SystemClock(),
                store,
                RedisControls(
                    client,
                    concurrency_limit=settings.origin_concurrency,
                    lease_seconds=max(15, math.ceil(settings.request_timeout_seconds) + 5),
                ),
                jitter_source=lambda: random.uniform(0.0, settings.jitter_fraction),
                max_attempts=settings.max_attempts,
                retry_base_seconds=settings.retry_base_seconds,
                retry_cap_seconds=settings.retry_cap_seconds,
                blocked_cooldown_seconds=settings.blocked_cooldown_seconds,
                retention_hours=settings.retention_hours,
                request_timeout_seconds=settings.request_timeout_seconds,
            )
    finally:
        await client.aclose()


async def _cleanup_loop(storage_dir: str) -> None:
    store = PrivateHtmlStore(storage_dir)
    while True:
        try:
            await store.purge_expired()
        except OSError:
            logger.warning("collector private storage cleanup failed; will retry")
        await asyncio.sleep(60)


def create_app(token: str | None = None, collector_fn=None) -> FastAPI:
    expected_token = token if token is not None else os.environ.get("HUNT_COLLECTOR_TOKEN", "")
    runtime_enabled = collector_fn is None

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        cleanup_task = None
        if runtime_enabled and len(expected_token) >= 32:
            settings = CollectorSettings.from_env()
            cleanup_task = asyncio.create_task(_cleanup_loop(settings.storage_dir))
        try:
            yield
        finally:
            if cleanup_task is not None:
                cleanup_task.cancel()
                try:
                    await cleanup_task
                except asyncio.CancelledError:
                    pass

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.state.collector_fn = collector_fn or _run_collection

    @app.get("/health/live")
    async def live():
        return {"status": "ok"}

    @app.get("/health/ready")
    async def ready():
        if len(expected_token) < 32:
            return JSONResponse(status_code=503, content={"detail": "collector_unconfigured"})
        if not runtime_enabled:
            return {"status": "ready"}
        settings = CollectorSettings.from_env()
        client = redis.from_url(settings.redis_url, decode_responses=True)
        try:
            await client.ping()
        except (RedisError, OSError):
            return JSONResponse(status_code=503, content={"detail": "collector_not_ready"})
        finally:
            await client.aclose()
        return {"status": "ready"}

    @app.middleware("http")
    async def require_internal_token(request: Request, call_next):
        if request.url.path == "/v1/collections" and request.method == "POST":
            if len(expected_token) < 32:
                return JSONResponse(status_code=503, content={"detail": "collector_unconfigured"})
            authorization = request.headers.get("authorization", "")
            expected = f"Bearer {expected_token}"
            if not hmac.compare_digest(authorization, expected):
                return JSONResponse(status_code=401, content={"detail": "unauthorized"})
        return await call_next(request)

    @app.post("/v1/collections", response_model=CollectionResult)
    async def create_collection(payload: CollectionRequest, request: Request):
        return await request.app.state.collector_fn(payload)

    return app


app = create_app()

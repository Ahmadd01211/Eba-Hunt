"""HTTP API for durable searches and supported eBay categories."""

from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import Callable
from contextlib import asynccontextmanager
from uuid import UUID

from arq import create_pool
from arq.connections import RedisSettings
from fastapi import FastAPI, Header, HTTPException, Query, Response, status
from hunt_contracts.models import JobView, SearchRequest
from redis.exceptions import RedisError
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from hunt_business.config import Settings
from hunt_business.db import Database
from hunt_business.ebay import EbayClient
from hunt_business.outbox import dispatch_pending
from hunt_business.repository import IdempotencyConflict, JobRepository

logger = logging.getLogger(__name__)


class _UnlimitedBudget:
    async def reserve(self) -> bool:
        return True


async def _load_categories(marketplace: str) -> list[dict]:
    client_id = os.environ.get("EBAY_CLIENT_ID", "")
    client_secret = os.environ.get("EBAY_CLIENT_SECRET", "")
    if not client_id or not client_secret:
        raise HTTPException(status_code=503, detail="category_provider_unconfigured")
    client = EbayClient(
        client_id=client_id,
        client_secret=client_secret,
        marketplace=marketplace,
        destination_zip=os.environ.get("EBAY_DESTINATION_ZIP", "10001"),
    )
    try:
        async with client:
            tree_id = await client.category_tree_id(_UnlimitedBudget())
            tree = await client.category_tree(_UnlimitedBudget(), tree_id)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="category_provider_unavailable") from exc
    root = tree.get("rootCategoryNode")
    if not isinstance(root, dict):
        raise HTTPException(status_code=502, detail="category_tree_invalid")
    children = root.get("childCategoryTreeNodes")
    if not isinstance(children, list):
        raise HTTPException(status_code=502, detail="category_tree_invalid")
    return [node for node in children if isinstance(node, dict)]


async def _dispatch_loop(repository: JobRepository, queue) -> None:
    while True:
        try:
            await repository.requeue_expired_jobs()
            await dispatch_pending(repository, queue)
        except (SQLAlchemyError, RedisError, OSError, TimeoutError):
            logger.warning("outbox dispatcher encountered a temporary infrastructure error")
        await asyncio.sleep(1)


def create_app(
    *,
    repository: JobRepository | None = None,
    category_provider: Callable | None = None,
    queue=None,
) -> FastAPI:
    """Create an injectable API; production dependencies are initialized at startup."""

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        database = None
        runtime_queue = queue
        runtime_repository = repository
        dispatcher = None
        if runtime_repository is None:
            settings = Settings.from_env()
            database = Database(settings.database_url)
            runtime_repository = JobRepository(database)
            runtime_queue = await create_pool(RedisSettings.from_dsn(settings.redis_url))
            dispatcher = asyncio.create_task(_dispatch_loop(runtime_repository, runtime_queue))
        app.state.repository = runtime_repository
        app.state.queue = runtime_queue
        try:
            yield
        finally:
            if dispatcher is not None:
                dispatcher.cancel()
                try:
                    await dispatcher
                except asyncio.CancelledError:
                    pass
            if runtime_queue is not None and queue is None:
                await runtime_queue.aclose()
            if database is not None:
                await database.dispose()

    app = FastAPI(title="Hunt Business API", version="1.0.0", lifespan=lifespan)
    app.state.repository = repository
    app.state.queue = queue

    @app.get("/health/live")
    async def live():
        return {"status": "ok"}

    @app.get("/health/ready")
    async def ready():
        repo = app.state.repository
        if repo is None:
            raise HTTPException(status_code=503, detail="database_unavailable")
        try:
            async with repo.database.session() as session:
                await session.execute(text("SELECT 1"))
            if app.state.queue is not None:
                await app.state.queue.ping()
        except Exception as exc:
            raise HTTPException(status_code=503, detail="database_unavailable") from exc
        return {"status": "ready"}

    @app.post("/v1/searches", response_model=JobView, status_code=status.HTTP_202_ACCEPTED)
    async def create_search(
        request: SearchRequest,
        response: Response,
        idempotency_key: str = Header(alias="Idempotency-Key", min_length=1, max_length=200),
    ) -> JobView:
        repo = app.state.repository
        if repo is None:
            raise HTTPException(status_code=503, detail="database_unavailable")
        try:
            result = await repo.create(
                request,
                idempotency_key,
                deadline_seconds=int(os.environ.get("HUNT_JOB_DEADLINE_SECONDS", "900")),
            )
        except IdempotencyConflict as exc:
            raise HTTPException(status_code=409, detail="idempotency_key_conflict") from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="invalid_idempotency_key") from exc
        response.headers["Location"] = f"/v1/searches/{result.id}"
        return result

    @app.get("/v1/searches/{job_id}", response_model=JobView)
    async def get_search(job_id: UUID) -> JobView:
        repo = app.state.repository
        if repo is None:
            raise HTTPException(status_code=503, detail="database_unavailable")
        result = await repo.get(job_id)
        if result is None:
            raise HTTPException(status_code=404, detail="search_not_found")
        return result

    @app.get("/v1/categories")
    async def categories(marketplace: str = Query(min_length=1, max_length=32)):
        if not marketplace.isascii() or not marketplace.replace("_", "").isalnum():
            raise HTTPException(status_code=422, detail="invalid_marketplace")
        provider = category_provider or _load_categories
        try:
            values = await provider(marketplace)
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=503, detail="category_provider_unavailable") from exc
        return {"marketplace": marketplace, "categories": values}

    return app


app = create_app()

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
from fastapi import Depends, FastAPI, Header, Request, HTTPException, Query, Response, status
from hunt_contracts.models import JobView, SearchRequest
from redis.exceptions import RedisError
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from hunt_business.account import current_account
from hunt_business.config import Settings
from hunt_business.db import Database
from hunt_business.ebay import EbayApiError, EbayClient
from hunt_business.offer_repository import OfferRepository
from hunt_business.offer_service import MAX_OFFSET, PAGE_SIZE, OfferRateLimited, OfferService
from hunt_business.outbox import dispatch_pending
from hunt_business.quota import EbayQuota
from hunt_business.retention import retention_loop
from hunt_business.repository import IdempotencyConflict, JobRepository

logger = logging.getLogger(__name__)


class _UnlimitedBudget:
    async def reserve(self) -> bool:
        return True


async def _load_categories(marketplace: str, quota: EbayQuota) -> list[dict]:
    client_id = os.environ.get("EBAY_CLIENT_ID", "")
    client_secret = os.environ.get("EBAY_CLIENT_SECRET", "")
    if not client_id or not client_secret:
        raise HTTPException(status_code=503, detail="category_provider_unconfigured")
    client = EbayClient(
        client_id=client_id,
        quota=quota,
        client_secret=client_secret,
        marketplace=marketplace,
        destination_zip=os.environ.get("EBAY_DESTINATION_ZIP", "10001"),
    )
    try:
        async with client:
            tree_id = await client.category_tree_id(_UnlimitedBudget())
            tree = await client.category_tree(_UnlimitedBudget(), tree_id)
    except EbayApiError as exc:
        if exc.reason_code in {"ebay_global_quota_reached", "ebay_account_quota_reached", "upstream_rate_limited"}:
            raise HTTPException(status_code=429, detail="eBay request allowance reached.") from exc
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
        maintenance = None
        if runtime_repository is None:
            settings = Settings.from_env()
            search_days = int(os.environ.get("HUNT_SEARCH_RETENTION_DAYS", "0"))
            offer_days = int(os.environ.get("HUNT_OFFER_RETENTION_DAYS", "0"))
            if min(search_days, offer_days) < 0:
                raise ValueError("Retention days must be nonnegative")
            database = Database(settings.database_url)
            runtime_repository = JobRepository(database)
            runtime_queue = await create_pool(RedisSettings.from_dsn(settings.redis_url))
            dispatcher = asyncio.create_task(_dispatch_loop(runtime_repository, runtime_queue))
            if search_days or offer_days:
                maintenance = asyncio.create_task(retention_loop(database, search_days, offer_days))
        app.state.repository = runtime_repository
        app.state.queue = runtime_queue
        try:
            yield
        finally:
            tasks = [task for task in (dispatcher, maintenance) if task is not None]
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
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
        account: str | None = Depends(current_account),
        idempotency_key: str = Header(alias="Idempotency-Key", min_length=1, max_length=200),
    ) -> JobView:
        repo = app.state.repository
        if repo is None:
            raise HTTPException(status_code=503, detail="database_unavailable")
        try:
            result = await repo.create(
                request,
                idempotency_key,
                account_id=account,
                deadline_seconds=int(os.environ.get("HUNT_JOB_DEADLINE_SECONDS", "900")),
            )
        except IdempotencyConflict as exc:
            raise HTTPException(status_code=409, detail="idempotency_key_conflict") from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="invalid_idempotency_key") from exc
        response.headers["Location"] = f"/v1/searches/{result.id}"
        return result

    @app.get("/v1/searches/{job_id}", response_model=JobView)
    async def get_search(job_id: UUID, account: str | None = Depends(current_account)) -> JobView:
        repo = app.state.repository
        if repo is None:
            raise HTTPException(status_code=503, detail="database_unavailable")
        result = await repo.get_owned(job_id, account)
        if result is None:
            raise HTTPException(status_code=404, detail="search_not_found")
        return result

    def offer_service() -> OfferService:
        repo, cache = app.state.repository, app.state.queue
        if repo is None or cache is None:
            raise HTTPException(status_code=503, detail="Offer lookup is unavailable.")
        return OfferService(OfferRepository(repo.database), cache)

    async def offer_context(service: OfferService, job_id: UUID, account: str | None):
        context = await service.repository.context(job_id, account)
        if context is None:
            raise HTTPException(status_code=404, detail="Search is unavailable.")
        return context

    @app.get("/v1/searches/{job_id}/offers")
    async def saved_product_offers(job_id: UUID, account: str | None = Depends(current_account)):
        service = offer_service()
        request, products = await offer_context(service, job_id, account)
        try:
            return {"products": await service.bulk_saved(
                request, sorted(products)[:500], quota=EbayQuota(app.state.queue, account),
            )}
        except RedisError:
            # Saved search results remain usable while Redis recovers.
            raise HTTPException(status_code=503, detail="Offer cache is unavailable.") from None

    @app.api_route("/v1/searches/{job_id}/offers/{identifier}", methods=["GET", "POST"])
    async def product_offers(
        job_id: UUID, identifier: str, http_request: Request,
        offset: int = Query(0, ge=0, le=MAX_OFFSET, multiple_of=PAGE_SIZE),
        account: str | None = Depends(current_account),
        browser_id: UUID | None = Header(default=None, alias="X-Hunt-Browser"),
    ):
        product = f"gtin:{identifier[5:]}" if identifier.startswith("gtin-") else f"epid:{identifier}"
        service = offer_service()
        request, products = await offer_context(service, job_id, account)
        if product not in products:
            raise HTTPException(status_code=404, detail="Product is unavailable for this search.")
        try:
            return await service.page(
                request, product, offset, live=http_request.method == "POST", client_id=browser_id, account_id=account,
            )
        except OfferRateLimited as exc:
            raise HTTPException(
                status_code=429, detail="Offer lookup limit reached. Try again later.",
                headers={"Retry-After": str(exc.retry_after)},
            ) from exc
        except EbayApiError as exc:
            if exc.reason_code in {"ebay_global_quota_reached", "ebay_account_quota_reached", "upstream_rate_limited"}:
                raise HTTPException(status_code=429, detail="eBay request allowance reached.") from exc
            raise HTTPException(status_code=503, detail="Could not load eBay offers. Try again shortly.") from exc
        except RedisError as exc:
            raise HTTPException(status_code=503, detail="Could not load eBay offers. Try again shortly.") from exc

    @app.get("/v1/offer-identifier-coverage")
    async def offer_identifier_coverage(
        marketplace: str = Query(pattern=r"^[A-Z0-9_]{1,32}$"),
        days: int | None = Query(default=None, ge=1, le=365),
        _account: str | None = Depends(current_account),
    ):
        repo = app.state.repository
        if repo is None:
            raise HTTPException(status_code=503, detail="database_unavailable")
        categories = await OfferRepository(repo.database).identifier_coverage(marketplace, days=days)
        return {"marketplace": marketplace, "categories": categories}

    @app.get("/v1/quota")
    async def quota_usage(account: str | None = Depends(current_account)):
        if app.state.queue is None:
            raise HTTPException(503, "Quota information is unavailable.")
        try:
            quota = EbayQuota(app.state.queue, account)
            return await quota.usage()
        except RedisError:
            raise HTTPException(503, "Quota information is unavailable.") from None

    @app.get("/v1/categories")
    async def categories(
        marketplace: str = Query(min_length=1, max_length=32),
        account: str | None = Depends(current_account),
    ):
        if not marketplace.isascii() or not marketplace.replace("_", "").isalnum():
            raise HTTPException(status_code=422, detail="invalid_marketplace")
        try:
            if category_provider is None:
                values = await _load_categories(marketplace, EbayQuota(app.state.queue, account))
            else:
                values = await category_provider(marketplace)
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=503, detail="category_provider_unavailable") from exc
        return {"marketplace": marketplace, "categories": values}

    return app


app = create_app()

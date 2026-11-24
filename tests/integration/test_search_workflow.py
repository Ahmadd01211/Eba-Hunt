from __future__ import annotations

import os
from decimal import Decimal
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
import pytest
from arq import create_pool
from arq.connections import RedisSettings
from hunt_business.app import create_app
from hunt_business.collector_client import HistoryCollectionUnavailable
from hunt_business.db import Database
from hunt_business.discovery import DiscoveryResult, discover
from hunt_business.ebay import EbayClient
from hunt_business.orchestrator import SearchDependencies, execute_search
from hunt_business.outbox import dispatch_pending
from hunt_business.repository import JobRepository
from hunt_business.worker import run_search
from hunt_collector.app import create_app as create_collector_app
from hunt_contracts.models import (
    CollectionResult,
    Listing,
    SearchRequest,
    WindowEvidence,
)
from sqlalchemy import text
from sqlalchemy.engine import make_url

pytestmark = pytest.mark.integration


@pytest.fixture
async def repository():
    url = os.environ.get(
        "HUNT_TEST_DATABASE_URL",
        "postgresql+asyncpg://hunt:local-dev-only@127.0.0.1:54329/hunt_test",
    )
    parsed = make_url(url)
    assert parsed.drivername == "postgresql+asyncpg"
    assert parsed.host in {"127.0.0.1", "localhost", "::1"}
    assert parsed.port == 54329 and parsed.database == "hunt_test" and not parsed.query
    database = Database(url)
    yield JobRepository(database)
    await database.dispose()


def request() -> SearchRequest:
    return SearchRequest(
        marketplace="EBAY_US",
        category_id="12345",
        destination_zip="10001",
        candidate_depth=5,
        max_api_calls=12,
        currency="USD",
        min_price=Decimal(10),
        max_price=Decimal(50),
        sales_windows=[{"days": 7, "minimum": 2}],
    )


def listing(item_id: str, price: str = "20") -> Listing:
    return Listing(
        item_id=item_id,
        title=f"Collectible {item_id}",
        url=f"https://www.ebay.com/itm/{item_id}",
        price=Decimal(price),
        currency="USD",
    )


def complete_history(payload) -> CollectionResult:
    end = payload.window_end
    start, _ = payload.window_bounds(payload.windows[0].days)
    return CollectionResult(
        windows=[
            WindowEvidence(
                start=start,
                end=end,
                observed_units=4,
                complete=True,
                trustworthy=True,
                page_refs=[f"purchase-history:{payload.item_id}"],
            )
        ],
        stop_reason="complete",
        requests_used=1,
    )


def discovery_for(*listings: Listing, truncated=False, reasons=None) -> DiscoveryResult:
    return DiscoveryResult(
        listings=list(listings),
        truncated=truncated,
        reason_codes=list(reasons or []),
        categories_scanned=["12345"],
    )


async def test_category_to_verified_result(repository):
    job = await repository.create(request(), f"workflow-{uuid4()}")

    async def ebay_fixture(request):
        if request.url.path == "/identity/v1/oauth2/token":
            return httpx.Response(200, json={"access_token": "fixture-token", "expires_in": 3600})
        if request.url.path.endswith("/get_default_category_tree_id"):
            return httpx.Response(200, json={"categoryTreeId": "0"})
        if request.url.path.endswith("/get_category_subtree"):
            return httpx.Response(
                200,
                json={
                    "categorySubtreeNode": {
                        "category": {"categoryId": "12345"},
                        "leafCategoryTreeNode": True,
                    }
                },
            )
        if request.url.path.endswith("/item_summary/search"):
            return httpx.Response(
                200,
                json={
                    "limit": 5,
                    "offset": 0,
                    "itemSummaries": [
                        {
                            "itemId": "v1|123456789|0",
                            "legacyItemId": "123456789",
                            "title": "Fixture collectible",
                            "itemWebUrl": "https://www.ebay.com/itm/123456789",
                            "price": {"value": "20.00", "currency": "USD"},
                            "shippingOptions": [
                                {"shippingCost": {"value": "0.00", "currency": "USD"}}
                            ],
                        }
                    ],
                },
            )
        raise AssertionError(f"unexpected fixture request path: {request.url.path}")

    async def fixture_discovery(search_request, budget):
        async with EbayClient(
            client_id="fixture-client",
            client_secret="fixture-secret",
            marketplace=search_request.marketplace,
            destination_zip=search_request.destination_zip,
            transport=httpx.MockTransport(ebay_fixture),
        ) as client:
            return await discover(search_request, budget, client)

    collector_token = "fixture-internal-token-value-long-enough-123"

    async def collector_provider(payload):
        return complete_history(payload)

    collector_app = create_collector_app(token=collector_token, collector_fn=collector_provider)

    async def fixture_collector(payload):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=collector_app), base_url="http://collector.test"
        ) as client:
            response = await client.post(
                "/v1/collections",
                json=payload.model_dump(mode="json"),
                headers={"Authorization": f"Bearer {collector_token}"},
            )
        assert response.status_code == 200
        return CollectionResult.model_validate(response.json())

    dependencies = SearchDependencies(
        repository=repository,
        discover=fixture_discovery,
        collect=fixture_collector,
    )

    await execute_search(job.id, dependencies, owner="workflow-worker")
    result = (await repository.get(job.id)).results[0]

    assert result.decision == "verified_match"
    assert result.windows[0].observed_units == 4
    assert result.windows[0].complete is True
    assert (await repository.get(job.id)).budget_used == 4


async def test_unavailable_history_is_unverified_not_zero(repository):
    job = await repository.create(request(), f"unavailable-{uuid4()}")

    async def unavailable(_payload):
        raise HistoryCollectionUnavailable("blocked")

    dependencies = SearchDependencies(
        repository=repository,
        discover=lambda *_args: _resolved(discovery_for(listing("123456789"))),
        collect=unavailable,
    )
    await execute_search(job.id, dependencies, owner="unavailable-worker")

    view = await repository.get(job.id)
    assert view.state == "completed"
    assert view.results[0].decision == "unverified"
    assert view.results[0].windows[0].observed_units is None
    assert view.results[0].windows[0].reason_codes == ["history_unavailable"]


async def test_budget_exhaustion_marks_search_partial(repository):
    job = await repository.create(request(), f"budget-{uuid4()}")
    dependencies = SearchDependencies(
        repository=repository,
        discover=lambda *_args: _resolved(
            discovery_for(truncated=True, reasons=["api_budget_exhausted"])
        ),
        collect=lambda _payload: pytest.fail("no listing should be collected"),
    )

    await execute_search(job.id, dependencies, owner="budget-worker")
    view = await repository.get(job.id)

    assert view.state == "partial"
    assert view.truncated is True
    assert "api_budget_exhausted" in view.reason_codes


async def test_rejected_price_candidate_skips_history_collection(repository):
    job = await repository.create(request(), f"rejected-no-history-{uuid4()}")

    async def unexpected_collection(_payload):
        pytest.fail("conclusively rejected candidate must skip history collection")

    dependencies = SearchDependencies(
        repository=repository,
        discover=lambda *_args: _resolved(discovery_for(listing("123456789", price="99"))),
        collect=unexpected_collection,
    )
    await execute_search(job.id, dependencies, owner="rejected-worker")

    view = await repository.get(job.id)
    assert view.state == "completed"
    assert view.results[0].decision == "rejected"
    assert view.results[0].windows == []


async def test_idempotent_post_persists_before_queue_and_gets_job(repository):
    app = create_app(repository=repository, category_provider=lambda _marketplace: _resolved([]))
    transport = httpx.ASGITransport(app=app)
    idempotency_key = f"api-idempotency-{uuid4()}"
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        created = await client.post(
            "/v1/searches",
            headers={"Idempotency-Key": idempotency_key},
            json=request().model_dump(mode="json"),
        )
        repeated = await client.post(
            "/v1/searches",
            headers={"Idempotency-Key": idempotency_key},
            json=request().model_dump(mode="json"),
        )
        conflict_request = request().model_copy(update={"max_price": Decimal(49)})
        conflict = await client.post(
            "/v1/searches",
            headers={"Idempotency-Key": idempotency_key},
            json=conflict_request.model_dump(mode="json"),
        )
        fetched = await client.get(f"/v1/searches/{created.json()['id']}")
        missing = await client.get(f"/v1/searches/{uuid4()}")

    assert created.status_code == repeated.status_code == 202
    assert conflict.status_code == 409
    assert created.json()["id"] == repeated.json()["id"]
    assert fetched.status_code == 200 and fetched.json()["state"] == "queued"
    assert missing.status_code == 404


async def test_categories_route_uses_injected_supported_taxonomy(repository):
    app = create_app(
        repository=repository,
        category_provider=lambda marketplace: _resolved(
            [{"categoryId": "123", "categoryName": "Collectibles"}]
            if marketplace == "EBAY_US"
            else []
        ),
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/v1/categories?marketplace=EBAY_US")

    assert response.status_code == 200
    assert response.json()["categories"][0]["categoryId"] == "123"


async def test_commit_then_enqueue_failure_is_recovered(repository):
    async with repository.database.session() as session, session.begin():
        await session.execute(
            text("UPDATE outbox SET dispatched_at=now() WHERE dispatched_at IS NULL")
        )
    await repository.create(request(), f"outbox-{uuid4()}")

    class Queue:
        def __init__(self):
            self.calls = 0
            self.job_ids = []

        async def enqueue_job(self, function, job_id, _job_id):
            self.calls += 1
            if self.calls == 1:
                raise ConnectionError("redis temporarily unavailable")
            self.job_ids.append(_job_id)
            return object()

    queue = Queue()
    assert await dispatch_pending(repository, queue) == 0
    assert await repository.pending_outbox_count() == 1
    assert await dispatch_pending(repository, queue) == 1
    assert await repository.pending_outbox_count() == 0
    assert len(queue.job_ids) == 1


async def test_outbox_dispatches_a_durable_job_to_local_redis(repository):
    redis_url = os.environ.get("HUNT_TEST_REDIS_URL", "redis://127.0.0.1:56380/15")
    parsed = urlsplit(redis_url)
    assert parsed.scheme == "redis" and parsed.hostname in {"127.0.0.1", "localhost", "::1"}
    assert (
        parsed.port == 56380 and parsed.path == "/15" and not parsed.query and not parsed.fragment
    )
    async with repository.database.session() as session, session.begin():
        await session.execute(
            text("UPDATE outbox SET dispatched_at=now() WHERE dispatched_at IS NULL")
        )
    created = await repository.create(request(), f"redis-outbox-{uuid4()}")
    queue = await create_pool(RedisSettings.from_dsn(redis_url))
    queue_id = f"hunt-search-{created.id}-1"
    try:
        assert await dispatch_pending(repository, queue) == 1
        queued = await queue.queued_jobs()
        assert any(job.job_id == queue_id for job in queued)
    finally:
        await queue.zrem(queue.default_queue_name, queue_id)
        await queue.delete(f"arq:job:{queue_id}")
        await queue.aclose()


async def test_durable_queue_message_runs_through_worker_to_saved_result(repository):
    redis_url = os.environ.get("HUNT_TEST_REDIS_URL", "redis://127.0.0.1:56380/15")
    async with repository.database.session() as session, session.begin():
        await session.execute(
            text("UPDATE outbox SET dispatched_at=now() WHERE dispatched_at IS NULL")
        )
    created = await repository.create(request(), f"queued-workflow-{uuid4()}")
    queue = await create_pool(RedisSettings.from_dsn(redis_url))
    queue_id = f"hunt-search-{created.id}-1"
    dependencies = SearchDependencies(
        repository=repository,
        discover=lambda *_args: _resolved(discovery_for(listing("123456789"))),
        collect=lambda payload: _resolved(complete_history(payload)),
    )
    try:
        assert await dispatch_pending(repository, queue) == 1
        queued = await queue.queued_jobs()
        assert any(job.job_id == queue_id for job in queued)
        await run_search({"hunt_dependencies": dependencies}, str(created.id))
        view = await repository.get(created.id)
        assert view.state == "completed"
        assert view.results[0].decision == "verified_match"
    finally:
        await queue.zrem(queue.default_queue_name, queue_id)
        await queue.delete(f"arq:job:{queue_id}")
        await queue.aclose()


async def _resolved(value):
    return value

"""Offline acceptance path through API, durable outbox, worker and saved result."""

from __future__ import annotations

from decimal import Decimal
from uuid import uuid4

import httpx
import pytest
from hunt_business.app import create_app
from hunt_business.collector_client import HistoryCollectionUnavailable
from hunt_business.orchestrator import SearchDependencies
from hunt_business.outbox import dispatch_pending
from hunt_business.repository import JobRepository
from hunt_business.worker import run_search
from hunt_contracts.models import (
    CollectionResult,
    Listing,
    SearchRequest,
    WindowEvidence,
)
from sqlalchemy import text

pytestmark = pytest.mark.integration


@pytest.fixture
async def repository():
    from os import environ

    from hunt_business.db import Database

    database = Database(
        environ.get(
            "HUNT_TEST_DATABASE_URL",
            "postgresql+asyncpg://hunt:local-dev-only@127.0.0.1:54329/hunt_test",
        )
    )
    yield JobRepository(database)
    await database.dispose()


def valid_request() -> SearchRequest:
    return SearchRequest(
        marketplace="EBAY_US",
        category_id="12345",
        destination_zip="10001",
        candidate_depth=5,
        max_api_calls=12,
        currency="USD",
        min_price=Decimal(10),
        max_price=Decimal(50),
        sales_windows=[{"days": 7, "minimum": 20}],
    )


async def test_offline_api_outbox_worker_to_partial_verified_result(repository):
    """Fixture providers exercise all service boundaries without reaching eBay."""
    async with repository.database.session() as session, session.begin():
        await session.execute(
            text("UPDATE outbox SET dispatched_at=now() WHERE dispatched_at IS NULL")
        )

    listing = Listing(
        item_id="123456789",
        title="Fixture collectible",
        url="https://www.ebay.com/itm/123456789",
        price=Decimal("20.00"),
        currency="USD",
    )

    async def discover(_request, _budget):
        from hunt_business.discovery import DiscoveryResult

        return DiscoveryResult(listings=[listing], truncated=False, reason_codes=[])

    async def collect(payload):
        start, end = payload.window_bounds(payload.windows[0].days)
        return CollectionResult(
            windows=[
                WindowEvidence(
                    start=start,
                    end=end,
                    observed_units=27,
                    complete=False,
                    trustworthy=True,
                    page_refs=["page:1"],
                    reason_codes=["pagination_unavailable"],
                )
            ],
            stop_reason="pagination_unavailable",
            requests_used=1,
        )

    class TestQueue:
        async def enqueue_job(self, function, job_id, _job_id):
            self.enqueued = (function, job_id)
            return object()

    queue = TestQueue()
    app = create_app(repository=repository, queue=queue, category_provider=lambda _marketplace: [])
    dependencies = SearchDependencies(repository=repository, discover=discover, collect=collect)
    app.state.hunt_dependencies = dependencies
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://hunt.test"
    ) as client:
        created = await client.post(
            "/v1/searches",
            headers={"Idempotency-Key": f"offline-e2e-{uuid4()}"},
            json=valid_request().model_dump(mode="json"),
        )
        assert created.status_code == 202
        job_id = created.json()["id"]
        assert await dispatch_pending(repository, queue) == 1
        await run_search({"hunt_dependencies": dependencies}, job_id)
        fetched = await client.get(f"/v1/searches/{job_id}")

    assert fetched.status_code == 200
    view = fetched.json()
    assert view["state"] == "completed"
    assert view["results"][0]["decision"] == "verified_match"
    evidence = view["results"][0]["windows"][0]
    assert evidence["observed_units"] == 27
    assert evidence["complete"] is False
    assert "pagination_unavailable" in evidence["reason_codes"]


async def test_offline_acceptance_preserves_unknown_history_as_unverified(repository):
    """A blocked fixture never turns missing history into zero or a match."""
    from hunt_business.discovery import DiscoveryResult

    job = await repository.create(valid_request(), f"blocked-e2e-{uuid4()}")
    listing = Listing(
        item_id="123456789",
        title="History blocked fixture",
        url="https://www.ebay.com/itm/123456789",
        price=Decimal("20.00"),
        currency="USD",
    )

    async def unavailable(_payload):
        raise HistoryCollectionUnavailable("fixture blocked")

    dependencies = SearchDependencies(
        repository=repository,
        discover=lambda *_args: _resolved(DiscoveryResult(listings=[listing], truncated=False)),
        collect=unavailable,
    )
    await run_search({"hunt_dependencies": dependencies}, str(job.id))
    view = await repository.get(job.id)
    assert view is not None
    assert view.results[0].decision == "unverified"
    assert view.results[0].windows[0].observed_units is None
    assert view.results[0].windows[0].reason_codes == ["history_unavailable"]


async def _resolved(value):
    return value

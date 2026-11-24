from __future__ import annotations

import asyncio
import os
from uuid import uuid4

import httpx
import pytest
from hunt_business.db import Database
from hunt_business.discovery import discover
from hunt_business.ebay import ApiBudget, EbayClient
from hunt_business.repository import JobRepository
from hunt_contracts.models import SalesWindow, SearchRequest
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
    assert parsed.port == 54329
    assert parsed.database == "hunt_test"
    assert not parsed.query
    database = Database(url)
    yield JobRepository(database)
    await database.dispose()


async def test_concurrent_discovery_shares_atomic_persisted_budget(repository: JobRepository):
    request = SearchRequest(
        marketplace="EBAY_US",
        category_id="100",
        destination_zip="10001",
        candidate_depth=20,
        max_api_calls=5,
        currency="USD",
        sales_windows=[SalesWindow(days=30)],
    )
    job = await repository.create(request, f"m3-budget-{uuid4()}")
    owner = f"m3-{uuid4()}"
    assert await repository.claim(job.id, owner, lease_seconds=90)
    budget = ApiBudget(repository, job.id, owner, limit=request.max_api_calls)
    sent: list[httpx.Request] = []

    def upstream(req: httpx.Request) -> httpx.Response:
        sent.append(req)
        if req.url.path.endswith("/oauth2/token"):
            return httpx.Response(
                200, json={"access_token": "integration-token", "expires_in": 3600}
            )
        if req.url.path.endswith("/get_default_category_tree_id"):
            return httpx.Response(200, json={"categoryTreeId": "0"})
        if req.url.path.endswith("/get_category_subtree"):
            return httpx.Response(
                200,
                json={
                    "categorySubtreeNode": {
                        "category": {"categoryId": "100"},
                        "leafCategoryTreeNode": True,
                    }
                },
            )
        if req.url.path.endswith("/search"):
            return httpx.Response(
                200,
                json={
                    "total": 1,
                    "limit": int(req.url.params["limit"]),
                    "offset": int(req.url.params["offset"]),
                    "itemSummaries": [
                        {
                            "legacyItemId": "123456789012",
                            "title": "Fixture listing",
                            "itemWebUrl": "https://www.ebay.com/itm/123456789012",
                            "price": {"value": "12.50", "currency": "USD"},
                        }
                    ],
                },
            )
        return httpx.Response(404)

    client = EbayClient(
        client_id="integration-client",
        client_secret="integration-secret",
        marketplace="EBAY_US",
        destination_zip="10001",
        transport=httpx.MockTransport(upstream),
    )
    async with client:
        await asyncio.gather(
            discover(request, budget, client),
            discover(request, budget, client),
        )

    current = await repository.get(job.id)
    assert current is not None
    assert current.budget_used == len(sent)
    assert current.budget_used <= request.max_api_calls
    assert len(sent) <= request.max_api_calls

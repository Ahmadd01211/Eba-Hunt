from __future__ import annotations

import asyncio
import os
from datetime import UTC, datetime, timedelta
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
import pytest
import redis.asyncio as redis
from hunt_collector.app import create_app
from hunt_collector.collector import FetchResult, HttpxHistoryFetcher, collect
from hunt_collector.controls import RedisControls
from hunt_contracts.models import CollectionRequest, SalesWindow

pytestmark = pytest.mark.integration


@pytest.fixture
async def redis_pair():
    url = os.environ.get("HUNT_TEST_REDIS_URL", "redis://127.0.0.1:56380/15")
    parsed = urlsplit(url)
    assert parsed.scheme == "redis"
    assert parsed.hostname in {"127.0.0.1", "localhost", "::1"}
    assert parsed.port == 56380
    assert parsed.path == "/15"
    assert parsed.query == ""
    left = redis.from_url(url, decode_responses=True)
    right = redis.from_url(url, decode_responses=True)
    await left.ping()
    keys = await left.keys("hunt:collector:test:*")
    if keys:
        await left.delete(*keys)
    yield left, right
    keys = await left.keys("hunt:collector:test:*")
    if keys:
        await left.delete(*keys)
    await left.aclose()
    await right.aclose()


class FakeClock:
    def __init__(self):
        self.current = datetime.now(UTC)

    def now(self):
        return self.current

    async def sleep(self, seconds):
        self.current += timedelta(seconds=seconds)


class TestStore:
    async def save_html(self, job_id, item_id, body, expires_at):
        return f"fixture:{job_id}:{item_id}"


class SequenceFetcher:
    def __init__(self, *results):
        self.results = list(results)
        self.calls = 0

    async def fetch(self, item_id, url=None):
        self.calls += 1
        return self.results.pop(0)


def request(*, max_requests=2):
    now = datetime.now(UTC)
    return CollectionRequest(
        job_id=uuid4(),
        item_id="327446274870",
        windows=[SalesWindow(days=30)],
        window_end=now,
        deadline=now + timedelta(minutes=1),
        max_requests=max_requests,
    )


async def test_two_workers_share_cooldown_and_request_budget(redis_pair):
    left, right = redis_pair
    worker_a = RedisControls(left, namespace="hunt:collector:test")
    worker_b = RedisControls(right, namespace="hunt:collector:test")
    await worker_a.set_cooldown(5)

    assert await worker_b.remaining_cooldown() > 0
    deadline = datetime.now(UTC) + timedelta(minutes=1)
    results = await asyncio.gather(
        worker_a.reserve_request("job-shared", "327446274870", 1, deadline),
        worker_b.reserve_request("job-shared", "327446274870", 1, deadline),
    )
    assert sorted(results) == [False, True]


async def test_request_budget_expires_after_frozen_deadline(redis_pair):
    left, _ = redis_pair
    worker = RedisControls(left, namespace="hunt:collector:test")
    job_id = f"deadline-{uuid4()}"
    deadline = datetime.now(UTC) + timedelta(hours=48)

    assert await worker.reserve_request(job_id, "327446274870", 2, deadline)
    ttl = await left.ttl(f"hunt:collector:test:budget:{job_id}:327446274870")

    assert ttl >= 172_799


async def test_two_workers_share_origin_concurrency_slot(redis_pair):
    left, right = redis_pair
    worker_a = RedisControls(left, namespace="hunt:collector:test")
    worker_b = RedisControls(right, namespace="hunt:collector:test")
    clock = FakeClock()
    deadline = clock.now() + timedelta(seconds=1)

    first = await worker_a.acquire_slot(deadline, clock)
    blocked = await worker_b.acquire_slot(deadline, clock)
    await worker_a.release_slot(first)
    second = await worker_b.acquire_slot(clock.now() + timedelta(seconds=1), clock)

    assert first is not None
    assert blocked is None
    assert second is not None
    await worker_b.release_slot(second)


async def test_redis_slot_lease_exceeds_long_request_timeout(redis_pair):
    left, _ = redis_pair
    worker = RedisControls(
        left,
        namespace="hunt:collector:test",
        concurrency_limit=1,
        lease_seconds=125,
    )
    clock = FakeClock()
    token = await worker.acquire_slot(clock.now() + timedelta(seconds=130), clock)
    ttl = await left.pttl(f"{worker._slot_key}:0")

    assert token is not None
    assert ttl >= 124_000
    await worker.release_slot(token)


async def test_redelivery_keeps_deadline_and_persisted_request_budget(redis_pair):
    left, right = redis_pair
    first_worker = RedisControls(left, namespace="hunt:collector:test")
    second_worker = RedisControls(right, namespace="hunt:collector:test")
    frozen = request(max_requests=1)
    deadline = frozen.deadline
    clock = FakeClock()

    first = await collect(
        frozen,
        SequenceFetcher(FetchResult(503, {}, b"", "https://www.ebay.com/")),
        clock,
        TestStore(),
        first_worker,
    )
    second = await collect(
        frozen,
        SequenceFetcher(FetchResult(200, {}, b"", "https://www.ebay.com/")),
        clock,
        TestStore(),
        second_worker,
    )

    assert frozen.deadline == deadline
    assert first.requests_used == 1
    assert second.stop_reason == "request_budget_exhausted"
    assert second.requests_used == 0


async def test_unauthorized_internal_request_returns_401():
    app = create_app(token="integration-secret-token-that-is-long-enough")
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post("/v1/collections", json={})
    assert response.status_code == 401


async def test_allowlisted_redirects_only_and_no_redirect_is_followed_implicitly():
    requested = []

    async def handler(request):
        requested.append(str(request.url))
        return httpx.Response(
            302,
            headers={"Location": "https://attacker.example/steal"},
            request=request,
        )

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(handler), follow_redirects=True
    ) as client:
        fetcher = HttpxHistoryFetcher(client)
        redirect = await fetcher.fetch("327446274870")

    assert redirect.status_code == 302
    assert redirect.redirect_url == "https://attacker.example/steal"
    assert len(requested) == 1


async def test_allowlisted_purchase_history_redirect_is_budgeted_and_followed():
    requested = []
    html = (
        b"<table><tr><th>User ID</th><th>Variation</th><th>Buy it now price</th>"
        b"<th>Quantity</th><th>Date of purchase</th></tr><tr><td>masked</td><td>Figure</td>"
        b"<td>US $8.00</td><td>1</td><td>23 Nov 2026 at 4:00:00pm PST</td></tr></table>"
    )

    async def handler(request):
        requested.append(str(request.url))
        if len(requested) == 1:
            return httpx.Response(
                302,
                headers={"Location": "/bin/purchaseHistory?item=327446274870&page=2"},
                request=request,
            )
        return httpx.Response(200, content=html, request=request)

    clock = FakeClock()

    class LocalControls:
        def __init__(self):
            self.used = 0

        async def remaining_cooldown(self):
            return 0

        async def acquire_slot(self, deadline, clock):
            return "local-slot"

        async def release_slot(self, token):
            return None

        async def reserve_request(self, job_id, item_id, limit, deadline):
            self.used += 1
            return self.used <= limit

        async def set_cooldown(self, seconds):
            return None

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(handler), follow_redirects=True
    ) as client:
        result = await collect(
            request(max_requests=3),
            HttpxHistoryFetcher(client),
            clock,
            TestStore(),
            LocalControls(),
        )

    assert len(requested) == 2
    assert result.requests_used == 2
    assert result.stop_reason == "pagination_unavailable"


async def test_route_exposes_no_private_html_files():
    app = create_app(token="integration-secret-token-that-is-long-enough")
    routes = {route.path for route in app.routes}
    assert "/v1/collections" in routes
    assert not any("html" in route or "storage" in route for route in routes)

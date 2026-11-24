import asyncio
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from hunt_collector.collector import FetchResult, collect
from hunt_contracts.models import CollectionRequest, SalesWindow

NOW = datetime(2026, 11, 24, tzinfo=UTC)
BODY = b"""<table><tr><th>User ID</th><th>Variation</th><th>Buy it now price</th><th>Quantity</th><th>Date of purchase</th></tr><tr><td>masked</td><td>Figure</td><td>US $8.00</td><td>1</td><td>23 Nov 2026 at 4:00:00pm PST</td></tr></table>"""


class FakeClock:
    def __init__(self, now=NOW):
        self.current = now
        self.sleeps = []

    def now(self):
        return self.current

    async def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.current += timedelta(seconds=seconds)


class FakeFetcher:
    def __init__(self, *outcomes, after_fetch=None):
        self.outcomes = list(outcomes)
        self.calls = []
        self.after_fetch = after_fetch

    async def fetch(self, item_id, url=None):
        self.calls.append((item_id, url))
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        if self.after_fetch is not None:
            self.after_fetch()
        return outcome


class HangingFetcher:
    def __init__(self):
        self.calls = 0

    async def fetch(self, item_id, url=None):
        self.calls += 1
        await asyncio.sleep(60)


class MemoryControls:
    def __init__(self, clock):
        self.clock = clock
        self.used = 0
        self.blocked_until = None
        self.slot_held = False

    async def reserve_request(self, job_id, item_id, limit, deadline):
        if self.used >= limit:
            return False
        self.used += 1
        return True

    async def remaining_cooldown(self):
        if self.blocked_until is None:
            return 0
        return max(0, (self.blocked_until - self.clock.now()).total_seconds())

    async def set_cooldown(self, seconds):
        self.blocked_until = self.clock.now() + timedelta(seconds=seconds)

    async def acquire_slot(self, deadline, clock):
        if self.slot_held:
            return None
        self.slot_held = True
        return "slot"

    async def release_slot(self, token):
        self.slot_held = False


class MemoryStore:
    def __init__(self):
        self.saved = []

    async def save_html(self, job_id, item_id, body, expires_at):
        self.saved.append((job_id, item_id, body, expires_at))
        return f"private:{job_id}:{item_id}:{len(self.saved)}"


def request(*, deadline=NOW + timedelta(seconds=60), max_requests=3):
    return CollectionRequest(
        job_id=uuid4(),
        item_id="327446274870",
        windows=[SalesWindow(days=30)],
        window_end=NOW,
        deadline=deadline,
        max_requests=max_requests,
    )


def response(status, *, body=b"", headers=None):
    return FetchResult(
        status_code=status,
        headers=headers or {},
        body=body,
        final_url="https://www.ebay.com/bin/purchaseHistory?item=327446274870",
    )


@pytest.mark.asyncio
async def test_block_and_200_challenge_cooldown():
    for result in (
        response(403),
        response(200, body=b"<html>Robot Check CAPTCHA</html>"),
    ):
        clock = FakeClock()
        controls = MemoryControls(clock)
        fetcher = FakeFetcher(result, response(200, body=BODY))

        collected = await collect(request(), fetcher, clock, MemoryStore(), controls)

        assert len(fetcher.calls) == 1
        assert await controls.remaining_cooldown() > 0
        assert collected.stop_reason == "blocked"

        second = await collect(request(), fetcher, clock, MemoryStore(), controls)
        assert second.stop_reason == "cooldown"
        assert len(fetcher.calls) == 1


@pytest.mark.asyncio
async def test_deadline_preserves_partial():
    clock = FakeClock()
    request_value = request(deadline=NOW + timedelta(milliseconds=500))
    store = MemoryStore()
    fetcher = FakeFetcher(
        response(200, body=BODY),
        after_fetch=lambda: setattr(clock, "current", request_value.deadline),
    )

    collected = await collect(request_value, fetcher, clock, store, MemoryControls(clock))

    assert collected.stop_reason == "deadline"
    assert collected.requests_used == 1
    assert len(store.saved) == 1
    assert collected.windows[0].page_refs
    assert collected.windows[0].observed_units is None
    assert collected.windows[0].complete is False


@pytest.mark.asyncio
async def test_retry_deduplicates():
    clock = FakeClock()
    fetcher = FakeFetcher(response(503), response(200, body=BODY))
    store = MemoryStore()

    collected = await collect(request(), fetcher, clock, store, MemoryControls(clock))

    assert len(fetcher.calls) == 2
    assert clock.sleeps == [1.0]
    assert len(store.saved) == 1
    assert store.saved[0][3] == clock.now() + timedelta(hours=24)
    assert b"masked" not in store.saved[0][2]
    assert collected.requests_used == 2
    assert collected.windows[0].complete is False


@pytest.mark.asyncio
async def test_retry_attempts_are_capped_at_three():
    clock = FakeClock()
    fetcher = FakeFetcher(response(503), response(503), response(503), response(200, body=BODY))

    collected = await collect(
        request(max_requests=5), fetcher, clock, MemoryStore(), MemoryControls(clock)
    )

    assert len(fetcher.calls) == 3
    assert collected.requests_used == 3
    assert clock.sleeps == [1.0, 2.0]
    assert collected.stop_reason == "retry_exhausted"


@pytest.mark.asyncio
async def test_collector_cannot_be_configured_above_three_attempts():
    clock = FakeClock()

    with pytest.raises(ValueError, match="max_attempts"):
        await collect(
            request(),
            FakeFetcher(response(200, body=BODY)),
            clock,
            MemoryStore(),
            MemoryControls(clock),
            max_attempts=4,
        )


@pytest.mark.asyncio
async def test_server_5xx_retries_within_request_budget():
    clock = FakeClock()
    fetcher = FakeFetcher(response(501), response(200, body=BODY))

    collected = await collect(request(), fetcher, clock, MemoryStore(), MemoryControls(clock))

    assert len(fetcher.calls) == 2
    assert collected.requests_used == 2
    assert collected.stop_reason == "pagination_unavailable"


@pytest.mark.asyncio
async def test_permanent_404_does_not_retry():
    clock = FakeClock()
    fetcher = FakeFetcher(response(404), response(200, body=BODY))

    collected = await collect(request(), fetcher, clock, MemoryStore(), MemoryControls(clock))

    assert len(fetcher.calls) == 1
    assert collected.stop_reason == "item_not_found"
    assert collected.windows[0].observed_units is None


@pytest.mark.asyncio
async def test_retry_after_beyond_deadline_preserves_partial():
    clock = FakeClock()
    fetcher = FakeFetcher(response(429, headers={"retry-after": "120"}))
    request_value = request(deadline=NOW + timedelta(seconds=10))

    collected = await collect(request_value, fetcher, clock, MemoryStore(), MemoryControls(clock))

    assert len(fetcher.calls) == 1
    assert clock.sleeps == []
    assert collected.stop_reason == "deadline"


@pytest.mark.asyncio
async def test_inflight_fetch_is_cancelled_at_request_deadline():
    clock = FakeClock()
    fetcher = HangingFetcher()
    request_value = request(deadline=NOW + timedelta(milliseconds=30))

    collected = await collect(
        request_value,
        fetcher,
        clock,
        MemoryStore(),
        MemoryControls(clock),
        request_timeout_seconds=1,
    )

    assert fetcher.calls == 1
    assert collected.stop_reason == "deadline"
    assert collected.requests_used == 1

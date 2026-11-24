from datetime import UTC, datetime, timedelta
from uuid import uuid4

import httpx
import pytest
from hunt_business.collector_client import HistoryCollectionUnavailable, collect_history
from hunt_contracts.models import CollectionRequest, SalesWindow


def collection_request():
    now = datetime.now(UTC)
    return CollectionRequest(
        job_id=uuid4(),
        item_id="327446274870",
        windows=[SalesWindow(days=7, minimum=1)],
        window_end=now,
        deadline=now + timedelta(minutes=5),
        max_requests=3,
    )


@pytest.mark.asyncio
async def test_sends_authenticated_contract_and_validates_collection_result(monkeypatch):
    payload = collection_request()
    seen = []

    async def handler(request):
        seen.append(request)
        return httpx.Response(
            200,
            json={"windows": [], "stop_reason": "pagination_unavailable", "requests_used": 1},
        )

    monkeypatch.setenv("HUNT_COLLECTOR_TOKEN", "internal-token-value-long-enough-123456")
    monkeypatch.setenv("HUNT_COLLECTOR_URL", "http://collector.test")
    result = await collect_history(payload, transport=httpx.MockTransport(handler))

    assert result.stop_reason == "pagination_unavailable"
    assert len(seen) == 1
    assert seen[0].url == "http://collector.test/v1/collections"
    assert seen[0].headers["Authorization"] == "Bearer internal-token-value-long-enough-123456"
    assert seen[0].read() == payload.model_dump_json().encode()


@pytest.mark.asyncio
async def test_non_success_response_is_sanitized(monkeypatch):
    async def handler(_request):
        return httpx.Response(503, text="private upstream page and token")

    monkeypatch.setenv("HUNT_COLLECTOR_TOKEN", "internal-token-value-long-enough-123456")
    monkeypatch.setenv("HUNT_COLLECTOR_URL", "http://collector.test")
    with pytest.raises(HistoryCollectionUnavailable, match="collector_unavailable"):
        await collect_history(collection_request(), transport=httpx.MockTransport(handler))


@pytest.mark.asyncio
async def test_missing_token_does_not_make_a_request(monkeypatch):
    monkeypatch.delenv("HUNT_COLLECTOR_TOKEN", raising=False)

    async def forbidden(_request):
        pytest.fail("collector must not be contacted without its internal token")

    with pytest.raises(HistoryCollectionUnavailable, match="collector_unconfigured"):
        await collect_history(collection_request(), transport=httpx.MockTransport(forbidden))

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import httpx
import pytest
from hunt_collector.app import create_app
from hunt_contracts.models import CollectionRequest, CollectionResult, SalesWindow


@pytest.mark.asyncio
async def test_internal_token_authorizes_collection_request():
    token = "a" * 40
    called = []

    async def collector(payload):
        called.append(payload.item_id)
        return CollectionResult(windows=[], stop_reason="pagination_unavailable", requests_used=1)

    app = create_app(token=token, collector_fn=collector)
    now = datetime.now(UTC)
    payload = CollectionRequest(
        job_id=uuid4(),
        item_id="327446274870",
        windows=[SalesWindow(days=30)],
        window_end=now,
        deadline=now + timedelta(minutes=1),
        max_requests=3,
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(
            "/v1/collections",
            json=payload.model_dump(mode="json"),
            headers={"Authorization": f"Bearer {token}"},
        )

    assert response.status_code == 200
    assert response.json()["stop_reason"] == "pagination_unavailable"
    assert called == ["327446274870"]

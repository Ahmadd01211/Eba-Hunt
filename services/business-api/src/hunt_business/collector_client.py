"""Authenticated, contract-validated client for the private history collector."""

from __future__ import annotations

import os

import httpx
from hunt_contracts.models import CollectionRequest, CollectionResult


class HistoryCollectionUnavailable(RuntimeError):
    """The collector could not return usable evidence for this candidate."""


async def collect_history(
    payload: CollectionRequest, *, transport: httpx.AsyncBaseTransport | None = None
) -> CollectionResult:
    token = os.environ.get("HUNT_COLLECTOR_TOKEN", "")
    url = os.environ.get("HUNT_COLLECTOR_URL", "http://collector:8001").rstrip("/")
    if len(token) < 32:
        raise HistoryCollectionUnavailable("collector_unconfigured")
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(15.0),
            follow_redirects=False,
            transport=transport,
        ) as client:
            response = await client.post(
                f"{url}/v1/collections",
                json=payload.model_dump(mode="json"),
                headers={"Authorization": f"Bearer {token}"},
            )
    except httpx.HTTPError:
        raise HistoryCollectionUnavailable("collector_network_error") from None
    if response.status_code != 200:
        raise HistoryCollectionUnavailable("collector_unavailable")
    try:
        return CollectionResult.model_validate(response.json())
    except (ValueError, TypeError):
        raise HistoryCollectionUnavailable("collector_invalid_response") from None

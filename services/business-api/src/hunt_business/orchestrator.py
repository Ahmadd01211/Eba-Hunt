"""Durable category-to-result workflow with fenced writes and resumable checkpoints."""

from __future__ import annotations

import inspect
import os
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID, uuid4

from hunt_contracts.models import (
    CollectionRequest,
    CollectionResult,
    ListingResult,
    WindowEvidence,
)

from hunt_business.collector_client import HistoryCollectionUnavailable
from hunt_business.ebay import ApiBudget, EbayClient
from hunt_business.prefilter import prefilter
from hunt_business.repository import JobRepository
from hunt_business.verification import combine_conditions, evaluate_sales


class DiscoveryUnavailable(RuntimeError):
    """eBay discovery credentials or service could not be initialized."""


@dataclass
class SearchDependencies:
    repository: JobRepository
    discover: Callable[..., Awaitable]
    collect: Callable[..., Awaitable]
    after_result: Callable[[ListingResult], Awaitable[None]] | None = None
    lease_seconds: int = 180
    collector_max_requests: int = 3
    now: Callable[[], datetime] = lambda: datetime.now(UTC)


def _unknown_window(start: datetime, end: datetime, reason: str) -> WindowEvidence:
    return WindowEvidence(
        start=start,
        end=end,
        observed_units=None,
        complete=False,
        trustworthy=False,
        reason_codes=[reason],
    )


async def _invoke(function, *args):
    value = function(*args)
    return await value if inspect.isawaitable(value) else value


async def execute_search(
    job_id: UUID, dependencies: SearchDependencies, *, owner: str | None = None
) -> None:
    """Claim and execute a job; stale deliveries cannot overwrite saved evidence."""
    repository = dependencies.repository
    lease_owner = owner or f"worker-{uuid4()}"
    if not await repository.claim(job_id, lease_owner, dependencies.lease_seconds):
        return
    snapshot = await repository.snapshot(job_id)
    if snapshot is None:
        await repository.transition(job_id, "running", "failed", owner=lease_owner)
        return

    timed_out = dependencies.now() >= snapshot.deadline_at
    if timed_out:
        await repository.record_reason(job_id, "workflow_deadline", owner=lease_owner)
    discovery = await repository.discovery_checkpoint(job_id)
    if discovery is None:
        if timed_out:
            from hunt_business.discovery import DiscoveryResult

            found = DiscoveryResult(truncated=True, reason_codes=["workflow_deadline"])
        else:
            budget = ApiBudget(repository, job_id, lease_owner, snapshot.request.max_api_calls)
            try:
                found = await _invoke(dependencies.discover, snapshot.request, budget)
            except DiscoveryUnavailable:
                await repository.record_reason(job_id, "discovery_unavailable", owner=lease_owner)
                await repository.transition(job_id, "running", "failed", owner=lease_owner)
                return
        if not await repository.save_discovery_checkpoint(
            job_id,
            found.listings,
            owner=lease_owner,
            truncated=found.truncated,
            reason_codes=found.reason_codes,
        ):
            return
        discovery = {
            "listings": found.listings,
            "truncated": found.truncated,
            "reason_codes": found.reason_codes,
        }

    if discovery["truncated"]:
        for reason in discovery["reason_codes"]:
            await repository.record_reason(job_id, reason, owner=lease_owner)

    existing = await repository.get(job_id)
    completed_items = {result.listing.item_id for result in existing.results}
    for item in discovery["listings"]:
        if item.item_id in completed_items:
            continue
        conditions = prefilter(item, snapshot.request)
        windows: list[WindowEvidence] = []
        sales_enabled = any(
            window.minimum is not None or window.maximum is not None
            for window in snapshot.request.sales_windows
        )
        if not any(condition.state == "fail" for condition in conditions) and sales_enabled:
            if dependencies.now() >= snapshot.deadline_at:
                timed_out = True
                await repository.record_reason(job_id, "workflow_deadline", owner=lease_owner)
                windows = [
                    _unknown_window(*_bounds(snapshot.window_end, window.days), "workflow_deadline")
                    for window in snapshot.request.sales_windows
                ]
            else:
                collection_request = CollectionRequest(
                    job_id=job_id,
                    item_id=item.item_id,
                    windows=snapshot.request.sales_windows,
                    window_end=snapshot.window_end,
                    deadline=snapshot.deadline_at,
                    max_requests=dependencies.collector_max_requests,
                )
                try:
                    collected = await _invoke(dependencies.collect, collection_request)
                    windows = _align_windows(snapshot.window_end, snapshot.request, collected)
                except HistoryCollectionUnavailable:
                    windows = [
                        _unknown_window(
                            *_bounds(snapshot.window_end, window.days), "history_unavailable"
                        )
                        for window in snapshot.request.sales_windows
                    ]
                    await repository.record_reason(job_id, "history_unavailable", owner=lease_owner)
                except TimeoutError:
                    timed_out = True
                    windows = [
                        _unknown_window(
                            *_bounds(snapshot.window_end, window.days), "collector_timeout"
                        )
                        for window in snapshot.request.sales_windows
                    ]
                    await repository.record_reason(job_id, "collector_timeout", owner=lease_owner)

                for window, evidence in zip(snapshot.request.sales_windows, windows, strict=True):
                    if window.minimum is not None or window.maximum is not None:
                        conditions.extend(evaluate_sales(evidence, window.minimum, window.maximum))

        result = ListingResult(
            listing=item,
            conditions=conditions,
            decision=combine_conditions(conditions),
            windows=windows,
        )
        await repository.save_result(job_id, result, owner=lease_owner)
        completed_items.add(item.item_id)
        if dependencies.after_result is not None:
            await dependencies.after_result(result)

    state = "partial" if discovery["truncated"] or timed_out else "completed"
    await repository.transition(job_id, "running", state, owner=lease_owner)


def _bounds(window_end: datetime, days: int) -> tuple[datetime, datetime]:
    from datetime import timedelta

    return window_end - timedelta(days=days), window_end


def _align_windows(window_end, request, collected: CollectionResult) -> list[WindowEvidence]:
    by_bounds = {(window.start, window.end): window for window in collected.windows}
    output = []
    for requested in request.sales_windows:
        start, end = _bounds(window_end, requested.days)
        evidence = by_bounds.get((start, end))
        output.append(evidence or _unknown_window(start, end, "history_window_missing"))
    return output


async def _runtime_discover(request, budget, *, redis=None):
    from hunt_business.discovery import discover
    from hunt_business.quota import EbayQuota

    client_id = os.environ.get("EBAY_CLIENT_ID", "")
    client_secret = os.environ.get("EBAY_CLIENT_SECRET", "")
    if not client_id or not client_secret:
        raise DiscoveryUnavailable("ebay_credentials_unconfigured")
    snapshot = await budget.repository.snapshot(budget.job_id)
    if snapshot is None:
        raise DiscoveryUnavailable("search_not_found")
    async with EbayClient(
        client_id=client_id,
        client_secret=client_secret,
        marketplace=request.marketplace,
        destination_zip=request.destination_zip,
        quota=EbayQuota(redis, snapshot.account_id) if redis is not None else None,
    ) as client:
        previous = await budget.repository.previous_listing_ids(budget.job_id)
        return await discover(request, budget, client, previous_listing_ids=previous)

from __future__ import annotations

import os
from decimal import Decimal
from itertools import pairwise
from uuid import uuid4

import pytest
from hunt_business.db import Database
from hunt_business.discovery import DiscoveryResult
from hunt_business.orchestrator import SearchDependencies, execute_search
from hunt_business.repository import JobRepository
from hunt_contracts.models import CollectionResult, Listing, SearchRequest, WindowEvidence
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
        candidate_depth=4,
        max_api_calls=10,
        currency="USD",
        sales_windows=[{"days": 7, "minimum": 1}],
    )


def listing(item_id: str) -> Listing:
    return Listing(
        item_id=item_id,
        title="Test item",
        url=f"https://www.ebay.com/itm/{item_id}",
        price=Decimal(10),
        currency="USD",
    )


def discovered(*items: Listing) -> DiscoveryResult:
    return DiscoveryResult(listings=list(items), categories_scanned=["12345"])


def history(payload) -> CollectionResult:
    end = payload.window_end
    start, _ = payload.window_bounds(payload.windows[0].days)
    return CollectionResult(
        windows=[
            WindowEvidence(
                start=start,
                end=end,
                observed_units=2,
                complete=True,
                trustworthy=True,
                page_refs=[f"history:{payload.item_id}"],
            )
        ],
        stop_reason="complete",
        requests_used=1,
    )


async def resolved(value):
    return value


async def test_stale_message_is_idempotent(repository):
    job = await repository.create(request(), f"stale-message-{uuid4()}")
    discover_calls = 0

    async def discover(*_args):
        nonlocal discover_calls
        discover_calls += 1
        return discovered(listing("123456789"))

    dependencies = SearchDependencies(
        repository=repository,
        discover=discover,
        collect=lambda payload: resolved(history(payload)),
    )
    await execute_search(job.id, dependencies, owner="first-delivery")
    await execute_search(job.id, dependencies, owner="stale-redelivery")

    view = await repository.get(job.id)
    assert view.state == "completed"
    assert len(view.results) == 1
    assert discover_calls == 1


async def test_crash_after_result_commit_resumes_without_duplicate_or_recollection(repository):
    job = await repository.create(request(), f"crash-resume-{uuid4()}")
    discovery_calls = 0
    collector_calls = 0
    crash_once = True

    async def discover(*_args):
        nonlocal discovery_calls
        discovery_calls += 1
        return discovered(listing("123456789"))

    async def collect(payload):
        nonlocal collector_calls
        collector_calls += 1
        return history(payload)

    async def after_result(_result):
        nonlocal crash_once
        if crash_once:
            crash_once = False
            raise RuntimeError("simulated process termination after durable save")

    dependencies = SearchDependencies(
        repository=repository,
        discover=discover,
        collect=collect,
        after_result=after_result,
    )
    with pytest.raises(RuntimeError, match="simulated process termination"):
        await execute_search(job.id, dependencies, owner="crashing-worker")

    async with repository.database.engine.begin() as connection:
        await connection.execute(
            text("UPDATE jobs SET lease_expires_at = now() - interval '1 second' WHERE id=:id"),
            {"id": job.id},
        )
    await execute_search(job.id, dependencies, owner="recovery-worker")

    view = await repository.get(job.id)
    assert view.state == "completed"
    assert len(view.results) == 1
    assert view.progress.evaluated == 1
    assert discovery_calls == 1
    assert collector_calls == 1


async def test_progress_monotonic_and_results_stable(repository):
    job = await repository.create(request(), f"progress-{uuid4()}")
    progress = []

    async def discover(*_args):
        return discovered(listing("123456789"), listing("123456790"))

    async def collect(payload):
        return history(payload)

    async def after_result(_result):
        view = await repository.get(job.id)
        progress.append(
            (
                view.progress.discovered,
                view.progress.evaluated,
                view.progress.matched,
                view.progress.rejected,
                view.progress.unverified,
            )
        )

    dependencies = SearchDependencies(
        repository=repository,
        discover=discover,
        collect=collect,
        after_result=after_result,
    )
    await execute_search(job.id, dependencies, owner="progress-worker")

    assert len(progress) == 2
    assert all(
        all(later >= earlier for earlier, later in zip(previous, current, strict=True))
        for previous, current in pairwise(progress)
    )
    view = await repository.get(job.id)
    assert [item.listing.item_id for item in view.results] == ["123456789", "123456790"]


async def test_collector_timeout_preserves_prior_results_and_marks_partial(repository):
    job = await repository.create(request(), f"collector-timeout-{uuid4()}")

    async def collect(payload):
        if payload.item_id == "123456790":
            raise TimeoutError
        return history(payload)

    dependencies = SearchDependencies(
        repository=repository,
        discover=lambda *_args: resolved(discovered(listing("123456789"), listing("123456790"))),
        collect=collect,
    )
    await execute_search(job.id, dependencies, owner="timeout-worker")

    view = await repository.get(job.id)
    assert view.state == "partial"
    assert view.progress.evaluated == 2
    assert view.results[0].decision == "verified_match"
    assert view.results[1].decision == "unverified"
    assert "collector_timeout" in view.reason_codes


async def test_expired_job_is_requeued_without_resetting_its_budget_or_evidence(repository):
    async with repository.database.engine.begin() as connection:
        await connection.execute(
            text("UPDATE jobs SET last_recovery_at=now() WHERE state='running'")
        )
    job = await repository.create(request(), f"expired-outbox-{uuid4()}")
    assert await repository.claim(job.id, owner="expired-worker", lease_seconds=180)
    assert await repository.reserve_api_call(job.id, 10, owner="expired-worker")
    assert await repository.record_discovery_progress(
        job.id, 3, owner="expired-worker", truncated=True, reason_codes=["source_cap"]
    )
    async with repository.database.engine.begin() as connection:
        await connection.execute(
            text("UPDATE jobs SET lease_expires_at=now()-interval '2 minutes' WHERE id=:job_id"),
            {"job_id": job.id},
        )

    assert await repository.requeue_expired_jobs(cooldown_seconds=60) == 1
    assert await repository.requeue_expired_jobs(cooldown_seconds=60) == 0
    view = await repository.get(job.id)
    assert view.state == "running"
    assert view.budget_used == 1
    assert view.progress.discovered == 3
    assert view.truncated is True
    assert "source_cap" in view.reason_codes
    async with repository.database.session() as session:
        from hunt_business.models import OutboxRow
        from sqlalchemy import select

        outbox = await session.scalar(select(OutboxRow).where(OutboxRow.job_id == job.id))
    assert outbox.dispatched_at is None


async def test_expired_deadline_never_starts_new_discovery(repository):
    job = await repository.create(request(), f"deadline-{uuid4()}")
    async with repository.database.engine.begin() as connection:
        await connection.execute(
            text("UPDATE jobs SET deadline_at=now()-interval '1 second' WHERE id=:job_id"),
            {"job_id": job.id},
        )

    async def forbidden_discovery(*_args):
        pytest.fail("expired workflow must not start upstream discovery")

    dependencies = SearchDependencies(
        repository=repository,
        discover=forbidden_discovery,
        collect=lambda _payload: pytest.fail("expired workflow must not call collector"),
    )
    await execute_search(job.id, dependencies, owner="deadline-worker")

    view = await repository.get(job.id)
    assert view.state == "partial"
    assert view.progress.discovered == 0
    assert "workflow_deadline" in view.reason_codes

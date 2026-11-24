from __future__ import annotations

import asyncio
import os
from datetime import UTC, datetime
from decimal import Decimal
from uuid import uuid4

import pytest
from hunt_business.db import Database
from hunt_business.repository import IdempotencyConflict, JobRepository
from hunt_contracts.models import (
    ConditionResult,
    Listing,
    ListingResult,
    SearchRequest,
    Transaction,
    WindowEvidence,
)
from sqlalchemy import text
from sqlalchemy.engine import make_url

pytestmark = pytest.mark.integration


def assert_safe_test_database(url: str) -> None:
    parsed = make_url(url)
    assert parsed.drivername == "postgresql+asyncpg", "integration tests require async PostgreSQL"
    assert parsed.host in {"127.0.0.1", "localhost", "::1"}, (
        "integration tests require a loopback PostgreSQL host"
    )
    assert parsed.port == 54329, "integration tests require the local development PostgreSQL port"
    assert parsed.database == "hunt_test", "integration tests require the hunt_test database"
    assert not parsed.query, "integration tests do not allow target-changing URL query parameters"


def unique_key(prefix: str) -> str:
    return f"{prefix}-{uuid4()}"


@pytest.fixture
async def repository():
    url = os.environ.get(
        "HUNT_TEST_DATABASE_URL",
        "postgresql+asyncpg://hunt:local-dev-only@127.0.0.1:54329/hunt_test",
    )
    assert_safe_test_database(url)
    database = Database(url)
    repo = JobRepository(database)
    yield repo
    await database.dispose()


def test_database_safety_guard_rejects_host_spoofing():
    with pytest.raises(AssertionError):
        assert_safe_test_database("postgresql+asyncpg://127.0.0.1@remote.example:54329/hunt_test")


def test_database_safety_guard_accepts_local_test_database():
    assert_safe_test_database("postgresql+asyncpg://hunt:local-dev-only@127.0.0.1:54329/hunt_test")


def test_database_safety_guard_rejects_target_overrides():
    with pytest.raises(AssertionError, match="query parameters"):
        assert_safe_test_database(
            "postgresql+asyncpg://hunt:local-dev-only@127.0.0.1:54329/hunt_test?host=remote.example"
        )


def request(max_api_calls: int = 10) -> SearchRequest:
    return SearchRequest(
        marketplace="EBAY_US",
        category_id="12345",
        destination_zip="10001",
        candidate_depth=10,
        max_api_calls=max_api_calls,
        currency="USD",
        sales_windows=[{"days": 30}],
    )


def result(item_id: str = "123456789") -> ListingResult:
    return ListingResult(
        listing=Listing(
            item_id=item_id,
            title="Collectible figure",
            url=f"https://www.ebay.com/itm/{item_id}",
            price=Decimal("12.50"),
            currency="USD",
        ),
        conditions=[ConditionResult(name="price", state="pass", reason="within range")],
        decision="verified_match",
        windows=[
            WindowEvidence(
                start=datetime(2026, 1, 1, tzinfo=UTC),
                end=datetime(2026, 1, 31, tzinfo=UTC),
                observed_units=3,
                complete=True,
                trustworthy=True,
                page_refs=["capture:1"],
            )
        ],
    )


async def test_duplicate_create_one_row(repository):
    key = unique_key("same-request")
    created = await asyncio.gather(
        repository.create(request(), key),
        repository.create(request(), key),
    )

    assert created[0].id == created[1].id
    async with repository.database.session() as session:
        count = await session.scalar(
            text("SELECT count(*) FROM jobs WHERE id=:id"), {"id": created[0].id}
        )
    assert count == 1


async def test_idempotency_payload_conflict(repository):
    key = unique_key("same-request")
    await repository.create(request(), key)

    with pytest.raises(IdempotencyConflict):
        await repository.create(request(max_api_calls=11), key)


async def test_restart_preserves_evidence(repository):
    job = await repository.create(request(), unique_key("restart-evidence"))
    assert await repository.claim(job.id, owner="restart-claim", lease_seconds=300)
    await repository.save_result(job.id, result(), owner="restart-claim")
    await repository.reserve_api_call(job.id, limit=10, owner="restart-claim")

    restarted = JobRepository(Database(repository.database.url))
    recovered = await restarted.get(job.id)
    await restarted.database.dispose()

    assert recovered is not None
    assert recovered.results[0].listing.item_id == "123456789"
    assert recovered.results[0].windows[0].observed_units == 3
    assert recovered.budget_used == 1


async def test_concurrent_budget_never_exceeded(repository):
    job = await repository.create(request(max_api_calls=7), unique_key("budget-race"))
    assert await repository.claim(job.id, owner="budget-claim", lease_seconds=300)
    reservations = await asyncio.gather(
        *(repository.reserve_api_call(job.id, limit=7, owner="budget-claim") for _ in range(40))
    )

    assert sum(reservations) == 7
    recovered = await repository.get(job.id)
    assert recovered.budget_used == 7


async def test_expired_lease_reclaim(repository):
    job = await repository.create(request(), unique_key("lease-reclaim"))
    assert await repository.claim(job.id, owner="worker-a", lease_seconds=300)
    assert not await repository.claim(job.id, owner="worker-b", lease_seconds=300)
    async with repository.database.engine.begin() as connection:
        await connection.execute(
            text("UPDATE jobs SET lease_expires_at = now() - interval '1 second' WHERE id = :id"),
            {"id": job.id},
        )

    assert await repository.claim(job.id, owner="worker-b", lease_seconds=300)


async def test_duplicate_source_transaction_is_idempotent(repository):
    job = await repository.create(request(), unique_key("source-dedupe"))
    assert await repository.claim(job.id, owner="tx-claim", lease_seconds=300)
    transaction = Transaction(
        source_id="sale-1",
        item_id="123456789",
        occurred_at=datetime(2026, 1, 10, tzinfo=UTC),
        quantity=2,
    )

    await repository.save_transaction(job.id, transaction, owner="tx-claim")
    await repository.save_transaction(job.id, transaction, owner="tx-claim")

    async with repository.database.session() as session:
        count = await session.scalar(
            text("SELECT count(*) FROM source_transactions WHERE job_id=:job_id"),
            {"job_id": job.id},
        )
    assert count == 1


async def test_conflicting_source_transaction_is_recorded_untrustworthy(repository):
    job = await repository.create(request(), unique_key("source-conflict"))
    assert await repository.claim(job.id, owner="conflict-claim", lease_seconds=300)
    original = Transaction(
        source_id="sale-conflict",
        item_id="123456789",
        occurred_at=datetime(2026, 1, 10, tzinfo=UTC),
        quantity=1,
    )
    conflicting = original.model_copy(update={"quantity": 2})
    await repository.save_transaction(job.id, original, owner="conflict-claim")

    with pytest.raises(ValueError, match="conflicting transaction"):
        await repository.save_transaction(job.id, conflicting, owner="conflict-claim")

    async with repository.database.session() as session:
        conflict = (
            await session.execute(
                text(
                    "SELECT conflicted, conflicting_observations FROM source_transactions "
                    "WHERE job_id=:job_id AND source_id='sale-conflict'"
                ),
                {"job_id": job.id},
            )
        ).one()
    assert conflict.conflicted is True
    assert len(conflict.conflicting_observations) == 1


async def test_replayed_conflict_does_not_duplicate_conflict_evidence(repository):
    job = await repository.create(request(), unique_key("source-conflict-replay"))
    assert await repository.claim(job.id, owner="conflict-replay-claim", lease_seconds=300)
    original = Transaction(
        source_id="sale-conflict-replay",
        item_id="123456789",
        occurred_at=datetime(2026, 1, 10, tzinfo=UTC),
        quantity=1,
    )
    conflicting = original.model_copy(update={"quantity": 2})
    await repository.save_transaction(job.id, original, owner="conflict-replay-claim")
    for _ in range(2):
        with pytest.raises(ValueError, match="conflicting transaction"):
            await repository.save_transaction(job.id, conflicting, owner="conflict-replay-claim")

    async with repository.database.session() as session:
        observations = await session.scalar(
            text(
                "SELECT conflicting_observations FROM source_transactions "
                "WHERE job_id=:job_id AND source_id='sale-conflict-replay'"
            ),
            {"job_id": job.id},
        )
    assert len(observations) == 1


async def test_unidentified_transactions_are_not_persisted_as_countable(repository):
    job = await repository.create(request(), unique_key("unknown-source-id"))
    assert await repository.claim(job.id, owner="unknown-id-claim", lease_seconds=300)
    transaction = Transaction(
        item_id="123456789",
        occurred_at=datetime(2026, 1, 10, tzinfo=UTC),
        quantity=1,
    )

    with pytest.raises(ValueError, match="stable source_id"):
        await repository.save_transaction(job.id, transaction, owner="unknown-id-claim")

    async with repository.database.session() as session:
        count = await session.scalar(
            text("SELECT count(*) FROM source_transactions WHERE job_id=:job_id"),
            {"job_id": job.id},
        )
    assert count == 0


async def test_discovery_progress_is_monotonic_and_keeps_truncation(repository):
    job = await repository.create(request(), unique_key("discovery-progress"))
    assert await repository.claim(job.id, owner="discovery-claim", lease_seconds=300)

    assert await repository.record_discovery_progress(
        job.id, 8, owner="discovery-claim", truncated=True, reason_codes=["source_cap"]
    )
    assert await repository.record_discovery_progress(
        job.id, 3, owner="discovery-claim", truncated=False, reason_codes=["page_limit"]
    )

    recovered = await repository.get(job.id)
    assert recovered.progress.discovered == 8
    assert recovered.truncated is True
    assert recovered.reason_codes == ["source_cap", "page_limit"]


async def test_state_transition_requires_expected_state(repository):
    job = await repository.create(request(), unique_key("job-transition"))

    assert await repository.claim(job.id, owner="state-claim", lease_seconds=300)
    assert not await repository.transition(job.id, "queued", "failed")
    assert await repository.transition(job.id, "running", "partial", owner="state-claim")
    with pytest.raises(ValueError, match="invalid job state transition"):
        await repository.transition(job.id, "partial", "running")


async def test_budget_respects_request_cap_even_if_caller_limit_is_higher(repository):
    job = await repository.create(request(max_api_calls=3), unique_key("request-budget-cap"))
    assert await repository.claim(job.id, owner="request-budget-claim", lease_seconds=300)

    reservations = await asyncio.gather(
        *(
            repository.reserve_api_call(job.id, limit=100, owner="request-budget-claim")
            for _ in range(8)
        )
    )

    assert sum(reservations) == 3


async def test_reclaimed_worker_cannot_write_or_finalize(repository):
    job = await repository.create(request(), unique_key("stale-worker"))
    assert await repository.claim(job.id, owner="claim-a", lease_seconds=300)
    async with repository.database.engine.begin() as connection:
        await connection.execute(
            text("UPDATE jobs SET lease_expires_at = now() - interval '1 second' WHERE id = :id"),
            {"id": job.id},
        )
    assert await repository.claim(job.id, owner="claim-b", lease_seconds=300)
    transaction = Transaction(
        source_id="stale-sale",
        item_id="123456789",
        occurred_at=datetime(2026, 1, 10, tzinfo=UTC),
        quantity=1,
    )

    with pytest.raises(ValueError, match="lease"):
        await repository.save_result(job.id, result(), owner="claim-a")
    with pytest.raises(ValueError, match="lease"):
        await repository.save_transaction(job.id, transaction, owner="claim-a")
    assert not await repository.reserve_api_call(job.id, limit=10, owner="claim-a")
    assert not await repository.record_discovery_progress(job.id, 9, owner="claim-a")
    assert not await repository.transition(job.id, "running", "completed", owner="claim-a")

    assert await repository.reserve_api_call(job.id, limit=10, owner="claim-b")
    assert await repository.transition(job.id, "running", "partial", owner="claim-b")
    recovered = await repository.get(job.id)
    assert recovered.progress.discovered == 0
    assert recovered.progress.evaluated == 0
    assert recovered.budget_used == 1
    async with repository.database.session() as session:
        transactions = await session.scalar(
            text("SELECT count(*) FROM source_transactions WHERE job_id=:job_id"),
            {"job_id": job.id},
        )
    assert transactions == 0


async def test_concurrent_result_saves_keep_progress_accurate(repository):
    job = await repository.create(request(), unique_key("concurrent-results"))
    assert await repository.claim(job.id, owner="results-claim", lease_seconds=300)
    results = [result(f"1234567{index:02d}") for index in range(12)]

    await asyncio.gather(
        *(repository.save_result(job.id, item, owner="results-claim") for item in results)
    )

    recovered = await repository.get(job.id)
    assert recovered.progress.evaluated == 12
    assert recovered.progress.matched == 12
    assert len(recovered.results) == 12

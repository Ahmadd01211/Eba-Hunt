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

async def test_current_offer_keeps_latest_observation(repository):
    from hunt_business.offer_repository import OfferRepository

    offers = OfferRepository(repository.database)
    search = request()
    item_id = str(uuid4().int % 10**14 + 10**14)
    original = result(item_id).listing
    product = f"epid:{uuid4().int % 10**19}"
    original.attributes["product_key"] = product
    refreshed = original.model_copy(update={"price": Decimal("11.00")})
    await offers.save(search, [refreshed], datetime(2026, 1, 2, tzinfo=UTC))
    await offers.save(search, [original], datetime(2026, 1, 1, tzinfo=UTC))

    stored = await offers.get_grouped(search.marketplace, [product])
    assert len(stored) == 1
    assert stored[0].item_id == item_id
    assert Decimal(stored[0].listing_json["price"]) == Decimal("11.00")
    assert stored[0].destination_zip == search.destination_zip


async def test_offer_limits_are_atomic_and_rejected_requests_do_not_increment():
    from redis.asyncio import Redis

    from hunt_business.offer_service import RESERVE_LOOKUP

    prefix = f"hunt:test:offer-quota:{uuid4()}"
    first, second, global_key = (f"{prefix}:{suffix}" for suffix in ("first", "second", "global"))
    async with Redis(host="127.0.0.1", port=56380) as redis:
        try:
            attempts = await asyncio.gather(
                *(redis.eval(RESERVE_LOOKUP, 2, first, global_key, 2, 3) for _ in range(6))
            )
            assert attempts.count(-1) == 2
            assert all(0 < value <= 3600 for value in attempts if value != -1)
            assert await redis.eval(RESERVE_LOOKUP, 2, second, global_key, 2, 3) == -1
            assert 0 < await redis.eval(RESERVE_LOOKUP, 2, second, global_key, 2, 3) <= 86400
            assert int(await redis.get(global_key)) == 3
            assert int(await redis.get(second)) == 1
        finally:
            await redis.delete(first, second, global_key)

async def test_account_ownership_scopes_idempotency_and_offer_routes(repository, monkeypatch):
    import httpx

    from hunt_business.app import create_app

    secret = "test-gateway-secret-for-account-isolation"
    monkeypatch.setenv("HUNT_AUTH_MODE", "gateway")
    monkeypatch.setenv("HUNT_AUTH_GATEWAY_SECRET", secret)
    app = create_app(repository=repository, queue=object())
    account_a = {"X-Hunt-Account": "issuer:alice", "X-Hunt-Gateway-Secret": secret}
    account_b = {"X-Hunt-Account": "issuer:bob", "X-Hunt-Gateway-Secret": secret}
    key = unique_key("gateway")
    payload = request().model_dump(mode="json")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.post("/v1/searches", json=payload, headers={"Idempotency-Key": key})).status_code == 401
        first = await client.post("/v1/searches", json=payload, headers={**account_a, "Idempotency-Key": key})
        other = await client.post("/v1/searches", json=payload, headers={**account_b, "Idempotency-Key": key})
        assert first.status_code == other.status_code == 202
        assert first.json()["id"] != other.json()["id"]
        job = f"/v1/searches/{first.json()['id']}"
        assert (await client.get(job, headers=account_a)).status_code == 200
        assert (await client.get(job, headers=account_b)).status_code == 404
        assert (await client.get(job + "/offers", headers=account_b)).status_code == 404
        assert (await client.post(job + "/offers/1234", headers=account_b)).status_code == 404


async def test_quota_is_shared_across_clients_and_accounts(monkeypatch):
    from redis.asyncio import Redis

    from hunt_business.quota import EbayQuota, QuotaError

    monkeypatch.setenv("HUNT_EBAY_QUOTA_NAMESPACE", f"quota-test-{uuid4()}")
    monkeypatch.setenv("HUNT_EBAY_ACCOUNT_DAILY_LIMIT", "1")
    monkeypatch.setenv("HUNT_EBAY_GLOBAL_DAILY_LIMIT", "2")
    async with Redis(host="127.0.0.1", port=56380) as redis:
        worker, api, other = (EbayQuota(redis, name) for name in ("owner", "owner", "other"))
        try:
            await worker.reserve()
            with pytest.raises(QuotaError, match="ebay_account_quota_reached"):
                await api.reserve()
            await other.reserve()
            with pytest.raises(QuotaError, match="ebay_global_quota_reached"):
                await EbayQuota(redis, "third").reserve()
            await api.record("offer_cache_hit", 2)
            summary = await api.usage()
            assert summary["deployment_requests"] == 2
            assert summary["account_requests"] == 1
            assert summary["recent_events"] == {"offer_cache_hit": 2}
        finally:
            await redis.delete(worker.global_key, worker.account_key, other.account_key, f"{api.prefix}:events")


async def test_retention_expires_only_terminal_searches_and_old_offers(repository):
    from hunt_business.offer_repository import OfferRepository
    from hunt_business.retention import prune

    cutoff = datetime(1901, 1, 1, tzinfo=UTC)
    old = datetime(1900, 1, 1, tzinfo=UTC)
    queued = await repository.create(request(), unique_key("retention-queued"))
    finished = await repository.create(request(), unique_key("retention-finished"))
    assert await repository.claim(finished.id, owner="retention-test", lease_seconds=60)
    assert await repository.transition(finished.id, "running", "completed", owner="retention-test")
    async with repository.database.session() as session, session.begin():
        await session.execute(
            text("UPDATE jobs SET updated_at=:old WHERE id IN (:queued, :finished)"),
            {"old": old, "queued": queued.id, "finished": finished.id},
        )
    item_id = str(uuid4().int % 10**14 + 10**14)
    offer = result(item_id).listing
    product = f"epid:{uuid4().int % 10**19}"
    offer.attributes["product_key"] = product
    offers = OfferRepository(repository.database)
    await offers.save(request(), [offer], old)

    assert await prune(repository.database, search_before=cutoff, offers_before=cutoff) == (1, 1)
    assert await repository.get(finished.id) is None
    assert (await repository.get(queued.id)).state == "queued"
    assert not await offers.get_grouped("EBAY_US", [product])
    async with repository.database.session() as session, session.begin():
        await session.execute(
            text("UPDATE jobs SET updated_at=now() WHERE id=:queued"),
            {"queued": queued.id},
        )

async def test_search_history_uses_earlier_results_for_the_same_account(repository):
    settings = request()

    async def save(job_id, item_id, product):
        offer = result(item_id)
        offer.listing.attributes["product_key"] = product
        owner = unique_key("novelty-worker")
        assert await repository.claim(job_id, owner=owner, lease_seconds=60)
        await repository.save_result(job_id, offer, owner=owner)
        assert await repository.transition(job_id, "running", "completed", owner=owner)

    prior = await repository.create(settings, unique_key("novelty-prior"), account_id="alpha")
    await save(prior.id, "123456781", "epid:1111")
    other = await repository.create(settings, unique_key("novelty-other"), account_id="beta")
    await save(other.id, "123456782", "epid:2222")
    current = await repository.create(settings, unique_key("novelty-current"), account_id="alpha")
    owner = unique_key("novelty-current-worker")
    assert await repository.claim(current.id, owner=owner, lease_seconds=60)
    for item_id, product in [
        ("123456781", "epid:1111"),
        ("123456783", "epid:1111"),
        ("123456784", "epid:2222"),
        ("123456785", "epid:3333"),
    ]:
        offer = result(item_id)
        offer.listing.attributes["product_key"] = product
        await repository.save_result(current.id, offer, owner=owner)
    assert await repository.transition(current.id, "running", "completed", owner=owner)
    later = await repository.create(settings, unique_key("novelty-later"), account_id="alpha")
    await save(later.id, "123456786", "epid:3333")

    restored = await repository.get_owned(current.id, "alpha")
    assert restored.search_history.product_keys == ["epid:1111"]
    assert restored.search_history.listing_ids == ["123456781"]

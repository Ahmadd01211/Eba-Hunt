"""PostgreSQL-backed durable job and evidence repository."""

import hashlib
import json
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID, uuid4

from hunt_contracts.models import (
    JobView,
    Listing,
    ListingResult,
    Progress,
    SearchHistory,
    SearchRequest,
    Transaction,
)
from sqlalchemy import and_, func, or_, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from hunt_business.models import (
    JobCandidateRow,
    JobResultRow,
    JobRow,
    OutboxRow,
    SourceTransactionRow,
)

from hunt_business.offer_repository import save_offers
from hunt_business.retention import offer_fresh_since

class IdempotencyConflict(ValueError):
    """An idempotency key was reused for a different request payload."""


class LeaseLost(ValueError):
    """A job write was attempted without the current active lease token."""


@dataclass(frozen=True)
class JobSnapshot:
    request: SearchRequest
    window_end: datetime
    deadline_at: datetime
    discovery_complete: bool
    account_id: str | None = None


class JobRepository:
    def __init__(self, database) -> None:
        self.database = database

    async def previous_listing_ids(self, job_id: UUID) -> set[str]:
        async with self.database.session() as session:
            current = await session.get(JobRow, job_id)
            if current is None:
                return set()
            ids = await session.scalars(
                select(JobResultRow.item_id)
                .join(JobRow, JobRow.id == JobResultRow.job_id)
                .where(
                    JobRow.id != job_id,
                    JobRow.request_hash == current.request_hash,
                    JobRow.account_id.is_not_distinct_from(current.account_id),
                    JobRow.state.in_(("completed", "partial")),
                )
                .distinct()
            )
            return set(ids)

    async def create(
        self, request: SearchRequest, idempotency_key: str, *,
        deadline_seconds: int = 900, account_id: str | None = None,
    ) -> JobView:
        key = idempotency_key.strip()
        if not key or len(key) > 200:
            raise ValueError("idempotency_key must contain 1 to 200 characters")
        if account_id is not None:
            key = "account:" + hashlib.sha256(f"{account_id}:{key}".encode()).hexdigest()
        if type(deadline_seconds) is not int or not 1 <= deadline_seconds <= 86_400:
            raise ValueError("deadline_seconds must be between 1 and 86400")
        request_data = request.model_dump(mode="json")
        canonical = json.dumps(request_data, sort_keys=True, separators=(",", ":"))
        request_hash = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        async with self.database.session() as session, session.begin():
            await session.execute(
                insert(JobRow)
                .values(
                    id=uuid4(),
                    idempotency_key=key,
                    account_id=account_id,
                    request_hash=request_hash,
                    request_json=request_data,
                    window_end=func.now(),
                    deadline_at=func.now() + text(f"interval '{deadline_seconds} seconds'"),
                )
                .on_conflict_do_nothing(index_elements=[JobRow.idempotency_key])
            )
            row = await session.scalar(
                select(JobRow).where(JobRow.idempotency_key == key).with_for_update()
            )
            if row is None:
                raise RuntimeError("job insert did not produce a durable row")
            if row.request_hash != request_hash or row.account_id != account_id:
                raise IdempotencyConflict("idempotency key already belongs to a different request")
            if row.runner == "python":
                await session.execute(
                    insert(OutboxRow)
                    .values(job_id=row.id)
                    .on_conflict_do_nothing(index_elements=[OutboxRow.job_id])
                )
            return await self._to_view(session, row)

    async def snapshot(self, job_id: UUID) -> JobSnapshot | None:
        async with self.database.session() as session, session.begin():
            row = await session.get(JobRow, job_id)
            if row is None:
                return None
            return JobSnapshot(
                request=SearchRequest.model_validate(row.request_json),
                window_end=row.window_end,
                deadline_at=row.deadline_at,
                discovery_complete=row.discovery_complete,
                account_id=row.account_id,
            )

    async def pending_outbox_count(self) -> int:
        async with self.database.session() as session, session.begin():
            return await session.scalar(
                select(func.count()).select_from(OutboxRow).where(OutboxRow.dispatched_at.is_(None))
            )

    async def requeue_expired_jobs(self, *, limit: int = 100, cooldown_seconds: int = 60) -> int:
        """Re-arm durable delivery for jobs whose worker lease expired without resetting work."""
        if type(limit) is not int or not 1 <= limit <= 1000:
            raise ValueError("limit must be between 1 and 1000")
        if type(cooldown_seconds) is not int or cooldown_seconds < 1:
            raise ValueError("cooldown_seconds must be positive")
        async with self.database.session() as session, session.begin():
            rows = await session.scalars(
                select(JobRow)
                .where(
                    JobRow.state == "running",
                    JobRow.lease_expires_at < func.now(),
                    or_(
                        JobRow.last_recovery_at.is_(None),
                        JobRow.last_recovery_at
                        < func.now() - text(f"interval '{cooldown_seconds} seconds'"),
                    ),
                )
                .where(JobRow.runner == "python")
                .order_by(JobRow.lease_expires_at)
                .limit(limit)
                .with_for_update(skip_locked=True)
            )
            count = 0
            for row in rows:
                await session.execute(
                    insert(OutboxRow)
                    .values(job_id=row.id)
                    .on_conflict_do_update(
                        index_elements=[OutboxRow.job_id],
                        set_={"dispatched_at": None, "last_error": None},
                    )
                )
                row.last_recovery_at = func.now()
                count += 1
            return count

    async def discovery_checkpoint(self, job_id: UUID) -> dict | None:
        async with self.database.session() as session, session.begin():
            row = await session.get(JobRow, job_id)
            if row is None or not row.discovery_complete:
                return None
            candidates = await session.scalars(
                select(JobCandidateRow)
                .where(JobCandidateRow.job_id == job_id)
                .order_by(JobCandidateRow.discovery_index)
            )
            return {
                "listings": [
                    Listing.model_validate(candidate.listing_json) for candidate in candidates
                ],
                "truncated": row.truncated,
                "reason_codes": list(row.reason_codes),
            }

    async def save_discovery_checkpoint(
        self,
        job_id: UUID,
        listings: list[Listing],
        *,
        owner: str,
        truncated: bool,
        reason_codes: list[str],
    ) -> bool:
        async with self.database.session() as session, session.begin():
            row = await self._lock_active_job(session, job_id, owner)
            if row is None:
                return False
            if row.discovery_complete:
                return True
            await save_offers(session, SearchRequest.model_validate(row.request_json), listings, datetime.now(UTC))
            for index, listing in enumerate(listings):
                await session.execute(
                    insert(JobCandidateRow)
                    .values(
                        job_id=job_id,
                        item_id=listing.item_id,
                        discovery_index=index,
                        listing_json=listing.model_dump(mode="json"),
                    )
                    .on_conflict_do_nothing(
                        index_elements=[JobCandidateRow.job_id, JobCandidateRow.item_id]
                    )
                )
            merged_reasons = list(dict.fromkeys([*row.reason_codes, *reason_codes]))
            updated = await session.execute(
                update(JobRow)
                .where(
                    JobRow.id == job_id,
                    JobRow.state == "running",
                    JobRow.lease_owner == owner,
                    JobRow.lease_expires_at > func.now(),
                )
                .values(
                    discovery_complete=True,
                    discovered=func.greatest(JobRow.discovered, len(listings)),
                    truncated=JobRow.truncated | truncated,
                    reason_codes=merged_reasons,
                    updated_at=func.now(),
                )
            )
            return updated.rowcount == 1

    async def record_reason(self, job_id: UUID, reason: str, *, owner: str) -> bool:
        if not reason or len(reason) > 64:
            raise ValueError("reason must contain 1 to 64 characters")
        async with self.database.session() as session, session.begin():
            row = await self._lock_active_job(session, job_id, owner)
            if row is None:
                return False
            reasons = list(dict.fromkeys([*row.reason_codes, reason]))
            result = await session.execute(
                update(JobRow)
                .where(
                    JobRow.id == job_id,
                    JobRow.state == "running",
                    JobRow.lease_owner == owner,
                    JobRow.lease_expires_at > func.now(),
                )
                .values(reason_codes=reasons, updated_at=func.now())
            )
            return result.rowcount == 1

    async def get(self, job_id: UUID) -> JobView | None:
        async with self.database.session() as session, session.begin():
            await session.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"))
            row = await session.get(JobRow, job_id)
            if row is None:
                return None
            return await self._to_view(session, row)

    async def get_owned(self, job_id: UUID, account_id: str | None) -> JobView | None:
        async with self.database.session() as session, session.begin():
            await session.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"))
            row = await session.get(JobRow, job_id)
            if row is None or row.account_id != account_id:
                return None
            return await self._to_view(session, row)

    async def claim(self, job_id: UUID, owner: str, lease_seconds: int) -> bool:
        if not owner.strip() or len(owner) > 200:
            raise ValueError("owner must contain 1 to 200 characters")
        if lease_seconds < 1:
            raise ValueError("lease_seconds must be positive")
        claimable = or_(
            JobRow.state == "queued",
            and_(
                JobRow.state == "running",
                or_(
                    JobRow.lease_expires_at.is_(None),
                    JobRow.lease_expires_at < func.now(),
                ),
            ),
        )
        async with self.database.session() as session, session.begin():
            result = await session.execute(
                update(JobRow)
                .where(JobRow.id == job_id, JobRow.runner == "python", claimable)
                .values(
                    state="running",
                    lease_owner=owner,
                    lease_expires_at=func.now() + text(f"interval '{lease_seconds} seconds'"),
                    updated_at=func.now(),
                )
            )
            return result.rowcount == 1

    async def save_result(self, job_id: UUID, result: ListingResult, *, owner: str) -> None:
        result_data = result.model_dump(mode="json")
        item_id = result.listing.item_id
        async with self.database.session() as session, session.begin():
            job = await self._lock_active_job(session, job_id, owner)
            if job is None:
                raise LeaseLost("job lease is not active for this owner")
            await session.execute(
                insert(JobResultRow)
                .values(job_id=job_id, item_id=item_id, result_json=result_data)
                .on_conflict_do_nothing(index_elements=[JobResultRow.job_id, JobResultRow.item_id])
            )
            rows = (
                await session.scalars(select(JobResultRow).where(JobResultRow.job_id == job_id))
            ).all()
            decisions = [row.result_json["decision"] for row in rows]
            progress_update = await session.execute(
                update(JobRow)
                .where(
                    JobRow.id == job_id,
                    JobRow.state == "running",
                    JobRow.lease_owner == owner,
                    JobRow.lease_expires_at > func.now(),
                )
                .values(
                    discovered=func.greatest(JobRow.discovered, len(rows)),
                    evaluated=func.greatest(JobRow.evaluated, len(rows)),
                    matched=func.greatest(JobRow.matched, decisions.count("verified_match")),
                    rejected=func.greatest(JobRow.rejected, decisions.count("rejected")),
                    unverified=func.greatest(JobRow.unverified, decisions.count("unverified")),
                    updated_at=func.now(),
                )
            )
            if progress_update.rowcount != 1:
                raise LeaseLost("job lease expired before result progress was committed")

    async def save_transaction(self, job_id: UUID, transaction: Transaction, *, owner: str) -> None:
        if transaction.source_id is None:
            raise ValueError("stable source_id is required for countable transaction persistence")
        data = transaction.model_dump(mode="json")
        conflict_recorded = False
        async with self.database.session() as session, session.begin():
            if await self._lock_active_job(session, job_id, owner) is None:
                raise LeaseLost("job lease is not active for this owner")
            existing = await session.scalar(
                select(SourceTransactionRow)
                .where(
                    SourceTransactionRow.job_id == job_id,
                    SourceTransactionRow.source_id == transaction.source_id,
                )
                .with_for_update()
            )
            if existing is None:
                session.add(
                    SourceTransactionRow(
                        id=uuid4(),
                        job_id=job_id,
                        source_id=transaction.source_id,
                        item_id=transaction.item_id,
                        occurred_at=transaction.occurred_at,
                        quantity=transaction.quantity,
                        transaction_json=data,
                    )
                )
            elif existing.transaction_json != data:
                existing.conflicted = True
                if data not in existing.conflicting_observations:
                    existing.conflicting_observations = [
                        *existing.conflicting_observations,
                        data,
                    ]
                conflict_recorded = True
            if await self._lock_active_job(session, job_id, owner) is None:
                raise LeaseLost("job lease expired before transaction evidence was committed")
        if conflict_recorded:
            raise ValueError("conflicting transaction observation for stable source_id")

    async def transition(
        self, job_id: UUID, expected_state: str, next_state: str, *, owner: str | None = None
    ) -> bool:
        allowed = {
            "queued": {"failed"},
            "running": {"completed", "partial", "failed"},
        }
        if next_state not in allowed.get(expected_state, set()):
            raise ValueError(f"invalid job state transition: {expected_state} -> {next_state}")
        if expected_state == "running" and not owner:
            raise ValueError("an active lease owner is required for running job transitions")
        async with self.database.session() as session, session.begin():
            predicates = [JobRow.id == job_id, JobRow.state == expected_state]
            if expected_state == "running":
                predicates.extend(
                    [
                        JobRow.lease_owner == owner,
                        JobRow.lease_expires_at > func.now(),
                    ]
                )
            result = await session.execute(
                update(JobRow)
                .where(*predicates)
                .values(
                    state=next_state, lease_owner=None, lease_expires_at=None, updated_at=func.now()
                )
            )
            return result.rowcount == 1

    async def reserve_api_call(self, job_id: UUID, limit: int, *, owner: str) -> bool:
        if limit < 1:
            raise ValueError("limit must be positive")
        async with self.database.session() as session, session.begin():
            result = await session.execute(
                update(JobRow)
                .where(
                    JobRow.id == job_id,
                    JobRow.state == "running",
                    JobRow.lease_owner == owner,
                    JobRow.lease_expires_at > func.now(),
                    JobRow.budget_used
                    < func.least(
                        limit,
                        text("(request_json ->> 'max_api_calls')::integer"),
                    ),
                )
                .values(budget_used=JobRow.budget_used + 1, updated_at=func.now())
            )
            return result.rowcount == 1

    async def record_discovery_progress(
        self,
        job_id: UUID,
        discovered: int,
        *,
        owner: str,
        truncated: bool = False,
        reason_codes: list[str] | None = None,
    ) -> bool:
        if discovered < 0:
            raise ValueError("discovered must be nonnegative")
        new_reasons = reason_codes or []
        async with self.database.session() as session, session.begin():
            row = await self._lock_active_job(session, job_id, owner)
            if row is None:
                return False
            merged_reasons = list(dict.fromkeys([*row.reason_codes, *new_reasons]))
            updated = await session.execute(
                update(JobRow)
                .where(
                    JobRow.id == job_id,
                    JobRow.state == "running",
                    JobRow.lease_owner == owner,
                    JobRow.lease_expires_at > func.now(),
                )
                .values(
                    discovered=func.greatest(JobRow.discovered, discovered),
                    truncated=JobRow.truncated | truncated,
                    reason_codes=merged_reasons,
                    updated_at=func.now(),
                )
            )
            return updated.rowcount == 1

    async def _to_view(self, session: AsyncSession, row: JobRow) -> JobView:
        result_rows = list(
            await session.scalars(
                select(JobResultRow)
                .where(JobResultRow.job_id == row.id)
                .order_by(JobResultRow.item_id)
            )
        )
        order = list(
            await session.scalars(
                select(JobCandidateRow.item_id)
                .where(JobCandidateRow.job_id == row.id)
                .order_by(JobCandidateRow.discovery_index)
            )
        )
        by_id = {item.item_id: item for item in result_rows}
        ordered_results = [by_id.pop(item_id) for item_id in order if item_id in by_id]
        ordered_results.extend(by_id[item_id] for item_id in sorted(by_id))
        results = [ListingResult.model_validate(item.result_json) for item in ordered_results]
        product_keys = {
            key for result in results
            if isinstance(key := result.listing.attributes.get("product_key"), str)
        }
        search_history = None
        if results and row.state in ("completed", "partial"):
            search_history = await self._search_history(session, row, results, product_keys)
        related_offers = []
        if product_keys:
            saved = await session.scalars(
                select(JobResultRow)
                .join(JobRow, JobRow.id == JobResultRow.job_id)
                .where(
                    JobRow.request_hash == row.request_hash,
                    JobRow.account_id.is_not_distinct_from(row.account_id),
                    JobResultRow.updated_at >= offer_fresh_since(),
                    JobRow.id != row.id,
                    JobResultRow.result_json["listing"]["attributes"]["product_key"].astext.in_(product_keys),
                )
                .order_by(JobResultRow.updated_at.desc(), JobResultRow.job_id)
            )
            seen = {result.listing.item_id for result in results}
            for item in saved:
                if item.item_id not in seen:
                    related_offers.append(ListingResult.model_validate(item.result_json))
                    seen.add(item.item_id)
        return JobView(
            id=row.id,
            state=row.state,
            progress=Progress(
                discovered=row.discovered,
                evaluated=row.evaluated,
                matched=row.matched,
                rejected=row.rejected,
                unverified=row.unverified,
            ),
            results=results,
            related_offers=related_offers,
            search_history=search_history,
            budget_used=row.budget_used,
            truncated=row.truncated,
            reason_codes=row.reason_codes,
        )

    async def _search_history(
        self, session: AsyncSession, row: JobRow, results: list[ListingResult], product_keys: set[str],
    ) -> SearchHistory:
        item_ids = {result.listing.item_id for result in results}
        key = JobResultRow.result_json["listing"]["attributes"]["product_key"].astext
        matches = await session.execute(
            select(JobResultRow.item_id, key).distinct()
            .join(JobRow, JobRow.id == JobResultRow.job_id)
            .where(
                JobRow.account_id.is_not_distinct_from(row.account_id),
                JobRow.request_hash == row.request_hash,
                JobRow.id != row.id,
                JobRow.created_at < row.created_at,
                JobResultRow.updated_at <= row.created_at,
                or_(JobResultRow.item_id.in_(item_ids), key.in_(product_keys)),
            )
        )
        prior_listings, prior_products = set(), set()
        for item_id, product in matches:
            if item_id in item_ids:
                prior_listings.add(item_id)
            if product in product_keys:
                prior_products.add(product)
        return SearchHistory(product_keys=sorted(prior_products), listing_ids=sorted(prior_listings))

    async def _lock_active_job(
        self, session: AsyncSession, job_id: UUID, owner: str
    ) -> JobRow | None:
        return await session.scalar(
            select(JobRow)
            .where(
                JobRow.id == job_id,
                JobRow.state == "running",
                JobRow.lease_owner == owner,
                JobRow.lease_expires_at > func.now(),
            )
            .with_for_update()
        )

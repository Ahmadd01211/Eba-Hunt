"""PostgreSQL-backed durable job and evidence repository."""

import hashlib
import json
from uuid import UUID, uuid4

from hunt_contracts.models import (
    JobView,
    ListingResult,
    Progress,
    SearchRequest,
    Transaction,
)
from sqlalchemy import and_, func, or_, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from hunt_business.models import JobResultRow, JobRow, SourceTransactionRow


class IdempotencyConflict(ValueError):
    """An idempotency key was reused for a different request payload."""


class LeaseLost(ValueError):
    """A job write was attempted without the current active lease token."""


class JobRepository:
    def __init__(self, database) -> None:
        self.database = database

    async def create(self, request: SearchRequest, idempotency_key: str) -> JobView:
        key = idempotency_key.strip()
        if not key or len(key) > 200:
            raise ValueError("idempotency_key must contain 1 to 200 characters")
        request_data = request.model_dump(mode="json")
        canonical = json.dumps(request_data, sort_keys=True, separators=(",", ":"))
        request_hash = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        async with self.database.session() as session, session.begin():
            await session.execute(
                insert(JobRow)
                .values(
                    id=uuid4(),
                    idempotency_key=key,
                    request_hash=request_hash,
                    request_json=request_data,
                )
                .on_conflict_do_nothing(index_elements=[JobRow.idempotency_key])
            )
            row = await session.scalar(
                select(JobRow).where(JobRow.idempotency_key == key).with_for_update()
            )
            if row is None:
                raise RuntimeError("job insert did not produce a durable row")
            if row.request_hash != request_hash:
                raise IdempotencyConflict("idempotency key already belongs to a different request")
            return await self._to_view(session, row)

    async def get(self, job_id: UUID) -> JobView | None:
        async with self.database.session() as session, session.begin():
            await session.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"))
            row = await session.get(JobRow, job_id)
            if row is None:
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
                .where(JobRow.id == job_id, claimable)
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
                .on_conflict_do_update(
                    index_elements=[JobResultRow.job_id, JobResultRow.item_id],
                    set_={"result_json": result_data, "updated_at": func.now()},
                )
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
                    evaluated=len(rows),
                    matched=decisions.count("verified_match"),
                    rejected=decisions.count("rejected"),
                    unverified=decisions.count("unverified"),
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
        result_rows = await session.scalars(
            select(JobResultRow).where(JobResultRow.job_id == row.id).order_by(JobResultRow.item_id)
        )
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
            results=[ListingResult.model_validate(item.result_json) for item in result_rows],
            budget_used=row.budget_used,
            truncated=row.truncated,
            reason_codes=row.reason_codes,
        )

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

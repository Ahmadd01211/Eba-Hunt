"""Transactional outbox delivery to the Redis-backed worker queue."""

from redis.exceptions import RedisError
from sqlalchemy import func, select

from hunt_business.models import OutboxRow


async def dispatch_pending(repository, queue, *, limit: int = 100) -> int:
    """Send pending durable jobs; deterministic ARQ IDs make replay safe after crashes."""
    if type(limit) is not int or not 1 <= limit <= 1000:
        raise ValueError("limit must be between 1 and 1000")
    dispatched = 0
    async with repository.database.session() as session, session.begin():
        rows = await session.scalars(
            select(OutboxRow)
            .where(OutboxRow.dispatched_at.is_(None))
            .order_by(OutboxRow.created_at)
            .limit(limit)
            .with_for_update(skip_locked=True)
        )
        for row in rows:
            row.attempts += 1
            try:
                await queue.enqueue_job(
                    "run_search",
                    str(row.job_id),
                    _job_id=f"hunt-search-{row.job_id}-{row.attempts}",
                )
            except (OSError, TimeoutError, RedisError):
                row.last_error = "queue_unavailable"
                break
            row.last_error = None
            row.dispatched_at = func.now()
            dispatched += 1
    return dispatched

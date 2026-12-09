"""Bounded retention for historical searches and current offer observations."""

import asyncio
import logging
import os
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select, tuple_
from sqlalchemy.exc import SQLAlchemyError

from hunt_business.models import JobRow, MarketplaceOfferRow

logger = logging.getLogger(__name__)
TERMINAL_STATES = ("completed", "partial", "failed")


def offer_fresh_since() -> datetime:
    hours = int(os.environ.get("HUNT_SAVED_OFFER_MAX_AGE_HOURS", "24"))
    return datetime.now(UTC) - timedelta(hours=hours)


async def prune(database, *, search_before=None, offers_before=None, batch_size=250):
    async with database.session() as session, session.begin():
        searches = offers = 0
        if search_before is not None:
            expired_jobs = select(JobRow.id).where(
                JobRow.state.in_(TERMINAL_STATES), JobRow.updated_at < search_before,
            ).order_by(JobRow.updated_at).limit(batch_size).with_for_update(skip_locked=True)
            result = await session.execute(delete(JobRow).where(JobRow.id.in_(expired_jobs)))
            searches = result.rowcount
        if offers_before is not None:
            expired_offers = select(MarketplaceOfferRow.marketplace, MarketplaceOfferRow.item_id).where(
                MarketplaceOfferRow.observed_at < offers_before,
            ).order_by(MarketplaceOfferRow.observed_at).limit(batch_size).with_for_update(skip_locked=True)
            result = await session.execute(delete(MarketplaceOfferRow).where(
                tuple_(MarketplaceOfferRow.marketplace, MarketplaceOfferRow.item_id).in_(expired_offers)
            ))
            offers = result.rowcount
        return searches, offers


async def retention_loop(database, search_days: int, offer_days: int) -> None:
    while True:
        now = datetime.now(UTC)
        try:
            searches, offers = await prune(
                database,
                search_before=now - timedelta(days=search_days) if search_days else None,
                offers_before=now - timedelta(days=offer_days) if offer_days else None,
            )
            if searches or offers:
                logger.info("Retention removed %d terminal searches and %d saved offers", searches, offers)
        except SQLAlchemyError:
            logger.warning("Retention pass failed and will retry")
        await asyncio.sleep(300)

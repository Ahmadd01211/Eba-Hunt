"""Persistence for current offer snapshots and catalog identifier coverage."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from hunt_contracts.models import Listing, SearchRequest
from sqlalchemy import distinct, func, select
from sqlalchemy.dialects.postgresql import insert

from hunt_business.models import JobResultRow, JobRow, MarketplaceOfferRow


async def save_offers(session, request: SearchRequest, listings: list[Listing], observed_at: datetime):
    if not listings:
        return
    payload = {}
    for listing in listings:
        payload[listing.item_id] = {
            "marketplace": request.marketplace,
            "item_id": listing.item_id,
            "product_key": listing.attributes.get("product_key"),
            "destination_zip": request.destination_zip,
            "listing_json": listing.model_dump(mode="json"),
            "observed_at": observed_at,
        }
    statement = insert(MarketplaceOfferRow).values([payload[key] for key in sorted(payload)])
    columns = statement.excluded
    await session.execute(statement.on_conflict_do_update(
        index_elements=[MarketplaceOfferRow.marketplace, MarketplaceOfferRow.item_id],
        set_={
            "product_key": columns.product_key,
            "destination_zip": columns.destination_zip,
            "listing_json": columns.listing_json,
            "observed_at": columns.observed_at,
        },
        where=MarketplaceOfferRow.observed_at <= columns.observed_at,
    ))


class OfferRepository:
    def __init__(self, database):
        self.database = database

    async def context(self, job_id: UUID, account_id: str | None = None):
        key = JobResultRow.result_json["listing"]["attributes"]["product_key"].astext
        async with self.database.session() as session:
            job = await session.get(JobRow, job_id)
            if job is None or job.account_id != account_id:
                return None
            product_keys = await session.scalars(
                select(distinct(key)).where(JobResultRow.job_id == job_id, key.is_not(None))
            )
            return SearchRequest.model_validate(job.request_json), set(product_keys)

    async def save(self, request: SearchRequest, listings: list[Listing], observed_at: datetime):
        async with self.database.session() as session, session.begin():
            await save_offers(session, request, listings, observed_at)

    async def get_grouped(self, marketplace: str, product_keys: list[str], *, fresh_since: datetime | None = None):
        async with self.database.session() as session:
            # Bound each product group independently so one catalog product cannot crowd out others.
            filters = [
                MarketplaceOfferRow.marketplace == marketplace,
                MarketplaceOfferRow.product_key.in_(product_keys),
            ]
            if fresh_since is not None:
                filters.append(MarketplaceOfferRow.observed_at >= fresh_since)
            ranked = select(
                MarketplaceOfferRow,
                func.row_number().over(
                    partition_by=MarketplaceOfferRow.product_key,
                    order_by=(MarketplaceOfferRow.observed_at.desc(), MarketplaceOfferRow.item_id),
                ).label("rank"),
            ).where(*filters).subquery()
            rows = await session.execute(
                select(ranked).where(ranked.c.rank <= 100)
                .order_by(ranked.c.product_key, ranked.c.rank)
            )
            return rows.all()

    async def identifier_coverage(self, marketplace: str, *, days: int | None = None):
        category = JobRow.request_json["category_id"].astext
        key = JobResultRow.result_json["listing"]["attributes"]["product_key"].astext
        async with self.database.session() as session:
            rows = await session.execute(
                select(
                    category.label("category_id"),
                    func.count().label("results"),
                    func.count().filter(key.like("epid:%")).label("with_epid"),
                    func.count().filter(key.like("gtin:%")).label("with_gtin"),
                )
                .join(JobRow, JobRow.id == JobResultRow.job_id)
                .where(
                    JobRow.request_json["marketplace"].astext == marketplace,
                    *([JobResultRow.updated_at >= datetime.now(UTC) - timedelta(days=days)] if days else []),
                )
                .group_by(category).order_by(category)
            )
            return [dict(row._mapping) for row in rows]

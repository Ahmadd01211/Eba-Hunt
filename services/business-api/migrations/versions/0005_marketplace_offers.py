"""Keep the latest marketplace offer separately from historical search decisions."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0005_marketplace_offers"
down_revision = "0004_recovery_throttle"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "marketplace_offers",
        sa.Column("marketplace", sa.String(32), primary_key=True),
        sa.Column("item_id", sa.String(15), primary_key=True),
        sa.Column("product_key", sa.String(32)),
        sa.Column("destination_zip", sa.String(20), nullable=False),
        sa.Column("listing_json", postgresql.JSONB(), nullable=False),
        sa.Column("observed_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_marketplace_offers_product", "marketplace_offers", ["marketplace", "product_key", "observed_at"])
    op.execute("""
        INSERT INTO marketplace_offers
            (marketplace, item_id, product_key, destination_zip, listing_json, observed_at)
        SELECT DISTINCT ON (j.request_json->>'marketplace', r.item_id)
            j.request_json->>'marketplace', r.item_id,
            r.result_json #>> '{listing,attributes,product_key}',
            j.request_json->>'destination_zip', r.result_json->'listing', r.updated_at
        FROM job_results r JOIN jobs j ON j.id = r.job_id
        ORDER BY j.request_json->>'marketplace', r.item_id, r.updated_at DESC, j.id
    """)


def downgrade() -> None:
    op.drop_table("marketplace_offers")

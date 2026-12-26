"""Throttle background catalog lookups independently of listing freshness."""

from alembic import op

revision = "0012_catalog_retry"
down_revision = "0011_google_accounts"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("ALTER TABLE marketplace_offers ADD COLUMN IF NOT EXISTS catalog_retry_at timestamptz")


def downgrade():
    op.execute("ALTER TABLE marketplace_offers DROP COLUMN IF EXISTS catalog_retry_at")

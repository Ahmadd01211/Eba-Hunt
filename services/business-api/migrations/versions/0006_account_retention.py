"""Scope searches to accounts and index bounded retention scans."""

import sqlalchemy as sa
from alembic import op

revision = "0006_account_retention"
down_revision = "0005_marketplace_offers"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("jobs", sa.Column("account_id", sa.String(64)))
    op.create_index("ix_jobs_account_request", "jobs", ["account_id", "request_hash"])
    op.create_index("ix_jobs_retention", "jobs", ["state", "updated_at"])
    op.create_index("ix_marketplace_offers_retention", "marketplace_offers", ["observed_at"])


def downgrade():
    op.drop_index("ix_marketplace_offers_retention", table_name="marketplace_offers")
    op.drop_index("ix_jobs_retention", table_name="jobs")
    op.drop_index("ix_jobs_account_request", table_name="jobs")
    op.drop_column("jobs", "account_id")

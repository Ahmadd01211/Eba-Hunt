"""Throttle automatic redelivery of jobs with expired worker leases."""

import sqlalchemy as sa
from alembic import op

revision = "0004_recovery_throttle"
down_revision = "0003_workflow_outbox"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("jobs", sa.Column("last_recovery_at", sa.DateTime(timezone=True)))


def downgrade() -> None:
    op.drop_column("jobs", "last_recovery_at")

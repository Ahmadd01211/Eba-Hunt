"""Retain contradictory observations for stable transaction identities."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0002_transaction_conflicts"
down_revision = "0001_jobs_evidence"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "source_transactions",
        sa.Column("conflicted", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )
    op.add_column(
        "source_transactions",
        sa.Column(
            "conflicting_observations",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("source_transactions", "conflicting_observations")
    op.drop_column("source_transactions", "conflicted")

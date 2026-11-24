"""Add frozen workflow windows, resumable discoveries, and transactional outbox."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0003_workflow_outbox"
down_revision = "0002_transaction_conflicts"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("jobs", sa.Column("window_end", sa.DateTime(timezone=True)))
    op.add_column("jobs", sa.Column("deadline_at", sa.DateTime(timezone=True)))
    op.add_column(
        "jobs",
        sa.Column(
            "discovery_complete", sa.Boolean(), server_default=sa.text("false"), nullable=False
        ),
    )
    op.execute(
        "UPDATE jobs SET window_end = created_at, deadline_at = created_at + interval '15 minutes'"
    )
    op.alter_column("jobs", "window_end", nullable=False)
    op.alter_column("jobs", "deadline_at", nullable=False)
    op.create_table(
        "job_candidates",
        sa.Column("job_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("item_id", sa.String(length=15), nullable=False),
        sa.Column("discovery_index", sa.Integer(), nullable=False),
        sa.Column("listing_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.ForeignKeyConstraint(["job_id"], ["jobs.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("job_id", "item_id"),
        sa.UniqueConstraint("job_id", "discovery_index", name="uq_job_candidates_order"),
    )
    op.create_table(
        "outbox",
        sa.Column("job_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("attempts", sa.Integer(), server_default="0", nullable=False),
        sa.Column("last_error", sa.String(length=64)),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("dispatched_at", sa.DateTime(timezone=True)),
        sa.ForeignKeyConstraint(["job_id"], ["jobs.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("job_id"),
    )
    op.create_index(
        "ix_outbox_pending",
        "outbox",
        ["created_at"],
        postgresql_where=sa.text("dispatched_at IS NULL"),
    )


def downgrade() -> None:
    op.drop_index("ix_outbox_pending", table_name="outbox")
    op.drop_table("outbox")
    op.drop_table("job_candidates")
    op.drop_column("jobs", "discovery_complete")
    op.drop_column("jobs", "deadline_at")
    op.drop_column("jobs", "window_end")

"""Assign durable jobs to the legacy or Next.js dispatcher."""

import sqlalchemy as sa
from alembic import op

revision = "0007_search_runner"
down_revision = "0006_account_retention"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("jobs", sa.Column("runner", sa.String(8), server_default="python", nullable=False))
    op.create_check_constraint("ck_jobs_runner", "jobs", "runner IN ('python', 'nextjs')")
    op.create_index(
        "ix_jobs_nextjs_dispatch",
        "jobs",
        ["created_at", "id"],
        postgresql_where=sa.text("runner = 'nextjs' AND state IN ('queued', 'running')"),
    )


def downgrade():
    op.drop_index("ix_jobs_nextjs_dispatch", table_name="jobs")
    op.drop_constraint("ck_jobs_runner", "jobs", type_="check")
    op.drop_column("jobs", "runner")

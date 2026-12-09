"""Hand unfinished legacy jobs to the Next.js dispatcher after the old worker stops."""

from alembic import op

revision = "0009_nextjs_cutover"
down_revision = "0008_browse_cursor"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        UPDATE jobs SET runner = 'nextjs', lease_owner = NULL, lease_expires_at = NULL
        WHERE runner = 'python' AND state IN ('queued', 'running')
    """)


def downgrade():
    # Retain the current owner of each job so rollback cannot duplicate processing.
    pass

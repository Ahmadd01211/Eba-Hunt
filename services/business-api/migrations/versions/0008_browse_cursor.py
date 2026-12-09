"""Persist the Next.js worker's discovery cursor."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0008_browse_cursor"
down_revision = "0007_search_runner"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("jobs", sa.Column("browse_cursor", postgresql.JSONB()))


def downgrade():
    op.drop_column("jobs", "browse_cursor")

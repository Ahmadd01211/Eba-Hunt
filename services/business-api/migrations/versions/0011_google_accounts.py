"""Remember Google identities without storing profile information."""

from alembic import op

revision = "0011_google_accounts"
down_revision = "0010_password_accounts"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE IF NOT EXISTS google_accounts (
            account_id varchar(64) PRIMARY KEY
        )
    """)


def downgrade():
    # Preserve the registry when rolling back application code.
    pass

"""Keep verified password identities separate from pending signups and OAuth."""

from alembic import op

revision = "0010_password_accounts"
down_revision = "0009_nextjs_cutover"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE IF NOT EXISTS password_accounts (
            account_id varchar(64) PRIMARY KEY,
            email varchar(254) UNIQUE NOT NULL,
            password_hash text NOT NULL,
            credential_version integer NOT NULL DEFAULT 1,
            verified_at timestamptz NOT NULL DEFAULT now(),
            reset_hash varchar(64) UNIQUE,
            reset_expires_at timestamptz,
            CHECK ((reset_hash IS NULL) = (reset_expires_at IS NULL))
        )
    """)
    op.execute("""
        CREATE TABLE IF NOT EXISTS pending_signups (
            token_hash varchar(64) PRIMARY KEY,
            email varchar(254) NOT NULL,
            password_hash text NOT NULL,
            expires_at timestamptz NOT NULL
        )
    """)
    op.execute("""
        CREATE INDEX IF NOT EXISTS ix_pending_signups_expiry ON pending_signups (expires_at)
    """)
    op.execute("""
        CREATE TABLE IF NOT EXISTS account_rate_limits (
            bucket varchar(64) PRIMARY KEY,
            attempts integer NOT NULL,
            expires_at timestamptz NOT NULL
        )
    """)
    op.execute("""
        CREATE INDEX IF NOT EXISTS ix_account_limits_expiry ON account_rate_limits (expires_at)
    """)


def downgrade():
    # The previous application ignores these tables. Preserve credentials on rollback.
    pass

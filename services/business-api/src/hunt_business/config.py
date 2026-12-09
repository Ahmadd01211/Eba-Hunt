"""PostgreSQL URL handling for the one-shot Alembic release task."""


def alembic_url_value(database_url: str) -> str:
    if database_url.startswith("postgresql://"):
        database_url = database_url.replace("postgresql://", "postgresql+asyncpg://", 1)
    return database_url.replace("%", "%%")

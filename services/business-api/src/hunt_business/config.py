"""Environment-backed settings shared by local business-service components."""

from __future__ import annotations

import os
from dataclasses import dataclass


def alembic_url_value(database_url: str) -> str:
    """Escape percent-encoded credentials for ConfigParser interpolation."""
    return database_url.replace("%", "%%")


@dataclass(frozen=True)
class Settings:
    database_url: str
    redis_url: str

    @classmethod
    def from_env(cls) -> Settings:
        database_url = os.environ.get("HUNT_DATABASE_URL", "")
        redis_url = os.environ.get("HUNT_REDIS_URL", "")
        if not database_url.startswith("postgresql+asyncpg://"):
            raise ValueError("HUNT_DATABASE_URL must use the postgresql+asyncpg driver")
        if not redis_url.startswith("redis://"):
            raise ValueError("HUNT_REDIS_URL must use redis://")
        return cls(database_url=database_url, redis_url=redis_url)

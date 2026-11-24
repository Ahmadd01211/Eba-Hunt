"""Runtime settings for the independently deployed collector."""

import math
import os
from dataclasses import dataclass
from urllib.parse import urlsplit


@dataclass(frozen=True)
class CollectorSettings:
    token: str
    redis_url: str
    storage_dir: str
    max_attempts: int = 3
    retry_base_seconds: float = 1.0
    retry_cap_seconds: float = 30.0
    jitter_fraction: float = 0.25
    request_timeout_seconds: float = 10.0
    max_response_bytes: int = 2_000_000
    retention_hours: int = 24
    blocked_cooldown_seconds: int = 900
    origin_concurrency: int = 1

    @classmethod
    def from_env(cls):
        token = os.environ.get("HUNT_COLLECTOR_TOKEN", "")
        if len(token) < 32:
            raise ValueError("HUNT_COLLECTOR_TOKEN must contain at least 32 characters")
        redis_url = os.environ.get("HUNT_REDIS_URL", "")
        parsed = urlsplit(redis_url)
        if parsed.scheme not in {"redis", "rediss"} or not parsed.hostname:
            raise ValueError("HUNT_REDIS_URL must use redis:// or rediss://")
        if parsed.query or parsed.fragment:
            raise ValueError("HUNT_REDIS_URL may not contain query or fragment values")
        storage_dir = os.environ.get("HUNT_COLLECTOR_STORAGE_DIR", "work/private-html")
        try:
            settings = cls(
                token=token,
                redis_url=redis_url,
                storage_dir=storage_dir,
                max_attempts=int(os.environ.get("HUNT_COLLECTOR_MAX_ATTEMPTS", "3")),
                retry_base_seconds=float(os.environ.get("HUNT_COLLECTOR_RETRY_BASE_SECONDS", "1")),
                retry_cap_seconds=float(os.environ.get("HUNT_COLLECTOR_RETRY_CAP_SECONDS", "30")),
                jitter_fraction=float(os.environ.get("HUNT_COLLECTOR_JITTER_FRACTION", "0.25")),
                request_timeout_seconds=float(
                    os.environ.get("HUNT_COLLECTOR_TIMEOUT_SECONDS", "10")
                ),
                max_response_bytes=int(
                    os.environ.get("HUNT_COLLECTOR_MAX_RESPONSE_BYTES", "2000000")
                ),
                retention_hours=int(os.environ.get("HUNT_COLLECTOR_RETENTION_HOURS", "24")),
                blocked_cooldown_seconds=int(
                    os.environ.get("HUNT_COLLECTOR_BLOCK_COOLDOWN_SECONDS", "900")
                ),
                origin_concurrency=int(os.environ.get("HUNT_COLLECTOR_ORIGIN_CONCURRENCY", "1")),
            )
        except ValueError as exc:
            raise ValueError("collector operational settings must be numeric") from exc
        if not 1 <= settings.max_attempts <= 3:
            raise ValueError("HUNT_COLLECTOR_MAX_ATTEMPTS must be between 1 and 3")
        if (
            not math.isfinite(settings.retry_base_seconds)
            or not math.isfinite(settings.retry_cap_seconds)
            or settings.retry_base_seconds <= 0
            or settings.retry_cap_seconds < settings.retry_base_seconds
        ):
            raise ValueError("retry cap must be at least the positive retry base")
        if not 0 <= settings.jitter_fraction <= 0.25:
            raise ValueError("HUNT_COLLECTOR_JITTER_FRACTION must be between 0 and 0.25")
        if not 0 < settings.request_timeout_seconds <= 120:
            raise ValueError("HUNT_COLLECTOR_TIMEOUT_SECONDS must be in (0, 120]")
        if not 1024 <= settings.max_response_bytes <= 20_000_000:
            raise ValueError("HUNT_COLLECTOR_MAX_RESPONSE_BYTES must be between 1024 and 20000000")
        if not 1 <= settings.retention_hours <= 24:
            raise ValueError("HUNT_COLLECTOR_RETENTION_HOURS must be between 1 and 24")
        if not 60 <= settings.blocked_cooldown_seconds <= 86_400:
            raise ValueError("HUNT_COLLECTOR_BLOCK_COOLDOWN_SECONDS must be between 60 and 86400")
        if not 1 <= settings.origin_concurrency <= 10:
            raise ValueError("HUNT_COLLECTOR_ORIGIN_CONCURRENCY must be between 1 and 10")
        return settings

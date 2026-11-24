"""Bounded retry timing for history retrieval."""

import math
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime


def retry_delay(
    attempt: int,
    retry_after: str | None,
    now: datetime,
    jitter: float,
    *,
    base_seconds: float = 1.0,
    cap_seconds: float = 30.0,
) -> float:
    """Return an exponential delay with Retry-After as a lower bound.

    ``attempt`` is one-based and counts the failed request just completed.
    ``jitter`` is a deterministic fractional value in [0, 0.25], injected by callers.
    """
    if isinstance(attempt, bool) or not isinstance(attempt, int) or attempt < 1:
        raise ValueError("attempt must be a positive integer")
    if not 0 <= jitter <= 0.25:
        raise ValueError("jitter must be between 0 and 0.25")
    if not math.isfinite(base_seconds) or base_seconds <= 0:
        raise ValueError("base_seconds must be positive and finite")
    if not math.isfinite(cap_seconds) or cap_seconds < base_seconds:
        raise ValueError("cap_seconds must be finite and at least base_seconds")
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("now must be timezone-aware")

    backoff = min(cap_seconds, base_seconds * float(2 ** min(attempt - 1, 30)))
    delay = backoff * (1 + jitter)
    if retry_after:
        try:
            parsed_seconds = float(retry_after.strip())
            retry_seconds = max(0.0, parsed_seconds) if math.isfinite(parsed_seconds) else None
        except ValueError:
            retry_seconds = None
        if retry_seconds is None:
            try:
                retry_date = parsedate_to_datetime(retry_after)
                if retry_date.tzinfo is None:
                    retry_date = retry_date.replace(tzinfo=UTC)
                retry_seconds = max(0.0, (retry_date - now).total_seconds())
            except (TypeError, ValueError, OverflowError):
                retry_seconds = None
        if retry_seconds is not None:
            delay = max(delay, retry_seconds)
    return delay

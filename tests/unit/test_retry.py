from datetime import UTC, datetime, timedelta

import pytest
from hunt_collector.retry import retry_delay


def test_backoff_one_two_then_exhausted():
    now = datetime(2026, 11, 24, tzinfo=UTC)

    assert retry_delay(1, None, now, jitter=0) == 1
    assert retry_delay(2, None, now, jitter=0) == 2
    assert retry_delay(3, None, now, jitter=0) == 4
    with pytest.raises(ValueError):
        retry_delay(0, None, now, jitter=0)


def test_retry_after_seconds_and_http_date():
    now = datetime(2026, 11, 24, tzinfo=UTC)
    future = (now + timedelta(seconds=12)).strftime("%a, %d %b %Y %H:%M:%S GMT")

    assert retry_delay(1, "8", now, jitter=0) == 8
    assert retry_delay(1, future, now, jitter=0) == 12
    assert retry_delay(1, "invalid", now, jitter=0) == 1


def test_retry_after_is_lower_bound_and_jitter_is_bounded():
    now = datetime(2026, 11, 24, tzinfo=UTC)

    assert retry_delay(1, "0.25", now, jitter=0.25) >= 0.25
    with pytest.raises(ValueError):
        retry_delay(1, None, now, jitter=0.5)

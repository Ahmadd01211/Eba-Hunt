import pytest
from hunt_collector.config import CollectorSettings


def test_collector_settings_require_internal_secret(monkeypatch):
    monkeypatch.setenv("HUNT_REDIS_URL", "redis://localhost:6379/1")
    monkeypatch.delenv("HUNT_COLLECTOR_TOKEN", raising=False)

    with pytest.raises(ValueError, match="at least 32 characters"):
        CollectorSettings.from_env()


def test_collector_settings_reject_redis_url_query(monkeypatch):
    monkeypatch.setenv("HUNT_COLLECTOR_TOKEN", "a" * 40)
    monkeypatch.setenv("HUNT_REDIS_URL", "redis://localhost:6379/1?host=other")

    with pytest.raises(ValueError, match="query or fragment"):
        CollectorSettings.from_env()


def test_collector_settings_accept_safe_runtime_values(monkeypatch, tmp_path):
    monkeypatch.setenv("HUNT_COLLECTOR_TOKEN", "a" * 40)
    monkeypatch.setenv("HUNT_REDIS_URL", "redis://localhost:6379/1")
    monkeypatch.setenv("HUNT_COLLECTOR_STORAGE_DIR", str(tmp_path))

    settings = CollectorSettings.from_env()

    assert settings.storage_dir == str(tmp_path)
    assert settings.request_timeout_seconds == 10
    assert settings.max_response_bytes == 2_000_000
    assert settings.retention_hours == 24
    assert settings.max_attempts == 3
    assert settings.retry_base_seconds == 1
    assert settings.retry_cap_seconds == 30
    assert settings.jitter_fraction == 0.25
    assert settings.blocked_cooldown_seconds == 900
    assert settings.origin_concurrency == 1


def test_collector_settings_reject_unbounded_retry_policy(monkeypatch):
    monkeypatch.setenv("HUNT_COLLECTOR_TOKEN", "a" * 40)
    monkeypatch.setenv("HUNT_REDIS_URL", "redis://localhost:6379/1")
    monkeypatch.setenv("HUNT_COLLECTOR_MAX_ATTEMPTS", "99")

    with pytest.raises(ValueError, match="MAX_ATTEMPTS"):
        CollectorSettings.from_env()

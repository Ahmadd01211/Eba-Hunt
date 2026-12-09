import pytest
from fastapi import HTTPException

from hunt_business.account import resolve_account


def test_gateway_rejects_spoofed_and_missing_identity(monkeypatch):
    monkeypatch.setenv("HUNT_AUTH_MODE", "gateway")
    monkeypatch.setenv("HUNT_AUTH_GATEWAY_SECRET", "a" * 40)
    for subject, secret in (("user-123", "invalid"), (None, "a" * 40), ("user-123", None)):
        with pytest.raises(HTTPException) as error:
            resolve_account(subject, secret)
        assert error.value.status_code == 401


def test_gateway_gives_stable_account_keys(monkeypatch):
    monkeypatch.setenv("HUNT_AUTH_MODE", "gateway")
    monkeypatch.setenv("HUNT_AUTH_GATEWAY_SECRET", "a" * 40)
    first = resolve_account("issuer:user-1", "a" * 40)
    assert first == resolve_account("issuer:user-1", "a" * 40)
    assert first != resolve_account("issuer:user-2", "a" * 40)
    assert first is not None and len(first) == 64

"""Account identity asserted by a trusted authentication gateway."""

import hashlib
import hmac
import os

from fastapi import Header, HTTPException


def resolve_account(subject: str | None, secret: str | None) -> str | None:
    mode = os.environ.get("HUNT_AUTH_MODE", "local")
    if mode == "local":
        return None
    expected = os.environ.get("HUNT_AUTH_GATEWAY_SECRET", "")
    if mode != "gateway" or len(expected) < 32:
        raise HTTPException(503, "Account authentication is unconfigured.")
    if (
        not secret or not hmac.compare_digest(secret.encode(), expected.encode())
        or not subject or len(subject) > 255 or not subject.isascii()
        or any(not 33 <= ord(character) <= 126 for character in subject)
    ):
        raise HTTPException(401, "Sign in to access Hunt.")
    return hashlib.sha256(subject.encode()).hexdigest()


def current_account(
    subject: str | None = Header(default=None, alias="X-Hunt-Account"),
    secret: str | None = Header(default=None, alias="X-Hunt-Gateway-Secret"),
) -> str | None:
    return resolve_account(subject, secret)

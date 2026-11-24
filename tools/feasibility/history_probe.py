import re
from datetime import UTC, datetime
from hashlib import sha256
from urllib.parse import urljoin, urlsplit

import httpx


def redirect_diagnostic(location: str | None) -> dict:
    if not location:
        return {"redirect_kind": "missing_location"}
    try:
        parts = urlsplit(urljoin("https://www.ebay.com/bin/purchaseHistory", location))
        if parts.scheme not in ("http", "https") or not parts.hostname:
            return {"redirect_kind": "malformed_location"}
        host = parts.hostname.lower()
        destination = {"scheme": parts.scheme, "host": host}
        known_paths = {
            "/",
            "/signin",
            "/signin/",
            "/ws/eBayISAPI.dll",
            "/splashui/captcha",
            "/bin/purchaseHistory",
            "/n/error",
        }
        if parts.path in known_paths:
            destination["path"] = parts.path
        else:
            destination["path_sha256"] = sha256(parts.path.encode()).hexdigest()
        kind = "unverified_destination"
        if host in ("signin.ebay.com", "www.ebay.com") and (
            host == "signin.ebay.com" or parts.path in ("/signin", "/signin/")
        ):
            kind = "login_required"
        elif host in ("www.ebay.com", "validate.perfdrive.com") and "captcha" in parts.path.lower():
            kind = "challenge"
        elif host != "ebay.com" and not host.endswith(".ebay.com"):
            kind = "external_destination"
        return {"redirect_kind": kind, "redirect_destination": destination}
    except ValueError:
        return {"redirect_kind": "malformed_location"}


def classify_history(status: int, content_type: str, body: bytes) -> str:
    if status in (401, 403):
        return "blocked"
    if status == 429:
        return "rate_limited"
    if 300 <= status < 400:
        return "redirect_unverified"
    if status == 404:
        return "unavailable"
    if status >= 500:
        return "temporary_error"
    if status != 200:
        return "unexpected_response"
    text = body.decode("utf-8", errors="replace").lower()
    if any(
        phrase in text
        for phrase in (
            "captcha",
            "verify you are human",
            "security measure",
            "pardon our interruption",
            "access denied",
            "robot check",
        )
    ):
        return "blocked"
    if any(
        phrase in text for phrase in ("sign in to your account", "signin.ebay.", "please sign in")
    ):
        return "login_required"
    if "html" not in content_type.lower():
        return "unexpected_response"
    # No production parser/coverage rule exists yet: HTML is never evidence of zero sales.
    return "unverified_markup"


async def run_history_probe(
    item_id: str,
    *,
    live_opt_in: bool,
    authorization_ref: str,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict:
    if not re.fullmatch(r"[0-9]{9,15}", item_id):
        raise ValueError("item_id must be an eBay numeric listing ID")
    report = {
        "status": "blocked",
        "request_count": 0,
        "reason_codes": [],
        "observed_units": None,
        "coverage_proven": False,
        "parser_verified": False,
        "stable_identity": False,
        "classification": "not_requested",
        "item_id": item_id,
        "authorized": False,
        "captured_at": datetime.now(UTC).isoformat(),
    }
    if not live_opt_in or not authorization_ref.strip():
        report["reason_codes"].append("live_opt_in_and_access_reference_required")
        return report
    report["access_reference"] = "sha256:" + sha256(authorization_ref.encode()).hexdigest()
    # An ordinary access check is permitted by the user's URL. That does not establish
    # a service-wide authorized collection agreement or permit bypassing challenges.
    async with httpx.AsyncClient(transport=transport, timeout=15, follow_redirects=False) as client:
        report["request_count"] = 1
        try:
            async with client.stream(
                "GET",
                "https://www.ebay.com/bin/purchaseHistory",
                params={"item": item_id},
                headers={"User-Agent": "Hunt-Feasibility/0.1", "Accept-Encoding": "identity"},
            ) as response:
                body = bytearray()
                if 300 <= response.status_code < 400:
                    report.update(redirect_diagnostic(response.headers.get("location")))
                if response.status_code != 200:
                    report["classification"] = classify_history(response.status_code, "", b"")
                elif response.headers.get("content-encoding", "identity") != "identity":
                    report["classification"] = "unsupported_encoding"
                else:
                    async for chunk in response.aiter_bytes(chunk_size=65536):
                        remaining = 2_000_000 - len(body)
                        body.extend(chunk[:remaining])
                        if len(chunk) > remaining:
                            report["classification"] = "response_too_large"
                            break
                    else:
                        report["classification"] = classify_history(
                            response.status_code,
                            response.headers.get("content-type", ""),
                            bytes(body),
                        )
                report["http_status"] = response.status_code
                report["bytes_read"] = len(body)
        except httpx.HTTPError:
            report["classification"] = "network_error"
    report["reason_codes"].append(report["classification"])
    return report

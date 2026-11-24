import re
from datetime import UTC, datetime

import httpx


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
    report["access_reference"] = authorization_ref
    # An ordinary access check is permitted by the user's URL. That does not establish
    # a service-wide authorized collection agreement or permit bypassing challenges.
    async with httpx.AsyncClient(transport=transport, timeout=15, follow_redirects=False) as client:
        report["request_count"] = 1
        try:
            async with client.stream(
                "GET",
                "https://www.ebay.com/bin/purchaseHistory",
                params={"item": item_id},
                headers={"User-Agent": "Hunt-Feasibility/0.1"},
            ) as response:
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body.extend(chunk)
                    if len(body) > 2_000_000:
                        report["classification"] = "response_too_large"
                        break
                else:
                    report["classification"] = classify_history(
                        response.status_code, response.headers.get("content-type", ""), bytes(body)
                    )
                report["http_status"] = response.status_code
                report["bytes_read"] = len(body)
        except httpx.HTTPError:
            report["classification"] = "network_error"
    report["reason_codes"].append(report["classification"])
    return report

import httpx
import pytest

from tools.feasibility.history_probe import classify_history, run_history_probe


@pytest.mark.parametrize(
    "status,body,expected",
    [
        (200, b"<html>Security Measure: verify you are human</html>", "blocked"),
        (200, b"<html>Sign in to your account</html>", "login_required"),
        (403, b"", "blocked"),
        (429, b"", "rate_limited"),
        (404, b"", "unavailable"),
        (503, b"", "temporary_error"),
        (200, b"<html><table><tr><td>2</td></tr></table></html>", "unverified_markup"),
        (200, b"", "unverified_markup"),
    ],
)
def test_response_is_never_inferred_as_zero_sales(status, body, expected):
    assert classify_history(status, "text/html", body) == expected


@pytest.mark.parametrize("opt_in,ref", [(False, ""), (False, "user-url"), (True, "")])
async def test_requires_authorization_and_opt_in(opt_in, ref):
    def forbidden(request):
        pytest.fail("Network must not be used")

    report = await run_history_probe(
        "111111111111",
        live_opt_in=opt_in,
        authorization_ref=ref,
        transport=httpx.MockTransport(forbidden),
    )
    assert report["status"] == "blocked"
    assert report["request_count"] == 0


async def test_200_challenge_is_not_empty():
    report = await run_history_probe(
        "111111111111",
        live_opt_in=True,
        authorization_ref="user-url",
        transport=httpx.MockTransport(lambda r: httpx.Response(200, text="<html>captcha</html>")),
    )
    assert report["request_count"] == 1
    assert report["observed_units"] is None
    assert report["coverage_proven"] is False
    assert report["classification"] == "blocked"


async def test_redirect_stops_without_forwarding_credentials_or_following():
    urls = []

    def upstream(request):
        urls.append(str(request.url))
        assert "Authorization" not in request.headers
        return httpx.Response(302, headers={"Location": "https://example.com/login?token=private"})

    report = await run_history_probe(
        "111111111111",
        live_opt_in=True,
        authorization_ref="user-url",
        transport=httpx.MockTransport(upstream),
    )
    assert len(urls) == 1
    assert report["classification"] == "redirect_unverified"
    assert "private" not in str(report)


async def test_item_id_cannot_inject_an_arbitrary_url():
    with pytest.raises(ValueError):
        await run_history_probe(
            "https://example.com", live_opt_in=True, authorization_ref="user-url"
        )


@pytest.mark.parametrize(
    "location,host,path",
    [
        (
            "https://signin.ebay.com/ws/eBayISAPI.dll?SignIn&token=private",
            "signin.ebay.com",
            "/ws/eBayISAPI.dll",
        ),
        ("/signin?returnUrl=private", "www.ebay.com", "/signin"),
    ],
)
async def test_redirect_diagnostic_keeps_only_safe_destination(location, host, path):
    requests = []

    def upstream(request):
        requests.append(request)
        return httpx.Response(302, headers={"Location": location})

    report = await run_history_probe(
        "111111111111",
        live_opt_in=True,
        authorization_ref="user-url",
        transport=httpx.MockTransport(upstream),
    )
    assert report.get("redirect_destination") == {"scheme": "https", "host": host, "path": path}
    assert report.get("redirect_kind") == "login_required"
    assert "private" not in str(report)
    assert len(requests) == 1


async def test_unknown_redirect_path_is_fingerprinted_not_published():
    report = await run_history_probe(
        "111111111111",
        live_opt_in=True,
        authorization_ref="user-url",
        transport=httpx.MockTransport(
            lambda r: httpx.Response(
                302, headers={"Location": "https://user:private@example.com/private-secret"}
            )
        ),
    )
    assert "private" not in str(report)
    assert report.get("redirect_destination", {}).get("host") == "example.com"
    assert "path_sha256" in report["redirect_destination"]


async def test_malformed_redirect_is_reported_without_crash():
    report = await run_history_probe(
        "111111111111",
        live_opt_in=True,
        authorization_ref="user-url",
        transport=httpx.MockTransport(
            lambda r: httpx.Response(302, headers={"Location": "https://[broken"})
        ),
    )
    assert report.get("redirect_kind") == "malformed_location"

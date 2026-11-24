import copy

from tools.feasibility.report import redact_report


def test_redacts_nested_secrets_preserves_status():
    raw = {
        "status": "blocked",
        "request_count": 3,
        "nested": [
            {"Authorization": "Bearer secret-a", "client-secret": "secret-b"},
            {"SET_COOKIE": "secret-c", "refreshToken": "secret-d", "EBAY_CLIENT_ID": "secret-e"},
        ],
    }
    before = copy.deepcopy(raw)
    result = redact_report(raw)
    assert "secret-" not in str(result)
    assert result["status"] == "blocked"
    assert result["request_count"] == 3
    assert raw == before


def test_redacts_sensitive_query_values_and_credentials_in_urls():
    result = redact_report(
        {"url": "https://user:password@example.com/path?token=secret-a&category=200"}
    )
    assert "secret-a" not in result["url"]
    assert "password" not in result["url"]
    assert "category=200" in result["url"]

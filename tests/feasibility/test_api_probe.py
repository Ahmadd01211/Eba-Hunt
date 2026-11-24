import httpx
import pytest

from tools.feasibility.api_probe import ProbeConfig, run_api_probe


class Upstream:
    def __init__(self, *, duplicate=False, missing_price=False, throttle=False, cycle=False):
        self.requests = []
        self.duplicate = duplicate
        self.missing_price = missing_price
        self.throttle = throttle
        self.cycle = cycle

    def __call__(self, request):
        self.requests.append(request)
        path = request.url.path
        if self.throttle and path.endswith("/search"):
            return httpx.Response(429, headers={"Retry-After": "120"})
        if path.endswith("/oauth2/token"):
            return httpx.Response(
                200, json={"access_token": "fake-private-token", "expires_in": 7200}
            )
        if path.endswith("/get_default_category_tree_id"):
            return httpx.Response(200, json={"categoryTreeId": "0", "categoryTreeVersion": "1"})
        if path.endswith("/get_category_subtree"):
            child = {
                "category": {"categoryId": "200" if self.cycle else "201"},
                "leafCategoryTreeNode": not self.cycle,
            }
            return httpx.Response(
                200,
                json={
                    "categorySubtreeNode": {
                        "category": {"categoryId": "200"},
                        "childCategoryTreeNodes": [child],
                    }
                },
            )
        if path.endswith("/search"):
            offset = int(request.url.params.get("offset", "0"))
            ids = (
                ["111111111111", "222222222222"]
                if offset == 0 or self.duplicate
                else ["333333333333", "444444444444"]
            )
            body = {
                "itemSummaries": [{"itemId": f"v1|{i}|0", "title": "Fixture item"} for i in ids],
                "total": 4,
                "limit": 2,
                "offset": offset,
            }
            if offset == 0:
                body["next"] = (
                    "https://api.ebay.com/buy/browse/v1/item_summary/search?category_ids=201&limit=2&offset=2"
                )
            return httpx.Response(200, json=body)
        if "/buy/browse/v1/item/" in path:
            body = {"itemId": "v1|111111111111|0", "legacyItemId": "111111111111"}
            if not self.missing_price:
                body["price"] = {"value": "12.30", "currency": "USD"}
            return httpx.Response(200, json=body)
        return httpx.Response(404)


@pytest.mark.parametrize("budget", [1, 2, 3, 4, 5, 12])
async def test_global_budget_counts_all_attempts(budget):
    upstream = Upstream()
    report = await run_api_probe(ProbeConfig(max_total_calls=budget), httpx.MockTransport(upstream))
    assert 0 < report["request_count"] <= budget
    assert len(upstream.requests) == report["request_count"]
    if budget < 5:
        assert "budget_exhausted" in report["reason_codes"]


async def test_no_keyword_or_automatic_partition():
    upstream = Upstream()
    report = await run_api_probe(ProbeConfig(), httpx.MockTransport(upstream))
    searches = [r for r in upstream.requests if r.url.path.endswith("/search")]
    assert searches
    assert all(set(r.url.params) <= {"category_ids", "limit", "offset"} for r in searches)
    assert report["category_ids"] == ["201"]


async def test_unique_candidate_depth():
    upstream = Upstream(duplicate=True)
    report = await run_api_probe(ProbeConfig(candidate_depth=3), httpx.MockTransport(upstream))
    assert len(report["items"]) == 2
    assert len({item["item_id"] for item in report["items"]}) == 2
    assert report["request_count"] <= 12


async def test_missing_fields_unsupported():
    report = await run_api_probe(ProbeConfig(), httpx.MockTransport(Upstream(missing_price=True)))
    assert report["capabilities"]["price"] == "not_observed"
    assert report["enrichment"] is True


@pytest.mark.parametrize("node_limit", [1, 10000])
async def test_taxonomy_cycle_and_node_limit(node_limit):
    upstream = Upstream(cycle=True)
    report = await run_api_probe(
        ProbeConfig(max_taxonomy_nodes=node_limit), httpx.MockTransport(upstream)
    )
    assert report["items"] == []
    assert any(reason.startswith("taxonomy_") for reason in report["reason_codes"])
    assert len(upstream.requests) == 3


async def test_rate_limit_stops_without_ignoring_retry_after():
    upstream = Upstream(throttle=True)
    report = await run_api_probe(ProbeConfig(), httpx.MockTransport(upstream))
    assert "rate_limited" in report["reason_codes"]
    assert len([r for r in upstream.requests if r.url.path.endswith("/search")]) == 1
    assert "fake-private-token" not in str(report)


async def test_oauth_failure_reports_only_safe_error_code():
    def denied(request):
        return httpx.Response(
            401,
            json={
                "error": "invalid_client",
                "error_description": "private-secret must never be copied",
            },
        )

    report = await run_api_probe(ProbeConfig(), httpx.MockTransport(denied))
    assert report.get("oauth_error") == "invalid_client"
    assert "private-secret" not in str(report)
    assert report["request_count"] == 1


async def test_budget_exhaustion_preserves_discovered_candidates():
    report = await run_api_probe(ProbeConfig(max_total_calls=4), httpx.MockTransport(Upstream()))
    assert len(report["items"]) == 2
    assert report["discovery"] is True
    assert report["enrichment"] is False


@pytest.mark.parametrize("value", [0, -1])
def test_invalid_limits_rejected(value):
    with pytest.raises(ValueError):
        ProbeConfig(max_total_calls=value)

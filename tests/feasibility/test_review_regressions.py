from datetime import UTC, datetime

import httpx
import pytest

from tools.feasibility.api_probe import ProbeConfig, run_api_probe
from tools.feasibility.gates import evaluate_gates
from tools.feasibility.history_probe import run_history_probe


@pytest.mark.parametrize("date", ["bad-date", "2020-01-01T00:00:00Z", "2030-01-01T00:00:00Z"])
def test_invalid_stale_or_future_timestamp_cannot_go(date):
    common = {
        "status": "pass",
        "target": "local-machine",
        "marketplace": "EBAY_US",
        "scope": "200:30",
        "source_revision": "abc",
        "current": True,
        "captured_at": date,
        "evidence_refs": ["audit"],
        "live": True,
    }
    reports = [
        {**common, **{field: True for field in fields}}
        for fields in [
            ["source_ready"],
            [
                "discovery",
                "enrichment",
                "quota_verified",
                "entitlements_verified",
                "pagination_verified",
            ],
            [
                "authorized",
                "parser_verified",
                "stable_identity",
                "coverage_proven",
                "quantity_semantics_verified",
                "timezone_verified",
                "manual_samples_verified",
            ],
        ]
    ]
    context = {k: common[k] for k in ["target", "marketplace", "scope", "source_revision"]}
    assert (
        evaluate_gates(*reports, context=context, now=datetime(2026, 11, 24, 1, tzinfo=UTC)).state
        != "go"
    )


async def run_case(search=None, detail=None, subtree=None):
    def upstream(request):
        path = request.url.path
        if path.endswith("/token"):
            data = {"access_token": "fake"}
        elif path.endswith("/get_default_category_tree_id"):
            data = {"categoryTreeId": "0"}
        elif path.endswith("/get_category_subtree"):
            data = (
                subtree
                if subtree is not None
                else {
                    "categorySubtreeNode": {
                        "category": {"categoryId": "200"},
                        "leafCategoryTreeNode": True,
                    }
                }
            )
        elif path.endswith("/search"):
            data = (
                search
                if search is not None
                else {"itemSummaries": [{"itemId": "v1|111111111111|0"}]}
            )
        else:
            data = (
                detail
                if detail is not None
                else {"itemId": "v1|111111111111|0", "price": {"value": "1", "currency": "USD"}}
            )
        return httpx.Response(200, json=data)

    return await run_api_probe(ProbeConfig(), httpx.MockTransport(upstream))


async def test_malformed_rows_preserve_valid_prefix():
    report = await run_case(search={"itemSummaries": [{"itemId": "v1|111111111111|0"}, None]})
    assert len(report["items"]) == 1
    assert report["discovery"] is True
    assert "invalid_search_row" in report["reason_codes"]


@pytest.mark.parametrize("detail", [{}, {"itemId": "v1|999999999999|0", "price": {}}])
async def test_enrichment_identity_must_match(detail):
    report = await run_case(detail=detail)
    assert report["enrichment"] is False
    assert "enrichment_identity_mismatch" in report["reason_codes"]


async def test_empty_price_is_not_observed():
    report = await run_case(detail={"itemId": "v1|111111111111|0", "price": {}})
    assert report["capabilities"]["price"] == "not_observed"


@pytest.mark.parametrize(
    "price",
    [
        "12",
        {"value": "nonsense", "currency": "USD"},
        {"value": "NaN", "currency": "USD"},
        {"value": "12", "currency": ""},
    ],
)
async def test_malformed_price_is_not_capability_evidence(price):
    report = await run_case(detail={"itemId": "v1|111111111111|0", "price": price})
    assert report["capabilities"]["price"] == "not_observed"


async def test_contradictory_pagination_is_partial():
    report = await run_case(
        search={
            "total": 40,
            "offset": 0,
            "limit": 2,
            "itemSummaries": [{"itemId": "v1|111111111111|0"}],
        }
    )
    assert report["truncated"] is True
    assert "pagination_inconsistent" in report["reason_codes"]


async def test_malformed_taxonomy_is_reported_not_crash():
    report = await run_case(subtree={"categorySubtreeNode": {"category": None}})
    assert "taxonomy_invalid_node" in report["reason_codes"]


async def test_private_access_reference_is_never_published():
    report = await run_history_probe(
        "111111111111",
        live_opt_in=True,
        authorization_ref="https://private.example/?sig=private-secret note=private-note",
        transport=httpx.MockTransport(lambda r: httpx.Response(403)),
    )
    assert "private-secret" not in str(report)
    assert "private-note" not in str(report)
    assert report["access_reference"].startswith("sha256:")


@pytest.mark.parametrize("status,expected", [(403, "blocked"), (429, "rate_limited")])
async def test_denial_is_classified_before_large_body(status, expected):
    report = await run_history_probe(
        "111111111111",
        live_opt_in=True,
        authorization_ref="user-url",
        transport=httpx.MockTransport(lambda r: httpx.Response(status, content=b"x" * 2_100_000)),
    )
    assert report["classification"] == expected
    assert report["bytes_read"] == 0

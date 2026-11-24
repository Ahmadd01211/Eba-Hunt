from __future__ import annotations

from collections.abc import Callable

import httpx
import pytest
from hunt_business.discovery import discover
from hunt_business.ebay import EbayClient
from hunt_contracts.models import SalesWindow, SearchRequest


def request(*, depth: int = 10, max_calls: int = 30) -> SearchRequest:
    return SearchRequest(
        marketplace="EBAY_US",
        category_id="100",
        destination_zip="10001",
        candidate_depth=depth,
        max_api_calls=max_calls,
        currency="USD",
        sales_windows=[SalesWindow(days=30)],
    )


class Budget:
    def __init__(self, limit: int):
        self.limit = limit
        self.calls = 0

    async def reserve(self) -> bool:
        if self.calls >= self.limit:
            return False
        self.calls += 1
        return True


class BrowseFixture:
    def __init__(self, *, duplicate=False, source_cap=False, short_page=False):
        self.requests: list[httpx.Request] = []
        self.duplicate = duplicate
        self.source_cap = source_cap
        self.short_page = short_page
        self.search_items = 0

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        if path.endswith("/oauth2/token"):
            return httpx.Response(200, json={"access_token": "fixture-token", "expires_in": 3600})
        if path.endswith("/get_default_category_tree_id"):
            return httpx.Response(200, json={"categoryTreeId": "0"})
        if path.endswith("/get_category_subtree"):
            return httpx.Response(200, json={"categorySubtreeNode": category_tree()})
        if path.endswith("/search"):
            category = request.url.params["category_ids"]
            offset = int(request.url.params["offset"])
            if self.source_cap:
                self.search_items += 200
                rows = [summary(str(100_000_000_000 + offset + i)) for i in range(200)]
                return httpx.Response(
                    200,
                    json={
                        "itemSummaries": rows,
                        "total": 10_001,
                        "limit": 200,
                        "offset": offset,
                        **({"next": "https://api.ebay.com/next"} if offset < 9_800 else {}),
                    },
                )
            ids = ["111111111111", "222222222222"] if offset == 0 else ["333333333333"]
            if self.short_page and offset == 0:
                ids = ["111111111111"]
            if self.duplicate and category == "103":
                ids = ["111111111111", "444444444444"]
            return httpx.Response(
                200,
                json={
                    "itemSummaries": [summary(item_id) for item_id in ids],
                    "total": 5 if self.short_page else len(ids),
                    "limit": 2,
                    "offset": offset,
                },
            )
        return httpx.Response(404)


def category_tree() -> dict:
    return {
        "category": {"categoryId": "100"},
        "leafCategoryTreeNode": False,
        "childCategoryTreeNodes": [
            {"category": {"categoryId": "101"}, "leafCategoryTreeNode": True},
            {
                "category": {"categoryId": "102"},
                "leafCategoryTreeNode": False,
                "childCategoryTreeNodes": [
                    {"category": {"categoryId": "103"}, "leafCategoryTreeNode": True}
                ],
            },
        ],
    }


def summary(item_id: str) -> dict:
    return {
        "itemId": f"v1|{item_id}|0",
        "legacyItemId": item_id,
        "title": f"Fixture listing {item_id}",
        "itemWebUrl": f"https://www.ebay.com/itm/{item_id}",
        "price": {"value": "12.50", "currency": "USD"},
    }


def client(upstream: Callable) -> EbayClient:
    return EbayClient(
        client_id="fixture-client",
        client_secret="fixture-secret",
        marketplace="EBAY_US",
        destination_zip="10001",
        transport=httpx.MockTransport(upstream),
    )


@pytest.mark.asyncio
async def test_category_only_leaf_discovery():
    upstream = BrowseFixture()
    budget = Budget(30)
    async with client(upstream) as ebay:
        result = await discover(request(), budget, ebay)

    searches = [req for req in upstream.requests if req.url.path.endswith("/search")]
    assert {req.url.params["category_ids"] for req in searches} == {"101", "103"}
    assert all("q" not in req.url.params for req in searches)
    assert all(listing.item_id.isdecimal() for listing in result.listings)
    assert result.listings
    assert "scope_fixed_price_only" in result.reason_codes


@pytest.mark.asyncio
async def test_stops_at_unique_depth_and_budget():
    upstream = BrowseFixture()
    budget = Budget(3)  # OAuth, tree id and subtree consume all calls.
    async with client(upstream) as ebay:
        result = await discover(request(depth=50), budget, ebay)

    assert budget.calls == 3
    assert len(upstream.requests) == budget.calls
    assert not [req for req in upstream.requests if req.url.path.endswith("/search")]
    assert result.truncated is True
    assert "api_budget_exhausted" in result.reason_codes


@pytest.mark.asyncio
async def test_unique_candidate_depth_stops_after_unique_listing_count():
    upstream = BrowseFixture()
    async with client(upstream) as ebay:
        result = await discover(request(depth=1), Budget(30), ebay)

    searches = [req for req in upstream.requests if req.url.path.endswith("/search")]
    assert len(result.listings) == 1
    assert result.listings[0].item_id == "111111111111"
    assert len(searches) == 1
    assert result.truncated is True
    assert "candidate_depth_reached" in result.reason_codes


@pytest.mark.asyncio
async def test_duplicate_leaf_items_count_once():
    upstream = BrowseFixture(duplicate=True)
    async with client(upstream) as ebay:
        result = await discover(request(depth=10), Budget(30), ebay)

    item_ids = [listing.item_id for listing in result.listings]
    assert len(item_ids) == len(set(item_ids))
    assert item_ids == ["111111111111", "222222222222", "444444444444"]


@pytest.mark.asyncio
async def test_short_page_does_not_create_invalid_pagination_offset():
    upstream = BrowseFixture(short_page=True)
    async with client(upstream) as ebay:
        result = await discover(request(), Budget(30), ebay)

    searches = [req for req in upstream.requests if req.url.path.endswith("/search")]
    assert all(
        int(req.url.params["offset"]) % int(req.url.params["limit"]) == 0 for req in searches
    )
    assert all(req.url.params["offset"] == "0" for req in searches)
    assert result.truncated is True
    assert "pagination_inconsistent" in result.reason_codes


@pytest.mark.asyncio
async def test_source_cap_does_not_trigger_partition():
    upstream = BrowseFixture(source_cap=True)
    category_tree_fixture = category_tree()
    category_tree_fixture["leafCategoryTreeNode"] = True
    category_tree_fixture.pop("childCategoryTreeNodes")
    upstream.category = category_tree_fixture

    def one_leaf(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/get_category_subtree"):
            upstream.requests.append(request)
            return httpx.Response(200, json={"categorySubtreeNode": upstream.category})
        return upstream(request)

    budget = Budget(100)
    async with client(one_leaf) as ebay:
        result = await discover(request(depth=10_001, max_calls=100), budget, ebay)

    searches = [req for req in upstream.requests if req.url.path.endswith("/search")]
    assert len(searches) == 50
    assert {req.url.params["category_ids"] for req in searches} == {"100"}
    assert result.truncated is True
    assert "source_result_cap" in result.reason_codes

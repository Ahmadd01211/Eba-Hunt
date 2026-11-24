from __future__ import annotations

from collections.abc import Callable
from decimal import Decimal

import httpx
import pytest
from hunt_business.discovery import discover
from hunt_business.ebay import EbayClient
from hunt_business.prefilter import prefilter
from hunt_contracts.models import SalesWindow, SearchRequest


def request(*, depth: int = 10, max_calls: int = 30, minimum=None, maximum=None) -> SearchRequest:
    return SearchRequest(
        marketplace="EBAY_US",
        category_id="100",
        destination_zip="10001",
        candidate_depth=depth,
        max_api_calls=max_calls,
        currency="USD",
        min_price=Decimal(str(minimum)) if minimum is not None else None,
        max_price=Decimal(str(maximum)) if maximum is not None else None,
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
    def __init__(
        self,
        *,
        duplicate=False,
        source_cap=False,
        continuation=False,
        approximate_total=None,
        unsafe_next=False,
        bad_metadata=False,
        single_leaf=False,
        summary_overrides=None,
    ):
        self.requests: list[httpx.Request] = []
        self.duplicate = duplicate
        self.source_cap = source_cap
        self.continuation = continuation
        self.approximate_total = approximate_total
        self.unsafe_next = unsafe_next
        self.bad_metadata = bad_metadata
        self.single_leaf = single_leaf
        self.summary_overrides = summary_overrides or {}

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        if path.endswith("/oauth2/token"):
            return httpx.Response(200, json={"access_token": "fixture-token", "expires_in": 3600})
        if path.endswith("/get_default_category_tree_id"):
            return httpx.Response(200, json={"categoryTreeId": "0"})
        if path.endswith("/get_category_subtree"):
            root = category_tree()
            if self.single_leaf:
                root = {"category": {"categoryId": "100"}, "leafCategoryTreeNode": True}
            return httpx.Response(200, json={"categorySubtreeNode": root})
        if path.endswith("/search"):
            category = request.url.params["category_ids"]
            offset = int(request.url.params["offset"])
            limit = int(request.url.params["limit"])
            if self.source_cap:
                ids = [str(100_000_000_000 + offset + i) for i in range(200)]
                total = 10_001
                next_link = (
                    _next_link(category, limit, offset + limit) if offset + limit < 10_000 else None
                )
            elif self.continuation and (category == "101" or self.single_leaf):
                ids = ["111111111111", "222222222222"] if offset == 0 else ["333333333333"]
                total = 1  # Deliberately approximate and too small on the first page.
                next_link = _next_link(category, limit, offset + limit) if offset == 0 else None
            elif self.approximate_total is not None:
                ids = ["111111111111"]
                total = self.approximate_total
                next_link = None
            else:
                ids = ["111111111111", "222222222222"]
                if self.duplicate and category == "103":
                    ids = ["111111111111", "444444444444"]
                if self.single_leaf:
                    ids = ["111111111111"]
                total = len(ids)
                next_link = None
            if not self.source_cap:
                ids = ids[:limit]

            body = {
                "itemSummaries": [
                    summary(item_id, **self.summary_overrides.get(item_id, {})) for item_id in ids
                ],
                "total": total,
                "limit": limit,
                "offset": offset + 1 if self.bad_metadata else offset,
            }
            if next_link:
                body["next"] = (
                    "https://malicious.example/not-the-browse-api"
                    if self.unsafe_next
                    else next_link
                )
            return httpx.Response(200, json=body)
        return httpx.Response(404)


def _next_link(category: str, limit: int, offset: int) -> str:
    return (
        "https://api.ebay.com/buy/browse/v1/item_summary/search"
        f"?category_ids={category}&limit={limit}&offset={offset}"
    )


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


def summary(
    item_id: str,
    *,
    rest_item_id: str | None = None,
    legacy_item_id: str | None = "default",
    price: dict | None = None,
    shipping_options: list | None = None,
):
    legacy = item_id if legacy_item_id == "default" else legacy_item_id
    row = {
        "itemId": rest_item_id or f"v1|{item_id}|0",
        "legacyItemId": legacy,
        "title": f"Fixture listing {item_id}",
        "itemWebUrl": f"https://www.ebay.com/itm/{item_id}",
        "price": price if price is not None else {"value": "12.50", "currency": "USD"},
        "shippingOptions": (
            shipping_options
            if shipping_options is not None
            else [{"shippingCost": {"value": "3.50", "currency": "USD"}}]
        ),
    }
    if legacy is None:
        row.pop("legacyItemId")
    return row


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
    async with client(upstream) as ebay:
        result = await discover(request(), Budget(30), ebay)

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
async def test_next_link_not_approximate_total_controls_pagination():
    upstream = BrowseFixture(continuation=True)
    async with client(upstream) as ebay:
        result = await discover(request(), Budget(30), ebay)

    searches = [req for req in upstream.requests if req.url.path.endswith("/search")]
    category_101 = [req for req in searches if req.url.params["category_ids"] == "101"]
    assert [req.url.params["offset"] for req in category_101] == ["0", "10"]
    assert {listing.item_id for listing in result.listings} == {
        "111111111111",
        "222222222222",
        "333333333333",
    }


@pytest.mark.asyncio
async def test_approximate_total_without_next_does_not_issue_extra_calls():
    upstream = BrowseFixture(single_leaf=True, approximate_total=999_999)
    async with client(upstream) as ebay:
        result = await discover(request(), Budget(30), ebay)

    searches = [req for req in upstream.requests if req.url.path.endswith("/search")]
    assert len(searches) == 1
    assert result.truncated is False


@pytest.mark.asyncio
@pytest.mark.parametrize("bad_next,bad_metadata", [(True, False), (False, True)])
async def test_untrusted_continuation_or_page_metadata_is_rejected(bad_next, bad_metadata):
    upstream = BrowseFixture(
        continuation=True,
        unsafe_next=bad_next,
        bad_metadata=bad_metadata,
        single_leaf=True,
    )
    async with client(upstream) as ebay:
        result = await discover(request(), Budget(30), ebay)

    searches = [req for req in upstream.requests if req.url.path.endswith("/search")]
    assert len(searches) == 1
    assert result.truncated is True
    assert (
        "pagination_inconsistent" if bad_next else "search_response_incomplete"
    ) in result.reason_codes
    if bad_metadata:
        assert result.listings == []


@pytest.mark.asyncio
async def test_source_cap_does_not_trigger_partition():
    upstream = BrowseFixture(source_cap=True, single_leaf=True)
    budget = Budget(100)
    async with client(upstream) as ebay:
        result = await discover(request(depth=10_001, max_calls=100), budget, ebay)

    searches = [req for req in upstream.requests if req.url.path.endswith("/search")]
    assert len(searches) == 50
    assert {req.url.params["category_ids"] for req in searches} == {"100"}
    assert result.truncated is True
    assert "source_result_cap" in result.reason_codes


@pytest.mark.asyncio
async def test_rest_item_id_falls_back_to_validated_legacy_listing_id():
    upstream = BrowseFixture(
        single_leaf=True,
        summary_overrides={"111111111111": {"legacy_item_id": None}},
    )
    async with client(upstream) as ebay:
        result = await discover(request(), Budget(30), ebay)

    assert [listing.item_id for listing in result.listings] == ["111111111111"]


@pytest.mark.asyncio
async def test_conflicting_rest_and_legacy_listing_ids_are_rejected():
    upstream = BrowseFixture(
        single_leaf=True,
        summary_overrides={"111111111111": {"legacy_item_id": "222222222222"}},
    )
    async with client(upstream) as ebay:
        result = await discover(request(), Budget(30), ebay)

    assert result.listings == []
    assert "listing_fields_incomplete" in result.reason_codes


@pytest.mark.asyncio
async def test_variation_price_remains_unresolved_for_parent_listing():
    upstream = BrowseFixture(
        single_leaf=True,
        summary_overrides={
            "111111111111": {
                "rest_item_id": "v1|111111111111|468086102060",
                "price": {"value": "5.00", "currency": "USD"},
            }
        },
    )
    async with client(upstream) as ebay:
        result = await discover(request(minimum="10", maximum="20"), Budget(30), ebay)

    listing = result.listings[0]
    conditions = prefilter(listing, request(minimum="10", maximum="20"))
    assert listing.item_id == "111111111111"
    assert listing.price is None
    assert "variant_price" in listing.unresolved_fields
    assert all(
        condition.state == "unresolved" for condition in conditions if condition.name != "currency"
    )


@pytest.mark.asyncio
async def test_currency_is_retained_when_price_amount_is_missing():
    upstream = BrowseFixture(
        single_leaf=True,
        summary_overrides={"111111111111": {"price": {"currency": "USD"}}},
    )
    async with client(upstream) as ebay:
        result = await discover(request(minimum="10"), Budget(30), ebay)

    listing = result.listings[0]
    conditions = prefilter(listing, request(minimum="10"))
    assert listing.currency == "USD"
    assert listing.price is None
    assert (
        next(condition for condition in conditions if condition.name == "currency").state == "pass"
    )
    assert (
        next(condition for condition in conditions if condition.name == "minimum_price").state
        == "unresolved"
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "options,expected,unresolved",
    [
        ([{"shippingCost": {"value": "3.50", "currency": "USD"}}], Decimal("3.50"), False),
        ([{"shippingCost": {"value": "0.00", "currency": "USD"}}], Decimal(0), False),
        (
            [
                {"shippingCost": {"value": "3.50", "currency": "USD"}},
                {"shippingCost": {"value": "5.00", "currency": "USD"}},
            ],
            None,
            True,
        ),
    ],
)
async def test_shipping_summary_is_mapped_separately(options, expected, unresolved):
    upstream = BrowseFixture(
        single_leaf=True,
        summary_overrides={"111111111111": {"shipping_options": options}},
    )
    async with client(upstream) as ebay:
        result = await discover(request(minimum="10", maximum="20"), Budget(30), ebay)

    listing = result.listings[0]
    assert listing.shipping == expected
    assert ("shipping" in listing.unresolved_fields) is unresolved
    conditions = prefilter(listing, request(minimum="10", maximum="20"))
    assert all(condition.state == "pass" for condition in conditions)

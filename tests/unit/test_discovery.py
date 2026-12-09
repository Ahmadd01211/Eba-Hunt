from __future__ import annotations

from collections.abc import Callable
from decimal import Decimal
from urllib.parse import quote

import httpx
import pytest
from hunt_business.discovery import discover
from hunt_business.ebay import EbayApiError, EbayClient
from hunt_business.prefilter import prefilter
from hunt_contracts.models import SalesWindow, SearchRequest


def request(
    *,
    depth: int = 10,
    max_calls: int = 30,
    minimum=None,
    maximum=None,
    marketplace="EBAY_US",
    destination_zip="10001",
    currency="USD",
    exclude_sellers=None,
) -> SearchRequest:
    return SearchRequest(
        marketplace=marketplace,
        category_id="100",
        destination_zip=destination_zip,
        candidate_depth=depth,
        max_api_calls=max_calls,
        currency=currency,
        exclude_sellers=exclude_sellers or [],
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
        wrong_next_filter=False,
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
        self.wrong_next_filter = wrong_next_filter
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
            delivery_filter = request.url.params["filter"]
            if self.source_cap:
                ids = [str(100_000_000_000 + offset + i) for i in range(200)]
                total = 10_001
                next_link = (
                    _next_link(category, limit, offset + limit, delivery_filter)
                    if offset + limit < 10_000
                    else None
                )
            elif self.continuation and (category == "101" or self.single_leaf):
                ids = ["111111111111", "222222222222"] if offset == 0 else ["333333333333"]
                total = 1  # Deliberately approximate and too small on the first page.
                next_link = (
                    _next_link(category, limit, offset + limit, delivery_filter)
                    if offset == 0
                    else None
                )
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
                    else _next_link(
                        category,
                        limit,
                        offset + limit,
                        "deliveryCountry:ZZ,deliveryPostalCode:99999",
                    )
                    if self.wrong_next_filter
                    else next_link
                )
            return httpx.Response(200, json=body)
        return httpx.Response(404)


def _next_link(category: str, limit: int, offset: int, delivery_filter: str) -> str:
    return (
        "https://api.ebay.com/buy/browse/v1/item_summary/search"
        f"?category_ids={category}&limit={limit}&offset={offset}"
        f"&filter={quote(delivery_filter, safe='')}"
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


def client(upstream: Callable, *, marketplace="EBAY_US", destination_zip="10001") -> EbayClient:
    return EbayClient(
        client_id="fixture-client",
        client_secret="fixture-secret",
        marketplace=marketplace,
        destination_zip=destination_zip,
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
@pytest.mark.parametrize(
    "marketplace,postal_code,delivery_country",
    [
        ("EBAY_US", "10001", "US"),
        ("EBAY_GB", "SW1A 1AA", "GB"),
        ("EBAY_CA", "M5V 3L9", "CA"),
        ("EBAY_AU", "2000", "AU"),
    ],
)
async def test_search_applies_marketplace_delivery_postal_filter(
    marketplace, postal_code, delivery_country
):
    upstream = BrowseFixture()
    async with client(upstream, marketplace=marketplace, destination_zip=postal_code) as ebay:
        await discover(
            request(marketplace=marketplace, destination_zip=postal_code), Budget(30), ebay
        )

    searches = [req for req in upstream.requests if req.url.path.endswith("/search")]
    assert searches
    assert all(
        req.url.params["filter"]
        == f"deliveryCountry:{delivery_country},deliveryPostalCode:{postal_code}"
        for req in searches
    )
    expected_zip = postal_code.replace(" ", "%20")
    assert all(
        req.headers["X-EBAY-C-ENDUSERCTX"]
        == f"contextualLocation=country%3D{delivery_country}%2Czip%3D{expected_zip}"
        for req in searches
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "minimum,maximum,marketplace,postal_code,currency,expected_filter",
    [
        (
            "10.00",
            "50.00",
            "EBAY_US",
            "10001",
            "USD",
            "deliveryCountry:US,deliveryPostalCode:10001,price:[10.00..50.00],priceCurrency:USD",
        ),
        (
            "10.00",
            None,
            "EBAY_GB",
            "SW1A 1AA",
            "GBP",
            "deliveryCountry:GB,deliveryPostalCode:SW1A 1AA,price:[10.00],priceCurrency:GBP",
        ),
        (
            None,
            "50.00",
            "EBAY_CA",
            "M5V 3L9",
            "CAD",
            "deliveryCountry:CA,deliveryPostalCode:M5V 3L9,price:[..50.00],priceCurrency:CAD",
        ),
    ],
)
async def test_search_applies_inclusive_price_filter_with_currency(
    minimum, maximum, marketplace, postal_code, currency, expected_filter
):
    upstream = BrowseFixture()
    search_request = request(
        minimum=minimum,
        maximum=maximum,
        marketplace=marketplace,
        destination_zip=postal_code,
        currency=currency,
    )
    async with client(upstream, marketplace=marketplace, destination_zip=postal_code) as ebay:
        await discover(search_request, Budget(30), ebay)

    searches = [req for req in upstream.requests if req.url.path.endswith("/search")]
    assert searches
    assert all(req.url.params["filter"] == expected_filter for req in searches)


@pytest.mark.asyncio
async def test_search_applies_seller_exclusions_to_browse_filter():
    upstream = BrowseFixture()
    async with client(upstream) as ebay:
        await discover(request(exclude_sellers=["badSeller", "seller-2"]), Budget(30), ebay)

    searches = [req for req in upstream.requests if req.url.path.endswith("/search")]
    assert searches
    assert all(
        req.url.params["filter"]
        == "deliveryCountry:US,deliveryPostalCode:10001,excludeSellers:{badSeller|seller-2}"
        for req in searches
    )


@pytest.mark.asyncio
async def test_search_preserves_seller_exclusions_on_browse_continuation():
    upstream = BrowseFixture(continuation=True, single_leaf=True)
    async with client(upstream) as ebay:
        result = await discover(
            request(depth=3, exclude_sellers=["badSeller", "seller-2"]), Budget(30), ebay
        )

    searches = [req for req in upstream.requests if req.url.path.endswith("/search")]
    expected_filter = (
        "deliveryCountry:US,deliveryPostalCode:10001,excludeSellers:{badSeller|seller-2}"
    )
    assert [req.url.params["offset"] for req in searches] == ["0", "3"]
    assert all(req.url.params["filter"] == expected_filter for req in searches)
    assert len(result.listings) == 3


@pytest.mark.asyncio
async def test_unsupported_marketplace_fails_before_search_request():
    upstream = BrowseFixture()
    async with client(upstream, marketplace="EBAY_DE") as ebay:
        with pytest.raises(EbayApiError, match="unsupported_marketplace"):
            await ebay.search_category(Budget(10), "100", 10, 0)

    assert not [req for req in upstream.requests if req.url.path.endswith("/search")]


@pytest.mark.asyncio
async def test_discovery_reports_unsupported_marketplace_without_api_calls():
    upstream = BrowseFixture()
    budget = Budget(10)
    async with client(upstream, marketplace="EBAY_DE") as ebay:
        result = await discover(request(marketplace="EBAY_DE"), budget, ebay)

    assert result.truncated is True
    assert "unsupported_marketplace" in result.reason_codes
    assert budget.calls == 0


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
@pytest.mark.parametrize(
    "marketplace,postal_code",
    [("EBAY_US", "10001"), ("EBAY_GB", "SW1A 1AA"), ("EBAY_CA", "M5V 3L9"), ("EBAY_AU", "2000")],
)
async def test_next_link_not_approximate_total_controls_pagination(marketplace, postal_code):
    upstream = BrowseFixture(continuation=True)
    async with client(upstream, marketplace=marketplace, destination_zip=postal_code) as ebay:
        result = await discover(
            request(marketplace=marketplace, destination_zip=postal_code), Budget(30), ebay
        )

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
@pytest.mark.parametrize(
    "bad_next,bad_metadata,wrong_filter,minimum",
    [(True, False, False, None), (False, True, False, None), (False, False, True, "10.00")],
)
async def test_untrusted_continuation_or_page_metadata_is_rejected(
    bad_next, bad_metadata, wrong_filter, minimum
):
    upstream = BrowseFixture(
        continuation=True,
        unsafe_next=bad_next,
        wrong_next_filter=wrong_filter,
        bad_metadata=bad_metadata,
        single_leaf=True,
    )
    async with client(upstream) as ebay:
        result = await discover(request(minimum=minimum), Budget(30), ebay)

    searches = [req for req in upstream.requests if req.url.path.endswith("/search")]
    assert len(searches) == 1
    assert result.truncated is True
    assert (
        "pagination_inconsistent" if bad_next or wrong_filter else "search_response_incomplete"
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


async def test_estimated_delivery_dates_are_mapped_from_shipping_options():
    upstream = BrowseFixture(
        single_leaf=True,
        summary_overrides={
            "111111111111": {
                "shipping_options": [
                    {
                        "shippingCost": {"value": "3.50", "currency": "USD"},
                        "minEstimatedDeliveryDate": "2026-12-03T08:00:00.000Z",
                        "maxEstimatedDeliveryDate": "2026-12-07T08:00:00.000Z",
                    }
                ]
            }
        },
    )
    async with client(upstream) as ebay:
        result = await discover(request(), Budget(30), ebay)

    assert result.listings[0].estimated_delivery_start.isoformat() == "2026-12-03"
    assert result.listings[0].estimated_delivery_end.isoformat() == "2026-12-07"


async def test_invalid_estimated_delivery_dates_are_marked_unresolved():
    upstream = BrowseFixture(
        single_leaf=True,
        summary_overrides={
            "111111111111": {
                "shipping_options": [
                    {
                        "shippingCost": {"value": "3.50", "currency": "USD"},
                        "minEstimatedDeliveryDate": "not-a-date",
                        "maxEstimatedDeliveryDate": "2026-12-07T08:00:00.000Z",
                    }
                ]
            }
        },
    )
    async with client(upstream) as ebay:
        result = await discover(request(), Budget(30), ebay)

    assert result.listings[0].estimated_delivery_start is None
    assert "estimated_delivery_window" in result.listings[0].unresolved_fields


async def test_missing_estimate_start_keeps_a_valid_estimate_end():
    upstream = BrowseFixture(
        single_leaf=True,
        summary_overrides={
            "111111111111": {
                "shipping_options": [
                    {
                        "shippingCost": {"value": "3.50", "currency": "USD"},
                        "maxEstimatedDeliveryDate": "2026-12-07T08:00:00.000Z",
                    }
                ]
            }
        },
    )
    async with client(upstream) as ebay:
        result = await discover(request(), Budget(30), ebay)

    assert result.listings[0].estimated_delivery_start is None
    assert result.listings[0].estimated_delivery_end.isoformat() == "2026-12-07"


@pytest.mark.asyncio
async def test_brand_filter_enriches_missing_aspects_within_budget():
    fixture = BrowseFixture(single_leaf=True)

    def upstream(req):
        if "/buy/browse/v1/item/" in req.url.path:
            fixture.requests.append(req)
            return httpx.Response(
                200,
                json={
                    "itemId": "v1|111111111111|0",
                    "localizedAspects": [{"name": "Brand", "value": "Nike"}],
                },
            )
        return fixture(req)

    search = request(depth=1).model_copy(update={"include_brands": ["Nike"]})
    async with client(upstream) as ebay:
        result = await discover(search, Budget(30), ebay)
    assert result.listings[0].brand == "Nike"
    assert result.requests_used == 5
    assert any(
        item.name == "brand_list" and item.state == "pass"
        for item in prefilter(result.listings[0], search)
    )


@pytest.mark.asyncio
async def test_balanced_discovery_visits_other_leaf_before_second_page():
    fixture = BrowseFixture(continuation=True)
    search = request(depth=3).model_copy(update={"balance_categories": True})
    async with client(fixture) as ebay:
        result = await discover(search, Budget(30), ebay)
    searches = [req for req in fixture.requests if req.url.path.endswith("/search")]
    assert [req.url.params["category_ids"] for req in searches[:2]] == ["101", "103"]
    assert all(req.url.params["limit"] == "1" for req in searches)
    assert len(result.listings) == 2  # fixture returns a duplicate in the other category
    assert result.requests_used <= search.max_api_calls


@pytest.mark.asyncio
async def test_balanced_discovery_stops_at_global_call_budget():
    fixture = BrowseFixture(continuation=True)
    search = request(depth=10, max_calls=4).model_copy(update={"balance_categories": True})
    async with client(fixture) as ebay:
        result = await discover(search, Budget(30), ebay)
    assert result.requests_used == 4
    assert "api_budget_exhausted" in result.reason_codes


@pytest.mark.asyncio
async def test_balancing_rotates_pages_until_unique_candidate_limit():
    fixture = BrowseFixture()

    def upstream(req):
        if req.url.path.endswith("/search"):
            fixture.requests.append(req)
            category = req.url.params["category_ids"]
            offset = int(req.url.params["offset"])
            item_id = str(100_000_000_000 + int(category) * 10 + offset)
            return httpx.Response(
                200,
                json={
                    "itemSummaries": [summary(item_id)],
                    "limit": 1,
                    "offset": offset,
                    "next": _next_link(category, 1, offset + 1, req.url.params["filter"]),
                },
            )
        return fixture(req)

    search = request(depth=4).model_copy(update={"balance_categories": True})
    async with client(upstream) as ebay:
        result = await discover(search, Budget(30), ebay)
    searches = [req for req in fixture.requests if req.url.path.endswith("/search")]
    assert [(req.url.params["category_ids"], req.url.params["offset"]) for req in searches] == [
        ("101", "0"),
        ("103", "0"),
        ("101", "1"),
        ("103", "1"),
    ]
    assert len(result.listings) == 4
    assert "candidate_depth_reached" in result.reason_codes

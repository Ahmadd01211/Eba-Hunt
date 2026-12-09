from datetime import date
from decimal import Decimal

import pytest
from hunt_business.prefilter import prefilter
from hunt_contracts.models import Listing, SalesWindow, SearchRequest


def request(
    *, minimum="10", maximum="20", currency="USD", delivery_days=None, delivery_operator=None
):
    return SearchRequest(
        marketplace="EBAY_US",
        category_id="100",
        destination_zip="10001",
        candidate_depth=10,
        max_api_calls=10,
        currency=currency,
        min_price=Decimal(minimum) if minimum is not None else None,
        max_price=Decimal(maximum) if maximum is not None else None,
        delivery_days=delivery_days,
        delivery_operator=delivery_operator,
        sales_windows=[SalesWindow(days=30)],
    )


def listing(*, price="15", currency="USD", shipping="8", delivery_start=None, delivery_end=None):
    return Listing(
        item_id="123456789012",
        title="Sample",
        url="https://www.ebay.com/itm/123456789012",
        price=Decimal(price) if price is not None else None,
        currency=currency,
        shipping=Decimal(shipping) if shipping is not None else None,
        estimated_delivery_start=delivery_start,
        estimated_delivery_end=delivery_end,
    )


def test_missing_price_or_currency_is_unresolved():
    missing_price = prefilter(listing(price=None), request())
    assert all(
        result.state == "unresolved" for result in missing_price if result.name != "currency"
    )
    missing_currency = prefilter(listing(currency=None), request())
    assert all(result.state == "unresolved" for result in missing_currency)


def test_currency_mismatch_is_unresolved_and_shipping_is_not_added():
    results = prefilter(listing(price="15", currency="CAD", shipping="100"), request())
    assert results
    assert all(result.state == "unresolved" for result in results)


@pytest.mark.parametrize("price", ["10", "20"])
def test_inclusive_price_bounds(price):
    results = prefilter(listing(price=price, shipping="100"), request())
    assert results
    assert all(result.state == "pass" for result in results)


def test_price_outside_bounds_fails():
    below = prefilter(listing(price="9.99"), request())
    above = prefilter(listing(price="20.01"), request())
    assert any(result.state == "fail" for result in below)
    assert any(result.state == "fail" for result in above)


def test_delivery_day_comparison_is_unresolved_when_estimate_is_missing():
    results = prefilter(listing(), request(delivery_days=5, delivery_operator="lte"))
    condition = next(result for result in results if result.name == "delivery_window")
    assert condition.state == "unresolved"
    assert condition.reason == "missing_estimated_delivery_end"


@pytest.mark.parametrize(
    ("operator", "arrival", "state"),
    [
        ("lte", date(2026, 12, 5), "pass"),
        ("lte", date(2026, 12, 7), "fail"),
        ("gt", date(2026, 12, 7), "pass"),
        ("gt", date(2026, 12, 5), "fail"),
    ],
)
def test_delivery_day_comparison_uses_latest_estimated_arrival(operator, arrival, state):
    result = prefilter(
        listing(delivery_end=arrival),
        request(delivery_days=5, delivery_operator=operator),
        today=date(2026, 12, 1),
    )

    condition = next(item for item in result if item.name == "delivery_window")
    assert condition.state == state


def test_seller_score_and_brand_filters_preserve_unknown_fields():
    search = request().model_copy(update={"minimum_seller_score": 100, "brand_filter": "unbranded"})
    conditions = {item.name: item.state for item in prefilter(listing(), search)}
    assert conditions["seller_score"] == "unresolved"
    assert conditions["brand"] == "unresolved"


def test_seller_score_threshold_and_explicit_unbranded():
    search = request().model_copy(update={"minimum_seller_score": 100, "brand_filter": "unbranded"})
    product = listing().model_copy(update={"seller_score": 100, "brand": "Unbranded"})
    conditions = {item.name: item.state for item in prefilter(product, search)}
    assert conditions["seller_score"] == "pass"
    assert conditions["brand"] == "pass"
    product = product.model_copy(update={"seller_score": 99, "brand": "Nike"})
    conditions = {item.name: item.state for item in prefilter(product, search)}
    assert conditions["seller_score"] == "fail"
    assert conditions["brand"] == "fail"


def test_brand_and_seller_lists_are_case_insensitive_and_exclusions_win():
    search = request().model_copy(
        update={"include_sellers": ["shop"], "include_brands": ["Nike"], "exclude_brands": ["NIKE"]}
    )
    product = listing().model_copy(update={"seller_username": "SHOP", "brand": "nike"})
    conditions = {item.name: item.state for item in prefilter(product, search)}
    assert conditions["seller_list"] == "pass"
    assert conditions["brand_list"] == "fail"


def test_enabled_lists_do_not_pass_missing_metadata():
    search = request().model_copy(update={"include_sellers": ["shop"], "exclude_brands": ["Nike"]})
    conditions = {item.name: item.state for item in prefilter(listing(), search)}
    assert conditions["seller_list"] == "unresolved"
    assert conditions["brand_list"] == "unresolved"


@pytest.mark.parametrize(
    "operator,score,expected",
    [
        ("gt", 100, "fail"),
        ("gt", 101, "pass"),
        ("lt", 100, "fail"),
        ("lt", 99, "pass"),
        ("gte", 100, "pass"),
        ("lte", 100, "pass"),
        ("lte", 101, "fail"),
        ("gte", 99, "fail"),
    ],
)
def test_seller_score_comparison_boundaries(operator, score, expected):
    search = request().model_copy(
        update={"minimum_seller_score": 100, "seller_score_operator": operator}
    )
    product = listing().model_copy(update={"seller_score": score})
    condition = next(item for item in prefilter(product, search) if item.name == "seller_score")
    assert condition.state == expected

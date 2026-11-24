from decimal import Decimal

import pytest
from hunt_business.prefilter import prefilter
from hunt_contracts.models import Listing, SalesWindow, SearchRequest


def request(*, minimum="10", maximum="20", currency="USD"):
    return SearchRequest(
        marketplace="EBAY_US",
        category_id="100",
        destination_zip="10001",
        candidate_depth=10,
        max_api_calls=10,
        currency=currency,
        min_price=Decimal(minimum) if minimum is not None else None,
        max_price=Decimal(maximum) if maximum is not None else None,
        sales_windows=[SalesWindow(days=30)],
    )


def listing(*, price="15", currency="USD", shipping="8"):
    return Listing(
        item_id="123456789012",
        title="Sample",
        url="https://www.ebay.com/itm/123456789012",
        price=Decimal(price) if price is not None else None,
        currency=currency,
        shipping=Decimal(shipping) if shipping is not None else None,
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

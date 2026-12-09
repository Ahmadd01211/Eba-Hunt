import json
from unittest.mock import AsyncMock

import pytest

from hunt_business.offer_identity import product_key
from hunt_business.offer_service import OfferService, evaluate_offer
from hunt_contracts.models import Listing, SearchRequest


def test_catalog_identity_requires_verified_identifier_and_known_variant():
    assert product_key({"epid": "12345"}, "0") == "epid:12345"
    assert product_key({"gtin": "036000291452"}, "0") == "gtin:00036000291452"
    assert product_key({"gtin": "036000291453"}, "0") is None
    assert product_key({"epid": "12345"}, "123456789") is None
    assert product_key({"title": "Identical title"}, "0") is None


def test_saved_offers_do_not_reuse_shipping_or_delivery_for_another_zip():
    listing = Listing(
        item_id="123456789", title="Test", url="https://www.ebay.com/itm/123456789",
        price="12.50", currency="USD", shipping="2.00",
        estimated_delivery_start="2026-12-01", estimated_delivery_end="2026-12-03",
    )
    search = SearchRequest(
        marketplace="EBAY_US", category_id="12345", destination_zip="10001",
        candidate_depth=10, max_api_calls=10, currency="USD",
        sales_windows=[{"days": 30}], delivery_days=5, delivery_operator="lte",
    )
    result = evaluate_offer(listing, search, "90210")
    assert result.listing.shipping is None
    assert result.listing.estimated_delivery_end is None
    assert result.decision == "unverified"

@pytest.mark.asyncio
async def test_batch_uses_one_cache_read_and_no_live_quota():
    search = SearchRequest(
        marketplace="EBAY_US", category_id="12345", destination_zip="10001",
        candidate_depth=10, max_api_calls=10, currency="USD", sales_windows=[{"days": 30}],
    )
    cached = {"listings": [], "has_more": True, "fetched_at": "2026-11-30T00:00:00+00:00"}
    redis = AsyncMock()
    redis.mget.return_value = [json.dumps(cached), None]
    offers = AsyncMock()
    offers.get_grouped.return_value = []

    pages = await OfferService(offers, redis).bulk_saved(search, ["epid:123", "epid:456"])

    redis.mget.assert_awaited_once()
    redis.eval.assert_not_awaited()
    offers.get_grouped.assert_awaited_once()
    assert pages["epid:123"]["fetched_at"] == cached["fetched_at"]
    assert pages["epid:456"]["cached"] is False

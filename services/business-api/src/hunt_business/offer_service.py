"""Cached eBay offer pages, durable snapshots, and bounded live lookups."""

import json
import os
from datetime import UTC, datetime
from uuid import UUID

from hunt_contracts.models import ConditionResult, Listing, ListingResult, SearchRequest

from hunt_business.discovery import _listing_from_summary
from hunt_business.ebay import EbayApiError, EbayClient
from hunt_business.prefilter import prefilter
from hunt_business.quota import EbayQuota
from hunt_business.retention import offer_fresh_since
from hunt_business.verification import combine_conditions

PAGE_SIZE = 50
MAX_OFFSET = 9950
CACHE_TTL = 900
# Check both counters atomically. Successful cache reads never touch either counter.
RESERVE_LOOKUP = """
local browser = tonumber(redis.call('GET', KEYS[1]) or '0')
local global = tonumber(redis.call('GET', KEYS[2]) or '0')
if browser >= tonumber(ARGV[1]) then return redis.call('TTL', KEYS[1]) end
if global >= tonumber(ARGV[2]) then return redis.call('TTL', KEYS[2]) end
if redis.call('INCR', KEYS[1]) == 1 then redis.call('EXPIRE', KEYS[1], 3600) end
if redis.call('INCR', KEYS[2]) == 1 then redis.call('EXPIRE', KEYS[2], 86400) end
return -1
"""


class OfferRateLimited(Exception):
    def __init__(self, retry_after: int):
        self.retry_after = retry_after


class _PageBudget:
    def __init__(self):
        self.remaining = 2  # One Browse request and, if needed, one OAuth request.

    async def reserve(self) -> bool:
        if not self.remaining:
            return False
        self.remaining -= 1
        return True


def evaluate_offer(listing: Listing, request: SearchRequest, destination_zip: str) -> ListingResult:
    if destination_zip != request.destination_zip:
        listing = listing.model_copy(update={
            "shipping": None, "estimated_delivery_start": None, "estimated_delivery_end": None,
        })
    conditions = prefilter(listing, request)
    if request.item_condition != "any":
        condition_id = listing.attributes.get("condition_id")
        condition = "new" if condition_id == "1000" else "used" if condition_id == "3000" else None
        conditions.append(ConditionResult(
            name="item_condition",
            state="unresolved" if condition is None else "pass" if condition == request.item_condition else "fail",
            reason="item_condition_unclassified" if condition is None else "item_condition_compared",
        ))
    if any(window.minimum is not None or window.maximum is not None for window in request.sales_windows):
        conditions.append(ConditionResult(name="sales", state="unresolved", reason="history_unavailable"))
    return ListingResult(listing=listing, conditions=conditions, decision=combine_conditions(conditions))


def _page_key(request: SearchRequest, product: str, offset: int) -> str:
    return f"hunt:offers:v2:{request.marketplace}:{request.destination_zip}:{product}:{offset}"


class OfferService:
    def __init__(self, repository, cache):
        self.repository = repository
        self.cache = cache

    async def bulk_saved(self, request: SearchRequest, products: list[str], *, quota: EbayQuota | None = None):
        if not products:
            return {}
        cached = await self.cache.mget([_page_key(request, product, 0) for product in products])
        if quota is not None:
            await quota.record("offer_cache_hit", sum(page is not None for page in cached))
        grouped = {
            product: self.render_page(json.loads(page), request) if page is not None else {
                "offers": [], "has_more": False, "cached": False, "fetched_at": None,
            }
            for product, page in zip(products, cached, strict=True)
        }
        known = {key: {offer.listing.item_id for offer in page["offers"]} for key, page in grouped.items()}
        for saved in await self.repository.get_grouped(request.marketplace, products, fresh_since=offer_fresh_since()):
            page = grouped[saved.product_key]
            if saved.item_id not in known[saved.product_key]:
                page["offers"].append(evaluate_offer(
                    Listing.model_validate(saved.listing_json), request, saved.destination_zip,
                ))
                known[saved.product_key].add(saved.item_id)
            page.setdefault("saved_at", saved.observed_at)
        return grouped

    async def page(self, request: SearchRequest, product: str, offset: int, *, live: bool, client_id: UUID | None, account_id: str | None = None):
        quota = EbayQuota(self.cache, account_id)
        key = _page_key(request, product, offset)
        cached = await self.cache.get(key)
        if cached is not None:
            await quota.record("offer_cache_hit")
            return self.render_page(json.loads(cached), request)
        if not live:
            return {"offers": [], "has_more": False, "cached": False, "fetched_at": None}
        async with self.cache.lock(f"{key}:lock", timeout=90, blocking_timeout=20):
            cached = await self.cache.get(key)
            if cached is not None:
                await quota.record("offer_cache_hit")
                return self.render_page(json.loads(cached), request)
            return await self._fetch(request, product, offset, key, account_id or client_id, quota)

    async def _fetch(self, request, product, offset, key, principal, quota):
        app_id, secret = os.environ.get("EBAY_CLIENT_ID"), os.environ.get("EBAY_CLIENT_SECRET")
        if not app_id or not secret:
            raise EbayApiError("offer_lookup_unconfigured")
        retry_after = await self.cache.eval(
            RESERVE_LOOKUP, 2, f"hunt:offer-quota:browser:{principal or 'direct'}", "hunt:offer-quota:global",
            int(os.environ.get("HUNT_OFFER_BROWSER_HOURLY_LIMIT", "20")),
            int(os.environ.get("HUNT_OFFER_GLOBAL_DAILY_LIMIT", "200")),
        )
        if retry_after >= 0:
            raise OfferRateLimited(max(1, retry_after))
        async with EbayClient(
            client_id=app_id, client_secret=secret,
            marketplace=request.marketplace, destination_zip=request.destination_zip, quota=quota,
        ) as client:
            upstream = await client.search_product_offers(_PageBudget(), product, offset)
        rows = upstream.get("itemSummaries", [])
        if not isinstance(rows, list) or len(rows) > PAGE_SIZE:
            raise EbayApiError("upstream_invalid_response")
        listings = {}
        for row in rows:
            listing = _listing_from_summary(row)
            if listing is not None:
                # This page was queried by the exact catalog identifier.
                if "variant_price" not in listing.unresolved_fields:
                    listing.attributes["product_key"] = listing.attributes.get("product_key", product)
                listings.setdefault(listing.item_id, listing)
        observed_at = datetime.now(UTC)
        await self.repository.save(request, list(listings.values()), observed_at)
        page = {
            "listings": [listing.model_dump(mode="json") for listing in listings.values()],
            "has_more": bool(upstream.get("next")) and offset < MAX_OFFSET,
            "fetched_at": observed_at.isoformat(),
        }
        await self.cache.set(key, json.dumps(page), ex=CACHE_TTL)
        return self.render_page(page, request)

    @staticmethod
    def render_page(page, request):
        return {
            "offers": [evaluate_offer(Listing.model_validate(data), request, request.destination_zip)
                       for data in page["listings"]],
            "has_more": page["has_more"],
            "fetched_at": page["fetched_at"],
            "cached": True,
        }

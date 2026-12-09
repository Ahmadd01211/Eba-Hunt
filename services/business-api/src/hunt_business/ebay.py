"""Bounded eBay Browse and Taxonomy API client."""

from __future__ import annotations

import asyncio
import re
import time
from collections.abc import Callable
from decimal import Decimal
from typing import Any, Literal, Self
from urllib.parse import quote

import httpx

from hunt_business.quota import EbayQuota, QuotaError

BROWSE_MARKETPLACE_COUNTRIES = {"EBAY_US": "US", "EBAY_GB": "GB", "EBAY_CA": "CA", "EBAY_AU": "AU"}


def browse_marketplace_country(marketplace: str) -> str:
    country = BROWSE_MARKETPLACE_COUNTRIES.get(marketplace)
    if country is None:
        raise EbayApiError("unsupported_marketplace")
    return country


class ApiBudgetExhausted(RuntimeError):
    """The durable collection request budget has no remaining API calls."""


class EbayApiError(RuntimeError):
    """A sanitized upstream failure that never includes response bodies or credentials."""

    def __init__(self, reason_code: str):
        self.reason_code = reason_code
        super().__init__(reason_code)


def browse_delivery_filter(marketplace: str, destination_zip: str) -> str:
    country = browse_marketplace_country(marketplace)
    if not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9 -]{0,18}[A-Za-z0-9])?", destination_zip):
        raise EbayApiError("invalid_destination_postal_code")
    return f"deliveryCountry:{country},deliveryPostalCode:{destination_zip}"


def browse_search_filter(
    marketplace: str,
    destination_zip: str,
    *,
    min_price: Decimal | None = None,
    max_price: Decimal | None = None,
    currency: str | None = None,
    exclude_sellers: list[str] | None = None,
    item_condition: Literal["any", "new", "used"] = "any",
) -> str:
    filters = [browse_delivery_filter(marketplace, destination_zip)]
    if min_price is not None or max_price is not None:
        if currency is None or not re.fullmatch(r"[A-Z]{3}", currency):
            raise EbayApiError("invalid_price_currency")
        lower = format(min_price, "f") if min_price is not None else None
        upper = format(max_price, "f") if max_price is not None else None
        if lower is not None and upper is not None:
            price_range = f"[{lower}..{upper}]"
        elif lower is not None:
            price_range = f"[{lower}]"
        else:
            price_range = f"[..{upper}]"
        filters.extend((f"price:{price_range}", f"priceCurrency:{currency}"))
    if item_condition == "new":
        filters.append("conditionIds:{1000}")
    elif item_condition == "used":
        filters.append("conditions:{USED}")
    if exclude_sellers:
        if len(exclude_sellers) > 250 or len({seller.lower() for seller in exclude_sellers}) != len(
            exclude_sellers
        ):
            raise EbayApiError("invalid_seller_exclusions")
        if any(
            not seller
            or len(seller) > 100
            or any(character.isspace() or character in "|{}," for character in seller)
            for seller in exclude_sellers
        ):
            raise EbayApiError("invalid_seller_exclusions")
        filters.append(f"excludeSellers:{{{'|'.join(exclude_sellers)}}}")
    return ",".join(filters)


class ApiBudget:
    """Adapter from discovery to the repository's atomic, lease-fenced reservation."""

    def __init__(self, repository, job_id, owner: str, limit: int):
        if type(limit) is not int or limit < 1:
            raise ValueError("limit must be a positive integer")
        self.repository = repository
        self.job_id = job_id
        self.owner = owner
        self.limit = limit
        self.requests_used = 0

    async def reserve(self) -> bool:
        reserved = await self.repository.reserve_api_call(self.job_id, self.limit, owner=self.owner)
        if reserved:
            self.requests_used += 1
        return reserved


class EbayClient:
    """A request-budgeted API client with an in-memory, expiry-aware app token."""

    api_root = "https://api.ebay.com"

    def __init__(
        self,
        *,
        client_id: str,
        client_secret: str,
        marketplace: str,
        destination_zip: str,
        transport: httpx.AsyncBaseTransport | None = None,
        quota: EbayQuota | None = None,
        monotonic: Callable[[], float] = time.monotonic,
    ):
        if not client_id or not client_secret:
            raise ValueError("eBay application credentials are required")
        self._client_id = client_id
        self._client_secret = client_secret
        self.marketplace = marketplace
        self.destination_zip = destination_zip
        self._transport = transport
        self._quota = quota
        self._monotonic = monotonic
        self._token: str | None = None
        self._token_expires_at = 0.0
        self._token_lock = asyncio.Lock()
        self._http: httpx.AsyncClient | None = None

    async def __aenter__(self) -> Self:
        self._http = httpx.AsyncClient(
            base_url=self.api_root,
            transport=self._transport,
            timeout=httpx.Timeout(10.0),
            follow_redirects=False,
        )
        return self

    async def __aexit__(self, *_exc_info) -> None:
        if self._http is not None:
            await self._http.aclose()
            self._http = None

    async def category_tree_id(self, budget) -> str:
        body = await self._api_json(
            budget,
            "GET",
            "/commerce/taxonomy/v1/get_default_category_tree_id",
            params={"marketplace_id": self.marketplace},
        )
        tree_id = body.get("categoryTreeId")
        if not isinstance(tree_id, str) or not tree_id.isdecimal():
            raise EbayApiError("invalid_category_tree")
        return tree_id

    async def category_subtree(self, budget, tree_id: str, category_id: str) -> dict[str, Any]:
        body = await self._api_json(
            budget,
            "GET",
            f"/commerce/taxonomy/v1/category_tree/{quote(tree_id, safe='')}/get_category_subtree",
            params={"category_id": category_id},
        )
        root = body.get("categorySubtreeNode")
        if not isinstance(root, dict):
            raise EbayApiError("taxonomy_missing_root")
        return root

    async def category_tree(self, budget, tree_id: str) -> dict[str, Any]:
        """Return the provider taxonomy tree for the API's category-picker endpoint."""
        return await self._api_json(
            budget,
            "GET",
            f"/commerce/taxonomy/v1/category_tree/{quote(tree_id, safe='')}",
            params={},
        )

    async def search_category(
        self,
        budget,
        category_id: str,
        limit: int,
        offset: int,
        *,
        min_price: Decimal | None = None,
        max_price: Decimal | None = None,
        currency: str | None = None,
        exclude_sellers: list[str] | None = None,
        item_condition: Literal["any", "new", "used"] = "any",
    ):
        search_filter = browse_search_filter(
            self.marketplace,
            self.destination_zip,
            min_price=min_price,
            max_price=max_price,
            currency=currency,
            exclude_sellers=exclude_sellers,
            item_condition=item_condition,
        )
        return await self._api_json(
            budget,
            "GET",
            "/buy/browse/v1/item_summary/search",
            params={
                "category_ids": category_id,
                "limit": limit,
                "offset": offset,
                "filter": search_filter,
            },
        )

    async def search_product_offers(self, budget, product: str, offset: int = 0):
        kind, identifier = product.split(":", 1)
        return await self._api_json(
            budget,
            "GET",
            "/buy/browse/v1/item_summary/search",
            params={
                kind: identifier,
                "limit": 50,
                "offset": offset,
                "filter": browse_delivery_filter(self.marketplace, self.destination_zip),
            },
        )

    async def item_details(self, budget, item_id: str):
        return await self._api_json(
            budget, "GET", f"/buy/browse/v1/item/{quote(item_id, safe='')}", params={}
        )

    async def _api_json(
        self,
        budget,
        method: str,
        path: str,
        *,
        params: dict[str, str | int],
        authenticated: bool = True,
    ) -> dict[str, Any]:
        if self._http is None:
            raise RuntimeError("EbayClient must be used as an async context manager")
        headers: dict[str, str] = {}
        if authenticated:
            token = await self._application_token(budget)
            headers = {
                "Authorization": f"Bearer {token}",
                "X-EBAY-C-MARKETPLACE-ID": self.marketplace,
            }
            country = BROWSE_MARKETPLACE_COUNTRIES.get(self.marketplace)
            if country is not None:
                headers["X-EBAY-C-ENDUSERCTX"] = "contextualLocation=" + quote(
                    f"country={country},zip={self.destination_zip}", safe=""
                )
        if not await budget.reserve():
            raise ApiBudgetExhausted("api_budget_exhausted")
        await self._reserve_shared_quota()
        try:
            response = await self._http.request(method, path, params=params, headers=headers)
        except httpx.HTTPError:
            raise EbayApiError("upstream_network_error") from None
        if response.status_code == 429:
            if self._quota is not None:
                await self._quota.record("upstream_rate_limit")
            raise EbayApiError("upstream_rate_limited")
        if response.status_code in (401, 403):
            raise EbayApiError("upstream_access_denied")
        if response.status_code != 200:
            raise EbayApiError(f"upstream_http_{response.status_code}")
        try:
            body = response.json()
        except ValueError:
            raise EbayApiError("upstream_invalid_json") from None
        if not isinstance(body, dict) or body.get("errors"):
            raise EbayApiError("upstream_invalid_response")
        return body

    async def _reserve_shared_quota(self) -> None:
        if self._quota is None:
            return
        try:
            await self._quota.reserve()
        except QuotaError as error:
            await self._quota.record(str(error))
            raise EbayApiError(str(error)) from None

    async def _application_token(self, budget) -> str:
        async with self._token_lock:
            if self._token and self._monotonic() < self._token_expires_at - 60:
                return self._token
            if self._http is None:
                raise RuntimeError("EbayClient must be used as an async context manager")
            if not await budget.reserve():
                raise ApiBudgetExhausted("api_budget_exhausted")
            await self._reserve_shared_quota()
            try:
                response = await self._http.post(
                    "/identity/v1/oauth2/token",
                    auth=(self._client_id, self._client_secret),
                    data={
                        "grant_type": "client_credentials",
                        "scope": "https://api.ebay.com/oauth/api_scope",
                    },
                    headers={"Content-Type": "application/x-www-form-urlencoded"},
                )
            except httpx.HTTPError:
                raise EbayApiError("oauth_network_error") from None
            if response.status_code != 200:
                raise EbayApiError(
                    "oauth_denied" if response.status_code in (401, 403) else "oauth_failed"
                )
            try:
                body = response.json()
                token = body.get("access_token")
                expires_in = body.get("expires_in")
            except (ValueError, AttributeError):
                raise EbayApiError("oauth_invalid_response") from None
            if (
                not isinstance(token, str)
                or not token
                or type(expires_in) is not int
                or expires_in <= 0
            ):
                raise EbayApiError("oauth_invalid_response")
            self._token = token
            self._token_expires_at = self._monotonic() + expires_in
            return token

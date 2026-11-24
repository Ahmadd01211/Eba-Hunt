"""Bounded category-leaf discovery with an explicit partial-result record."""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from typing import Any
from urllib.parse import parse_qs, urlsplit

from hunt_contracts.models import Listing, SearchRequest
from pydantic import ValidationError

from hunt_business.ebay import ApiBudgetExhausted, EbayApiError, EbayClient, browse_search_filter

PAGE_SIZE = 200
MAX_RESULTS_PER_CATEGORY = 10_000
MAX_TAXONOMY_NODES = 10_000
MAX_LEAF_CATEGORIES = 100
BROWSE_SEARCH_PATH = "/buy/browse/v1/item_summary/search"


@dataclass
class DiscoveryResult:
    listings: list[Listing] = field(default_factory=list)
    truncated: bool = False
    reason_codes: list[str] = field(default_factory=list)
    categories_scanned: list[str] = field(default_factory=list)
    requests_used: int = 0


async def discover(request: SearchRequest, budget, client: EbayClient) -> DiscoveryResult:
    """Discover unique items in taxonomy leaves under the request's atomic call budget."""
    # Browse search defaults to listings that offer FIXED_PRICE; auctions-only items need a
    # separate documented filter decision and are intentionally not implied by this MVP slice.
    result = DiscoveryResult(reason_codes=["scope_fixed_price_only"])
    seen: set[str] = set()
    request_budget = _RequestBudget(budget, request.max_api_calls)

    def stop(reason: str) -> None:
        result.truncated = True
        if reason not in result.reason_codes:
            result.reason_codes.append(reason)

    try:
        expected_filter = browse_search_filter(
            request.marketplace,
            request.destination_zip,
            min_price=request.min_price,
            max_price=request.max_price,
            currency=request.currency,
            exclude_sellers=request.exclude_sellers,
        )
    except EbayApiError as error:
        stop(error.reason_code)
        return result

    try:
        tree_id = await client.category_tree_id(request_budget)
        root = await client.category_subtree(request_budget, tree_id, request.category_id)
        leaves = _leaf_ids(root, stop)
        for category_id in leaves:
            result.categories_scanned.append(category_id)
            offset = 0
            page_size = min(PAGE_SIZE, request.candidate_depth)
            while offset < MAX_RESULTS_PER_CATEGORY:
                if len(seen) >= request.candidate_depth:
                    stop("candidate_depth_reached")
                    break
                page = await client.search_category(
                    request_budget,
                    category_id,
                    page_size,
                    offset,
                    min_price=request.min_price,
                    max_price=request.max_price,
                    currency=request.currency,
                    exclude_sellers=request.exclude_sellers,
                )
                rows = page.get("itemSummaries")
                if (
                    not isinstance(rows, list)
                    or type(page.get("limit")) is not int
                    or type(page.get("offset")) is not int
                    or page["limit"] != page_size
                    or page["offset"] != offset
                    or len(rows) > page_size
                ):
                    stop("search_response_incomplete")
                    break
                try:
                    next_offset = _continuation_offset(
                        page.get("next"),
                        category_id=category_id,
                        limit=page_size,
                        offset=offset,
                        expected_filter=expected_filter,
                    )
                except (TypeError, ValueError):
                    stop("pagination_inconsistent")
                    break

                for row in rows:
                    listing = _listing_from_summary(row)
                    if listing is None:
                        stop("listing_fields_incomplete")
                        continue
                    if listing.item_id not in seen:
                        seen.add(listing.item_id)
                        result.listings.append(listing)
                        if len(seen) >= request.candidate_depth:
                            stop("candidate_depth_reached")
                            break
                if len(seen) >= request.candidate_depth:
                    break
                if next_offset is None:
                    if offset + len(rows) >= MAX_RESULTS_PER_CATEGORY:
                        stop("source_result_cap")
                    break
                if next_offset >= MAX_RESULTS_PER_CATEGORY:
                    stop("source_result_cap")
                    break
                offset = next_offset
            else:
                if offset >= MAX_RESULTS_PER_CATEGORY:
                    stop("source_result_cap")
            if len(seen) >= request.candidate_depth:
                break
    except ApiBudgetExhausted:
        stop("api_budget_exhausted")
    except EbayApiError as error:
        stop(error.reason_code)
    result.requests_used = request_budget.requests_used
    return result


class _RequestBudget:
    """Apply the saved request cap even if a caller supplies a broader budget adapter."""

    def __init__(self, parent, limit: int):
        self.parent = parent
        self.limit = limit
        self.requests_used = 0

    async def reserve(self) -> bool:
        if self.requests_used >= self.limit:
            return False
        if not await self.parent.reserve():
            return False
        self.requests_used += 1
        return True


def _leaf_ids(root: dict[str, Any], stop) -> list[str]:
    leaves: list[str] = []
    visited: set[str] = set()
    stack = [root]
    while stack:
        if len(visited) >= MAX_TAXONOMY_NODES:
            stop("taxonomy_node_limit")
            break
        node = stack.pop()
        category = node.get("category") if isinstance(node, dict) else None
        category_id = category.get("categoryId") if isinstance(category, dict) else None
        if not isinstance(category_id, str) or not category_id.isdecimal():
            stop("taxonomy_invalid_node")
            break
        if category_id in visited:
            stop("taxonomy_cycle_or_duplicate")
            break
        visited.add(category_id)
        if node.get("leafCategoryTreeNode") is True:
            leaves.append(category_id)
            if len(leaves) >= MAX_LEAF_CATEGORIES:
                if stack:
                    stop("category_limit")
                break
            continue
        children = node.get("childCategoryTreeNodes")
        if not isinstance(children, list) or not children:
            stop("taxonomy_unproven_leaf")
            break
        stack.extend(reversed(children))
    return leaves


def _continuation_offset(
    next_link: object,
    *,
    category_id: str,
    limit: int,
    offset: int,
    expected_filter: str,
) -> int | None:
    """Validate eBay's continuation before reissuing it through the fixed API client."""
    if next_link is None or next_link == "":
        return None
    if not isinstance(next_link, str):
        raise TypeError("invalid continuation")
    try:
        parsed = urlsplit(next_link)
        if parsed.username or parsed.password or parsed.fragment:
            raise ValueError("unsafe continuation URL")
        if parsed.scheme or parsed.netloc:
            if parsed.scheme != "https" or parsed.hostname != "api.ebay.com":
                raise ValueError("continuation host is not the Browse API")
            if parsed.port not in (None, 443):
                raise ValueError("unexpected continuation port")
        if parsed.path != BROWSE_SEARCH_PATH:
            raise ValueError("unexpected continuation path")
        query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True)
    except (ValueError, UnicodeError):
        raise ValueError("invalid continuation URL") from None
    if not {"category_ids", "limit", "offset"}.issubset(query) or set(query) - {
        "category_ids",
        "limit",
        "offset",
        "filter",
    }:
        raise ValueError("unexpected continuation parameters")
    if any(len(values) != 1 for values in query.values()):
        raise ValueError("duplicate continuation parameters")
    if query["category_ids"][0] != category_id or query["limit"][0] != str(limit):
        raise ValueError("continuation does not match the active query")
    if "filter" in query and query["filter"][0] != expected_filter:
        raise ValueError("continuation delivery filter does not match the active query")
    value = query["offset"][0]
    if not value.isdecimal():
        raise ValueError("invalid continuation offset")
    next_offset = int(value)
    if next_offset != offset + limit or next_offset <= offset or next_offset % limit != 0:
        raise ValueError("unaligned continuation offset")
    return next_offset


def _listing_from_summary(row: object) -> Listing | None:
    if not isinstance(row, dict):
        return None
    rest_item_id = row.get("itemId")
    parent_from_rest: str | None = None
    variation_id: str | None = None
    if isinstance(rest_item_id, str):
        parts = rest_item_id.split("|")
        if len(parts) == 3 and parts[0] == "v1" and parts[1].isdecimal() and parts[2]:
            parent_from_rest, variation_id = parts[1], parts[2]
    legacy_item_id = row.get("legacyItemId")
    if legacy_item_id is not None and (
        not isinstance(legacy_item_id, str) or not legacy_item_id.isdecimal()
    ):
        return None
    if parent_from_rest and legacy_item_id and parent_from_rest != legacy_item_id:
        return None
    item_id = legacy_item_id or parent_from_rest
    if not isinstance(item_id, str) or not item_id.isdecimal():
        return None
    title = row.get("title")
    url = row.get("itemWebUrl")
    if not isinstance(title, str) or not title.strip() or not isinstance(url, str):
        return None

    price = row.get("price")
    amount: Decimal | None = None
    currency: str | None = None
    unresolved: list[str] = []
    if isinstance(price, dict):
        value = price.get("value")
        code = price.get("currency")
        if isinstance(code, str) and code.isalpha() and len(code) == 3:
            currency = code.upper()
        else:
            unresolved.append("currency")
        if isinstance(value, str):
            try:
                parsed = Decimal(value)
                if parsed.is_finite() and parsed >= 0:
                    amount = parsed
                else:
                    unresolved.append("price")
            except InvalidOperation:
                unresolved.append("price")
        else:
            unresolved.append("price")
    else:
        unresolved.append("price")

    variant_specific = variation_id != "0"
    if variant_specific:
        amount = None
        unresolved.extend(["price", "variant_price"])
    shipping, shipping_unresolved = _shipping_from_summary(
        row, currency, variant_specific=variant_specific
    )
    if shipping_unresolved:
        unresolved.append("shipping")
    try:
        return Listing(
            item_id=item_id,
            title=title.strip(),
            url=url,
            price=amount,
            shipping=shipping,
            currency=currency,
            unresolved_fields=unresolved,
        )
    except ValidationError:
        return None


def _shipping_from_summary(
    row: dict[str, Any], currency: str | None, *, variant_specific: bool
) -> tuple[Decimal | None, bool]:
    if variant_specific or currency is None:
        return None, True
    options = row.get("shippingOptions")
    if not isinstance(options, list) or not options:
        return None, True
    costs: set[tuple[Decimal, str]] = set()
    for option in options:
        cost = option.get("shippingCost") if isinstance(option, dict) else None
        value = cost.get("value") if isinstance(cost, dict) else None
        code = cost.get("currency") if isinstance(cost, dict) else None
        if not isinstance(value, str) or not isinstance(code, str):
            return None, True
        if not code.isalpha() or len(code) != 3:
            return None, True
        try:
            amount = Decimal(value)
        except InvalidOperation:
            return None, True
        if not amount.is_finite() or amount < 0 or code.upper() != currency:
            return None, True
        costs.add((amount, code.upper()))
    if len(costs) != 1:
        return None, True
    return next(iter(costs))[0], False

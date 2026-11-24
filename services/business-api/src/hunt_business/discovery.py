"""Bounded category-leaf discovery with an explicit partial-result record."""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from typing import Any

from hunt_contracts.models import Listing, SearchRequest
from pydantic import ValidationError

from hunt_business.ebay import ApiBudgetExhausted, EbayApiError, EbayClient

PAGE_SIZE = 200
MAX_RESULTS_PER_CATEGORY = 10_000
MAX_TAXONOMY_NODES = 10_000
MAX_LEAF_CATEGORIES = 100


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
                page = await client.search_category(request_budget, category_id, page_size, offset)
                rows = page.get("itemSummaries")
                total = page.get("total")
                if not isinstance(rows, list) or type(total) is not int or total < 0:
                    stop("search_response_incomplete")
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
                next_offset = offset + len(rows)
                if next_offset >= total:
                    if (
                        total >= MAX_RESULTS_PER_CATEGORY
                        and next_offset >= MAX_RESULTS_PER_CATEGORY
                    ):
                        stop("source_result_cap")
                    break
                if len(rows) != page_size:
                    stop("pagination_inconsistent")
                    break
                next_offset = offset + page_size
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


def _listing_from_summary(row: object) -> Listing | None:
    if not isinstance(row, dict):
        return None
    item_id = row.get("legacyItemId")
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
        if isinstance(value, str) and isinstance(code, str) and code.isalpha() and len(code) == 3:
            try:
                parsed = Decimal(value)
                if parsed.is_finite() and parsed >= 0:
                    amount = parsed
                    currency = code.upper()
                else:
                    unresolved.append("price")
            except InvalidOperation:
                unresolved.append("price")
        else:
            unresolved.append("price")
    else:
        unresolved.append("price")
    try:
        return Listing(
            item_id=item_id,
            title=title.strip(),
            url=url,
            price=amount,
            currency=currency,
            unresolved_fields=unresolved,
        )
    except ValidationError:
        return None

from dataclasses import dataclass, field
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation
from urllib.parse import quote

import httpx


@dataclass
class ProbeConfig:
    client_id: str = field(repr=False, default="")
    client_secret: str = field(repr=False, default="")
    category_id: str = "200"
    marketplace: str = "EBAY_US"
    destination_zip: str = "10001"
    max_categories: int = 5
    max_pages_per_category: int = 2
    max_total_calls: int = 12
    page_size: int = 2
    max_taxonomy_nodes: int = 10000
    candidate_depth: int = 4

    def __post_init__(self):
        for name in (
            "max_categories",
            "max_pages_per_category",
            "max_total_calls",
            "page_size",
            "max_taxonomy_nodes",
            "candidate_depth",
        ):
            if type(getattr(self, name)) is not int or getattr(self, name) <= 0:
                raise ValueError(f"{name} must be a positive integer")
        if self.page_size > 200:
            raise ValueError("page_size cannot exceed 200")
        if not self.category_id.isdecimal():
            raise ValueError("category_id must be numeric")


class ProbeStopped(Exception):
    pass


async def run_api_probe(config: ProbeConfig, transport: httpx.AsyncBaseTransport, clock=None):
    """Bounded diagnostic only: no retries, no claim of quota or history verification."""
    report = {
        "status": "blocked",
        "request_count": 0,
        "items": [],
        "reason_codes": [],
        "capabilities": {},
        "category_ids": [],
        "discovery": False,
        "enrichment": False,
        "quota_verified": False,
        "truncated": False,
        "marketplace": config.marketplace,
        "captured_at": datetime.now(UTC).isoformat(),
        "calls": [],
    }
    async with httpx.AsyncClient(transport=transport, timeout=15, follow_redirects=False) as client:

        async def call(method, path, **kwargs):
            if report["request_count"] >= config.max_total_calls:
                raise ProbeStopped("budget_exhausted")
            report["request_count"] += 1
            try:
                response = await client.request(method, "https://api.ebay.com" + path, **kwargs)
            except httpx.HTTPError:
                raise ProbeStopped("network_error") from None
            report["calls"].append({"path": path, "status": response.status_code})
            if response.status_code == 429:
                # Do not re-request throttled APIs during the feasibility probe.
                raise ProbeStopped("rate_limited")
            if response.status_code in (401, 403):
                if path == "/identity/v1/oauth2/token":
                    try:
                        error = response.json().get("error")
                    except (ValueError, AttributeError):
                        error = None
                    if error in (
                        "invalid_client",
                        "invalid_scope",
                        "unauthorized_client",
                        "invalid_request",
                        "unsupported_grant_type",
                    ):
                        report["oauth_error"] = error
                raise ProbeStopped("access_denied")
            if response.status_code != 200:
                raise ProbeStopped(f"http_{response.status_code}")
            try:
                data = response.json()
            except ValueError:
                raise ProbeStopped("invalid_json") from None
            if not isinstance(data, dict) or data.get("errors"):
                raise ProbeStopped("invalid_api_response")
            return data

        try:
            auth = await call(
                "POST",
                "/identity/v1/oauth2/token",
                auth=(config.client_id, config.client_secret),
                data={
                    "grant_type": "client_credentials",
                    "scope": "https://api.ebay.com/oauth/api_scope",
                },
            )
            token = auth.get("access_token")
            if not token:
                raise ProbeStopped("missing_application_token")
            headers = {
                "Authorization": f"Bearer {token}",
                "X-EBAY-C-MARKETPLACE-ID": config.marketplace,
                "X-EBAY-C-ENDUSERCTX": "contextualLocation="
                + quote("country=US,zip=" + config.destination_zip, safe=""),
            }
            tree = await call(
                "GET",
                "/commerce/taxonomy/v1/get_default_category_tree_id",
                params={"marketplace_id": config.marketplace},
                headers=headers,
            )
            tree_id = tree.get("categoryTreeId")
            if not isinstance(tree_id, str) or not tree_id.isdecimal():
                raise ProbeStopped("invalid_category_tree")
            subtree = await call(
                "GET",
                f"/commerce/taxonomy/v1/category_tree/{tree_id}/get_category_subtree",
                params={"category_id": config.category_id},
                headers=headers,
            )
            root = subtree.get("categorySubtreeNode")
            if not isinstance(root, dict):
                raise ProbeStopped("taxonomy_missing_root")
            stack, visited, leaves = [root], set(), []
            while stack:
                if len(visited) >= config.max_taxonomy_nodes:
                    report["reason_codes"].append("taxonomy_node_limit")
                    report["truncated"] = True
                    break
                node = stack.pop()
                if not isinstance(node, dict) or not isinstance(node.get("category"), dict):
                    raise ProbeStopped("taxonomy_invalid_node")
                category = node["category"].get("categoryId")
                if not isinstance(category, str) or not category.isdecimal():
                    raise ProbeStopped("taxonomy_invalid_node")
                if category in visited:
                    raise ProbeStopped("taxonomy_cycle_or_duplicate")
                visited.add(category)
                if node.get("leafCategoryTreeNode") is True:
                    leaves.append(category)
                    if len(leaves) >= config.max_categories:
                        if stack:
                            report["reason_codes"].append("category_limit")
                            report["truncated"] = True
                        break
                else:
                    children = node.get("childCategoryTreeNodes")
                    if not isinstance(children, list) or not children:
                        raise ProbeStopped("taxonomy_unproven_leaf")
                    stack.extend(reversed(children))
            report["category_ids"] = leaves
            items = {}
            for category in leaves:
                for page in range(config.max_pages_per_category):
                    data = await call(
                        "GET",
                        "/buy/browse/v1/item_summary/search",
                        headers=headers,
                        params={
                            "category_ids": category,
                            "limit": config.page_size,
                            "offset": page * config.page_size,
                        },
                    )
                    rows = data.get("itemSummaries", [])
                    if not isinstance(rows, list):
                        raise ProbeStopped("invalid_search_rows")
                    for item in rows:
                        if not isinstance(item, dict):
                            raise ProbeStopped("invalid_search_row")
                        item_id = item.get("itemId")
                        if not isinstance(item_id, str) or not item_id:
                            raise ProbeStopped("missing_item_identity")
                        if item_id not in items:
                            items[item_id] = {"item_id": item_id, "category_id": category}
                            report["items"] = list(items.values())
                            report["discovery"] = True
                        if len(items) >= config.candidate_depth:
                            break
                    report["items"] = list(items.values())
                    report["discovery"] = bool(items)
                    if not data.get("next"):
                        total = data.get("total")
                        if isinstance(total, int) and total > page * config.page_size + len(rows):
                            report["truncated"] = True
                            report["reason_codes"].append("pagination_inconsistent")
                    if len(items) >= config.candidate_depth or not data.get("next"):
                        break
                    if page + 1 == config.max_pages_per_category:
                        report["truncated"] = True
                        report["reason_codes"].append("page_limit")
                if len(items) >= config.candidate_depth:
                    report["truncated"] = True
                    report["reason_codes"].append("candidate_depth_reached")
                    break
            report["discovery"] = bool(items)
            if items:
                # One independently charged enrichment proves field availability, not universality.
                first = report["items"][0]
                detail = await call(
                    "GET",
                    "/buy/browse/v1/item/" + quote(first["item_id"], safe=""),
                    headers=headers,
                )
                if detail.get("itemId") != first["item_id"]:
                    raise ProbeStopped("enrichment_identity_mismatch")
                report["enrichment"] = True
                for field_name in (
                    "price",
                    "shippingOptions",
                    "localizedAspects",
                    "seller",
                    "estimatedAvailabilities",
                ):
                    report["capabilities"][field_name] = (
                        "observed" if bool(detail.get(field_name)) else "not_observed"
                    )
                price = detail.get("price")
                valid_price = False
                if isinstance(price, dict) and isinstance(price.get("currency"), str):
                    try:
                        amount = Decimal(str(price.get("value", "")))
                        valid_price = (
                            amount.is_finite()
                            and amount >= 0
                            and len(price["currency"]) == 3
                            and price["currency"].isalpha()
                        )
                    except InvalidOperation:
                        pass
                report["capabilities"]["price"] = "observed" if valid_price else "not_observed"
                legacy = detail.get("legacyItemId")
                if isinstance(legacy, str) and legacy.isdecimal():
                    first["legacy_item_id"] = legacy
                report["status"] = "observed"
            else:
                report["reason_codes"].append("no_candidates_observed")
        except ProbeStopped as exc:
            report["reason_codes"].append(str(exc))
            report["truncated"] = True
    return report

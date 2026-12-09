"""Truthful basic item-price and currency checks for discovered listings."""

from datetime import date, timedelta
from decimal import Decimal

from hunt_contracts.models import ConditionResult, Listing, SearchRequest


def prefilter(
    listing: Listing, request: SearchRequest, *, today: date | None = None
) -> list[ConditionResult]:
    results: list[ConditionResult] = []
    if listing.currency is None:
        results.append(
            ConditionResult(name="currency", state="unresolved", reason="missing_currency")
        )
        comparable = False
    elif listing.currency != request.currency:
        results.append(
            ConditionResult(name="currency", state="unresolved", reason="currency_mismatch")
        )
        comparable = False
    else:
        results.append(ConditionResult(name="currency", state="pass", reason="currency_matches"))
        comparable = True

    if request.min_price is not None:
        results.append(
            _bound_result(
                "minimum_price",
                listing.price,
                request.min_price,
                lower=True,
                comparable=comparable,
                variation_price="variant_price" in listing.unresolved_fields,
            )
        )
    if request.max_price is not None:
        results.append(
            _bound_result(
                "maximum_price",
                listing.price,
                request.max_price,
                lower=False,
                comparable=comparable,
                variation_price="variant_price" in listing.unresolved_fields,
            )
        )
    if request.delivery_days is not None and request.delivery_operator is not None:
        results.append(
            _delivery_days_result(
                listing,
                request.delivery_days,
                request.delivery_operator,
                today=today or date.today(),
            )
        )
    if request.minimum_seller_score is not None:
        score = listing.seller_score
        threshold = request.minimum_seller_score
        passes = (
            score is not None
            and {
                "gte": score >= threshold if score is not None else False,
                "lte": score <= threshold if score is not None else False,
                "gt": score > threshold if score is not None else False,
                "lt": score < threshold if score is not None else False,
            }[request.seller_score_operator]
        )
        results.append(
            ConditionResult(
                name="seller_score",
                state="unresolved" if score is None else "pass" if passes else "fail",
                reason="missing_seller_score" if score is None else "seller_score_compared",
            )
        )
    if request.brand_filter != "any":
        brand = (listing.brand or "").strip().casefold()
        known = bool(brand) and brand not in {"unknown", "does not apply", "n/a"}
        matches = (brand == "unbranded") == (request.brand_filter == "unbranded")
        results.append(
            ConditionResult(
                name="brand",
                state="unresolved" if not known else "pass" if matches else "fail",
                reason="missing_brand" if not known else "brand_compared",
            )
        )
    for name, actual, included, excluded in [
        ("seller_list", listing.seller_username, request.include_sellers, request.exclude_sellers),
        ("brand_list", listing.brand, request.include_brands, request.exclude_brands),
    ]:
        if not included and not excluded:
            continue
        value = (actual or "").strip().casefold()
        known = bool(value) and value not in {"unknown", "n/a", "does not apply"}
        passes = value not in {x.casefold() for x in excluded} and (
            not included or value in {x.casefold() for x in included}
        )
        results.append(
            ConditionResult(
                name=name,
                state="unresolved" if not known else "pass" if passes else "fail",
                reason="missing_" + name if not known else name + "_compared",
            )
        )
    return results


def _bound_result(
    name: str,
    price: Decimal | None,
    bound: Decimal,
    *,
    lower: bool,
    comparable: bool,
    variation_price: bool,
) -> ConditionResult:
    if not comparable:
        return ConditionResult(name=name, state="unresolved", reason="currency_not_comparable")
    if variation_price:
        return ConditionResult(name=name, state="unresolved", reason="price_varies_by_option")
    if price is None:
        return ConditionResult(name=name, state="unresolved", reason="missing_price")
    passes = price >= bound if lower else price <= bound
    if passes:
        return ConditionResult(name=name, state="pass", reason="inclusive_price_bound_met")
    return ConditionResult(
        name=name, state="fail", reason="price_below_minimum" if lower else "price_above_maximum"
    )


def _delivery_days_result(
    listing: Listing, days: int, operator: str, *, today: date
) -> ConditionResult:
    if listing.estimated_delivery_end is None:
        return ConditionResult(
            name="delivery_window", state="unresolved", reason="missing_estimated_delivery_end"
        )
    threshold = today + timedelta(days=days)
    passes = (
        listing.estimated_delivery_end > threshold
        if operator == "gt"
        else listing.estimated_delivery_end <= threshold
    )
    if passes:
        return ConditionResult(
            name="delivery_window",
            state="pass",
            reason="estimated_delivery_more_than_days"
            if operator == "gt"
            else "estimated_delivery_within_days",
        )
    return ConditionResult(
        name="delivery_window",
        state="fail",
        reason="estimated_delivery_not_more_than_days"
        if operator == "gt"
        else "estimated_delivery_more_than_days",
    )

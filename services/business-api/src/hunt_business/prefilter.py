"""Truthful basic item-price and currency checks for discovered listings."""

from decimal import Decimal

from hunt_contracts.models import ConditionResult, Listing, SearchRequest


def prefilter(listing: Listing, request: SearchRequest) -> list[ConditionResult]:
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
) -> ConditionResult:
    if not comparable:
        return ConditionResult(name=name, state="unresolved", reason="currency_not_comparable")
    if price is None:
        return ConditionResult(name=name, state="unresolved", reason="missing_price")
    passes = price >= bound if lower else price <= bound
    if passes:
        return ConditionResult(name=name, state="pass", reason="inclusive_price_bound_met")
    return ConditionResult(
        name=name, state="fail", reason="price_below_minimum" if lower else "price_above_maximum"
    )

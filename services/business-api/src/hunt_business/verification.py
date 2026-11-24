"""Three-state sales verification from bounded history evidence."""

from typing import Literal

from hunt_contracts.models import ConditionResult, WindowEvidence


def evaluate_sales(
    evidence: WindowEvidence,
    minimum: int | None,
    maximum: int | None,
) -> list[ConditionResult]:
    """Evaluate requested sales bounds without turning partial data into a total."""
    for name, bound in (("minimum", minimum), ("maximum", maximum)):
        if bound is not None and (type(bound) is not int or bound < 0):
            raise ValueError(f"{name} must be a non-negative integer or None")
    if minimum is not None and maximum is not None and minimum > maximum:
        raise ValueError("minimum cannot exceed maximum")
    if minimum is None and maximum is None:
        return []

    usable = evidence.trustworthy and evidence.observed_units is not None
    observed = evidence.observed_units
    results: list[ConditionResult] = []

    if minimum is not None:
        if not usable:
            state, reason = "unresolved", "sales evidence is missing or untrustworthy"
        elif observed >= minimum:
            state, reason = "pass", "observed trustworthy units meet the minimum"
        elif evidence.complete:
            state, reason = "fail", "complete trustworthy units are below the minimum"
        else:
            state, reason = "unresolved", "partial units do not prove the minimum"
        results.append(ConditionResult(name="sales_minimum", state=state, reason=reason))

    if maximum is not None:
        if not usable:
            state, reason = "unresolved", "sales evidence is missing or untrustworthy"
        elif observed > maximum:
            state, reason = "fail", "observed trustworthy units exceed the maximum"
        elif evidence.complete:
            state, reason = "pass", "complete trustworthy units are within the maximum"
        else:
            state, reason = "unresolved", "partial units do not prove the maximum"
        results.append(ConditionResult(name="sales_maximum", state=state, reason=reason))

    return results


def combine_conditions(
    conditions: list[ConditionResult],
) -> Literal["verified_match", "rejected", "unverified"]:
    """Combine enabled AND conditions; a decisive failure rejects the candidate."""
    if not conditions:
        raise ValueError("at least one enabled condition is required")
    states = {condition.state for condition in conditions}
    if "fail" in states:
        return "rejected"
    if "unresolved" in states:
        return "unverified"
    return "verified_match"

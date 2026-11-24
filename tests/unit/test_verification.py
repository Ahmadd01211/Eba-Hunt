from datetime import UTC, datetime, timedelta

import pytest
from hunt_business.verification import combine_conditions, evaluate_sales
from hunt_contracts.models import ConditionResult, WindowEvidence


def evidence(units: int | None, *, complete: bool, trustworthy: bool = True, days: int = 30):
    end = datetime(2026, 11, 24, tzinfo=UTC)
    return WindowEvidence(
        start=end - timedelta(days=days),
        end=end,
        observed_units=units,
        complete=complete,
        trustworthy=trustworthy,
    )


@pytest.mark.parametrize(
    ("units", "complete", "minimum", "maximum", "expected"),
    [
        (27, False, 20, None, ["pass"]),
        (12, False, 20, None, ["unresolved"]),
        (27, False, None, 20, ["fail"]),
        (12, False, None, 20, ["unresolved"]),
        (12, True, None, 20, ["pass"]),
        (12, True, 20, None, ["fail"]),
        (20, True, 20, 20, ["pass", "pass"]),
        (20, False, 20, 20, ["pass", "unresolved"]),
    ],
)
def test_sales_bounds_respect_partial_and_complete_evidence(
    units, complete, minimum, maximum, expected
):
    sales_evidence = evidence(units, complete=complete)
    result = evaluate_sales(sales_evidence, minimum=minimum, maximum=maximum)

    assert [condition.state for condition in result] == expected
    if not complete and minimum is not None and units >= minimum:
        assert result[0].state == "pass"
        assert sales_evidence.complete is False


@pytest.mark.parametrize(
    "sales_evidence",
    [
        evidence(None, complete=False, trustworthy=False),
        evidence(100, complete=False, trustworthy=False),
    ],
)
def test_null_or_untrustworthy_observations_never_prove_sales_bounds(sales_evidence):
    result = evaluate_sales(sales_evidence, minimum=1, maximum=200)

    assert [condition.state for condition in result] == ["unresolved", "unresolved"]


def test_no_enabled_sales_bounds_produces_no_conditions():
    assert evaluate_sales(evidence(None, complete=False, trustworthy=False), None, None) == []


def test_all_enabled_conditions_must_resolve():
    conditions = [
        ConditionResult(
            name="sales_minimum", state="pass", reason="observed lower bound meets minimum"
        ),
        ConditionResult(name="price", state="unresolved", reason="price was unavailable"),
    ]

    assert combine_conditions(conditions) == "unverified"


def test_failure_dominates_unresolved_condition():
    conditions = [
        ConditionResult(
            name="sales_maximum", state="fail", reason="observed lower bound exceeds maximum"
        ),
        ConditionResult(name="price", state="unresolved", reason="price was unavailable"),
    ]

    assert combine_conditions(conditions) == "rejected"


def test_all_passing_conditions_produce_verified_match():
    conditions = [
        ConditionResult(name="sales_minimum", state="pass", reason="minimum proven"),
        ConditionResult(name="price", state="pass", reason="price is in range"),
    ]

    assert combine_conditions(conditions) == "verified_match"


def test_combining_no_enabled_conditions_is_rejected_as_invalid():
    with pytest.raises(ValueError, match="at least one"):
        combine_conditions([])


@pytest.mark.parametrize(
    ("minimum", "maximum"),
    [(-1, None), (None, -1), (True, None), (1, 0)],
)
def test_invalid_sales_bounds_are_rejected(minimum, maximum):
    with pytest.raises(ValueError):
        evaluate_sales(evidence(1, complete=True), minimum, maximum)


def test_windows_are_evaluated_independently():
    recent = evaluate_sales(evidence(27, complete=False, days=7), minimum=20, maximum=None)
    monthly = evaluate_sales(evidence(12, complete=False, days=30), minimum=20, maximum=None)

    assert recent[0].state == "pass"
    assert monthly[0].state == "unresolved"

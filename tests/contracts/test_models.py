import json
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from hunt_contracts.models import (
    CONTRACT_VERSION,
    CollectionRequest,
    ConditionResult,
    Listing,
    ListingResult,
    SalesWindow,
    SearchRequest,
    Transaction,
    WindowEvidence,
    export_schema,
)
from pydantic import ValidationError

START = datetime(2026, 11, 1, tzinfo=UTC)
END = datetime(2026, 11, 2, tzinfo=UTC)


def valid_search(**overrides):
    values = {
        "marketplace": "EBAY_US",
        "category_id": "200",
        "destination_zip": "10001",
        "candidate_depth": 10,
        "max_api_calls": 12,
        "currency": "USD",
        "sales_windows": [{"days": 7, "minimum": 2}],
    }
    values.update(overrides)
    return values


def test_unknown_units_serialize_as_null():
    evidence = WindowEvidence(
        start=START,
        end=END,
        observed_units=None,
        complete=False,
        trustworthy=False,
    )

    assert evidence.model_dump(mode="json")["observed_units"] is None
    assert '"observed_units":null' in evidence.model_dump_json()


@pytest.mark.parametrize(
    "overrides",
    [
        {"min_price": "12.00", "max_price": "11.99"},
        {"candidate_depth": 0},
        {"max_api_calls": 0},
    ],
)
def test_invalid_ranges_and_nonpositive_budgets_are_rejected(overrides):
    with pytest.raises(ValidationError):
        SearchRequest.model_validate(valid_search(**overrides))


@pytest.mark.parametrize("operator", ["gt", "lte"])
def test_search_accepts_a_day_based_delivery_comparison(operator):
    search = SearchRequest.model_validate(valid_search(delivery_days=5, delivery_operator=operator))
    assert search.delivery_days == 5
    assert search.delivery_operator == operator


def test_search_rejects_delivery_day_comparison_without_both_values():
    with pytest.raises(ValidationError):
        SearchRequest.model_validate(valid_search(delivery_days=5))


def test_listing_rejects_an_inverted_estimated_delivery_estimate():
    with pytest.raises(ValidationError):
        Listing(
            item_id="327446274870",
            title="Sample",
            url="https://www.ebay.com/itm/327446274870",
            estimated_delivery_start="2026-12-10",
            estimated_delivery_end="2026-12-01",
        )


def test_sales_window_outside_supported_90_day_schema_is_rejected():
    with pytest.raises(ValidationError):
        SalesWindow(days=91)


@pytest.mark.parametrize(
    "destination_zip", ["10001,deliveryCountry:GB", "10001&limit=999", "<script>"]
)
def test_destination_postal_code_rejects_filter_delimiters(destination_zip):
    with pytest.raises(ValidationError):
        SearchRequest.model_validate(valid_search(destination_zip=destination_zip))


@pytest.mark.parametrize("destination_zip", ["10001", "SW1A 1AA", "M5V 3L9", "2000"])
def test_destination_postal_code_accepts_marketplace_formats(destination_zip):
    assert (
        SearchRequest.model_validate(valid_search(destination_zip=destination_zip)).destination_zip
        == destination_zip
    )


def test_search_allows_a_bounded_seller_exclusion_list():
    search = SearchRequest.model_validate(valid_search(exclude_sellers=["badSeller", "seller-2"]))

    assert search.exclude_sellers == ["badSeller", "seller-2"]


@pytest.mark.parametrize(
    "exclude_sellers",
    [
        ["bad|seller"],
        ["bad,seller"],
        ["{seller}"],
        ["duplicate", "duplicate"],
        ["SellerOne", "sellerone"],
        [f"seller-{index}" for index in range(251)],
    ],
)
def test_search_rejects_invalid_or_unbounded_seller_exclusions(exclude_sellers):
    with pytest.raises(ValidationError):
        SearchRequest.model_validate(valid_search(exclude_sellers=exclude_sellers))


def test_persisted_integer_budget_cannot_exceed_postgresql_integer_range():
    with pytest.raises(ValidationError):
        SearchRequest.model_validate(valid_search(max_api_calls=2_147_483_648))


@pytest.mark.parametrize("source_id", ["", "x" * 201])
def test_transaction_source_id_must_fit_persistence_constraints(source_id):
    with pytest.raises(ValidationError):
        Transaction(
            source_id=source_id,
            item_id="327446274870",
            occurred_at=START,
            quantity=1,
        )


def test_transaction_quantity_rejects_boolean_values():
    with pytest.raises(ValidationError):
        Transaction(
            source_id="sale-1",
            item_id="327446274870",
            occurred_at=START,
            quantity=True,
        )


def test_collection_request_freezes_window_intervals_to_utc_anchor():
    request = CollectionRequest(
        job_id=uuid4(),
        item_id="327446274870",
        windows=[{"days": 7}, {"days": 30}],
        window_end=END,
        deadline=END + timedelta(hours=1),
        max_requests=3,
    )

    assert request.window_bounds(7) == (END - timedelta(days=7), END)
    assert request.window_bounds(30) == (END - timedelta(days=30), END)


def test_collection_request_rejects_unselected_window_bounds():
    request = CollectionRequest(
        job_id=uuid4(),
        item_id="327446274870",
        windows=[{"days": 7}],
        window_end=END,
        deadline=END + timedelta(hours=1),
        max_requests=3,
    )

    with pytest.raises(KeyError, match="not part of collection request"):
        request.window_bounds(30)


def test_collection_deadline_cannot_precede_frozen_window_end():
    with pytest.raises(ValidationError, match="deadline cannot precede"):
        CollectionRequest(
            job_id=uuid4(),
            item_id="327446274870",
            windows=[{"days": 7}],
            window_end=END,
            deadline=END - timedelta(seconds=1),
            max_requests=3,
        )


@pytest.mark.parametrize(
    "build",
    [
        lambda: WindowEvidence(
            start=datetime(2026, 11, 1),
            end=END,
            observed_units=1,
            complete=False,
            trustworthy=False,
        ),
        lambda: Transaction(
            item_id="327446274870",
            occurred_at=datetime(2026, 11, 1),
            quantity=1,
        ),
        lambda: CollectionRequest(
            job_id=uuid4(),
            item_id="327446274870",
            windows=[{"days": 7}],
            window_end=datetime(2026, 11, 1),
            deadline=datetime(2026, 11, 2),
            max_requests=3,
        ),
    ],
)
def test_naive_dates_are_rejected(build):
    with pytest.raises(ValidationError):
        build()


def test_decimal_money_roundtrips_without_float_conversion():
    listing = Listing(
        item_id="327446274870",
        title="Example item",
        url="https://www.ebay.com/itm/327446274870",
        price=Decimal("7.10"),
        shipping=Decimal("2.98"),
        currency="USD",
    )

    serialized = listing.model_dump_json()
    restored = Listing.model_validate_json(serialized)

    assert '"price":"7.10"' in serialized
    assert restored.price == Decimal("7.10")
    assert restored.shipping == Decimal("2.98")


@pytest.mark.parametrize(
    "values",
    [
        {"observed_units": None, "complete": True, "trustworthy": True},
        {"observed_units": 3, "complete": True, "trustworthy": False},
        {"observed_units": None, "complete": False, "trustworthy": True},
    ],
)
def test_complete_or_trustworthy_evidence_requires_known_trustworthy_units(values):
    with pytest.raises(ValidationError):
        WindowEvidence(start=START, end=END, **values)


def test_search_rejects_duplicate_sales_windows():
    with pytest.raises(ValidationError):
        SearchRequest.model_validate(
            valid_search(sales_windows=[{"days": 7}, {"days": 7, "maximum": 4}])
        )


@pytest.mark.parametrize(
    "window",
    [
        {"days": 7, "minimum": -1},
        {"days": 7, "maximum": -1},
        {"days": 7, "minimum": 5, "maximum": 4},
    ],
)
def test_sales_thresholds_must_be_nonnegative_and_ordered(window):
    with pytest.raises(ValidationError):
        SalesWindow.model_validate(window)


def test_partial_minimum_evidence_stays_incomplete():
    evidence = WindowEvidence(
        start=START,
        end=END,
        observed_units=27,
        complete=False,
        trustworthy=True,
        reason_codes=["source_truncated"],
    )

    assert evidence.observed_units == 27
    assert evidence.complete is False
    assert evidence.end - evidence.start == timedelta(days=1)


def test_openapi_schema_is_versioned_and_contains_all_service_models():
    bundle = export_schema()

    assert CONTRACT_VERSION == 1
    assert bundle["openapi"] == "3.1.0"
    assert bundle["info"]["x-contract-version"] == 1
    assert {
        "SearchRequest",
        "ListingResult",
        "WindowEvidence",
        "CollectionRequest",
        "CollectionResult",
    } <= bundle["components"]["schemas"].keys()
    observed_units = bundle["components"]["schemas"]["WindowEvidence"]["properties"][
        "observed_units"
    ]
    assert any(option.get("type") == "null" for option in observed_units["anyOf"])


def test_schema_export_cli_writes_clean_versioned_json(tmp_path):
    output = tmp_path / "contract-schema.json"
    result = subprocess.run(
        [sys.executable, "-m", "hunt_contracts.models", "--export", str(output)],
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 0
    assert result.stderr == ""
    assert json.loads(output.read_text(encoding="utf-8"))["info"]["x-contract-version"] == 1


@pytest.mark.parametrize(
    "conditions,decision",
    [
        (
            [{"name": "sales", "state": "unresolved", "reason": "history unavailable"}],
            "verified_match",
        ),
        ([{"name": "price", "state": "fail", "reason": "above maximum"}], "verified_match"),
        ([{"name": "price", "state": "pass", "reason": "within range"}], "unverified"),
    ],
)
def test_listing_result_rejects_decisions_that_contradict_conditions(conditions, decision):
    listing = Listing(
        item_id="327446274870",
        title="Example item",
        url="https://www.ebay.com/itm/327446274870",
    )

    with pytest.raises(ValidationError):
        ListingResult(
            listing=listing,
            conditions=[ConditionResult.model_validate(condition) for condition in conditions],
            decision=decision,
        )


def test_category_balancing_requires_a_boolean_and_defaults_off():
    assert SearchRequest.model_validate(valid_search()).balance_categories is False
    assert (
        SearchRequest.model_validate(valid_search(balance_categories=True)).balance_categories
        is True
    )
    with pytest.raises(ValidationError):
        SearchRequest.model_validate(valid_search(balance_categories="true"))

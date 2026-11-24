from datetime import UTC, datetime, timedelta

import pytest
from hunt_collector.coverage import assess_coverage
from hunt_collector.parser_adapter import ParsedPage
from hunt_contracts.models import Transaction

START = datetime(2026, 11, 1, tzinfo=UTC)
END = datetime(2026, 11, 4, tzinfo=UTC)


def page(transactions=(), *, ref="fixture://page/1", state="history_rows", order=True):
    return ParsedPage(tuple(transactions), None, state, order, (), ref)


def transaction(source_id, timestamp, quantity=1):
    return Transaction(
        source_id=source_id,
        item_id="327446274870",
        occurred_at=timestamp,
        quantity=quantity,
    )


def test_overlap_and_retry_count_once():
    tx = transaction("sale-1", START + timedelta(days=1), 2)
    result = assess_coverage([page([tx]), page([tx], ref="fixture://page/1-retry")], START, END)

    assert result.observed_units == 2
    assert result.trustworthy is True
    assert result.complete is False
    assert "history_not_complete" in result.reason_codes


def test_conflicting_duplicate_untrustworthy():
    first = transaction("sale-1", START + timedelta(days=1), 2)
    conflicting = transaction("sale-1", START + timedelta(days=2), 2)

    result = assess_coverage(
        [page([first]), page([conflicting], ref="fixture://page/2")], START, END
    )

    assert result.observed_units is None
    assert result.trustworthy is False
    assert "conflicting_duplicate" in result.reason_codes


def test_each_window_needs_coverage():
    pages = [page([transaction("sale-1", START + timedelta(days=1))])]

    covered = assess_coverage(pages, START, END)
    separate_window = assess_coverage(pages, END, END + timedelta(days=3))

    assert covered.observed_units == 1
    assert separate_window.observed_units is None
    assert separate_window.trustworthy is False
    assert "no_observations_in_window" in separate_window.reason_codes


def test_start_included_end_excluded():
    at_start = transaction("start", START)
    at_end = transaction("end", END)

    result = assess_coverage([page([at_start, at_end])], START, END)

    assert result.observed_units == 1


def test_unknown_timezone_or_quantity_unresolved():
    naive = Transaction.model_construct(
        source_id="bad-time",
        item_id="327446274870",
        occurred_at=START.replace(tzinfo=None),
        quantity=1,
    )
    unknown_identity = transaction(None, START + timedelta(days=1), 1)

    result = assess_coverage([page([naive, unknown_identity])], START, END)

    assert result.observed_units is None
    assert result.trustworthy is False
    assert "invalid_transaction" in result.reason_codes
    assert "missing_stable_identity" in result.reason_codes


def test_unknown_page_state_unresolved_not_zero():
    result = assess_coverage([page(state="unrecognized")], START, END)

    assert result.observed_units is None
    assert result.complete is False
    assert result.trustworthy is False
    assert "unrecognized_page" in result.reason_codes


def test_invalid_window_is_rejected():
    with pytest.raises(ValueError):
        assess_coverage([page()], END, START)

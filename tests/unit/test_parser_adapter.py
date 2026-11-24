from datetime import UTC, datetime
from pathlib import Path

from hunt_collector.parser_adapter import parse_page

FIXTURE = Path(__file__).parents[1] / "fixtures/history/user-table-327446274870.html"


def test_real_fixture_matches_manual_units():
    parsed = parse_page(FIXTURE.read_bytes(), "fixture://purchase-history/1", "327446274870")

    assert len(parsed.transactions) == 202
    assert sum(row.quantity for row in parsed.transactions) == 213
    assert parsed.transactions[0].occurred_at == datetime(2026, 11, 24, 0, 46, 55, tzinfo=UTC)
    assert parsed.semantic_state == "history_rows"
    assert parsed.ordering_evidence is False
    assert parsed.next_cursor is None
    assert parsed.parse_errors == ()


def test_changed_markup_unresolved():
    parsed = parse_page(b"<html><body>Sign in</body></html>", "fixture://changed", "327446274870")

    assert parsed.semantic_state == "unrecognized"
    assert parsed.transactions == ()
    assert parsed.parse_errors == ("purchase_table_missing",)


def test_invalid_utf8_is_unresolved():
    parsed = parse_page(b"\xff", "fixture://purchase-history/1", "327446274870")

    assert parsed.semantic_state == "unrecognized"
    assert parsed.transactions == ()
    assert parsed.parse_errors == ("invalid_encoding",)

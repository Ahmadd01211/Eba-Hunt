from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path

import pytest
from hunt_collector.history_parser import parse_history, sanitize_history_html

FIXTURE = Path(__file__).parents[1] / "fixtures/history/user-table-327446274870.html"


def table(rows, headers=None):
    headers = headers or [
        "User ID",
        "Variation",
        "Buy it now price",
        "Quantity",
        "Date of purchase",
    ]
    return (
        "<table><tr>"
        + "".join(f"<th>{h}</th>" for h in headers)
        + "</tr>"
        + "".join("<tr>" + "".join(f"<td>{c}</td>" for c in row) + "</tr>" for row in rows)
        + "</table>"
    )


def row(quantity="1", price="US $7.98", date="23 Nov 2026 at 4:46:55pm PST", variation="Umbreon"):
    return ["masked", variation, price, quantity, date]


def test_user_capture_preserves_rows_and_counts_units_without_certifying_coverage():
    parsed = parse_history(FIXTURE.read_text(encoding="utf-8"))
    assert len(parsed.rows) == 202
    assert parsed.observed_row_units == 213
    assert parsed.errors == []
    assert parsed.rows[0].occurred_at == datetime(2026, 11, 24, 0, 46, 55, tzinfo=UTC)
    assert parsed.rows[2].price == Decimal("7.98")
    assert parsed.rows[2].currency == "USD"
    assert parsed.coverage_complete is False
    assert parsed.has_stable_transaction_ids is False
    assert parsed.trustworthy_lower_bound is False
    assert parsed.chronological_descending is False


def test_special_offer_price_remains_unknown():
    parsed = parse_history(table([row(price="Sold as a special offer", quantity="2")]))
    assert parsed.rows[0].price is None
    assert parsed.rows[0].currency is None
    assert parsed.rows[0].price_status == "special_offer"
    assert parsed.observed_row_units == 2


def test_masked_buyer_timestamp_or_identical_rows_are_not_transaction_identity():
    parsed = parse_history(table([row(), row(variation="Pikachu"), row()]))
    assert len(parsed.rows) == 3
    assert parsed.observed_row_units == 3
    assert all(r.source_id is None for r in parsed.rows)
    assert parsed.trustworthy_lower_bound is False
    assert "masked" not in repr(parsed)


@pytest.mark.parametrize("quantity", ["0", "-1", "unknown", "1.5", ""])
def test_invalid_quantity_is_unresolved_not_zero_or_silently_dropped(quantity):
    parsed = parse_history(table([row(), row(quantity=quantity)]))
    assert len(parsed.rows) == 1
    assert parsed.observed_row_units is None
    assert "row_2:invalid_quantity" in parsed.errors


@pytest.mark.parametrize("date", ["23 Nov 2026", "23 Nov 2026 at 4:46:55pm XYZ", "bad"])
def test_ambiguous_or_invalid_date_is_unresolved(date):
    parsed = parse_history(table([row(date=date)]))
    assert parsed.rows == []
    assert parsed.observed_row_units is None
    assert "row_1:invalid_date" in parsed.errors


def test_explicit_pdt_offset_is_respected():
    parsed = parse_history(table([row(date="1 Jul 2026 at 12:00:00am PDT")]))
    assert parsed.rows[0].occurred_at == datetime(2026, 7, 1, 7, 0, tzinfo=UTC)


@pytest.mark.parametrize("html", ["", "<html>captcha</html>", "<table><tr><td>1</td></tr></table>"])
def test_missing_purchase_table_is_not_empty_sales(html):
    parsed = parse_history(html)
    assert parsed.observed_row_units is None
    assert "purchase_table_missing" in parsed.errors


def test_analytics_panel_ignored_and_header_order_controls_fields():
    html = "<div>Sold30days 99999 units</div>" + table(
        [["2", "23 Nov 2026 at 4:46:55pm PST", "US $7.98", "Umbreon"]],
        headers=["Quantity", "Date of purchase", "Buy it now price", "Variation"],
    )
    parsed = parse_history(html)
    assert parsed.observed_row_units == 2
    assert parsed.rows[0].variation == "Umbreon"


def test_multiple_candidate_tables_are_ambiguous():
    parsed = parse_history(table([row()]) + table([row()]))
    assert parsed.observed_row_units is None
    assert "multiple_purchase_tables" in parsed.errors


def test_utc_conversion_overflow_is_unresolved_not_a_crash():
    parsed = parse_history(table([row(date="31 Dec 9999 at 11:59:59pm PST")]))
    assert parsed.rows == []
    assert parsed.observed_row_units is None
    assert "row_1:invalid_date" in parsed.errors


@pytest.mark.parametrize(
    "html,error",
    [
        (table([row()]).removesuffix("</table>"), "malformed_purchase_table"),
        (
            table([row()]).replace("Umbreon", "<table><tr><td>nested</td></tr></table>"),
            "malformed_purchase_table",
        ),
        (
            table(
                [row()],
                headers=[
                    "Quantity",
                    "Variation",
                    "Buy it now price",
                    "Quantity",
                    "Date of purchase",
                ],
            ),
            "duplicate_headers",
        ),
        (table([row()[:-1]]), "row_1:invalid_cell_count"),
        (table([row(quantity="9" * 13)]), "row_1:invalid_quantity"),
        (table([row(date="31 Feb 2026 at 4:46:55pm PST")]), "row_1:invalid_date"),
    ],
)
def test_bad_table_shapes_and_values_do_not_certify_counts(html, error):
    parsed = parse_history(html)
    assert error in parsed.errors
    assert parsed.observed_row_units is None
    assert parsed.coverage_complete is False


def test_unrecognized_price_is_unknown_without_losing_quantity():
    parsed = parse_history(table([row(price="Undisclosed")]))
    assert parsed.rows[0].price is None
    assert parsed.rows[0].price_status == "unknown"
    assert parsed.observed_row_units == 1


def test_archived_history_html_omits_buyer_ids_scripts_and_attributes():
    source = (
        '<div data-session="session-secret"><script>const token="script-secret";</script>'
        + table([row()]).replace("masked", "buyer-sensitive-id")
        + "</div>"
    ).encode()

    archived = sanitize_history_html(source)

    assert archived is not None
    assert b"buyer-sensitive-id" not in archived
    assert b"session-secret" not in archived
    assert b"script-secret" not in archived
    assert b"Variation" in archived
    assert b"Date of purchase" in archived

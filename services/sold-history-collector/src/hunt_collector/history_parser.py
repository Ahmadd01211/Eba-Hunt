import re
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from html import escape
from html.parser import HTMLParser
from itertools import pairwise


@dataclass(frozen=True)
class PurchaseRow:
    row_index: int
    variation: str
    quantity: int
    occurred_at: datetime
    price: Decimal | None
    currency: str | None
    price_status: str
    source_id: str | None = None


@dataclass
class ParsedHistory:
    rows: list[PurchaseRow] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)
    observed_row_units: int | None = None
    coverage_complete: bool = False
    trustworthy_lower_bound: bool = False
    has_stable_transaction_ids: bool = False
    chronological_descending: bool | None = None


class _TableReader(HTMLParser):
    """Read tables as inert text; never evaluate scripts, resources or source attributes."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tables = []
        self.current = None
        self.row = None
        self.cell = None
        self.skip = 0
        self.depth = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self.skip += 1
        if self.skip:
            return
        if tag == "table":
            self.depth += 1
            if self.current is not None:
                self.current["malformed"] = True
                return
            self.current = {"rows": [], "closed": False, "malformed": False}
            self.tables.append(self.current)
        if self.current is None or self.depth != 1:
            return
        if tag == "tr":
            if self.row is not None:
                self.current["malformed"] = True
            self.row = []
            self.current["rows"].append(self.row)
        if tag in ("td", "th") and self.row is not None:
            if self.cell is not None:
                self.current["malformed"] = True
            self.cell = []
            self.row.append(self.cell)
        if tag == "br" and self.cell is not None:
            self.cell.append(" ")

    def handle_data(self, text):
        if not self.skip and self.cell is not None and self.depth == 1:
            self.cell.append(text)

    def handle_endtag(self, tag):
        if tag in ("script", "style") and self.skip:
            self.skip -= 1
            return
        if self.skip:
            return
        if self.current is None:
            return
        if self.depth == 1:
            if tag in ("td", "th"):
                self.cell = None
            if tag in ("tr", "table"):
                if self.cell is not None:
                    self.current["malformed"] = True
                self.cell = None
                self.row = None
        if tag == "table":
            self.depth -= 1
            if self.depth == 0:
                self.current["closed"] = True
                self.current = None


def _date(text: str) -> datetime:
    match = re.fullmatch(
        r"(\d{1,2}) ([A-Za-z]{3}) (\d{4}) at (\d{1,2}):(\d{2}):(\d{2})(am|pm) (PST|PDT)", text
    )
    if not match:
        raise ValueError("invalid_date")
    day, month, year, hour, minute, second, period, zone = match.groups()
    months = dict(
        zip(
            ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"),
            range(1, 13),
        )
    )
    if month not in months or not 1 <= int(hour) <= 12:
        raise ValueError("invalid_date")
    local = datetime(
        int(year),
        months[month],
        int(day),
        int(hour) % 12 + (12 if period == "pm" else 0),
        int(minute),
        int(second),
        tzinfo=timezone(timedelta(hours=-8 if zone == "PST" else -7)),
    )
    return local.astimezone(UTC)


def _price(text: str) -> tuple[Decimal | None, str | None, str]:
    if text.casefold() == "sold as a special offer":
        return None, None, "special_offer"
    match = re.fullmatch(r"US \$((?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})", text)
    if match:
        try:
            return Decimal(match.group(1).replace(",", "")), "USD", "known"
        except InvalidOperation:
            pass
    return None, None, "unknown"


def parse_history(html: str) -> ParsedHistory:
    """Parse saved-table text, not CSS-rendered visibility or certified sales bounds."""
    reader = _TableReader()
    reader.feed(html)
    reader.close()
    required = {"variation", "buy it now price", "quantity", "date of purchase"}
    candidates = []
    for table in reader.tables:
        rows = [[" ".join(" ".join(cell).split()) for cell in row] for row in table["rows"]]
        if rows and required.issubset({cell.casefold() for cell in rows[0]}):
            candidates.append((table, rows))
    result = ParsedHistory()
    if not candidates:
        result.errors.append("purchase_table_missing")
        return result
    if len(candidates) != 1:
        result.errors.append("multiple_purchase_tables")
        return result
    table, rows = candidates[0]
    if not table["closed"] or table["malformed"]:
        result.errors.append("malformed_purchase_table")
        return result
    headers = [cell.casefold() for cell in rows[0]]
    if len(headers) != len(set(headers)):
        result.errors.append("duplicate_headers")
        return result
    for index, cells in enumerate(rows[1:], 1):
        if len(cells) != len(headers):
            result.errors.append(f"row_{index}:invalid_cell_count")
            continue
        data = dict(zip(headers, cells))
        quantity = data["quantity"]
        if not re.fullmatch(r"[0-9]+", quantity) or len(quantity) > 12 or int(quantity) <= 0:
            result.errors.append(f"row_{index}:invalid_quantity")
            continue
        try:
            occurred_at = _date(data["date of purchase"])
        except (ValueError, OverflowError):
            result.errors.append(f"row_{index}:invalid_date")
            continue
        price, currency, status = _price(data["buy it now price"])
        result.rows.append(
            PurchaseRow(
                index, data["variation"], int(quantity), occurred_at, price, currency, status
            )
        )
    if not result.errors and result.rows:
        result.observed_row_units = sum(row.quantity for row in result.rows)
    if result.rows:
        dates = [row.occurred_at for row in result.rows]
        result.chronological_descending = all(a >= b for a, b in pairwise(dates))
    return result


def sanitize_history_html(html: bytes) -> bytes | None:
    """Return only the validated purchase table's non-identity fields."""
    try:
        source = html.decode("utf-8-sig", errors="strict")
    except UnicodeDecodeError:
        return None
    parsed = parse_history(source)
    if parsed.errors or not parsed.rows:
        return None

    reader = _TableReader()
    reader.feed(source)
    reader.close()
    required = {"variation", "buy it now price", "quantity", "date of purchase"}
    tables = []
    for table in reader.tables:
        rows = [[" ".join(" ".join(cell).split()) for cell in row] for row in table["rows"]]
        if rows and required.issubset({cell.casefold() for cell in rows[0]}):
            tables.append(rows)
    if len(tables) != 1:
        return None

    rows = tables[0]
    headers = [cell.casefold() for cell in rows[0]]
    indices = [
        headers.index(name)
        for name in ("variation", "buy it now price", "quantity", "date of purchase")
    ]
    safe_rows = [
        "<tr>"
        + "".join(
            f"<th>{escape(label)}</th>"
            for label in (
                "Variation",
                "Buy it now price",
                "Quantity",
                "Date of purchase",
            )
        )
        + "</tr>"
    ]
    for row in rows[1:]:
        if len(row) != len(headers):
            return None
        cells = [escape(row[index]) for index in indices]
        safe_rows.append("<tr>" + "".join(f"<td>{cell}</td>" for cell in cells) + "</tr>")
    return ("<table>" + "".join(safe_rows) + "</table>").encode("utf-8")

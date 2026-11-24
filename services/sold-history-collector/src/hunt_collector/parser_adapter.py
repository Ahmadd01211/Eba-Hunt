"""Adapt the saved-history table parser to shared transaction evidence."""

from dataclasses import dataclass

from hunt_contracts.models import Transaction

from .history_parser import parse_history


@dataclass(frozen=True)
class ParsedPage:
    transactions: tuple[Transaction, ...]
    next_cursor: str | None
    semantic_state: str
    ordering_evidence: bool | None
    parse_errors: tuple[str, ...]
    page_ref: str


def parse_page(html: bytes, page_ref: str, item_id: str) -> ParsedPage:
    """Parse inert HTML bytes while retaining identity and completeness uncertainty."""
    if not item_id.isascii() or not item_id.isdigit() or not 9 <= len(item_id) <= 15:
        return ParsedPage((), None, "unrecognized", None, ("invalid_item_id",), page_ref)
    if not page_ref:
        return ParsedPage((), None, "unrecognized", None, ("invalid_page_ref",), page_ref)
    try:
        source = html.decode("utf-8-sig", errors="strict")
    except UnicodeDecodeError:
        return ParsedPage((), None, "unrecognized", None, ("invalid_encoding",), page_ref)

    parsed = parse_history(source)
    errors = tuple(parsed.errors)
    if errors:
        return ParsedPage((), None, "unrecognized", None, errors, page_ref)

    transactions = tuple(
        Transaction(
            source_id=row.source_id,
            item_id=item_id,
            occurred_at=row.occurred_at,
            quantity=row.quantity,
        )
        for row in parsed.rows
    )
    return ParsedPage(
        transactions,
        None,
        "history_rows",
        parsed.chronological_descending,
        (),
        page_ref,
    )

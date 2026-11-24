"""Conservative sold-history evidence aggregation for UTC half-open windows."""

from datetime import UTC, datetime

from hunt_contracts.models import Transaction, WindowEvidence
from pydantic import ValidationError

from .parser_adapter import ParsedPage


def _is_utc(value: datetime) -> bool:
    return value.tzinfo is not None and value.utcoffset() == UTC.utcoffset(value)


def assess_coverage(pages: list[ParsedPage], start: datetime, end: datetime) -> WindowEvidence:
    """Count only stable, consistent transactions; never infer full history from rows."""
    if not _is_utc(start) or not _is_utc(end) or start >= end:
        raise ValueError("window endpoints must be ordered aware UTC datetimes")

    page_refs = list(dict.fromkeys(page.page_ref for page in pages if page.page_ref))
    reasons: set[str] = set()
    if not pages:
        reasons.add("no_pages")

    transactions: dict[str, Transaction] = {}
    identity_unresolved = False
    malformed = False
    for page in pages:
        if page.semantic_state != "history_rows":
            reasons.add("unrecognized_page")
        if page.parse_errors:
            malformed = True
            reasons.update(page.parse_errors)
        if page.ordering_evidence is None:
            reasons.add("ordering_unknown")
        for transaction in page.transactions:
            try:
                Transaction.model_validate(transaction.model_dump())
            except (ValidationError, AttributeError, TypeError):
                malformed = True
                reasons.add("invalid_transaction")
                continue
            if transaction.source_id is None:
                identity_unresolved = True
                reasons.add("missing_stable_identity")
                continue
            previous = transactions.get(transaction.source_id)
            if previous is None:
                transactions[transaction.source_id] = transaction
            elif previous != transaction:
                malformed = True
                reasons.add("conflicting_duplicate")

    valid_ids = list(transactions.values())
    in_window = [transaction for transaction in valid_ids if start <= transaction.occurred_at < end]

    # A row without identity may duplicate another row, so the aggregate is not a safe lower bound.
    trustworthy = (
        bool(pages)
        and not malformed
        and not identity_unresolved
        and all(
            page.semantic_state == "history_rows"
            and not page.parse_errors
            and page.ordering_evidence is not None
            for page in pages
        )
    )
    if not in_window:
        trustworthy = False
        reasons.add("no_observations_in_window")
    observed_units = sum(transaction.quantity for transaction in in_window) if trustworthy else None

    # No current page contract proves server-side exhaustion or complete date coverage.
    complete = False
    reasons.add("history_not_complete")
    return WindowEvidence(
        start=start,
        end=end,
        observed_units=observed_units,
        complete=complete,
        trustworthy=trustworthy,
        page_refs=page_refs,
        reason_codes=sorted(reasons),
    )

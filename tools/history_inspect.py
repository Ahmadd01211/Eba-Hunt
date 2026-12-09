"""Inspect what the offline purchase-history parser extracts from a saved HTML file."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import UTC
from decimal import Decimal
from pathlib import Path

from hunt_collector.history_parser import parse_history


def inspect_html(path: str | Path, *, row_limit: int = 20) -> dict[str, object]:
    """Return a privacy-conscious parser report; this function performs no network access."""
    if isinstance(row_limit, bool) or not isinstance(row_limit, int) or not 1 <= row_limit <= 100:
        raise ValueError("row_limit must be an integer from 1 to 100")
    source = Path(path).read_bytes().decode("utf-8-sig", errors="strict")
    parsed = parse_history(source)
    rows = parsed.rows
    return {
        "status": "parsed_partial" if rows and not parsed.errors else "unresolved",
        "parsed_rows": len(rows),
        "observed_row_units": parsed.observed_row_units,
        "known_price_rows": sum(row.price_status == "known" for row in rows),
        "special_offer_rows": sum(row.price_status == "special_offer" for row in rows),
        "errors": parsed.errors,
        "chronological_descending": parsed.chronological_descending,
        "coverage_complete": False,
        "stable_transaction_ids": False,
        "sample_rows": [
            {
                "row": row.row_index,
                "variation": row.variation,
                "quantity": row.quantity,
                "occurred_at": row.occurred_at.astimezone(UTC).isoformat(),
                "price": str(row.price) if isinstance(row.price, Decimal) else None,
                "currency": row.currency,
                "price_status": row.price_status,
            }
            for row in rows[:row_limit]
        ],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Show what Hunt parses from a saved HTML capture; makes no network requests."
    )
    parser.add_argument("html_file", type=Path, help="path to a saved purchase-history HTML file")
    parser.add_argument("--row-limit", type=int, default=20, help="sample rows to print (1-100)")
    args = parser.parse_args(argv)
    try:
        report = inspect_html(args.html_file, row_limit=args.row_limit)
    except (OSError, UnicodeDecodeError, ValueError) as error:
        parser.error(str(error))
    print(json.dumps(report, indent=2, ensure_ascii=True))
    return 0 if report["status"] == "parsed_partial" else 2


if __name__ == "__main__":
    sys.exit(main())

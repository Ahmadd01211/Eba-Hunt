"""Local-only browser UI for exercising the Hunt collector."""

from __future__ import annotations

import argparse
import json
import os
import re
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import uuid4

from hunt_collector.history_parser import parse_history
from hunt_contracts.models import CollectionRequest, CollectionResult, SalesWindow
from pydantic import ValidationError

COLLECTOR_URL = "http://127.0.0.1:8001/v1/collections"
PAGE_FILE = Path(__file__).with_name("index.html")
SAMPLE_ITEM_ID = "327446274870"
SAMPLE_FILE = (
    Path(__file__).resolve().parents[2] / "tests/fixtures/history/user-table-327446274870.html"
)
MAX_FORM_BYTES = 4096
MAX_RESULT_BYTES = 65536
MAX_PREVIEW_HTML_BYTES = 2_000_000
MAX_PREVIEW_REQUEST_BYTES = 3_000_000


class NoRedirectHandler(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _utc_z(value: datetime) -> str:
    return value.astimezone(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def build_payload(form: dict, *, now: datetime | None = None) -> dict:
    """Validate simple form values and build the bounded MVP request."""
    if not isinstance(form, dict) or set(form) != {"item_id", "days"}:
        raise ValueError("Provide only an item number and history period.")
    item_id = form["item_id"]
    if not isinstance(item_id, str) or not re.fullmatch(r"\d{9,15}", item_id):
        raise ValueError("Enter a 9 to 15 digit eBay item number.")
    days = form["days"]
    if isinstance(days, bool) or not isinstance(days, int) or not 1 <= days <= 90:
        raise ValueError("Choose a period from 1 to 90 days.")
    now = now or datetime.now(UTC)
    if now.tzinfo is None:
        raise ValueError("The request clock must include a timezone.")
    request = CollectionRequest(
        job_id=uuid4(),
        item_id=item_id,
        windows=[SalesWindow(days=days)],
        window_end=now,
        deadline=now + timedelta(seconds=60),
        max_requests=3,
    )
    payload = request.model_dump(mode="json")
    payload["window_end"] = _utc_z(now)
    payload["deadline"] = _utc_z(now + timedelta(seconds=60))
    return payload


def saved_sample_report(item_id: str) -> dict | None:
    """Parse only the known, checked-in sample; never fetch or read an arbitrary path."""
    if item_id != SAMPLE_ITEM_ID or not SAMPLE_FILE.is_file():
        return None
    source = SAMPLE_FILE.read_bytes().decode("utf-8-sig", errors="strict")
    parsed = parse_history(source)
    return {
        "item_id": item_id,
        "source": "saved_sample",
        "status": "parsed_partial" if parsed.rows and not parsed.errors else "unresolved",
        "parsed_rows": len(parsed.rows),
        "observed_row_units": parsed.observed_row_units,
        "errors": parsed.errors,
        "coverage_complete": False,
        "stable_transaction_ids": False,
        "sample_rows": [
            {
                "variation": row.variation,
                "quantity": row.quantity,
                "occurred_at": row.occurred_at.astimezone(UTC).isoformat(),
                "price": str(row.price) if row.price is not None else None,
                "currency": row.currency,
                "price_status": row.price_status,
            }
            for row in parsed.rows[:10]
        ],
    }


def parse_uploaded_history(item_id: str, html: str) -> dict:
    """Parse user-selected saved HTML in memory; never persist or return the source document."""
    if not isinstance(item_id, str) or not re.fullmatch(r"\d{9,15}", item_id):
        raise ValueError("Enter a 9 to 15 digit eBay item number.")
    if not isinstance(html, str) or len(html.encode("utf-8")) > MAX_PREVIEW_HTML_BYTES:
        raise ValueError("Choose a UTF-8 HTML file no larger than 2 MB.")
    parsed = parse_history(html)
    return {
        "item_id": item_id,
        "source": "local_upload",
        "status": "parsed_partial" if parsed.rows and not parsed.errors else "unresolved",
        "identity_verified": False,
        "parsed_rows": len(parsed.rows),
        "observed_row_units": parsed.observed_row_units,
        "errors": parsed.errors,
        "chronological_descending": parsed.chronological_descending,
        "coverage_complete": False,
        "stable_transaction_ids": False,
        "sample_rows": [
            {
                "variation": row.variation,
                "quantity": row.quantity,
                "occurred_at": row.occurred_at.astimezone(UTC).isoformat(),
                "price": str(row.price) if isinstance(row.price, Decimal) else None,
                "currency": row.currency,
                "price_status": row.price_status,
            }
            for row in parsed.rows[:20]
        ],
    }


def _safe_error(status: int) -> bytes:
    messages = {
        401: "Collector token was rejected. Check the local configuration.",
        403: "Collector refused this request.",
        429: "Collector is cooling down after a rate limit. Try again later.",
        503: "Collector is not configured yet. Set its local token and restart it.",
    }
    return json.dumps(
        {"detail": messages.get(status, f"Collector returned HTTP {status}.")}
    ).encode()


def forward_collection(form: dict, *, token: str, opener=None) -> tuple[int, bytes]:
    payload = build_payload(form)
    if not isinstance(token, str) or len(token) < 32:
        return 503, _safe_error(503)
    body = json.dumps(payload).encode("utf-8")
    request = Request(
        COLLECTOR_URL,
        data=body,
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"},
        method="POST",
    )
    opener = opener or build_opener(NoRedirectHandler()).open
    try:
        with opener(request, timeout=70) as response:
            status = response.status
            response_body = response.read(MAX_RESULT_BYTES + 1)
    except HTTPError as error:
        return error.code, _safe_error(error.code)
    except (URLError, TimeoutError, OSError):
        return 502, json.dumps({"detail": "Could not reach the local collector."}).encode()
    if len(response_body) > MAX_RESULT_BYTES:
        return 502, json.dumps(
            {"detail": "Collector response exceeded the display limit."}
        ).encode()
    if not 200 <= status < 300:
        return status, _safe_error(status)
    try:
        result = CollectionResult.model_validate_json(response_body)
    except (ValidationError, ValueError, TypeError):
        return 502, json.dumps({"detail": "Collector returned an invalid result."}).encode()
    return status, result.model_dump_json().encode("utf-8")


class LocalServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class CollectorTesterHandler(BaseHTTPRequestHandler):
    server_version = "HuntLocalTester"
    sys_version = ""

    def _local_request(self) -> bool:
        host = self.headers.get("Host", "")
        if host not in {
            f"127.0.0.1:{self.server.server_port}",
            f"localhost:{self.server.server_port}",
        }:
            return False
        origin = self.headers.get("Origin")
        return origin is None or origin in {
            f"http://127.0.0.1:{self.server.server_port}",
            f"http://localhost:{self.server.server_port}",
        }

    def _send(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'",
        )
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        path = urlsplit(self.path).path
        if not self._local_request():
            self._send(403, b"Forbidden", "text/plain; charset=utf-8")
            return
        if path == "/api/sample":
            query = urlsplit(self.path).query
            from urllib.parse import parse_qs

            item_ids = parse_qs(query, keep_blank_values=True).get("item_id", [])
            if len(item_ids) != 1:
                self._send(
                    400, b'{"detail":"Provide one item number."}', "application/json; charset=utf-8"
                )
                return
            try:
                report = saved_sample_report(item_ids[0])
            except (OSError, UnicodeDecodeError):
                self._send(
                    500,
                    b'{"detail":"Saved sample could not be read."}',
                    "application/json; charset=utf-8",
                )
                return
            if report is None:
                self._send(
                    404,
                    b'{"detail":"No saved sample is available for this item."}',
                    "application/json; charset=utf-8",
                )
                return
            self._send(
                200,
                json.dumps(report, ensure_ascii=True).encode("utf-8"),
                "application/json; charset=utf-8",
            )
            return
        if path not in {"/", "/app.js"}:
            self._send(404, b"Not found", "text/plain; charset=utf-8")
            return
        try:
            asset = PAGE_FILE if path == "/" else PAGE_FILE.with_name("app.js")
            page = asset.read_bytes()
        except OSError:
            self._send(500, b"Local tester asset is missing.", "text/plain; charset=utf-8")
            return
        content_type = (
            "text/html; charset=utf-8" if path == "/" else "text/javascript; charset=utf-8"
        )
        self._send(200, page, content_type)

    def do_POST(self) -> None:
        path = urlsplit(self.path).path
        if not self._local_request() or path not in {"/api/collections", "/api/preview"}:
            self._send(403, b'{"detail":"Forbidden"}', "application/json; charset=utf-8")
            return
        try:
            length = int(self.headers.get("Content-Length", "-1"))
        except ValueError:
            length = -1
        max_length = MAX_PREVIEW_REQUEST_BYTES if path == "/api/preview" else MAX_FORM_BYTES
        if not 0 <= length <= max_length:
            self._send(
                413, b'{"detail":"Request is too large."}', "application/json; charset=utf-8"
            )
            return
        try:
            form = json.loads(self.rfile.read(length))
            if path == "/api/preview":
                if not isinstance(form, dict) or set(form) != {"item_id", "html"}:
                    raise ValueError("Provide an item number and saved HTML content.")
                result = json.dumps(
                    parse_uploaded_history(form["item_id"], form["html"]), ensure_ascii=True
                ).encode("utf-8")
                status = 200
            else:
                status, result = forward_collection(
                    form, token=os.environ.get("HUNT_COLLECTOR_TOKEN", "")
                )
        except (ValueError, TypeError, json.JSONDecodeError) as error:
            status, result = 400, json.dumps({"detail": str(error)}).encode("utf-8")
        self._send(status, result, "application/json; charset=utf-8")

    def log_message(self, _format: str, *args) -> None:
        # Do not log submitted values, headers, or authorization material.
        return


def main() -> None:
    parser = argparse.ArgumentParser(description="Start the local Hunt collector tester.")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("port must be between 1 and 65535")
    server = LocalServer(("127.0.0.1", args.port), CollectorTesterHandler)
    print(f"Hunt collector tester: http://127.0.0.1:{args.port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()

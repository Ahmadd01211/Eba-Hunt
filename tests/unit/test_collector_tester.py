import json
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from threading import Thread
from urllib.request import Request, urlopen

import pytest

from tools.collector_tester.server import (
    CollectorTesterHandler,
    LocalServer,
    build_payload,
    forward_collection,
    parse_uploaded_history,
    saved_sample_report,
)


def test_form_input_builds_a_bounded_collection_request():
    payload = build_payload(
        {"item_id": "327446274870", "days": 30}, now=datetime(2026, 11, 24, tzinfo=UTC)
    )

    assert payload["item_id"] == "327446274870"
    assert payload["windows"] == [{"days": 30, "minimum": None, "maximum": None}]
    assert payload["max_requests"] == 3
    assert payload["deadline"] == "2026-11-24T00:01:00Z"


@pytest.mark.parametrize(
    "form",
    [
        {"item_id": "https://attacker.example", "days": 30},
        {"item_id": "123", "days": 30},
        {"item_id": "327446274870", "days": 0},
        {"item_id": "327446274870", "days": True},
    ],
)
def test_form_rejects_arbitrary_urls_and_invalid_ranges(form):
    with pytest.raises(ValueError):
        build_payload(form)


def test_server_side_proxy_attaches_token_only_to_fixed_local_collector():
    captured = {}

    class FakeResponse(BytesIO):
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            self.close()

    def opener(request, timeout):
        captured["url"] = request.full_url
        captured["authorization"] = request.get_header("Authorization")
        captured["timeout"] = timeout
        captured["payload"] = json.loads(request.data)
        return FakeResponse(
            b'{"windows":[],"stop_reason":"pagination_unavailable","requests_used":1}'
        )

    status, body = forward_collection(
        {"item_id": "327446274870", "days": 30},
        token="internal-secret-token-012345678901234567",
        opener=opener,
    )

    assert status == 200
    assert captured["url"] == "http://127.0.0.1:8001/v1/collections"
    assert captured["authorization"] == "Bearer internal-secret-token-012345678901234567"
    assert captured["timeout"] <= 70
    assert captured["payload"]["item_id"] == "327446274870"
    assert b"internal-secret-token" not in body


def test_local_page_does_not_embed_collector_token():
    page = Path(__file__).parents[2] / "tools/collector_tester/index.html"

    assert b"HUNT_COLLECTOR_TOKEN" not in page.read_bytes()


def test_local_server_serves_script_needed_for_form_submission():
    server = LocalServer(("127.0.0.1", 0), CollectorTesterHandler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        base_url = f"http://127.0.0.1:{server.server_port}"
        with urlopen(f"{base_url}/") as response:
            assert response.status == 200
            assert b'<script src="/app.js" defer></script>' in response.read()
        with urlopen(f"{base_url}/app.js") as response:
            assert response.status == 200
            assert response.headers.get_content_type() == "text/javascript"
            assert b'fetch("/api/collections"' in response.read()
        with urlopen(f"{base_url}/api/sample?item_id=327446274870") as response:
            report = json.loads(response.read())
            assert report["parsed_rows"] == 202
            assert report["observed_row_units"] == 213
        upload = Request(
            f"{base_url}/api/preview",
            data=json.dumps(
                {
                    "item_id": "327446274870",
                    "html": (
                        Path(__file__).parents[1] / "fixtures/history/user-table-327446274870.html"
                    ).read_text(encoding="utf-8"),
                }
            ).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urlopen(upload) as response:
            report = json.loads(response.read())
            assert report["source"] == "local_upload"
            assert report["identity_verified"] is False
            assert report["parsed_rows"] == 202
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_saved_sample_preview_reports_the_known_capture_without_network_access():
    report = saved_sample_report("327446274870")

    assert report["item_id"] == "327446274870"
    assert report["status"] == "parsed_partial"
    assert report["parsed_rows"] == 202
    assert report["observed_row_units"] == 213
    assert report["coverage_complete"] is False


def test_saved_sample_preview_is_not_available_for_other_item_ids():
    assert saved_sample_report("123456789") is None


def test_uploaded_signed_in_page_is_parsed_without_returning_raw_html():
    source = (
        Path(__file__).parents[1] / "fixtures/history/user-table-327446274870.html"
    ).read_text(encoding="utf-8")

    report = parse_uploaded_history("327446274870", source)

    assert report["source"] == "local_upload"
    assert report["parsed_rows"] == 202
    assert report["observed_row_units"] == 213
    assert report["coverage_complete"] is False
    assert "<table" not in repr(report)
    assert "[redacted]" not in repr(report)


@pytest.mark.parametrize(
    ("item_id", "source"),
    [("https://example.com", "<table></table>"), ("123456789", "x" * 2_000_001)],
)
def test_uploaded_page_rejects_invalid_item_or_oversized_html(item_id, source):
    with pytest.raises(ValueError):
        parse_uploaded_history(item_id, source)

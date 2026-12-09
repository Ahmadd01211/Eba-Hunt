import json
from pathlib import Path

from tools.history_inspect import inspect_html, main

FIXTURE = Path(__file__).parents[1] / "fixtures/history/user-table-327446274870.html"


def test_inspect_saved_capture_reports_parsed_rows_and_explicit_limits():
    report = inspect_html(FIXTURE, row_limit=2)

    assert report["parsed_rows"] == 202
    assert report["observed_row_units"] == 213
    assert report["errors"] == []
    assert report["coverage_complete"] is False
    assert report["stable_transaction_ids"] is False
    assert len(report["sample_rows"]) == 2
    assert report["sample_rows"][0]["quantity"] == 1
    assert report["sample_rows"][0]["variation"] == "CHOOSE YOUR POKÉMON: 13.Minccino"


def test_inspect_command_writes_json_without_making_a_network_request(capsys):
    assert main([str(FIXTURE), "--row-limit", "1"]) == 0

    output = capsys.readouterr().out
    report = json.loads(output)
    assert report["parsed_rows"] == 202
    assert len(report["sample_rows"]) == 1
    assert r"\u00c9" in output


def test_inspect_command_returns_nonzero_for_unrecognized_saved_page(tmp_path, capsys):
    page = tmp_path / "blocked.html"
    page.write_text("<html>Sign in to eBay</html>", encoding="utf-8")

    assert main([str(page)]) == 2

    report = json.loads(capsys.readouterr().out)
    assert report["parsed_rows"] == 0
    assert report["observed_row_units"] is None
    assert "purchase_table_missing" in report["errors"]

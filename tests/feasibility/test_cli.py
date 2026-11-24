import os
import subprocess
import sys
from argparse import Namespace

import httpx
import pytest

from tools.feasibility.run import execute


def test_live_cli_requires_explicit_process_flag():
    env = {
        k: v
        for k, v in os.environ.items()
        if k not in ("RUN_EBAY_LIVE_TESTS", "HUNT_AUTHORIZED_HISTORY")
    }
    result = subprocess.run(
        [sys.executable, "-m", "tools.feasibility.run", "--live-api"],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 2
    assert "RUN_EBAY_LIVE_TESTS" in result.stderr


def test_default_cli_is_offline_and_explains_commands():
    result = subprocess.run(
        [sys.executable, "-m", "tools.feasibility.run"], capture_output=True, text=True, check=False
    )
    assert result.returncode == 0
    assert "offline" in result.stdout.lower()
    assert "--live-api" in result.stdout


def test_gate_cli_missing_evidence_is_no_go(tmp_path):
    result = subprocess.run(
        [sys.executable, "-m", "tools.feasibility.gates", "--directory", str(tmp_path)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 3
    assert "no_go" in result.stdout


@pytest.mark.parametrize(
    "denied_stage,status", [("token", 401), ("enrichment", 403), ("enrichment", 429)]
)
async def test_chained_probe_stops_after_terminal_api_failure(
    tmp_path, monkeypatch, denied_stage, status
):
    monkeypatch.chdir(tmp_path)
    (tmp_path / ".env").write_text(
        "EBAY_CLIENT_ID=fake\nEBAY_CLIENT_SECRET=fake\n", encoding="utf-8"
    )
    paths = []
    history_calls = []

    async def history_stub(*args, **kwargs):
        history_calls.append(args)
        return {"status": "blocked"}

    monkeypatch.setattr("tools.feasibility.run.run_history_probe", history_stub)

    def upstream(request):
        path = request.url.path
        paths.append(path)
        if path.endswith("/token"):
            return httpx.Response(
                status if denied_stage == "token" else 200, json={"access_token": "fixture"}
            )
        if path.endswith("/get_default_category_tree_id"):
            return httpx.Response(200, json={"categoryTreeId": "0"})
        if path.endswith("/get_category_subtree"):
            return httpx.Response(
                200,
                json={
                    "categorySubtreeNode": {
                        "category": {"categoryId": "200"},
                        "leafCategoryTreeNode": True,
                    }
                },
            )
        if path.endswith("/search"):
            return httpx.Response(200, json={"itemSummaries": [{"itemId": "v1|111111111111|0"}]})
        if "/item/" in path:
            return httpx.Response(status)
        return httpx.Response(200, text="<html>history must not be requested</html>")

    monkeypatch.setattr(
        "tools.feasibility.run.httpx.AsyncHTTPTransport",
        lambda **kwargs: httpx.MockTransport(upstream),
    )
    args = Namespace(
        live_api=True,
        history_from_discovery=True,
        history_item="111111111111" if denied_stage == "token" else None,
        access_reference="user-url",
        target="fixture",
    )
    assert await execute(args) == 3
    assert history_calls == []
    assert not (tmp_path / "docs/feasibility/history-evidence.json").exists()
    assert all("purchaseHistory" not in path for path in paths)

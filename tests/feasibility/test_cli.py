import os
import subprocess
import sys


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

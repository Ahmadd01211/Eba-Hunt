import os
from pathlib import Path

import httpx
import pytest

from tools.feasibility.api_probe import run_api_probe
from tools.feasibility.config import load_probe_settings, probe_config

pytestmark = pytest.mark.live


async def test_real_category_discovery():
    if os.environ.get("RUN_EBAY_LIVE_TESTS") != "1":
        pytest.skip("Explicit process live opt-in required; skip is not feasibility PASS")
    settings = load_probe_settings(Path(".env"), dict(os.environ))
    if not settings.get("EBAY_CLIENT_ID") or not settings.get("EBAY_CLIENT_SECRET"):
        pytest.fail("Credentials unavailable; values suppressed")
    config = probe_config(settings)
    report = await run_api_probe(config, httpx.AsyncHTTPTransport(retries=0))
    assert report["discovery"], report["reason_codes"]
    assert report["enrichment"], report["reason_codes"]
    # Transport/discovery PASS is not complete Gate B: quota/target proof remains separate.

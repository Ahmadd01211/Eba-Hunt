import os

import httpx
import pytest

from tools.feasibility.api_probe import ProbeConfig, run_api_probe

pytestmark = pytest.mark.live


async def test_real_category_discovery():
    if os.environ.get("RUN_EBAY_LIVE_TESTS") != "1":
        pytest.skip("Explicit process live opt-in required; skip is not feasibility PASS")
    from dotenv import load_dotenv

    load_dotenv(override=False)
    if not os.environ.get("EBAY_CLIENT_ID") or not os.environ.get("EBAY_CLIENT_SECRET"):
        pytest.fail("Credentials unavailable; values suppressed")
    config = ProbeConfig(
        client_id=os.environ["EBAY_CLIENT_ID"], client_secret=os.environ["EBAY_CLIENT_SECRET"]
    )
    report = await run_api_probe(config, httpx.AsyncHTTPTransport(retries=0))
    assert report["discovery"], report["reason_codes"]
    assert report["enrichment"], report["reason_codes"]
    # Transport/discovery PASS is not complete Gate B: quota/target proof remains separate.

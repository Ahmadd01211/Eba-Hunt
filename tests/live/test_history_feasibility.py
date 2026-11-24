import os

import pytest

from tools.feasibility.history_probe import run_history_probe

pytestmark = pytest.mark.live


async def test_real_history_access_and_coverage():
    if (
        os.environ.get("RUN_EBAY_LIVE_TESTS") != "1"
        or os.environ.get("HUNT_AUTHORIZED_HISTORY") != "1"
    ):
        pytest.skip("Explicit process live/history opt-in required; skip is not PASS")
    item = os.environ.get("EBAY_HISTORY_ITEM_ID")
    reference = os.environ.get("HUNT_HISTORY_ACCESS_REFERENCE", "")
    if not item or not reference:
        pytest.fail("History item/reference missing; no request made")
    report = await run_history_probe(item, live_opt_in=True, authorization_ref=reference)
    assert report["classification"] == "unverified_markup", report["classification"]
    # Remain RED until an actual parser/manual coverage audit is implemented and proven.
    assert report["parser_verified"], "Real parser agreement not established"
    assert report["coverage_proven"], "Real coverage proof not established"

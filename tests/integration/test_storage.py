import gzip
from datetime import UTC, datetime, timedelta

import pytest
from hunt_collector.storage import PrivateHtmlStore

pytestmark = pytest.mark.integration


async def test_private_gzip_artifacts_expire_inside_configured_root(tmp_path):
    root = tmp_path / "private"
    outside = tmp_path / "keep.txt"
    outside.write_text("keep", encoding="utf-8")
    store = PrivateHtmlStore(root)
    now = datetime(2026, 11, 24, tzinfo=UTC)
    body = b"sensitive fixture bytes"

    await store.save_html("00000000-0000-0000-0000-000000000001", "123456789", body, now)
    await store.save_html(
        "00000000-0000-0000-0000-000000000002",
        "123456789",
        body,
        now + timedelta(hours=1),
    )

    artifacts = list(root.rglob("*.html.gz"))
    assert len(artifacts) == 2
    assert all(gzip.decompress(path.read_bytes()) == body for path in artifacts)
    assert all(path.is_relative_to(root.resolve()) for path in artifacts)
    assert await store.purge_expired(now + timedelta(seconds=1)) == 1
    remaining = list(root.rglob("*.html.gz"))
    assert len(remaining) == 1
    assert remaining[0].name.startswith(str(int((now + timedelta(hours=1)).timestamp())))
    assert outside.read_text(encoding="utf-8") == "keep"

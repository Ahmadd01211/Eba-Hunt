import httpx
import pytest


@pytest.fixture(autouse=True)
def prevent_unmarked_network(request, monkeypatch):
    if request.node.get_closest_marker("live"):
        return

    async def forbidden(*args, **kwargs):
        pytest.fail("Real HTTP transport forbidden in offline tests; use MockTransport")

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", forbidden)

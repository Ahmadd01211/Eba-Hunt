"""Bounded orchestration for authorized item purchase-history retrieval."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import timedelta
from typing import Protocol
from urllib.parse import parse_qs, urljoin, urlsplit

import httpx
from hunt_contracts.models import CollectionRequest, CollectionResult

from .coverage import assess_coverage
from .history_parser import sanitize_history_html
from .parser_adapter import ParsedPage, parse_page
from .retry import retry_delay

MAX_ATTEMPTS = 3
MAX_REDIRECTS = 3
BLOCK_COOLDOWN_SECONDS = 900
TRANSIENT_STATUS = {408, 425, 429}
CHALLENGE_MARKERS = (
    b"captcha",
    b"robot check",
    b"verify you are human",
    b"access denied",
    b"sign in to ebay",
)


@dataclass(frozen=True)
class FetchResult:
    status_code: int
    headers: Mapping[str, str]
    body: bytes
    final_url: str
    redirect_url: str | None = None


class Clock(Protocol):
    def now(self): ...

    async def sleep(self, seconds: float) -> None: ...


class Fetcher(Protocol):
    async def fetch(self, item_id: str, url: str | None = None) -> FetchResult: ...


class PrivateStore(Protocol):
    async def save_html(self, job_id, item_id: str, body: bytes, expires_at) -> str: ...


class Controls(Protocol):
    async def reserve_request(self, job_id, item_id: str, limit: int, deadline) -> bool: ...

    async def remaining_cooldown(self) -> float: ...

    async def set_cooldown(self, seconds: float) -> None: ...

    async def acquire_slot(self, deadline, clock) -> str | None: ...

    async def release_slot(self, token: str) -> None: ...


def _safe_history_url(value: str, item_id: str) -> bool:
    try:
        parsed = urlsplit(value)
        return (
            parsed.scheme == "https"
            and parsed.hostname == "www.ebay.com"
            and parsed.port in (None, 443)
            and parsed.username is None
            and parsed.password is None
            and parsed.path == "/bin/purchaseHistory"
            and parse_qs(parsed.query).get("item") == [item_id]
            and not parsed.fragment
        )
    except ValueError:
        return False


def _header(headers: Mapping[str, str], name: str) -> str | None:
    wanted = name.casefold()
    return next((value for key, value in headers.items() if key.casefold() == wanted), None)


class HttpxHistoryFetcher:
    """Fetch only fixed eBay purchase-history URLs and return redirects for validation."""

    def __init__(self, client: httpx.AsyncClient, *, max_bytes: int = 2_000_000) -> None:
        if max_bytes < 1:
            raise ValueError("max_bytes must be positive")
        self.client = client
        self.max_bytes = max_bytes

    async def fetch(self, item_id: str, url: str | None = None) -> FetchResult:
        if not item_id.isascii() or not item_id.isdigit() or not 9 <= len(item_id) <= 15:
            raise ValueError("invalid_item_id")
        target = url or f"https://www.ebay.com/bin/purchaseHistory?item={item_id}"
        if not _safe_history_url(target, item_id):
            raise ValueError("unsafe_history_url")
        async with self.client.stream("GET", target, follow_redirects=False) as response:
            chunks = bytearray()
            if response.status_code not in {301, 302, 303, 307, 308}:
                async for chunk in response.aiter_bytes():
                    if len(chunks) + len(chunk) > self.max_bytes:
                        raise ValueError("history_response_too_large")
                    chunks.extend(chunk)
            location = response.headers.get("location")
            redirect_url = urljoin(str(response.url), location) if location else None
            return FetchResult(
                response.status_code,
                dict(response.headers),
                bytes(chunks),
                str(response.url),
                redirect_url,
            )


class SystemClock:
    def now(self):
        from datetime import UTC, datetime

        return datetime.now(UTC)

    async def sleep(self, seconds: float) -> None:
        import asyncio

        await asyncio.sleep(seconds)


async def _result(
    request: CollectionRequest,
    pages: list[ParsedPage],
    stop_reason: str,
    requests_used: int,
) -> CollectionResult:
    windows = []
    for window in request.windows:
        start, end = request.window_bounds(window.days)
        windows.append(assess_coverage(pages, start, end))
    return CollectionResult(windows=windows, stop_reason=stop_reason, requests_used=requests_used)


async def collect(
    request: CollectionRequest,
    fetcher: Fetcher,
    clock: Clock,
    store: PrivateStore,
    controls: Controls,
    *,
    jitter_source=lambda: 0.0,
    max_attempts: int = MAX_ATTEMPTS,
    retry_base_seconds: float = 1.0,
    retry_cap_seconds: float = 30.0,
    blocked_cooldown_seconds: int = BLOCK_COOLDOWN_SECONDS,
    retention_hours: int = 24,
    request_timeout_seconds: float = 10.0,
) -> CollectionResult:
    """Fetch one known history page with bounded retries; never infer exhaustion."""
    if request_timeout_seconds <= 0:
        raise ValueError("request_timeout_seconds must be positive")
    if isinstance(max_attempts, bool) or not 1 <= max_attempts <= MAX_ATTEMPTS:
        raise ValueError("max_attempts must be between 1 and 3")
    pages: list[ParsedPage] = []
    requests_used = 0
    origin_cooldown = await controls.remaining_cooldown()
    if origin_cooldown > 0:
        return await _result(request, pages, "cooldown", requests_used)

    url: str | None = None
    redirect_count = 0
    attempt = 0
    while attempt < max_attempts:
        now = clock.now()
        if now >= request.deadline:
            return await _result(request, pages, "deadline", requests_used)
        if await controls.remaining_cooldown() > 0:
            return await _result(request, pages, "cooldown", requests_used)
        slot = await controls.acquire_slot(request.deadline, clock)
        if slot is None:
            reason = "deadline" if clock.now() >= request.deadline else "origin_busy"
            return await _result(request, pages, reason, requests_used)
        if await controls.remaining_cooldown() > 0:
            await controls.release_slot(slot)
            return await _result(request, pages, "cooldown", requests_used)
        rate_limit_delay = None
        remaining_seconds = max(0.0, (request.deadline - clock.now()).total_seconds())
        deadline_limits_fetch = remaining_seconds <= request_timeout_seconds
        fetch_timeout_seconds = min(request_timeout_seconds, remaining_seconds)
        try:
            if not await controls.reserve_request(
                request.job_id, request.item_id, request.max_requests, request.deadline
            ):
                return await _result(request, pages, "request_budget_exhausted", requests_used)
            requests_used += 1
            attempt += 1
            async with asyncio.timeout(fetch_timeout_seconds):
                response = await fetcher.fetch(request.item_id, url)
            if (
                response.status_code in {401, 403}
                or (
                    response.status_code == 200
                    and any(marker in response.body.lower() for marker in CHALLENGE_MARKERS)
                )
                or (
                    response.redirect_url
                    and not _safe_history_url(response.redirect_url, request.item_id)
                )
            ):
                await controls.set_cooldown(blocked_cooldown_seconds)
            elif response.status_code == 429:
                rate_limit_delay = retry_delay(
                    attempt,
                    _header(response.headers, "Retry-After"),
                    clock.now(),
                    jitter_source(),
                    base_seconds=retry_base_seconds,
                    cap_seconds=retry_cap_seconds,
                )
                await controls.set_cooldown(rate_limit_delay)
        except TimeoutError:
            await controls.release_slot(slot)
            slot = None
            if deadline_limits_fetch or clock.now() >= request.deadline:
                return await _result(request, pages, "deadline", requests_used)
            if attempt >= max_attempts:
                break
            delay = retry_delay(
                attempt,
                None,
                clock.now(),
                jitter_source(),
                base_seconds=retry_base_seconds,
                cap_seconds=retry_cap_seconds,
            )
            if clock.now() + timedelta(seconds=delay) > request.deadline:
                return await _result(request, pages, "deadline", requests_used)
            await clock.sleep(delay)
            continue
        except (httpx.TimeoutException, httpx.NetworkError, OSError):
            await controls.release_slot(slot)
            slot = None
            if attempt >= max_attempts:
                break
            delay = retry_delay(
                attempt,
                None,
                clock.now(),
                jitter_source(),
                base_seconds=retry_base_seconds,
                cap_seconds=retry_cap_seconds,
            )
            if clock.now() + timedelta(seconds=delay) > request.deadline:
                return await _result(request, pages, "deadline", requests_used)
            await clock.sleep(delay)
            continue
        except ValueError:
            await controls.release_slot(slot)
            slot = None
            return await _result(request, pages, "response_rejected", requests_used)
        finally:
            if slot is not None:
                await controls.release_slot(slot)

        if response.redirect_url:
            if not _safe_history_url(response.redirect_url, request.item_id):
                return await _result(request, pages, "blocked", requests_used)
            redirect_count += 1
            if redirect_count > MAX_REDIRECTS:
                return await _result(request, pages, "redirect_limit", requests_used)
            url = response.redirect_url
            continue

        if response.status_code == 404:
            return await _result(request, pages, "item_not_found", requests_used)
        if response.status_code in {401, 403}:
            return await _result(request, pages, "blocked", requests_used)
        if response.status_code in TRANSIENT_STATUS or 500 <= response.status_code < 600:
            retry_header = response.headers.get("Retry-After")
            delay = rate_limit_delay or retry_delay(
                attempt,
                retry_header or _header(response.headers, "Retry-After"),
                clock.now(),
                jitter_source(),
                base_seconds=retry_base_seconds,
                cap_seconds=retry_cap_seconds,
            )
            if attempt >= max_attempts:
                break
            if clock.now() + timedelta(seconds=delay) > request.deadline:
                return await _result(request, pages, "deadline", requests_used)
            await clock.sleep(delay)
            if response.status_code == 429:
                remaining = await controls.remaining_cooldown()
                if remaining > 0:
                    if clock.now() + timedelta(seconds=remaining) > request.deadline:
                        return await _result(request, pages, "deadline", requests_used)
                    await clock.sleep(remaining)
            continue
        if not 200 <= response.status_code < 300:
            return await _result(request, pages, "upstream_error", requests_used)

        normalized_body = response.body.lower()
        if any(marker in normalized_body for marker in CHALLENGE_MARKERS):
            return await _result(request, pages, "blocked", requests_used)

        parsed_page = parse_page(response.body, "pending-private-reference", request.item_id)
        if parsed_page.semantic_state != "history_rows":
            pages.append(parsed_page)
            return await _result(request, pages, "parse_unresolved", requests_used)
        sanitized_html = sanitize_history_html(response.body)
        if sanitized_html is None:
            pages.append(parsed_page)
            return await _result(request, pages, "privacy_sanitization_failed", requests_used)
        try:
            artifact_ref = await store.save_html(
                request.job_id,
                request.item_id,
                sanitized_html,
                clock.now() + timedelta(hours=retention_hours),
            )
        except OSError:
            pages.append(parsed_page)
            return await _result(request, pages, "private_storage_error", requests_used)
        page = parse_page(sanitized_html, artifact_ref, request.item_id)
        pages.append(page)
        if page.semantic_state != "history_rows":
            return await _result(request, pages, "privacy_sanitization_failed", requests_used)
        if clock.now() >= request.deadline:
            return await _result(request, pages, "deadline", requests_used)
        # M4's parser has no cursor evidence. A successful page is partial by definition.
        return await _result(request, pages, "pagination_unavailable", requests_used)

    return await _result(request, pages, "retry_exhausted", requests_used)

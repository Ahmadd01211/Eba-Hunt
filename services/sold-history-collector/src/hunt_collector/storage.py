"""Private temporary storage for compressed history response bodies."""

import asyncio
import gzip
import hashlib
import math
import os
import re
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

_ARTIFACT = re.compile(r"(?P<expires>[0-9]{1,12})-(?P<digest>[a-f0-9]{64})\.html\.gz$")


class PrivateHtmlStore:
    def __init__(self, root: str | Path):
        self.root = Path(root).expanduser().resolve()

    async def save_html(self, job_id, item_id: str, body: bytes, expires_at: datetime) -> str:
        return await asyncio.to_thread(self._save_html, job_id, item_id, body, expires_at)

    def _save_html(self, job_id, item_id: str, body: bytes, expires_at: datetime) -> str:
        try:
            job = UUID(str(job_id))
        except (ValueError, TypeError, AttributeError) as exc:
            raise ValueError("invalid_job_id") from exc
        if not item_id.isascii() or not item_id.isdigit() or not 9 <= len(item_id) <= 15:
            raise ValueError("invalid_item_id")
        if expires_at.tzinfo is None or expires_at.utcoffset() is None:
            raise ValueError("expires_at must be timezone-aware")
        self.root.mkdir(parents=True, exist_ok=True)
        root = self.root.resolve(strict=True)
        directory = root / str(job) / item_id
        directory.mkdir(parents=True, exist_ok=True)
        resolved_directory = directory.resolve(strict=True)
        if not resolved_directory.is_relative_to(root):
            raise ValueError("storage path escaped configured root")
        digest = hashlib.sha256(body).hexdigest()
        expiry = math.ceil(expires_at.astimezone(UTC).timestamp())
        target = resolved_directory / f"{expiry}-{digest}.html.gz"
        payload = gzip.compress(body, mtime=0)
        fd, temp_name = tempfile.mkstemp(prefix=".hunt-", suffix=".tmp", dir=resolved_directory)
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(payload)
            os.replace(temp_name, target)
        except BaseException:
            try:
                os.unlink(temp_name)
            except FileNotFoundError:
                pass
            raise
        return f"private://sha256/{digest}"

    async def purge_expired(self, now: datetime | None = None) -> int:
        return await asyncio.to_thread(self._purge_expired, now or datetime.now(UTC))

    def _purge_expired(self, now: datetime) -> int:
        if now.tzinfo is None or now.utcoffset() is None:
            raise ValueError("now must be timezone-aware")
        if not self.root.exists():
            return 0
        root = self.root.resolve(strict=True)
        cutoff = int(now.astimezone(UTC).timestamp())
        removed = 0
        for candidate in root.rglob("*.html.gz"):
            if candidate.is_symlink():
                continue
            match = _ARTIFACT.fullmatch(candidate.name)
            if match is None or int(match.group("expires")) > cutoff:
                continue
            resolved = candidate.resolve(strict=True)
            if not resolved.is_relative_to(root) or not resolved.is_file():
                continue
            resolved.unlink()
            removed += 1
        return removed

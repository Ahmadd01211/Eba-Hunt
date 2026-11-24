import re
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit


def _sensitive(key: str) -> bool:
    normalized = re.sub(r"[^a-z0-9]", "", key.lower())
    return any(
        part in normalized
        for part in (
            "authorization",
            "cookie",
            "token",
            "secret",
            "password",
            "clientid",
            "apikey",
        )
    )


def redact_report(value: dict) -> dict:
    """Redact structured fields; callers must never include arbitrary response bodies."""

    def walk(item):
        if isinstance(item, dict):
            return {
                key: "[REDACTED]" if _sensitive(str(key)) else walk(val)
                for key, val in item.items()
            }
        if isinstance(item, (list, tuple)):
            return [walk(val) for val in item]
        if isinstance(item, str) and item.startswith(("https://", "http://")):
            parts = urlsplit(item)
            query = [
                (key, "[REDACTED]" if _sensitive(key) else val)
                for key, val in parse_qsl(parts.query, keep_blank_values=True)
            ]
            return urlunsplit(
                (parts.scheme, parts.netloc.rsplit("@", 1)[-1], parts.path, urlencode(query), "")
            )
        return item

    return walk(value)

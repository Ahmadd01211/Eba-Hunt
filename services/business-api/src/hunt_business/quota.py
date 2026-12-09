"""One Redis-backed allowance for all official eBay requests across API and worker."""

from __future__ import annotations

import os

from redis.exceptions import RedisError

_RESERVE = """
local account = tonumber(redis.call('GET', KEYS[1]) or '0')
local shared = tonumber(redis.call('GET', KEYS[2]) or '0')
if shared >= tonumber(ARGV[2]) then return 2 end
if account >= tonumber(ARGV[1]) then return 1 end
if redis.call('INCR', KEYS[1]) == 1 then redis.call('EXPIRE', KEYS[1], 86400) end
if redis.call('INCR', KEYS[2]) == 1 then redis.call('EXPIRE', KEYS[2], 86400) end
return 0
"""


class QuotaError(RuntimeError):
    pass


class EbayQuota:
    def __init__(self, redis, account_id: str | None):
        self.redis = redis
        namespace = os.environ.get("HUNT_EBAY_QUOTA_NAMESPACE", "hunt")
        self.prefix = f"{{{namespace}:ebay-quota}}"
        self.global_key = f"{self.prefix}:global"
        self.account_key = f"{self.prefix}:account:{account_id or 'local'}"
        self.global_limit = int(os.environ.get("HUNT_EBAY_GLOBAL_DAILY_LIMIT", "4000"))
        self.account_limit = int(os.environ.get("HUNT_EBAY_ACCOUNT_DAILY_LIMIT", "250"))

    async def reserve(self) -> None:
        if self.redis is None:
            raise QuotaError("ebay_quota_unavailable")
        try:
            result = await self.redis.eval(
                _RESERVE, 2, self.account_key, self.global_key, self.account_limit, self.global_limit,
            )
        except RedisError:
            raise QuotaError("ebay_quota_unavailable") from None
        if result == 2:
            raise QuotaError("ebay_global_quota_reached")
        if result == 1:
            raise QuotaError("ebay_account_quota_reached")

    async def record(self, event: str, amount: int = 1) -> None:
        if not amount or self.redis is None:
            return
        key = f"{self.prefix}:events"
        try:
            async with self.redis.pipeline(transaction=True) as pipeline:
                pipeline.hincrby(key, event, amount)
                pipeline.expire(key, 86400, nx=True)
                await pipeline.execute()
        except RedisError:
            # Observability must not make a saved offer unavailable.
            return

    async def usage(self):
        async with self.redis.pipeline(transaction=False) as pipeline:
            pipeline.mget([self.global_key, self.account_key])
            pipeline.hgetall(f"{self.prefix}:events")
            (shared, account), events = await pipeline.execute()
        return {
            "deployment_requests": int(shared or 0), "deployment_limit": self.global_limit,
            "account_requests": int(account or 0), "account_limit": self.account_limit,
            "recent_events": {
                name.decode() if isinstance(name, bytes) else name: int(value)
                for name, value in events.items()
            },
        }

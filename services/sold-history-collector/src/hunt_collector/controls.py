"""Redis-backed shared origin controls and durable request budgets."""

import math
from datetime import UTC, datetime
from uuid import uuid4


class RedisControls:
    def __init__(
        self,
        client,
        *,
        namespace="hunt:collector",
        context="production-ebay",
        concurrency_limit=1,
        lease_seconds=15,
    ):
        if not 1 <= concurrency_limit <= 10:
            raise ValueError("concurrency_limit must be between 1 and 10")
        if not 5 <= lease_seconds <= 180:
            raise ValueError("lease_seconds must be between 5 and 180")
        self.client = client
        self.namespace = namespace.rstrip(":")
        self.context = context
        self.concurrency_limit = concurrency_limit
        self.lease_seconds = lease_seconds

    @property
    def _cooldown_key(self):
        return f"{self.namespace}:origin:www.ebay.com:{self.context}:cooldown"

    @property
    def _slot_key(self):
        return f"{self.namespace}:origin:www.ebay.com:{self.context}:slot"

    async def reserve_request(self, job_id, item_id, limit, deadline):
        key = f"{self.namespace}:budget:{job_id}:{item_id}"
        remaining = max(0.0, (deadline - datetime.now(UTC)).total_seconds())
        ttl_seconds = math.ceil(remaining) + 3600
        script = """
        local current = tonumber(redis.call('GET', KEYS[1]) or '0')
        local limit = tonumber(ARGV[1])
        if current >= limit then return 0 end
        current = redis.call('INCR', KEYS[1])
        redis.call('EXPIRE', KEYS[1], ARGV[2])
        return 1
        """
        return bool(await self.client.eval(script, 1, key, int(limit), ttl_seconds))

    async def remaining_cooldown(self):
        ttl_ms = await self.client.pttl(self._cooldown_key)
        return max(0.0, ttl_ms / 1000)

    async def set_cooldown(self, seconds):
        if not math.isfinite(seconds) or seconds <= 0:
            return
        duration_ms = max(1, math.ceil(seconds * 1000))
        script = """
        local current = tonumber(redis.call('PTTL', KEYS[1]) or '-2')
        local requested = tonumber(ARGV[1])
        if current < requested then
          redis.call('SET', KEYS[1], '1', 'PX', requested)
          return requested
        end
        return current
        """
        await self.client.eval(script, 1, self._cooldown_key, duration_ms)

    async def acquire_slot(self, deadline, clock):
        while clock.now() < deadline:
            for index in range(self.concurrency_limit):
                token = str(uuid4())
                key = f"{self._slot_key}:{index}"
                if await self.client.set(key, token, nx=True, ex=self.lease_seconds):
                    return f"{index}:{token}"
            await clock.sleep(min(0.1, max(0.0, (deadline - clock.now()).total_seconds())))
        return None

    async def release_slot(self, token):
        index, value = token.split(":", 1)
        script = """
        if redis.call('GET', KEYS[1]) == ARGV[1] then
          return redis.call('DEL', KEYS[1])
        end
        return 0
        """
        await self.client.eval(script, 1, f"{self._slot_key}:{index}", value)

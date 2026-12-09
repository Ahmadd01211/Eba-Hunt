"""ARQ worker entry point for durable Hunt search jobs."""

from __future__ import annotations

import asyncio
import os
from functools import partial
from typing import ClassVar
from uuid import UUID

from arq.connections import RedisSettings
from sqlalchemy import text

from hunt_business.collector_client import collect_history
from hunt_business.config import Settings
from hunt_business.db import Database
from hunt_business.orchestrator import (
    SearchDependencies,
    _runtime_discover,
    execute_search,
)
from hunt_business.repository import JobRepository


async def startup(ctx: dict) -> None:
    settings = Settings.from_env()
    database = Database(settings.database_url)
    repository = JobRepository(database)
    ctx["hunt_database"] = database
    ctx["hunt_dependencies"] = SearchDependencies(
        repository=repository,
        discover=partial(_runtime_discover, redis=ctx["redis"]),
        collect=collect_history,
        lease_seconds=int(os.environ.get("HUNT_JOB_LEASE_SECONDS", "180")),
        collector_max_requests=int(os.environ.get("HUNT_COLLECTOR_MAX_REQUESTS", "3")),
    )
    async with database.engine.connect() as connection:
        await connection.execute(text("SELECT 1"))
    await ctx["redis"].ping()
    ctx["hunt_ready"] = True
    port = int(os.environ.get("HUNT_WORKER_HEALTH_PORT", "8010"))
    ctx["hunt_health_server"] = await asyncio.start_server(
        lambda reader, writer: _serve_health(ctx, reader, writer), "0.0.0.0", port
    )


async def shutdown(ctx: dict) -> None:
    ctx["hunt_ready"] = False
    server = ctx.pop("hunt_health_server", None)
    if server is not None:
        server.close()
        await server.wait_closed()
    database = ctx.pop("hunt_database", None)
    if database is not None:
        await database.dispose()


async def _serve_health(ctx: dict, reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
    try:
        line = await asyncio.wait_for(reader.readline(), timeout=1)
        path = line.decode("ascii", errors="ignore").split(" ")[1:2]
        if path == ["/health/live"]:
            status_line, body = "200 OK", b'{"status":"ok"}'
        elif path == ["/health/ready"] and ctx.get("hunt_ready"):
            status_line, body = "200 OK", b'{"status":"ready"}'
        elif path == ["/health/ready"]:
            status_line, body = "503 Service Unavailable", b'{"status":"starting"}'
        else:
            status_line, body = "404 Not Found", b'{"detail":"not_found"}'
        writer.write(
            f"HTTP/1.1 {status_line}\r\nContent-Type: application/json\r\n"
            f"Content-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode("ascii")
            + body
        )
        await writer.drain()
    except (OSError, TimeoutError):
        pass
    finally:
        writer.close()
        await writer.wait_closed()


async def run_search(ctx: dict, job_id: str) -> None:
    """ARQ message handler; duplicate deliveries are fenced by the database lease."""
    try:
        parsed_id = UUID(job_id)
    except (TypeError, ValueError):
        return
    dependencies = ctx.get("hunt_dependencies")
    if dependencies is None:
        raise RuntimeError("worker_not_initialized")
    await execute_search(parsed_id, dependencies)


class WorkerSettings:
    functions: ClassVar[list] = [run_search]
    redis_settings = RedisSettings.from_dsn(
        os.environ.get("HUNT_REDIS_URL", "redis://redis:6379/0")
    )
    on_startup = startup
    on_shutdown = shutdown
    max_tries = 5
    job_timeout = 900
    keep_result = 0

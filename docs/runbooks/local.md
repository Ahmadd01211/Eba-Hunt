# Local development services

This M2 setup runs PostgreSQL and Redis locally. It is for development and integration tests only; the database password is a local placeholder and must never be reused for deployment.

## Start and migrate

```powershell
Set-Location D:\hunt
.\.venv\Scripts\uv.exe sync --all-packages --group dev
docker compose -p huntdev -f infrastructure\compose.yaml up -d postgres redis
.\.venv\Scripts\python.exe -m alembic -c services\business-api\alembic.ini upgrade head
```

The database is isolated as `hunt_test`, bound to `127.0.0.1:54329`. Redis binds to `127.0.0.1:56380`. Integration tests require that exact database, loopback host and local port, and never clear existing rows; each run uses unique job IDs.

## Verify durable persistence

```powershell
.\.venv\Scripts\python.exe -m pytest -m integration tests\integration\test_repository.py -v
```

The tests use real PostgreSQL transactions and cover idempotent creation, payload conflicts, persisted evidence after a fresh repository connection, concurrent API-budget reservations and result counts, expired-lease fencing, stable transaction deduplication, and durable conflict evidence. Each claim owner value is a fresh per-attempt token; do not reuse a long-lived worker name. Transactions without stable source IDs are not saved as countable sales.

At this stage the backend images verify independent, lockfile-based package builds. The HTTP API and collector runtime are added in later milestones (M7 and M5); these package smoke checks are not live services yet.

## Build the independent backend packages

```powershell
docker build -f services\business-api\Dockerfile -t hunt-business-api:dev .
docker build -f services\sold-history-collector\Dockerfile -t hunt-sold-history-collector:dev .
docker run --rm hunt-business-api:dev
docker run --rm hunt-sold-history-collector:dev
```

## Stop services

```powershell
docker compose -p huntdev -f infrastructure\compose.yaml down
```

Use `down -v` only when intentionally deleting the local development database and Redis data.

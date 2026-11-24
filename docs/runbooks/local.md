# Local development services

This setup runs PostgreSQL, Redis, and the private history collector locally. It is for development and integration tests only; the database password is a local placeholder and must never be reused for deployment.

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

## Start the private history collector

Set a strong internal service token in the current PowerShell session before starting the collector:

```powershell
$env:HUNT_COLLECTOR_TOKEN = "<at least 32 random characters>"
docker compose -p huntdev -f infrastructure\compose.yaml up -d --build collector
```

The collector has no host-published port. Other Compose services reach it on the private Compose network at `http://collector:8001`; requests require `Authorization: Bearer $HUNT_COLLECTOR_TOKEN`. Its Redis controls share a request budget, origin cooldown, and concurrency slots. Compressed, sanitized purchase-table HTML is written to the private `hunt-history-private` volume; scripts, attributes, and buyer IDs are stripped, and expired files are purged every 60 seconds after the configured retention (24 hours by default). Do not use the local placeholder database password or a development token in deployment.

The collector only requests the fixed eBay purchase-history path for a numeric item ID. An external login redirect, an access block, or a challenge page stops collection and starts a shared cooldown. Current parser evidence cannot establish pagination, so a fetched page remains partial; live eBay access and complete-history behavior are not verified by local tests.

## Run collector tests

```powershell
.\.venv\Scripts\uv.exe run pytest tests\unit\test_retry.py tests\unit\test_collector.py tests\unit\test_collector_config.py tests\unit\test_collector_app.py -v
.\.venv\Scripts\uv.exe run pytest -m integration tests\integration\test_collector.py tests\integration\test_storage.py -v
```

The integration suite uses only the dedicated local Redis database 15 on port 56380, synthetic HTML, and an in-memory HTTP transport. It makes no eBay requests.

## Build the independent backend packages

```powershell
docker build -f services\business-api\Dockerfile -t hunt-business-api:dev .
docker build -f services\sold-history-collector\Dockerfile -t hunt-sold-history-collector:dev .
docker run --rm hunt-business-api:dev
docker run --rm --entrypoint python hunt-sold-history-collector:dev -c "import hunt_collector"
```

## Stop services

```powershell
docker compose -p huntdev -f infrastructure\compose.yaml down
```

Use `down -v` only when intentionally deleting the local development database and Redis data.

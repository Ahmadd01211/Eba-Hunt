# Hunt implementation ledger

## M7 — durable API and workflow

- **RED:** workflow tests failed on missing API/orchestrator/outbox modules; importable stubs then produced expected behavior failures.
- **Ruling:** use migration revisions 0003 and 0004 because revision 0002 already adds transaction conflict fields. Reusing it would break Alembic history.
- **Ruling:** split runtime database `hunt` from integration database `hunt_test`. The API's durable dispatcher can process outbox entries on startup; sharing test rows with runtime exposed pending fixture jobs. The additional local database and fresh-volume initializer prevent that cross-run dispatch.
- **Ruling:** API result state stays truthful when collector access is unavailable: unavailable sales evidence yields unresolved conditions, not zero sales or verified matches.
- **Implementation:** FastAPI job/category routes, ARQ handler, idempotent transactional outbox, deterministic dispatch IDs, expired-lease recovery, frozen window endpoints/deadlines, discovery checkpoints, result checkpoints, and the authenticated collector client.
- **Verification:** targeted M7 tests use local PostgreSQL/Redis, a deterministic Browse `MockTransport`, and an in-process authenticated collector endpoint. No live product search was intentionally submitted.
- **Smoke-run incident:** the first API/worker startup used `hunt_test` and dispatched old integration-test jobs before the shared-database issue was noticed. Services were stopped and the runtime database was isolated. Exact upstream requests from that brief run are unknown; do not use it as feasibility evidence. The later runtime uses the new `hunt` DB with zero jobs.
- **Current local services:** API and worker readiness passed. Collector readiness remains 503/unhealthy because `HUNT_COLLECTOR_TOKEN` is unset; this is exposed rather than hidden. No eBay history request was used to claim success.

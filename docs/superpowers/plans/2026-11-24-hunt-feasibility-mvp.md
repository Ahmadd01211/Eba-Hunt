# Hunt Feasibility and End-to-End MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove authorized eBay feasibility, then deliver a truthful category-to-evidence workflow from a fresh implementation.

**Architecture:** Independently deployable FastAPI business and collector services communicate through versioned HTTP contracts. A Redis/ARQ business worker orchestrates bounded discovery and collection, PostgreSQL persists jobs and evidence, private collector storage holds temporary HTML, and Next.js polls progress/results.

**Implemented Tech Stack:** Python 3.12, FastAPI/Pydantic 2, HTTPX, SQLAlchemy 2/Alembic/asyncpg, ARQ/Redis, pytest, Next.js/TypeScript, Vitest/Testing Library, Playwright and Docker Compose. Exact versions are pinned in repository lockfiles.

**Spec:** `docs/superpowers/specs/2026-11-24-hunt-mvp-design.md`.

## Implementation amendment — 2026-11-24

The user approved implementation and then confirmed that the former parser was deleted and Hunt should be built from scratch. This supersedes the source-recovery/preservation requirements below: P0-1 initializes a new repository in D:/hunt, with no invented legacy characterization suite. M4 will implement a fresh parser test-first after real authorized history samples establish its schema. No legacy import amendment is needed. The real-data compatibility, authorization, coverage and deployment-target gates remain mandatory. Keep the earlier inspection below as historical evidence, not a current description of the new project.

Current build status as of 2026-11-25: conditional offline M1–M9 are implemented; Phase 2 includes sorting, delivery, price and seller-exclusion filters; Phase 3.1 adds evidence CSV export; Phase 3.2 adds browser-local search presets. The live history feasibility gate remains NO-GO because the recorded purchase-history request redirected to sign-in and identity/coverage are not established. The connected local stack is now healthy after rebuilding all images; a temporary local-only collector token was generated at runtime and was not written to `.env`. See `docs/feasibility/decision.md` for current evidence and the implementation ledger for verification details.

## Global Constraints

- Never present partial observed sales as complete totals.
- Never treat unavailable history as zero sales.
- Never classify a listing as a verified match while an enabled condition remains unresolved.
- Permit conclusive filter decisions using trustworthy observed sales bounds.
- Respect user-selected candidate depth and configured API budgets.
- Do not automatically partition category searches in the initial release.
- Do not bypass eBay access restrictions or rate limits.
- Keep the two backend services independently deployable.
- Test the parser against real, authorized data before claiming production compatibility.
- Preserve existing parser source and fixtures. Characterize legacy behavior; write failing tests for changes without deleting legacy code to satisfy TDD.
- Never commit credentials, cookies, private HTML or real customer information.

## Review Focus

1. Duplicate rows across pages/retries must not inflate observed units: P0-3, M4, M5.
2. Ambiguous dates/timezones or quantities must make affected evidence unresolved: P0-3, M4.
3. HTTP 200 challenges/login/changed markup must not become empty successful history: P0-3, M4, M5.
4. Missing fields, currency mismatches and unsupported enabled filters cannot silently pass: P0-2, M3, M6.
5. Redelivery, process death and deadlines must preserve evidence and budgets: M2, M5, M7.

## Inspected state and limits of this plan

On 2026-11-24, `D:/hunt` contained only `.env` (162 bytes) and `.env.example` (574 bytes). There is no `.git`, parser, test suite or application manifest at that location. `git -C D:/hunt status --short` returned “not a git repository”. Credentials were not read. No live eBay request or product test was run. Local Python 3.12.10, Node 24.15.0 and Git 2.51.0 were observed; Docker/dependency readiness was not verified.

The referenced conversation confirms the MVP direction and visible decisions 39–42; it does not expose all 42 decisions or the contents of its advertised ten-item checklist. Exact interfaces, operational defaults and the acceptance checklist below are proposed implementation decisions, not recovered approvals.

The example environment contains discovery-mode probe defaults: category 200, destination ZIP 10001, 5 categories, 2 pages/category, 12 total calls, page size 2 and 10000 taxonomy nodes. These are not proof of API support or production limits.

## Dependency-ordered tickets and gates

| Ticket | Depends on | Deliverable |
|---|---|---|
| P0-1 | none | Source recovery, parser baseline, safe harness |
| P0-2 | P0-1 harness | Bounded API feasibility evidence |
| P0-3 | P0-1 recovered parser | Authorized history/parser feasibility evidence |
| P0-4 | P0-1/2/3 | Recorded GO/CONDITIONAL/NO-GO |
| M1 | P0-4 GO | Versioned contracts |
| M2 | M1 | Durable jobs and infrastructure |
| M3 | M1/M2/P0-2 | Bounded discovery and API filtering |
| M4 | M1/P0-3 | Preserved parser adapter and coverage |
| M5 | M2/M4 | Collector service and retry policy |
| M6 | M1/M4 | Three-state verification |
| M7 | M2/M3/M5/M6 | Worker and business API workflow |
| M8 | M7 | Basic web workflow |
| M9 | M8 | Offline and gated live acceptance |

**Gate A — source preservation:** recover and inventory the actual parser/checkout before parser integration. If not found, P0-1 remains blocked; do not write a replacement. API probe-only work may proceed independently using the harness. Do not initialize a new repository over a potentially missing checkout.

**Gate B — API:** require real authorized discovery and enrichment from the intended deployment environment, actual taxonomy/pagination behavior, supported fields, account entitlements, result limits and quota evidence. Sandbox or fixture success cannot pass this gate. Missing attributes become unsupported capabilities.

**Gate C — history:** require documented permitted access, successful intended-server retrieval, authorized real samples manually checked against parser output, stable transaction identity, demonstrated quantity/date semantics and defensible pagination/coverage. HTTP 200 or plausible counts alone are insufficient. Unknown authorization, blocks, unknown ordering/identity or unprovable coverage are explicit blockers.

**GO:** all three gates pass for a stated marketplace/category/window/environment. **CONDITIONAL:** fixture/offline integration only, clearly labeled; no live-MVP claim. **NO-GO:** stop live collector expansion and document the smallest authorized alternative. Never substitute estimates, bypasses or fabricated totals. Scope changes require a design amendment. A skipped live test is BLOCKED, never PASS.

## File map and execution conventions

All paths are relative to `D:/hunt`. Existing `.env` stays untouched. New paths are proposals; P0-1 must map them to restored equivalents before implementation so no competing parser/module is introduced.

- `packages/contracts/src/hunt_contracts/`: shared schemas; own `pyproject.toml`.
- `services/business-api/src/hunt_business/`: API, discovery, persistence, verification, worker; own `pyproject.toml` and Dockerfile.
- `services/sold-history-collector/src/hunt_collector/`: retrieval, parser adapter, coverage, private storage; own `pyproject.toml` and Dockerfile.
- `tools/feasibility/`: bounded probes/reports; `docs/feasibility/`: sanitized evidence and decisions.
- `tests/{legacy,feasibility,contracts,unit,integration,live,e2e}` and `tests/fixtures/`: authorized sanitized evidence and tests.
- `apps/web/`: Next.js app; `infrastructure/compose.yaml`: postgres, redis, API, worker, collector and web.

Run commands from PowerShell after `Set-Location D:/hunt`. P0-1 establishes a Python uv workspace and dev group; `uv sync --all-packages --group dev` provisions it and locks versions. Provision uv first if absent using the project's documented procedure. Default `uv run pytest` excludes `live` and `integration`; register both markers. Integration commands below require local PostgreSQL/Redis. Live tests require `RUN_EBAY_LIVE_TESTS=1`; history additionally requires `HUNT_AUTHORIZED_HISTORY=1` and a recorded authorization reference. Neither credential presence nor a flag proves permission.

Each ticket is RED → GREEN → regression → commit. A missing import/tool/database is a setup error, not meaningful RED: create importable signatures, then observe the named behavior fail. Existing characterization tests may pass immediately; record them as baseline, not new TDD proof. No production code before the corresponding failing behavior test. Refactor only after green. Git commands below are future instructions after source recovery; no commits were made during planning.

## Phase 0 — eBay feasibility

### P0-1: Recover source and protect parser baseline

**Files:** Create `docs/feasibility/source-inventory.md`, `.gitignore`, `pyproject.toml`, `uv.lock`, `tools/feasibility/report.py`, `tests/feasibility/test_report.py`, `tests/legacy/test_parser_characterization.py`. Preserve recovered parser at its original path; inventory its exact path, entry signature, dependency versions, fixture paths and SHA-256 before amending M4. This is the only unresolved legacy path because no parser exists in the inspected folder.

**Interfaces:** `redact_report(value: dict) -> dict` recursively redacts authorization, cookie, token and client-secret keys including case variants and nested lists; preserves non-secret evidence.

- [ ] Inventory with `Get-ChildItem -Force -Recurse D:/hunt` and `git -C D:/hunt status --short`. Locate/restore the actual source through its known location/owner. If unavailable, mark Gate A blocked, do not fabricate source. Reuse recovered manifests; initialize Git only if this is confirmed as the intended new root.
- [ ] Characterize actual parser imports and existing authorized fixtures: assert current rows, units, date output and duplicates. Run `uv run pytest tests/legacy -v`; record baseline failures without silently changing parser behavior.
- [ ] Write `test_redacts_nested_secrets_preserves_status`: assert no sensitive values survive nested dictionaries/lists, while `status` and `request_count` remain. Run `uv run pytest tests/feasibility/test_report.py -v`; expect an assertion failure for leaked nested values.
- [ ] Implement redaction/harness. Ignore `.env`, private HTML/evidence, virtual environments and outputs; retain `.env.example`. Ensure default pytest never makes network calls.
- [ ] Run targeted test and `uv run pytest`; expect new tests green, report legacy failures explicitly. Gate A requires baseline understood and source preserved.
- [ ] `git add .gitignore pyproject.toml uv.lock tools/feasibility/report.py tests/feasibility/test_report.py tests/legacy/test_parser_characterization.py docs/feasibility/source-inventory.md`; `git commit -m "test: preserve parser baseline and safe probes"`.

### P0-2: Prove bounded API discovery and supported enrichment

**Files:** Create `tools/feasibility/api_probe.py`, `tests/feasibility/test_api_probe.py`, `tests/live/test_api_feasibility.py`, `tests/fixtures/ebay/api-capabilities.json`, `docs/feasibility/api-evidence.md`.

**Interfaces:** In api_probe define `ProbeConfig`, `ProbeReport`, and `run_api_probe(config: ProbeConfig, transport: httpx.AsyncBaseTransport, clock: Clock) -> ProbeReport`. Clock exposes `now() -> datetime`, async `sleep(seconds: float) -> None`. Report contains category/leaf IDs, unique item count, supported/missing fields, requests used, truncation and sanitized errors.

- [ ] Write `test_global_budget_counts_all_attempts`, `test_no_keyword_or_automatic_partition`, `test_missing_fields_unsupported`, `test_unique_candidate_depth`, `test_taxonomy_cycle_and_node_limit`. Assert 12-call cap includes OAuth, taxonomy, search, enrichment and retries; a 13th call never occurs. Repeated items do not inflate depth; traversal limits/invalid pagination produce explicit truncation.
- [ ] Run `uv run pytest tests/feasibility/test_api_probe.py -v`; observe behavioral failures.
- [ ] Consult current official eBay developer documentation at execution time; record URLs/date, entitlements and supported route/filter parameters. Implement bounded probe using observed schemas, not assumptions in this plan. Expand category to leaves only as supported; never synthesize price/brand search partitions. Use example defaults only where actually supported and record corrections.
- [ ] Run targeted/default tests. With provisioned authorization set `$env:RUN_EBAY_LIVE_TESTS='1'`, then run `uv run pytest -m live tests/live/test_api_feasibility.py -v`. Require real category discovery, pagination if available and enrichment of a discovered item. Empty results prove transport only; skips/denials are blockers.
- [ ] Record host/region, marketplace, UTC timestamp, revision, sanitized request IDs, endpoint parameters, field presence, destination/currency behavior, quotas and source/result limits. Gate B remains blocked where evidence is missing; sanitized replay fixtures include provenance.
- [ ] `git add tools/feasibility/api_probe.py tests/feasibility/test_api_probe.py tests/live/test_api_feasibility.py tests/fixtures/ebay/api-capabilities.json docs/feasibility/api-evidence.md`; `git commit -m "test: establish bounded API feasibility"`.

### P0-3: Prove authorized history and existing parser compatibility

**Files:** Create `tools/feasibility/history_probe.py`, `tests/feasibility/test_history_probe.py`, `tests/live/test_history_feasibility.py`, `tests/fixtures/history/{manifest.json,complete.html,overlap.html,blocked.html,changed.html}`, `docs/feasibility/history-evidence.md`. Reuse parser unchanged at P0-1's recorded exact path.

**Interfaces:** `run_history_probe(config: HistoryProbeConfig, fetch: AuthorizedFetcher, parse: LegacyParserCallable) -> HistoryProbeReport`. Fetcher's async `fetch(url: str) -> FetchResponse` returns status, headers, bytes and final URL. Approved host/routes derive from authorization evidence, never arbitrary caller URLs. Distinguish transport success, parse success and coverage proof.

- [ ] Write `test_requires_authorization_and_opt_in`, `test_200_challenge_is_not_empty`, `test_overlap_does_not_inflate_units`, `test_ambiguous_dates_or_quantities_unresolved`, `test_no_next_link_is_not_coverage_proof`. Assert no network without both flags/reference; pagination loops stop incomplete; unknown stable identity prevents conclusive bounds.
- [ ] Run `uv run pytest tests/feasibility/test_history_probe.py -v`; observe RED. Implement only probe safety/reporting around the preserved parser.
- [ ] Obtain permitted intended-server samples: manually checkable complete history, overlapping pages, unavailable/partial history and boundary dates. Record permitted method/scope/retention without secrets, row identity, units-versus-transactions meaning, timezone, pagination tokens and source caps. No bypasses or fabricated “real” fixtures.
- [ ] Run targeted/default tests, then with both flags and permission reference provisioned run `uv run pytest -m live tests/live/test_history_feasibility.py -v`. Compare parsed rows/units/dates with manual annotations. Any mismatch blocks compatibility and requires a separate regression-first parser fix.
- [ ] Document the actual coverage rule: all required pages without gaps, trustworthy deduplicated rows, and demonstrated ordering crossing the window boundary or authoritative exhaustion. Missing next link alone, date ambiguity or capped source cannot prove complete coverage. Record supported windows and limitations.
- [ ] `git add tools/feasibility/history_probe.py tests/feasibility/test_history_probe.py tests/live/test_history_feasibility.py tests/fixtures/history docs/feasibility/history-evidence.md`; `git commit -m "test: establish authorized history feasibility"`.

### P0-4: Enforce the evidence-based go/no-go

**Files:** Create `tools/feasibility/gates.py`, `tests/feasibility/test_gates.py`, `docs/feasibility/decision.md`.

**Interfaces:** `evaluate_gates(source: dict, api: dict, history: dict) -> GateDecision` with `state: go|conditional|no_go`, reasons and supported scope. Evidence must match intended environment/revision/scope; rerun when target changes.

- [ ] Write `test_missing_or_skipped_never_go`, `test_fixture_only_conditional`, `test_unknown_coverage_never_go`, `test_go_requires_all_gates_same_target`. Run `uv run pytest tests/feasibility/test_gates.py -v`; observe assertion failures.
- [ ] Implement evaluator and `uv run python -m tools.feasibility.gates` CLI: exit 0 GO, 2 CONDITIONAL, 3 NO-GO. Unknown authorization is no-go for live collection; missing evidence is not optimistic success.
- [ ] Run targeted/default suites and gate CLI. Write actual decision, evidence paths, limitations, blocker owners and smallest next investigation. Only GO permits a live verified-MVP claim; any conditional offline continuation must be clearly agreed/labeled.
- [ ] `git add tools/feasibility/gates.py tests/feasibility/test_gates.py docs/feasibility/decision.md`; `git commit -m "docs: record feasibility gate decision"`.

## Phase 1 — end-to-end MVP, after GO

### M1: Versioned search and evidence contracts

**Files:** Create `packages/contracts/{pyproject.toml,openapi.json}`, `packages/contracts/src/hunt_contracts/{__init__.py,models.py}`, `tests/contracts/test_models.py`.

**Interfaces:** Pydantic models in models.py:

- `SearchRequest(marketplace, category_id, destination_zip, candidate_depth, max_api_calls, currency, min_price?, max_price?, sales_windows)`.
- `SalesWindow(days, minimum?, maximum?)`: positive days within gate-supported scope; nonnegative unit thresholds.
- `Listing(item_id, title, url, price?, shipping?, currency?, attributes, unresolved_fields)`.
- `Transaction(source_id, item_id, occurred_at, quantity)`: aware UTC datetime, positive integer units.
- `WindowEvidence(start, end, observed_units: int|None, complete: bool, trustworthy: bool, page_refs, reason_codes)`: interval `[start,end)`.
- `ConditionResult(name, state: pass|fail|unresolved, reason)`.
- `ListingResult(listing, conditions, decision: verified_match|rejected|unverified, windows)`.
- `JobView(id, state, progress, results, budget_used, truncated, reason_codes)`.
- `CollectionRequest(job_id, item_id, windows, window_end, deadline, max_requests)` freezes each relative sales window to a UTC end anchor so redelivery reuses the same `[start, end)` interval.
- `CollectionResult(windows, stop_reason, requests_used)`.

- [x] Write contract tests for unknown units as null, invalid ranges/windows, UTC timestamps, exact decimals, trustworthy evidence, decision consistency, persistence-safe integer/identifier values, and stable collection-window anchors.
- [x] Run targeted contract tests in RED before implementation. Implement version-1 Pydantic schemas and an OpenAPI 3.1 export CLI.
- [x] Run targeted/default suites; regenerate `packages/contracts/openapi.json` from the contract exporter.
- [x] M1 is complete as conditional offline development while Phase0 GO remains blocked; no live collection or verified-sales claim is implied.

### M2: Durable persistence and independent service foundation

**Files:** Create root `.dockerignore`, service pyprojects/Dockerfiles, `services/business-api/src/hunt_business/{__init__.py,config.py,db.py,models.py,repository.py}`, `services/business-api/alembic.ini`, `services/business-api/migrations/{env.py,versions/0001_jobs_evidence.py,versions/0002_transaction_conflicts.py}`, `infrastructure/compose.yaml`, `tests/integration/test_repository.py`, `tests/unit/test_database_config.py`, `docs/runbooks/local.md`. Extend workspace lock.

**Interfaces:** Async `JobRepository.create(request: SearchRequest, idempotency_key: str) -> JobView`, `claim(job_id: UUID, owner: unique_claim_token, lease_seconds: int) -> bool`, `save_result(job_id, result: ListingResult, owner) -> None`, `save_transaction(job_id, transaction, owner) -> None`, `record_discovery_progress(job_id, count, owner, ...) -> bool`, `transition(job_id, expected_state, next_state, owner) -> bool`, and `reserve_api_call(job_id, limit, owner) -> bool`. Every running-job write is fenced by the current unexpired claim token. Unique per-job/item results and stable source transactions; contradictory duplicate transaction observations persist a conflict flag, while transactions without a stable source ID are not countable. Requests are atomically charged before network, including failures/retries. Same key/different request is conflict.

- [x] Write real-PostgreSQL tests for idempotency, payload conflicts, restart persistence, concurrent budgets/results, expired-lease recovery/fencing, transaction deduplication/conflicts, monotonic progress, and safe integration-database targeting.
- [x] Start local PostgreSQL and Redis with `docker compose -p huntdev -f infrastructure/compose.yaml up -d postgres redis`; apply migrations and observe repository and URL-safety failures before fixes.
- [x] Implement durable job/evidence schema and atomic repository operations. Both backend packages build independently from the shared lockfile and use the shared contracts; HTTP runtimes remain in later M5/M7 milestones.
- [x] Run the integration/default suites, validate Compose and Alembic metadata, and exercise migration downgrade/upgrade only against the dedicated local `hunt_test` database.
- [x] Stage only M1/M2 implementation files and lock changes; commit the completed local development slice.

### M3: Bounded discovery and truthful basic filtering

**Files:** Create `services/business-api/src/hunt_business/{ebay.py,discovery.py,prefilter.py}`, `tests/unit/{test_discovery.py,test_prefilter.py}`, `tests/integration/test_discovery_budget.py`.

**Interfaces:** `discover(request: SearchRequest, budget: ApiBudget) -> DiscoveryResult` yields unique listings/truncation/reasons; `ApiBudget.reserve() -> bool` wraps M2 atomic reservation. `prefilter(listing: Listing, request: SearchRequest) -> list[ConditionResult]`. Inclusive item-price bounds, shipping displayed separately; currency mismatch/missing fields unresolved. This price definition is a proposed default, not a recovered prior decision.

- [ ] Write `test_category_only_leaf_discovery`, `test_stops_at_unique_depth_and_budget`, `test_duplicate_leaf_items`, `test_source_cap_does_not_trigger_partition`, `test_missing_price_currency_unresolved`, `test_inclusive_price_bounds`. Assert no request exceeds persisted budget; source truncation is visible.
- [ ] Run `uv run pytest tests/unit/test_discovery.py tests/unit/test_prefilter.py -v`; observe RED. Implement only evidence-supported API routes/fields from P0-2. Charge OAuth renewal/retries, cache token privately with expiry, reject unsupported enabled filters.
- [ ] Run targeted/default tests and `uv run pytest -m integration tests/integration/test_discovery_budget.py -v`; concurrent leaves share one atomic budget, no automatic search partitioning.
- [ ] Stage the three source files and three test files explicitly; `git commit -m "feat: discover bounded category candidates"`.

### M4: Adapt the current parser and add coverage engine

**Files:** Use the parser rebuilt in M1/P0-3 at `services/sold-history-collector/src/hunt_collector/history_parser.py`; create `parser_adapter.py`, `coverage.py`, `tests/unit/test_parser_adapter.py`, and `tests/unit/test_coverage.py`. This amends the original source-preservation assumption because the user confirmed the original parser was deleted and asked to build Hunt from scratch. Preserve the current sanitized-fixture parser without relocating or rewriting it.

**Interfaces:** `parse_page(html: bytes, page_ref: str, item_id: str) -> ParsedPage`; define `ParsedPage(transactions, next_cursor, semantic_state, ordering_evidence, parse_errors)` in parser_adapter. `assess_coverage(pages: list[ParsedPage], start: datetime, end: datetime) -> WindowEvidence`. Freeze UTC endpoints at job creation; prove every window independently using P0-3 rules.

- [x] Write fixture, retry de-duplication, conflict, changed-markup, per-window, half-open-boundary, invalid-timezone/quantity, and missing-identity tests. Quantity 2 repeated under one stable source ID counts as 2; conflicting duplicates and missing IDs cannot support trustworthy evidence.
- [x] Run `uv run pytest tests/unit/test_parser_adapter.py tests/unit/test_coverage.py -v`; observed missing-module RED, implemented the adapter around the current parser, and observed all targeted tests GREEN. The adapter marks unrecognized/empty output unresolved and does not infer pagination from it.
- [x] Run targeted/default suites. `tests/legacy` does not exist because the user deleted the original parser; no legacy characterization tests or hashes were fabricated. The saved sanitized fixture passes manual row/unit assertions for its documented scope only.
- [x] Stage only the M4 plan, adapter, coverage and tests explicitly; commit `9d30590 feat: adapt current parser with coverage evidence`. The progress ledger records the result and verification details.

### M5: Collector service, error-aware retries and private storage

**Files:** Create `services/sold-history-collector/src/hunt_collector/{app.py,collector.py,retry.py,storage.py,config.py}`, `tests/unit/test_retry.py`, `tests/integration/{test_collector.py,test_storage.py}`.

**Interfaces:** Internal authenticated `POST /v1/collections`: M1 CollectionRequest → CollectionResult. Accept item IDs, never arbitrary URLs. Async `collect(request, fetcher, clock, store, cooldowns) -> CollectionResult`; `retry_delay(attempt: int, retry_after: str|None, now: datetime, jitter: float) -> float`. Cooldown/concurrency state shared in Redis by approved origin/access context.

Proposed configurable defaults: 3 total attempts/page, base1s exponential cap30s, jitter0–0.25s, network timeout10s, deadline60s, origin concurrency1, blocked cooldown900s, private HTML retention24h. Validate against feasibility evidence before deployment. Retry-After seconds/HTTP-date is a lower bound; if beyond deadline stop unresolved rather than retry early.

- [x] Write the fake-clock backoff, Retry-After, block/challenge, deadline-preservation, retry/deduplication, permanent-404, all-5xx retry, and three-attempt cap tests. Confirmed zero-jitter waits of1s and2s, no retry during shared cooldown, and no early retry when Retry-After exceeds the deadline.
- [x] Run `uv run pytest tests/unit/test_retry.py -v`; observed missing-module RED, then behavior RED against the importable stub. Implemented bounded retry and rate-limit handling with explicit stop reasons.
- [x] Write integration tests for unauthorized internal requests, shared Redis cooldown/budget/concurrency, frozen redelivery deadline, budget expiry after the frozen deadline, long-timeout lock leases, allowlisted redirects, safe retention deletion, private gzip data, and absence of public artifact routes. Reject external redirects and charge every redirect to the persisted request budget.
- [x] Run `uv run pytest -m integration tests/integration/test_collector.py tests/integration/test_storage.py -v`; observed missing-module RED before implementation. Add URL/host validation, internal token auth, response/time bounds, Redis coordination, and sanitized private retention. Archive only validated purchase-table columns; scripts, attributes, and buyer IDs are excluded.
- [x] Run default/targeted suites and start the collector via Compose. A local unauthenticated in-container request received503 because `HUNT_COLLECTOR_TOKEN` is unset; no history request was made.
- [x] Stage only M5 source, tests, plan, feasibility status, runbook, Compose, Dockerfile, and lock changes explicitly; implementation commit `f0c48bd feat: collect history with bounded retries and cooldowns`. User-owned `.env.example` and `docs/feasibility/history-evidence.json` were left unstaged.

**M5 status:** Conditional offline implementation is complete when committed. Live collection remains gated by Phase0 NO-GO. The M4 adapter supplies no pagination cursor, so M5 deliberately fetches one page and returns `pagination_unavailable`; it cannot prove complete windows or verified sales. Final verification: 183 default tests passed,30 deselected;28 integration tests passed; Ruff, formatting, lock, Compose config and collector Docker build/start passed.

### M6: Three-state verification and conclusive sales bounds

**Files:** Create `services/business-api/src/hunt_business/verification.py`, `tests/unit/test_verification.py`.

**Interfaces:** `evaluate_sales(evidence: WindowEvidence, minimum: int|None, maximum: int|None) -> list[ConditionResult]`; `combine_conditions(conditions: list[ConditionResult]) -> Literal['verified_match','rejected','unverified']`. Any conclusive AND failure rejects; otherwise unresolved means unverified; all pass means verified_match. Trustworthy partial observations are lower bounds only.

- [x] Parameterize assertions: partial27/min20→pass; partial12/min20→unresolved; partial27/max20→fail; partial12/max20→unresolved; complete12/max20→pass; complete12/min20→fail; complete20/min20/max20→both pass; partial20/max20→unresolved. Null/untrustworthy observations never prove bounds. Passing a partial minimum leaves complete=false. RED confirmed before implementation; all cases pass.
- [x] Add `test_all_enabled_conditions_must_resolve`, `test_failure_dominates_unresolved`, `test_windows_are_independent`: passing sales plus missing price stays unverified. `uv run pytest tests/unit/test_verification.py -v` observed RED before implementation and GREEN after.
- [x] Implement evaluators. Any conclusive failure rejects; any remaining unresolved condition produces unverified; a match requires all enabled conditions to pass. Partial totals remain incomplete.
- [x] Run targeted/default suites and Ruff checks. Full default suite:219 passed,30 deselected; Ruff check and format check passed. Commit only the verification source, tests, and this plan; user-owned feasibility/config files and unrelated offline tools remain untouched.

**M6 status:** Offline three-state verification logic is complete. This milestone evaluates supplied evidence only; it does not establish that eBay history can be collected online or that live sales are verified.

### M7: Durable business workflow and job API

**Files:** Create `services/business-api/src/hunt_business/{app.py,worker.py,orchestrator.py,collector_client.py,outbox.py}`, `services/business-api/migrations/versions/{0003_workflow_outbox.py,0004_recovery_throttle.py}`, `tests/integration/{test_search_workflow.py,test_worker_recovery.py}`. Migration 0002 was already used for transaction conflict evidence, so M7 uses 0003/0004 rather than reusing that revision.

**Interfaces:** `POST /v1/searches` with SearchRequest and Idempotency-Key →202 JobView; `GET /v1/searches/{id}` →JobView/404; `GET /v1/categories?marketplace=...` →supported taxonomy. ARQ entry async `run_search(job_id: UUID) -> None`. States queued→running→completed|partial|failed. Completed can contain unverified listings; partial means truncated workflow/deadline; failed means fatal inability, not zero results.

- [x] Write `test_category_to_verified_result`, `test_unavailable_history_unverified`, `test_budget_exhaustion_partial`, `test_stale_message_idempotent`, `test_crash_after_result_commit_resumes`, `test_commit_then_enqueue_failure_recovered`. Observed expected missing-module RED, then behavior RED. PostgreSQL and Redis integration uses deterministic Browse `MockTransport` and authenticated collector HTTP fixtures; evidence persists and price rejection skips history collection.
- [x] Implement the API, worker, leases, frozen windows/deadlines, durable candidate/result checkpoints, expired-lease recovery throttling and transactional outbox revisions 0003/0004. Queue IDs are stable per dispatch attempt; duplicate job delivery is fenced. Retries preserve charged budgets, window endpoints and evidence.
- [x] Add `test_progress_monotonic`, `test_collector_timeout_preserves_results`, plus tests for API idempotency/404, stale delivery, expired deadlines, outbox recovery, and real local Redis queue delivery. Progress remains monotonic and results follow discovery order.
- [x] Run full default and integration suites, Ruff and Compose validation:222 default tests passed,45 integration/live tests deselected;43 integration tests passed; Ruff and formatting passed; Compose config passed. M7's API and worker containers reached healthy readiness; runtime uses the separate `hunt` database while tests use `hunt_test`. The collector correctly reports not-ready while `HUNT_COLLECTOR_TOKEN` is unset. No controlled live history acceptance was run.
- [x] Stage only M7 application, migration, test, dependency, Compose and plan files; commit `feat: orchestrate durable research jobs`. Leave user-owned environment/evidence files and unrelated local tools untouched.

**M7 status:** Offline API and durable workflow are implemented. Live history remains explicitly unavailable until its internal token and Phase0 access gate are resolved. During the first local smoke start, the dispatcher briefly saw old integration-test outbox rows because runtime and test DBs shared `hunt_test`; I stopped the services and moved runtime to a fresh `hunt` DB. Those old rows were dispatched, so this event is not live-feasibility evidence and its exact upstream request count is unknown. Future Compose runs keep runtime/test databases separate.

### M8: Basic search, progress and truthful results UI

**Files:** Create `apps/web/{package.json,package-lock.json,tsconfig.json,next.config.ts,Dockerfile,vitest.config.ts,playwright.config.ts}`, `apps/web/src/app/{layout.tsx,page.tsx}`, `apps/web/src/components/{SearchForm.tsx,JobProgress.tsx,ResultTable.tsx,ResultTable.test.tsx}`, `apps/web/src/lib/{api.ts,api-types.ts}`, `apps/web/tests/search.spec.ts`.

**Interfaces:** `createSearch(input: SearchRequest, key: string): Promise<JobView>`, `getSearch(id: string): Promise<JobView>`. Generate types from M1 schema using a locked generator command in `npm run generate:types`; no handwritten divergent schemas. Basic fields: supported marketplace/category, ZIP, candidate depth/budget, currency/inclusive item-price bounds, supported sales window/min/max. Poll2s while active, stop on terminal/unmount, retain job ID for reload.

- [x] Write `renders_partial_as_at_least`, `renders_null_as_unavailable`, `separates_filter_and_total_verification`, `shows_coverage_reasons`; observe expected RED against initial component stubs, then make the evidence labels truthful. Partial 27/minimum 20 reads as a verified filter match plus an incomplete lower bound, never a total. Unknown count displays “Unavailable”, never zero; date/page coverage and budget truncation are shown.
- [x] Configure locked UI test tooling and run `npm --prefix apps/web run test -- --run`; expected RED was observed before implementation. The form/progress/results use accessible labels, grouped verified/rejected/unverified results and a same-origin proxy; private collector credentials remain server-side.
- [x] Write and run browser tests for form→job→results, blocked history→unverified, invalid ranges, network error preserving prior results, reload resume, terminal polling stop, 390/1440 viewport overflow, keyboard labels and narrow-screen evidence-table scrolling. The browser suite uses mocked API responses and performs no eBay requests.
- [x] Run UI component tests:6 passed; Playwright:8 passed; `npm --prefix apps/web run build`:passed. Manual viewport spot-check was not separate from Playwright; responsive widths, table overflow and keyboard focus were automated.
- [x] Build the production UI image successfully. Stage only M8 UI and plan files; commit `feat: add Hunt research interface`.

### M9: Complete acceptance and gated live validation

**Files:** Create `tests/e2e/test_mvp.py`, `docs/runbooks/live-validation.md`, `docs/acceptance/mvp.md`; modify `infrastructure/compose.yaml` for the connected stack and explicitly labeled fixture/demo profile.

**Interfaces:** `tests/e2e/test_mvp.py` exercises the real API, repository, outbox and worker/orchestrator with deterministic injected providers and a test queue. Existing integration tests cover Redis and collector boundaries. The `demo` Compose profile returns fixed synthetic data and never calls eBay; fixture transports are never public test hooks or arbitrary production targets.

- [x] Write deterministic full-workflow acceptance cases for durable API→outbox→worker→saved evidence and blocked-history semantics; run `.venv\Scripts\python.exe -m pytest -m integration tests/e2e/test_mvp.py -v`:2 passed. They use local fixture providers, never eBay.
- [x] Wire the connected web UI and explicit demo profile into Compose; add acceptance and live-gate runbooks. Default Python suite:222 passed,47 deselected; integration plus e2e:45 passed; UI unit:9 passed; Playwright:9 passed; Next production build:passed; Compose config and production demo image build/smoke:passed; Ruff check and format passed.
- [ ] Revalidate feasibility in the intended deployed environment and run one low-budget real category→history job with manual evidence audit. **BLOCKED:** the current recorded item probe redirected to eBay sign-in (302, zero bytes); parser and pagination/coverage are not verified; do not submit live collection as a substitute. Resume only after the access basis and endpoint are proven in the intended runtime.
- [x] Record actual offline results and explicit live BLOCKED status in `docs/acceptance/mvp.md` and `docs/runbooks/live-validation.md`; fixture/offline results are not represented as live verification.
- [x] Commit M9 test/docs/Compose wiring separately as `test: verify end-to-end MVP acceptance`; leave user-local environment/evidence and unrelated local tools untouched.

## Proposed ten-part MVP acceptance checklist

This operationalizes approved direction; it is not the missing original checklist recovered verbatim.

1. Real supported category discovery respects unique candidate depth and total API budget without automatic partitions (P0-2/M3/M9).
2. Enrichment/basic filtering uses supported fields; missing required data never silently passes (M3/M6).
3. Both backend images run independently with versioned contracts and private credentials/storage (M2/M5/M7).
4. Authorized real history parses correctly and intended-server pagination/coverage is evidenced (P0-3/M4/M9).
5. Duplicate rows/retries/redelivery never inflate units (M4/M5/M7).
6. Every enabled condition has pass/fail/unresolved; verified matches require all pass (M6/M9).
7. Partial counts, unknown history and exact totals remain distinct in API/UI, including conclusive bounds (M1/M6/M8).
8. Throttles, blocks, errors and deadlines obey retry/cooldown policy and retain evidence (M5/M9).
9. Worker/queue interruptions preserve progress, results, budgets and deadlines (M2/M7/M8).
10. One low-budget live category→verified-results run is manually audited, with unavailable-history behavior checked; otherwise fixture/offline demo only (M9).

## Later expansion: separate plans after MVP

**Phase 2:** advanced filters, seller/brand lists, ZIP delivery windows, category balancing and sorting; depend on stable capability evidence and M9. Specify exact missing-field/filter semantics before test-first tickets.

### Phase 2.1 — Local result sorting and destination delivery filter

**Status:** Implemented as a local/offline feature slice on 2026-11-24. Sorting is client-side over the returned results and does not make live sales evidence more complete. Delivery location is applied through the eBay Browse API's explicit delivery-country and postal-code filters for the four currently supported marketplaces; it does not prove that eBay returns a complete or geographically exhaustive result set.

**Upstream reference:** eBay documents `deliveryCountry` as the required delivery-location filter, `deliveryPostalCode` as its optional companion, and recommends `X-EBAY-C-ENDUSERCTX` contextual location for delivery/shipping accuracy ([Browse search](https://developer.ebay.com/develop/api/buy/browse_api/item/search), [field filters](https://developer.ebay.com/api-docs/buy/static/ref-buy-browse-filters.html)). This implementation uses both filters and the contextual header; live entitlements and returned results are still unverified.

**Files:** `apps/web/src/components/ResultTable.tsx`, its unit test and Playwright flow; `apps/web/src/app/globals.css`; `services/business-api/src/hunt_business/ebay.py`, `discovery.py`; `packages/contracts/src/hunt_contracts/models.py` and generated `openapi.json`; `apps/web/src/lib/api-types.generated.ts`; `apps/web/src/components/SearchForm.tsx` and its test; `tests/unit/test_discovery.py`; `tests/contracts/test_models.py`.

- [x] Add failing UI tests for discovery-order default, ascending price with stable ties/unknown last, and descending trustworthy observed-sales lower bounds with untrusted values last. Keep existing decision groups and incomplete-evidence labels intact.
- [x] Add failing Browse request tests for deliveryCountry/deliveryPostalCode on EBAY_US/GB/CA/AU, unsupported marketplace rejection, postal delimiter validation and continuation links that preserve or match the active delivery filter. Update the UI marketplace defaults to its matching example postal code and currency.
- [x] Verify RED before implementation, then targeted GREEN. Regenerate the OpenAPI schema and TypeScript types from the shared contract.
- [x] Verify full offline Python suite, PostgreSQL/Redis integration suite, web unit suite, Playwright suite, Ruff and formatting; rebuild the demo image. Sorting applies only within the existing decision groups and uses the first requested sales window. For supported marketplaces, send both Browse delivery filters and the recommended `X-EBAY-C-ENDUSERCTX` contextual location header.

**Next:** other Phase 2 filters and live capability-dependent features remain gated by eBay history authorization/availability, parser identity/pagination/coverage evidence, and the intended live deployment target. The current hosted history route still requires a sign-in redirect, so this slice does not advance the live feasibility gate.

### M3 follow-up — apply item-price bounds at Browse API

**Status:** Implemented as an offline request-construction correction on 2026-11-24. When a minimum or maximum item price is set, the Browse request now includes eBay's inclusive `price` range and matching `priceCurrency`, while retaining the existing local prefilter as a second check. Requests without price bounds do not send a price filter. eBay documents lower-only syntax as `price:[10]`, upper-only as `price:[..50]`, and the required currency companion ([field filters](https://developer.ebay.com/api-docs/buy/static/ref-buy-browse-filters.html), [Browse search](https://developer.ebay.com/develop/api/buy/browse_api/item/search)). No live request entitlement is claimed.

**Files:** `services/business-api/src/hunt_business/{ebay.py,discovery.py}`, `tests/unit/test_discovery.py`, and the implementation ledger.

- [x] Write parameterized failing request tests for lower/upper/both bounds and USD/GBP/CAD marketplaces; verify the delivered location stays in the combined filter.
- [x] Pass validated price bounds/currency into the Browse client, build the documented filter format, and compare all active filters on continuation URLs before rebuilding each page request with the same parameters.
- [x] Keep local inclusive prefilter checks; run targeted and full offline/integration suites, lint, and rebuild the connected API container.

### Phase 2.2 — Exclude eBay sellers from Browse results

**Status:** Implemented as an optional Browse query filter on 2026-11-25. The form accepts up to 250 comma-separated seller IDs; IDs are trimmed, validated, and rejected when duplicated without regard to case or when they contain Browse filter delimiters. The API contract enforces the same bounds, and the Browse request uses eBay's documented `excludeSellers:{seller1|seller2}` syntax. This only removes matching listings from the candidate set; it does not make the set exhaustive or affect history evidence.

**Upstream reference:** [eBay Browse field filters](https://developer.ebay.com/api-docs/buy/static/ref-buy-browse-filters.html) documents the seller exclusion filter and its pipe-separated seller IDs. Request construction has fixture coverage only; no live Browse request or entitlement is claimed.

**Files:** `apps/web/src/components/SearchForm.tsx` and its test; `services/business-api/src/hunt_business/{ebay.py,discovery.py}`; `packages/contracts/src/hunt_contracts/models.py`, generated `openapi.json`, and `apps/web/src/lib/api-types.generated.ts`; `tests/contracts/test_models.py`; `tests/unit/test_discovery.py`; acceptance matrix and implementation ledger.

- [x] Write failing contract, Browse filter and form tests for valid exclusions, malformed/delimiter values, case-insensitive duplicates and the upper bound.
- [x] Validate exclusions at both UI and API boundaries, pass the list into Browse request construction, and preserve the request contract on continuation links.
- [x] Run Python offline and integration suites, web unit tests, type generation, Ruff, and the production web build; verify seller exclusions in a focused browser scenario.
- [ ] Run the complete browser suite in a clean local environment; rebuild connected API/worker/web services and smoke-test local health (Docker Engine unavailable during this run).
- [ ] Keep the live history access gate unchanged until authorized stable access and pagination/coverage are evidenced.

### Phase 2.3 — Filter by estimated delivery window

**Scope:** Add optional inclusive earliest/latest estimated-delivery dates. Browse returns `shippingOptions.minEstimatedDeliveryDate` and `maxEstimatedDeliveryDate`; the business API preserves those dates in each listing and evaluates the requested date bounds locally. When both bounds are selected, the entire returned estimate must fit inside them. When only one bound is selected, the corresponding estimate endpoint must satisfy it. Missing or malformed required estimates are unresolved and cannot pass. The UI and CSV show the estimate as unguaranteed. This is a post-discovery filter, so it can return fewer listings than the candidate limit; it does not widen candidate/API budgets or claim an exhaustive search. No live Browse entitlement is inferred.

**Upstream reference:** [Browse item search](https://developer.ebay.com/develop/api/buy/browse_api/item/search) documents the shipping estimate fields in `shippingOptions`; the existing destination ZIP and contextual-location request are retained. eBay does not document this ETA range as an upstream search filter, so Hunt evaluates it against returned estimates.

**Files:** `packages/contracts/src/hunt_contracts/models.py` and generated `openapi.json`; `services/business-api/src/hunt_business/{discovery.py,prefilter.py}`; `tests/{contracts/test_models.py,unit/test_discovery.py,unit/test_prefilter.py}`; `apps/web/src/components/{SearchForm.tsx,SearchForm.test.tsx,ResultTable.tsx,ResultTable.test.tsx}`; `apps/web/src/lib/{api-types.generated.ts,search-presets.ts,search-presets.test.ts,csv-export.ts,csv-export.test.ts}`; `apps/web/tests/search.spec.ts`.

- [x] Add failing contract, discovery mapping, filtering, UI submission, result display, CSV and legacy-preset migration tests; confirm failures before implementation.
- [x] Preserve timezone-aware eBay estimate timestamps as marketplace date strings; reject inverted request/listing date ranges; mark missing estimates unresolved; pass only estimates fully inside active inclusive bounds.
- [x] Add the date controls to browser-local saved presets while loading existing version-1 presets with blank delivery bounds.
- [x] Run full offline verification: Python `260 passed, 47 deselected`; web unit `34 passed`; Playwright `14 passed`; TypeScript check and production build passed; Ruff check and format passed.
- [x] Rebuild connected Compose services and smoke-test both web profiles (`HTTP 200`, delivery controls present) plus API OpenAPI fields. No live eBay request was made.
- [ ] Keep live history/parser feasibility and deployment gates unchanged.

**Phase 3:** accounts/ownership, saved searches, refreshes, immutable snapshots, comparisons, exports and analytics; depend on stable evidence schema. Preserve partial evidence in snapshots/exports; plan account isolation and safe spreadsheet exports explicitly.

### Phase 3.1 — Export search evidence as CSV

**Scope:** Add a client-side CSV download for the currently displayed search results in the same decision-group and sort order. Export one row per listing/evidence window, retaining item details, filter decision, conditions, price/shipping, window dates, observed units, completeness/trust, page references and reason codes. If evidence is absent, export explicit `unavailable` status and blank units; never convert unknown sales to zero. Preserve reported units marked untrustworthy with an `untrusted` status. Quote CSV fields and neutralize spreadsheet formulas in untrusted text cells. The export contains only candidates returned by this search, not a complete eBay sales history.

**Files:** new `apps/web/src/lib/csv-export.ts` and test; `apps/web/src/components/ResultTable.tsx` and test; `apps/web/src/app/globals.css`; `apps/web/tests/search.spec.ts`; implementation ledger and acceptance matrix.

- [x] Write failing tests for complete, incomplete, untrusted and unavailable evidence; multi-window row expansion; CSV escaping; formula neutralization; and the visible download action.
- [x] Implement deterministic CSV serialization and an accessible download button that names the file from the current search ID.
- [x] Verify unit, browser, type and production build checks. Keep rows in the same decision groups and preserve the original evidence labels.
- [x] State that export contains only results returned by this search, not a complete eBay sales history.

### Phase 3.2 — Save search presets in this browser

**Scope:** Let the user save and reload named search settings on the current browser using a versioned local-storage record. Include marketplace, category, destination, seller exclusions, price/sales bounds and request budgets. Provide clear load/delete actions, safe parsing, duplicate-name replacement and a 20-preset cap. Label these as device-local; this does not create server-side accounts, synchronization, ownership, or saved result snapshots.

**Files:** new `apps/web/src/lib/search-presets.ts` and test; `apps/web/src/components/SearchForm.tsx` and test; `apps/web/src/app/globals.css`; `apps/web/tests/search.spec.ts`; implementation ledger and acceptance matrix.

- [x] Write failing tests for versioned read/write, malformed stored data, case-insensitive name replacement, 20-item cap and restoring every search setting.
- [x] Add accessible save/load/delete controls with a visible “saved on this device” explanation.
- [x] Verify unit, browser, TypeScript and production build checks. Do not store API credentials or result/evidence data in these presets.

**Phase 4:** tiers/quotas, administration, full observability, hardening, load testing and production deployment. MVP already includes internal authentication/private storage/resource bounds; broader production readiness remains a separate gate.

### Phase 4.1 — Use the pinned uv binary in Python containers

**Reason:** Local API/worker/collector image builds stalled while pip downloaded `uv==0.13.9`. Replace that installation step in the two Python Dockerfiles with the same pinned uv version from Astral's official Docker image; preserve lockfile-driven dependency installation.

**Files:** `services/business-api/Dockerfile`, `services/sold-history-collector/Dockerfile`, implementation ledger.

- [x] Build business API, worker and collector images from the Dockerfiles; verify the pinned image fetch and frozen workspace installation complete.
- [x] Start the connected stack, check readiness and web HTTP responses; do not submit a live eBay search as part of this smoke test.

## Self-review and handoff

- Coverage mapped: feasibility P0-1–4; separate services M2/M5; discovery M3; fresh parser M4; retry M5; sales truth M6; persistence/queue M2/M7; web M8; offline acceptance M9; filters and CSV exports through the Phase 3.1 slice. Account-owned saved searches/snapshots and production deployment remain later work.
- Interface dependencies checked: models before services, ParsedPage before coverage, WindowEvidence reused by verifier, atomic budgets consumed by discovery/worker, web types generated from shared schema.
- Every Review Focus condition has named tests. Unknown authorization/source/coverage never becomes a success assumption.
- The user confirmed the original parser was deleted and approved a fresh build. The current parser is a fixture/sample parser; the live gate still requires authorized server retrieval, stable identity, defensible pagination and coverage evidence.
- Offline implementation and passing tests are recorded per phase above and in the implementation ledger. They do not pass any live feasibility gate.
- Continue from the next unchecked dependency-ordered phase item. Keep offline feature delivery moving while the live history access gate remains NO-GO; rebuild and smoke-test Docker services when Docker Engine is available.

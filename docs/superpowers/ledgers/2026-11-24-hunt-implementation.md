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

## M8 — research interface

- **RED:** component tests initially failed against rendering stubs; used those failures to implement range validation, distinct filter/history evidence labels, and coverage reason display.
- **Implementation:** Next.js app, generated shared-contract types, same-origin server proxy routes, search form, progress status, grouped evidence table, active-job polling with terminal stop, and localStorage job restoration. Collector credentials are only used server-side.
- **Evidence display:** distinguishes verified filter decisions from total-history coverage; partial counts read as a lower bound, unknown history as unavailable, and each window shows date and page counts. Budget truncation and history/parser reasons are visible.
- **Verification:** six UI component tests; eight mocked Playwright scenarios (form submission, blocked history, invalid range, failed submission preserving results, reload resume, poll stop, responsive widths, keyboard labels/table scroll); Next production build and container image build passed. These tests did not make eBay requests.
- **Ruling:** removed externally fetched web fonts so the UI and browser suite do not rely on a third-party font request.

## M9 — offline acceptance and full-stack wiring

- **Implementation:** added the web service to the local Compose stack, deterministic API→outbox→worker→saved-result acceptance tests, MVP acceptance matrix, and gated live-validation runbook. Docker context ignores generated dependency/build/test directories.
- **Verification:** default Python suite 222 passed/47 deselected; integration plus end-to-end suite 45 passed; UI unit suite 9 passed; Playwright suite 9 passed; production Next build and production web image build passed; Compose config validation and Ruff lint/format checks passed.
- **Live gate:** **BLOCKED**, intentionally. The recorded history probe for `327446274870` ended at eBay sign-in (302, 0 response bytes); history parser identity and pagination/coverage are not verified. The API/collector token is not configured in the active collector, and no live job was submitted during M8/M9.
- **Ruling:** offline end-to-end acceptance is not live eBay acceptance. No fixture or browser mock changes the live gate. No blocker workaround was attempted.
- **Demo profile:** added a separate Compose `demo` profile with synthetic category and partial/unavailable results; the UI banner states no live eBay requests are made. The image smoke checked `/`, category discovery, create/read job flow, two fixture results and null history.
- **Runtime setting check:** first production demo smoke showed the layout had been prerendered with the default environment. Read the bundled Next.js 16 `connection()` guidance and deferred the layout to request time so runtime `HUNT_DEMO_MODE` is honored. The rebuilt image passed the banner/API smoke without eBay access.
- **Container readiness check:** the next Compose run exposed the standalone server binding to the container hostname while health probes targeted loopback. Set `HOSTNAME=0.0.0.0` for both web services; the demo container now reports healthy and its root/category smoke returns HTTP 200 and the fixture taxonomy.

## Phase 2.1 — result sorting and delivery postal filter

- **RED:** sorting tests failed before the control existed; marketplace delivery tests failed because Browse search requests omitted the delivery filter; postal tests exposed delimiter acceptance; a numeric-price fixture exposed `string | number` handling.
- **Implementation:** added stable local sorting within verified/review/rejected groups by price ascending/descending or trustworthy observed units descending. Missing/untrusted values sort last. The discovery order remains the default, and existing partial lower-bound labels do not change.
- **Implementation:** validated postal values in the shared contract; added the Browse `deliveryCountry` plus `deliveryPostalCode` filter and `X-EBAY-C-ENDUSERCTX` contextual location for EBAY_US/GB/CA/AU; reject other marketplaces at the search boundary; reapply the location filter on continuation requests and reject mismatched filter continuations. Marketplace changes update example postal code and currency defaults in the form.
- **Verification:** Python default suite 238 passed/47 deselected; PostgreSQL/Redis integration suite 45 passed; web component tests 14 passed; Playwright 10 passed; Next production build passed; demo Docker image rebuilt and healthy; Ruff and formatter passed. Pagination continuation is covered in all four supported marketplaces.
- **Live gate:** unchanged and BLOCKED. The feature proves request construction under fixtures, not delivery filter entitlements or sold-history access against eBay.

## M3 follow-up — Browse-side inclusive price filters

- **RED:** parameterized Browse request tests failed because only delivery location was sent; min/max item-price bounds were applied after candidates arrived.
- **Implementation:** forwarded inclusive minimum/maximum prices and the selected currency to Browse using eBay's documented `price:[lower..upper]` forms (`[lower]` for lower-only and `[..upper]` for upper-only). Preserved delivery country/postal and contextual-location filters. The same full filter is validated on a continuation link, and each subsequent request is rebuilt from the validated search inputs. Local price prefilter remains active.
- **Upstream reference:** eBay Buy API Field Filters and Browse search references are recorded in the implementation plan. Fixture coverage does not verify live entitlement or response behavior.
- **Verification:** Python default suite 242 passed/47 deselected; PostgreSQL/Redis integration suite 45 passed; web component suite 14 passed; Playwright 10 passed; Next production build passed; Ruff and formatter passed. Rebuilt and restarted API and worker; API `/health/ready` and both web ports returned HTTP 200. Collector remains unhealthy because its internal token is unset.
- **Live gate:** still BLOCKED; no eBay Browse or purchase-history request was submitted for this feature.

## Phase 2.2 — seller exclusions in Browse

- **RED/GREEN:** added failing contract, request-construction and form tests for bounded exclusions, malformed IDs, and case-insensitive duplicates; all focused cases now pass.
- **Implementation:** added the optional comma-separated seller ID input, identical API contract validation, and the documented pipe-delimited `excludeSellers` Browse filter. Exclusions persist through the established search request model and remain separate from sales/history evidence.
- **Upstream reference:** [eBay Browse field filters](https://developer.ebay.com/api-docs/buy/static/ref-buy-browse-filters.html). Test fixtures validate syntax; live entitlement and behavior remain unverified.
- **Verification (2026-11-25):** Python offline suite 251 passed; integration suite 45 passed; web unit suite 16 passed; seller-exclusion browser scenario 1 passed; OpenAPI TypeScript generation, Ruff lint/format, and production web build passed. Browse continuation retains the same seller filter under the unit fixture. The full browser suite needs a clean rerun: its dev server timed out before starting after the production build, and Docker Engine is unavailable for container rebuild and health checks.
- **Live gate:** unchanged and BLOCKED; no live eBay request was submitted.

## Phase 3.1 — evidence CSV export

- **RED/GREEN:** added failing tests for incomplete, complete, untrusted and unavailable history; multi-window expansion; CSV escaping/formula safety; and the export action.
- **Implementation:** added a download for the current search results, preserving decision-group and selected sort order. CSV contains item, decision, condition evidence, price/shipping, each history window, observed units, completeness/trust, page references and reason codes. Missing units stay blank with `unavailable`; reported untrusted values remain visible with `untrusted`. Untrusted text is escaped and spreadsheet formulas are neutralized.
- **Scope boundary:** export includes only results returned in the selected search and does not imply complete eBay history.
- **Verification (2026-11-25):** web unit suite 22 passed; Playwright suite 12 passed including CSV download; Next production build and TypeScript passed. Python implementation was unchanged in this slice.

## Phase 3.2 — browser-local search presets

- **RED/GREEN:** added failing storage and form tests for versioned persistence, malformed records, case-insensitive replacement, 20-preset cap, delete, and restoring all search settings.
- **Implementation:** added named save/load/delete controls for marketplace, category, destination, seller exclusions, price/sales bounds and budgets. Presets are stored in versioned local storage, malformed entries are ignored, and the UI states that presets stay on this device. No credentials, results or evidence are stored.
- **Scope boundary:** these are device-local form presets only; they do not provide account ownership, cloud sync, saved result snapshots or scheduled refreshes.
- **Verification (2026-11-25):** web unit suite 28 passed; Playwright suite 13 passed including save/reload/restore/delete; Next production build and TypeScript passed. Rebuilt web and synthetic-demo images; the demo container is healthy at `http://127.0.0.1:3001` and displays its no-live-requests banner. API/worker/collector image builds stalled at the pinned `uv` package download, so the connected app stack is not yet running.

## Phase 4.1 — Python container build and local smoke

- **Cause/fix:** Docker builds stalled installing the pinned `uv` package from PyPI. Replaced the pip install step in the API and collector Dockerfiles with the same versioned binary copied from Astral's official uv image, matching [Astral's Docker guidance](https://docs.astral.sh/uv/guides/integration/docker/).
- **Verification:** API, worker and collector images built successfully from the locked workspace; the full Compose stack started. API `/health/ready`, connected web `:3000`, and synthetic demo `:3001` each returned HTTP 200; all seven services report healthy.
- **Runtime credential:** generated a fresh random internal collector token for this local runtime only and cleared it from the launching process afterward. It was not written to `.env`; a future Compose recreation needs an operator-configured durable local token.
- **Scope boundary:** no search was submitted and no live eBay request was made. The demo banner explicitly states it uses sample data only.

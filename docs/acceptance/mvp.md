# Hunt MVP acceptance

## What is implemented and how to verify it

The MVP has an offline-testable workflow from web form through the business API, durable outbox, worker and saved result. The web flow uses same-origin API routes and does not expose the private collector token. Unit and browser tests use deterministic fixtures; they make no eBay requests.

Run the local stack and checks from the repository root:

```powershell
docker compose -f infrastructure/compose.yaml up --build -d
docker compose -f infrastructure/compose.yaml ps
.venv\Scripts\python.exe -m pytest
.venv\Scripts\python.exe -m pytest -m integration tests/integration tests/e2e -v
npm --prefix apps/web run test -- --run
npm --prefix apps/web run test:e2e
npm --prefix apps/web run build
docker compose -f infrastructure/compose.yaml config --quiet
```

For a zero-credential walkthrough using prominently labeled synthetic records, run `docker compose -f infrastructure/compose.yaml --profile demo up --build -d web-demo` and open `http://127.0.0.1:3001`. The banner states that sample records are shown and no eBay calls are made.

For the connected local stack, open `http://127.0.0.1:3000`. Add a category ID and submit a deliberately small test search only when the operator has configured the Browse API and the collector access gate is green. The UI is also exercised without live sources by the mocked Playwright suite.

## Acceptance status

| Capability | Status | Evidence |
|---|---|---|
| Shared contract and generated web types | PASS offline | `packages/contracts/openapi.json`, `npm run generate:types`, unit/build checks |
| Browse API discovery, bounded budgets, delivery postal, item-price and seller-exclusion filters | PASS in fixtures; live quota behavior unverified | `tests/integration/test_search_workflow.py`, discovery and contract tests; four marketplaces, price bounds and bounded seller IDs |
| Durable job creation, idempotency and recovery | PASS offline/integration | API, outbox, recovery and queue tests |
| Filter decisions preserve unresolved data | PASS offline | verification and workflow tests |
| History parser, retries and evidence coverage | PASS against fixtures only | collector/parser/retry tests |
| UI form, progress, truthful partial/unavailable results, reload, local sorting, evidence CSV export and browser-local search presets | PASS with deterministic mocks | Playwright and component suites in `apps/web`; exports preserve coverage/trust, and presets explicitly do not sync to an account |
| One-command UI walkthrough without credentials | PASS as explicit demo profile | `docker compose --profile demo up web-demo`; synthetic fixtures carry an on-screen demo banner |
| Real category-to-history collection | BLOCKED | Phase 0 evidence does not establish authorized, stable history access or pagination |
| Production readiness for unattended scraping | NOT VERIFIED | Requires resolved Phase 0 gate and a low-budget intended-environment acceptance |

The first real history feasibility check for item `327446274870` was redirected to sign-in (`302`, zero response bytes). Treat it as blocked evidence, not a parser sample. OAuth application credentials are configured for Browse API use; they do not establish an authorized purchase-history API or bypass page access controls. Never change the live rows above based on fixture tests, mocked API responses, or a successful HTTP status alone.

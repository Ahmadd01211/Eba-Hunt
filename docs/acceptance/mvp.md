# Hunt MVP acceptance

## What is implemented and how to verify it

The MVP has an offline-testable workflow from web form through the business API, durable outbox, worker and saved result. The web flow uses same-origin API routes and does not expose the private collector token. Unit and browser tests use deterministic fixtures; they make no eBay requests.

Run the local stack and checks from the repository root:

```powershell
$tokenBytes = [byte[]]::new(32)
$random = [Security.Cryptography.RandomNumberGenerator]::Create()
$random.GetBytes($tokenBytes)
$random.Dispose()
$env:HUNT_COLLECTOR_TOKEN = [Convert]::ToBase64String($tokenBytes)
powershell -NoProfile -File .\tools\docker.ps1 -Action Build
docker compose --env-file .env -p huntdev -f infrastructure/compose.yaml --profile demo ps
.venv\Scripts\python.exe -m pytest
.venv\Scripts\python.exe -m pytest -m integration tests/integration tests/e2e -v
npm --prefix apps/web run test -- --run
npm --prefix apps/web run test:e2e
npm --prefix apps/web run build
docker compose --env-file .env -f infrastructure/compose.yaml config --quiet
```

For a zero-credential walkthrough using prominently labeled synthetic records, build the shared image with `docker compose -p huntdev -f infrastructure/compose.yaml build web`, then run `docker compose -p huntdev -f infrastructure/compose.yaml --profile demo up -d --no-deps web-demo` and open `http://127.0.0.1:3001`. The banner states that sample records are shown and no eBay calls are made.

For the connected local stack, open `http://127.0.0.1:3000`. Choose a leaf category by its displayed name and submit a deliberately small test search only when the operator has configured the Browse API and the collector access gate is green. Estimated delivery can be filtered by a day count and either “greater than” or “less than or equal to”; the comparison uses the latest date in eBay’s estimate against the search evaluation date. The UI is also exercised without live sources by the mocked Playwright suite.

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


## US discovery filters (2026-11-25)

Category navigation uses sibling dropdowns and full-path search, submitting a leaf ID. Filters cover item price, ZIP, delivery days, seller feedback count, seller include/exclude lists, brand status and brand include/exclude lists. Lists match exact names case-insensitively; exclusions win. Missing metadata remains unresolved. Brand details consume the existing API budget. Post-discovery filters can reduce the returned count below the candidate limit.

Sales-history controls are deferred; new form requests have no sales thresholds. Category balancing is available as an optional parent-category mode: one candidate per taxonomy leaf per round, within the same API/candidate budgets and the 100-leaf cap. Verification: 268 offline Python tests, 37 web unit tests and 14 browser tests; Docker web production build passed.


Category balancing update: explicit opt-in; default remains a leaf category. Parent mode rotates single-item pages across leaf subcategories. Duplicate or empty results can make counts uneven. It does not partition prices or brands and does not claim exhaustive coverage. Larger category trees report truncation under the existing safety caps.


Search form polish: saved settings are now called Saved searches and collapsed by default below the primary filters. Seller/brand lists and technical limits are in Advanced filters. Seller feedback count accepts >=, <=, > and < conditions; the existing minimum_seller_score API property is retained as the threshold for compatibility, paired with seller_score_operator (default gte). Missing scores remain unresolved, and a blank threshold disables this check. Existing saved settings default to the previous gte behavior. Balancing uses a compact checkbox with plain language.

# Hunt implementation and feasibility status

## Current status — 2026-11-25

**Live eBay history remains NO-GO.** The last recorded automated purchase-history request redirected to sign-in. No server-side history response, transaction identity, stable pagination, complete-window coverage, or intended-deployment compatibility has been verified. The OAuth application credentials used for Browse do not establish history access.

**Conditional offline product work is substantially built:** M1–M9 cover contracts, API/worker, collector, evidence rules, persistence, UI and deterministic end-to-end acceptance. Recent slices add result sorting and delivery location, Browse item-price and seller-exclusion filters, evidence CSV export, and browser-local search presets. These prove local request construction and UI behavior under fixtures; they do not pass live eBay gates.

**Latest verification (2026-11-25):** Python offline suite 251 passed; PostgreSQL/Redis integration suite 45 passed; web unit suite 28 passed; Playwright suite 13 passed; Next production build, Ruff and formatting passed. All connected and synthetic-demo images now build; API/worker/collector, PostgreSQL, Redis, connected web and synthetic demo are healthy. The API and both web ports returned HTTP 200. The current local runtime uses a fresh internal collector token generated for this session; it was not saved in `.env`, so configure a durable local token before recreating these services. No live eBay search was submitted.

**Remaining work:** server-side saved searches/snapshots and account ownership, production deployment/hardening, a durable local collector token, and all live feasibility evidence. Browser-local presets are not account-owned or synchronized. The existing captured HTML remains sample evidence only: its parsed counts differ from the screenshot analytics and do not prove complete sales history. See `parser-sample-evidence.md` and `parser-sample-evidence.json` for the dated sample analysis.

The parser sample previously reported 202 rows and 213 raw row units, while the screenshot analytics showed 203 orders and 214 units. 159 special-offer prices remained unknown, only 43 rows had explicit USD prices, rows were not strictly date-sorted, and no stable transaction IDs or pagination controls were observed. Treat those counts as observations from the supplied capture, never as complete totals or trustworthy cross-page lower bounds.

---

## Historical product and feasibility status — 2026-11-24

At the time of the saved sample analysis, M1–M5 were implemented only as conditional offline product development. M4's parser adapter and M5's collector runtime used sanitized fixtures and mocked HTTP; they did not establish live collector or sold-history behavior. The captured-page counts and sign-in diagnosis below are retained as historical evidence.

---

# Latest history diagnosis — sign-in required

2026-11-24 06:15 Asia/Karachi: one bounded ordinary request for discovered item287754088192 returned HTTP302 to https://signin.ebay.com/ws/eBayISAPI.dll. The destination was classified from the Location header; it was not followed. Query parameters, cookies and credentials were neither published nor forwarded. This proves that this local unauthenticated attempt is directed to sign-in; it does not prove what a signed-in account can see, whether collection is permitted, or whether pagination/coverage can be established.

Application OAuth discovery remains working according to the prior six-request observation. No history rows or totals were obtained. The next evidence needed is a legitimate signed-in visibility check of the same listing and confirmation of permitted collection scope, followed by authorized manually annotated samples. Do not inject API bearer tokens into website requests or treat a browser login as coverage proof. Phase1 remains gated.

Diagnostic enhancement: four failing behavior tests were observed before implementation, then the full suite passed79 offline tests with2 live cases excluded. Destination reporting strips all query/fragment/userinfo and fingerprints unrecognized paths. No access bypass or automated sign-in was attempted.

---

# Latest result — rotated keys accepted

2026-11-24 06:08 Asia/Karachi: the rotated private credentials successfully minted an Application token. Six total requests returned HTTP200: OAuth, marketplace taxonomy tree, category200 subtree, two category-only search pages and one item-detail request. Four unique candidates were observed; price, shippingOptions, localizedAspects, seller and estimatedAvailabilities were present in the enriched sample. Candidate depth stopped discovery deliberately. This establishes a bounded local API success, not universal field support, verified account quotas or deployment-server compatibility.

One ordinary purchaseHistory access check on discovered item287754088192 returned HTTP302. The redirect was not followed. No history body or transaction evidence was collected; observed units remain null. Parser compatibility, stable transaction identity, coverage, permitted collection scope and intended-server feasibility remain unproven. Full live-MVP decision remains NO-GO; the credential blocker is resolved.

Latest sanitized reports: api-evidence.json and history-evidence.json. No secret values or tokens were printed or committed.

---

## Historical observations below (superseded where noted)

# Phase 0 decision — NO-GO for live MVP

Updated 2026-11-24. Implementation has started; the MVP is not complete.

## Conditional offline product milestones

M1–M5 are implemented as offline development slices while the live feasibility decision remains NO-GO. M3 covers Browse API category-leaf discovery, unique candidate and durable request-budget limits, currency/item-price checks, and separate unambiguous shipping estimates. M5 adds an authenticated internal collector, bounded retries, shared Redis budgets/cooldowns/concurrency, strict URL checks, and private sanitized temporary storage. Tests use synthetic responses, mocked HTTP, and local PostgreSQL/Redis integration; no live history request was made by M5. Browse's default fixed-price-only search scope and 10,000-result cap are surfaced. This work does not verify history access, sold totals, deployment compatibility, or the full MVP.

## Implemented

- Fresh Git project on feat/phase0-feasibility, locked local Python environment and offline test harness.
- Recursive secret redaction, bounded category-discovery/enrichment probe, no automatic partitioning, one-shot purchase-history access classification and machine-readable gates.
- Explicit process opt-ins before loading .env; credentials never copied to reports. No retries on denied access, no challenge bypasses and no zero-sales fallback.
- CLI/runbook and offline tests. Parser/coverage compatibility is not claimed.

## Actual live observation

Two diagnostic runs each made one OAuth request to https://api.ebay.com/identity/v1/oauth2/token. Both returned HTTP401; the second run additionally recorded the safe error code `invalid_client`. No tokens, response descriptions, credential values or raw HTML were logged. This was a local Windows access check, not deployment-server verification.

Both EBAY_CLIENT_ID and EBAY_CLIENT_SECRET are present. The ID has a production-format hint, but eBay rejected the pair. This does not prove which field is wrong. No taxonomy, search, enrichment or purchase-history request occurred because no application token or item ID was obtained.

Evidence: [sanitized API report](api-evidence.json). Each report's source revision is the committed base; tools were under development during the diagnostic and no release compatibility is claimed.

## Gate status

| Gate/ticket | Status | Reason |
|---|---|---|
| P0-1 source/harness | Complete under user amendment | User requested a fresh build; no parser baseline exists |
| P0-2 API probe tooling | Implemented; live gate BLOCKED | OAuth401 invalid_client; quota/fields/pagination unknown |
| P0-3 history probe safety | Implemented; live gate BLOCKED | URL supplied by user, but no concrete discovered item or real sample; permission scope/parser/coverage unproven |
| P0-4 gate evaluator | Implemented; result NO-GO | API and history evidence insufficient |
| M1–M3 | Complete as conditional offline development | Live feasibility remains NO-GO; M3 uses bounded mock/API contracts and does not establish deployment compatibility or all-listing coverage |
| M4 | Complete as conditional offline development | Fixture rows parse, but stable IDs and full-window coverage are not established |
| M5 | Complete as conditional offline development | Collector service is implemented; live access and pagination remain unverified |
| M6–M9 | Not started | Verification, worker, web workflow and end-to-end live acceptance remain gated or dependent |

## What unblocks the next step

1. In the private D:/hunt/.env, set a matching active **Production App ID (Client ID)** and **Cert ID (Client Secret)** from the same eBay keyset. Do not paste keys into chat. Retry using the runbook.
2. A valid live item ID permits a single ordinary check of the user-supplied purchaseHistory URL. If credentials are still blocked, a concrete item ID can independently unblock that access check. Stop on login/challenge/denial.
3. Before calling collection authorized or complete, document permitted collection scope, intended deployment target, manually checked real samples, stable identities, timezone/quantity semantics and defensible pagination/coverage. A supplied URL alone is not proof of every prerequisite. M6 can proceed as offline decision logic using current contracts, while live sold-history claims remain unresolved.

No workaround, alternate credentials, automated login, proxy rotation or fabricated data was attempted. Conditional offline product work continues under the approved design; live collection, deployment and sales-verification claims remain blocked until the required evidence passes.

## Review corrections

Independent review found and regression tests corrected process-environment contamination, ignored live-test budgets, chained history calls after terminal API failure, self-declared gate contexts/timestamps, malformed-row evidence loss, mismatched enrichment identity, contradictory pagination, free-form reference exposure and oversized denial classification.

One initial regression test accidentally made an unauthenticated history check using a synthetic fixture item ID and received a redirect. It was not a real-data audit and is excluded from feasibility evidence. Tests now block unmarked real HTTP transport; orchestration tests isolate both upstream transports. No credentials were sent on that history request.

The machine gate now requires independently supplied expected target/marketplace/scope/revision and timestamps within24h, plus explicit entitlement/pagination, quantity/timezone/manual-sample proof. Evidence reports cannot choose their own intended target or certify themselves by matching one another. Human review of the referenced artifacts is still required; boolean flags alone are not evidence.

Final local verification:75 offline tests passed;2 live cases excluded. Ruff and Git whitespace checks passed. Independent review findings were addressed with regression coverage; no minor findings remain deferred. This verifies the Phase0 tools, not eBay access or the end-to-end application.

## Retest after notification-setting change

At 2026-11-24 06:02 Asia/Karachi, one additional local token request returned HTTP401 invalid_client. No chained discovery or history requests occurred. The screenshot shows the no-persistence exemption selected, but submission/acceptance is not established from the image. Hunt plans to persist eBay listings/evidence, so that declaration must not be assumed compatible with the product; use the actual notification integration unless a truthful exemption is established.

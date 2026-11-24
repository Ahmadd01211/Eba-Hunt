# Hunt approved design — implementation reference

Source: ChatGPT conversation 6aff77c9-2c40-83eb-a7f4-dffeb4383e3c, “eBay Product Search Results”, retrieved 2026-11-24. This is a bounded reconstruction of visible decisions 39–42 and the finalized design, not a claim to recover all 42 decisions. The displayed “10 requirements” checklist did not include its contents; the implementation plan provides a proposed ten-part acceptance checklist instead.

## Approved direction

Prove feasibility first, then deliver one category → discovery → basic filtering → authorized history collection → verified results workflow. Next.js web, FastAPI business API, Redis background queue, independently deployable sold-history collector, PostgreSQL, private temporary HTML storage. No automatic category partitioning in the initial release. Respect candidate depth and API budgets.

Never present partial observations as complete totals, unavailable history as zero, or a listing as a verified match while any enabled condition is unresolved. Filter verification and exact-total verification are independent. Trustworthy observed lower bounds can prove a minimum passes or a maximum fails; otherwise require complete coverage. Preserve observed counts, dates/pages covered and reasons for unresolved conditions. Stop early only when an AND decision is conclusive; keep incomplete totals partial.

Transient errors and timeouts use bounded exponential retries. Respect rate-limit guidance. Explicit access blocks stop requests and start cooldown. Preserve evidence at deadlines and deduplicate successful retries. Never bypass restrictions. System-level retry/concurrency/cooldown values are configurable.

Phase 0 validates actual API access, category discovery, supported enrichment fields, quotas, authorized history access from the intended server environment, pagination and coverage. Parser compatibility requires real authorized data. Phase 1 delivers the complete workflow. Phase 2 adds advanced filters, seller/brand lists, ZIP delivery windows, balancing and sorting. Phase 3 adds accounts, saved research, refresh, snapshots, comparisons, exports and analytics. Phase 4 adds tiers, quotas, administration, hardening, observability and performance/deployment work.

## Approaches already resolved

The selected approach is a working end-to-end MVP followed by expansion. Full-backend-first and full-platform-as-one-release were alternatives in the source; the user selected the MVP. This continuation does not reopen that choice.

## Repository observation and planning choices

Implementation amendment (2026-11-24): the user confirmed deletion of the previous parser and explicitly requested a fresh build. Source recovery is therefore superseded; build a new parser test-first only when authorized real samples establish the schema. All live access and coverage gates still apply.

D:/hunt on 2026-11-24 contains only .env (162 bytes) and .env.example (574 bytes), with no .git, parser, package manifest or tests. Credentials were not read. The example proposes category 200, ZIP 10001, discovery mode, 5 categories, 2 pages/category, 12 total calls, page size 2, and 10000 taxonomy nodes. These are probe defaults, not proof of API support or approved production limits.

Python 3.12.10, Node 24.15.0 and Git 2.51.0 are available locally; package dependencies and Docker were not verified. Exact new module names, queue library, schemas, timeout defaults and evidence requirements in the plan are implementation proposals. Existing parser recovery overrides the proposed parser location: adapt it without replacing its source or fixtures. Missing parser source and unknown access authorization are explicit implementation gates.

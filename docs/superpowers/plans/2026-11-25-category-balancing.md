# Category balancing plan

Goal: complete optional balanced Browse discovery under the existing bounded budgets. Sales history stays deferred.

1. Contract: balance_categories boolean, default false. Picker permits a parent only when enabled. Save it in local presets.
2. Discovery: queue leaf categories in deterministic taxonomy order. For balanced mode fetch limit=1 pages, rotate categories after each page, remove exhausted categories. Reuse continuation validation, deduplication and global budgets. Do not invent new search partitions; only use existing taxonomy leaves. Keep 100-leaf/10k-node and per-category result caps, with explicit partial reasons.
3. Tests: balanced category order and unique counts, global call budget, parent selection and submitted checkbox. Preserve default sequential behavior.
4. Generate schema/types, run offline and browser suites, build/restart local Compose and verify connected controls.

Remaining platform roadmap after this discovery slice: accounts and ownership, server-side saved searches/snapshots, scheduled refresh and comparisons, production deployment/hardening. These require separate product designs. No claim of whole-project production completion.


Implementation: balance_categories is a strict boolean defaulting false. When enabled, the picker allows parent selection and discovery rotates limit=1 pages across the existing taxonomy leaves, retaining continuation checks, unique candidates, result caps and one global request budget. Empty leaves retire from the queue. Exhaustion and taxonomy truncation remain explicit partial reasons. Presets retain the mode; toggling it resets category selection.

Verification so far: 272 offline Python tests, 38 web unit tests, Ruff clean. Runtime/browser checks follow the Compose rebuild.


Completed verification: 272 offline Python tests; 38 web unit tests; all 15 Playwright flows; Ruff and Docker production build passed. Connected API schema exposes balance_categories and the main page exposes the control. A bounded live Browse-only search under parent category 15032 returned two candidates using five API calls with zero history windows. State partial with candidate_depth_reached accurately records the deliberately small candidate cap. It does not establish category exhaustiveness or balanced final matches after post-filtering.

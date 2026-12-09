# US discovery filters implementation plan

Goal: usable category navigation and the documented non-history filter controls.

Scope from DESIGN-REFERENCE.md and the MVP plan: category selection, price, seller lists, seller feedback, brand status and include/exclude lists, ZIP/delivery days, result sorting. Sales history is deferred by the user. Category balancing remains an expansion: the existing single-category request and bounded scan do not promise balanced multi-category discovery.

1. Add CategoryPicker.tsx with sibling-level category selects, full breadcrumb and searchable leaf paths. Reset descendants on ancestor change; only leaf selection enables search. Test nested selection, ancestor changes and search.
2. Extend contracts, discovery mapping and prefilter for seller inclusion and brand include/exclude. Match names case-insensitively, preserve missing fields as unresolved, exclusion wins. Fetch details within the existing API budget when brand filters require absent aspects. Test filter decisions.
3. Wire controls and presets in SearchForm.tsx; defer history controls and send no sales thresholds. Keep US/USD fixed.
4. Generate schema/types, run focused and full offline tests and browser flows, rebuild Compose and verify current controls.


Implemented: hierarchical sibling navigation, full-path category search, breadcrumb, seller include/exclude, brand include/exclude, explicit brand status, seller feedback count, US/USD UI, price, ZIP and delivery days, and existing local sorting. New filter fields are preserved by browser presets. Brand details use budgeted Browse item requests when summaries omit aspects. Unknown metadata is unresolved; exclusions take precedence over inclusions.

Sales-history thresholds are removed from the form and all new form requests send null thresholds. Existing history backend behavior and old jobs are retained for later work. Category balancing has no approved distribution algorithm in the recovered docs and is not implemented by this single-leaf picker.

Verification: 268 offline Python tests; 37 web unit tests; 14 browser tests. Web Docker production build passed. Live deployment checks are recorded after the Compose rollout below.

Runtime verification: connected picker renders 34 top-level US categories; Collectibles exposes 51 children; searching Cell Phones & Smartphones selects its full parent path. All Compose images rebuilt and services restarted. One bounded live Browse-only smoke job (category 9355, candidate limit 1, API budget 6) returned one verified basic-filter match using four API calls and zero history windows. State is partial because the deliberately tiny candidate limit was reached, not because history failed. This does not establish exhaustive result coverage or sales history.


Update: optional category balancing is now implemented and verified; the earlier deferral above is superseded by 2026-11-25-category-balancing.md. Parent selection is supported when balancing is on; normal mode retains leaf selection. Remaining broader platform features are accounts, server-owned saved research/snapshots, scheduled refresh/comparison and production deployment; sales history remains explicitly deferred.

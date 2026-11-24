# Local Phase 0 validation

This is a diagnostic workflow, not a production deployment. Keep .env private. The existing production pair currently returns OAuth401 invalid_client; correct it privately before retrying.

## Offline verification

```powershell
Set-Location D:\hunt
.\.venv\Scripts\uv.exe sync --group dev
.\.venv\Scripts\python.exe -m pytest
.\.venv\Scripts\ruff.exe check tools tests
.\.venv\Scripts\python.exe -m tools.feasibility.gates
```

Default tests do not contact eBay. Gate exit3 is expected while evidence is missing or blocked. If uv is absent on PATH, the local executable shown above is installed in this project's virtual environment.

## API discovery and one history access check

```powershell
$env:RUN_EBAY_LIVE_TESTS='1'
$env:HUNT_AUTHORIZED_HISTORY='1'
.\.venv\Scripts\python.exe -m tools.feasibility.run --live-api --history-from-discovery --access-reference user-provided-purchaseHistory-url --target local-windows-access-check
Remove-Item Env:RUN_EBAY_LIVE_TESTS
Remove-Item Env:HUNT_AUTHORIZED_HISTORY
```

CLI reads credentials privately from .env, uses the selected category without a keyword, charges every request and stops at the configured budget. No retries during these diagnostic probes: transient errors, throttles and denial stop and are recorded. Product-level exponential retry/cooldown is M5, after GO. No browser impersonation or access bypass is attempted.

Successful discovery selects one numeric listing ID for one ordinary history request. It does not authorize all collection, verify parser compatibility, prove quotas or certify coverage. Reported observed_units remains null until trustworthy parsing exists. HTTP200 markup is unverified, never empty/zero sales. A block stops requests; do not repeatedly rerun blocked history probes.

For an independently supplied real ID, use `--history-item NUMERIC_ID --access-reference user-provided-purchaseHistory-url` with both process flags. The placeholder NUMERIC_ID is documentation, not an executable example; substitute the actual listing ID. Redirects are not followed and credentials are never sent to history pages.

Reports are sanitized JSON in docs/feasibility. No raw HTML is retained by the current diagnostic; obtain permitted sanitized fixtures with provenance before writing a compatible parser. Gate decisions compare target, marketplace, scope and revision; revalidate all evidence when any changes. Human-reviewed current/permission/coverage flags must not be set true merely to make the evaluator pass.

The committed live pytest cases can be invoked with `-m live tests/live -v`; absence of explicit opt-in skips them, which is not a gate PASS. The history case remains failing until actual parser and coverage proof exists. Default offline success must not be represented as live collection success.

For an eventual GO evaluation, supply independent intended `--target`, `--marketplace`, `--scope` and full `--source-revision` to `tools.feasibility.gates`. Missing context returns NO-GO. Evidence must match that context, have valid aware timestamps within24h (not in the future), reference manually checked artifacts, and establish entitlements, pagination, quantity semantics, timezone and samples in addition to the core capabilities. Do not copy report labels merely to force agreement.

# Hunt

Evidence-first eBay research. Phase 0 implementation is underway; live collection is **not verified**.

## Start here

- [Implementation plan](IMPLEMENTATION-PLAN.md) — a visible root copy.
- [Canonical plan](docs/superpowers/plans/2026-11-24-hunt-feasibility-mvp.md).
- [Design reference](docs/superpowers/specs/2026-11-24-hunt-mvp-design.md).
- [Feasibility status](docs/feasibility/decision.md).
- [Local development services](docs/runbooks/local.md) — PostgreSQL, Redis and durable repository checks.

The former parser was deleted; the user explicitly requested a fresh build. No old parser baseline is claimed.

## Local tests (PowerShell)

```powershell
Set-Location D:\hunt
.\.venv\Scripts\uv.exe sync --all-packages --group dev
.\.venv\Scripts\python.exe -m pytest
.\.venv\Scripts\python.exe -m tools.feasibility.gates
```

Gate exit codes: 0 = GO, 2 = fixture/offline only, 3 = NO-GO. A nonzero gate is an evidence blocker, not a passing live MVP.

Keep `.env` private. Default tests are offline; no live requests occur without explicit live configuration.

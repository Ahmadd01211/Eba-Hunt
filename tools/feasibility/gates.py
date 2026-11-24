from dataclasses import dataclass
import argparse
import json
from pathlib import Path


@dataclass
class GateDecision:
    state: str
    reasons: list[str]


def evaluate_gates(source: dict, api: dict, history: dict) -> GateDecision:
    reasons = []
    reports = {"source": source, "api": api, "history": history}
    for name, report in reports.items():
        if report.get("status") != "pass":
            reasons.append(f"{name}: status is not pass")
        if report.get("current") is not True:
            reasons.append(f"{name}: evidence not validated as current")
        if not report.get("captured_at") or not report.get("evidence_refs"):
            reasons.append(f"{name}: dated evidence references missing")
    for field in ("target", "marketplace", "scope", "source_revision"):
        values = [report.get(field) for report in reports.values()]
        if not all(values) or len(set(values)) != 1:
            reasons.append(f"inconsistent or missing {field}")
    requirements = {
        "source": ("source_ready",),
        "api": ("discovery", "enrichment", "quota_verified"),
        "history": ("authorized", "parser_verified", "stable_identity", "coverage_proven"),
    }
    for name, fields in requirements.items():
        for field in fields:
            if reports[name].get(field) is not True:
                reasons.append(f"{name}: {field} not proven")
    if reasons:
        return GateDecision("no_go", reasons)
    if api.get("live") is not True or history.get("live") is not True:
        return GateDecision("conditional", ["fixture/offline evidence only"])
    return GateDecision("go", [])


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate recorded Hunt feasibility evidence")
    parser.add_argument("--directory", type=Path, default=Path("docs/feasibility"))
    args = parser.parse_args()
    reports = []
    for name in ("source", "api", "history"):
        path = args.directory / f"{name}-evidence.json"
        try:
            report = json.loads(path.read_text(encoding="utf-8"))
            reports.append(report if isinstance(report, dict) else {})
        except (OSError, ValueError):
            reports.append({})
    decision = evaluate_gates(*reports)
    print(json.dumps({"state": decision.state, "reasons": decision.reasons}, indent=2))
    return {"go": 0, "conditional": 2, "no_go": 3}[decision.state]


if __name__ == "__main__":
    raise SystemExit(main())


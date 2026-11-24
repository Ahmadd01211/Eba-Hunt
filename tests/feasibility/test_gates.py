from copy import deepcopy
from datetime import UTC, datetime

import pytest

from tools.feasibility.gates import evaluate_gates as actual_evaluate


def evaluate_gates(*reports):
    return actual_evaluate(
        *reports,
        context={
            "target": "production-server",
            "marketplace": "EBAY_US",
            "scope": "category200:30days",
            "source_revision": "abc123",
        },
        now=datetime(2026, 11, 24, 1, tzinfo=UTC),
    )


def evidence():
    common = {
        "status": "pass",
        "target": "production-server",
        "marketplace": "EBAY_US",
        "scope": "category200:30days",
        "source_revision": "abc123",
        "current": True,
        "captured_at": "2026-11-24T00:00:00Z",
        "evidence_refs": ["manual-audit-01"],
    }
    return (
        {**common, "source_ready": True},
        {
            **common,
            "live": True,
            "discovery": True,
            "enrichment": True,
            "quota_verified": True,
            "entitlements_verified": True,
            "pagination_verified": True,
        },
        {
            **common,
            "live": True,
            "authorized": True,
            "parser_verified": True,
            "stable_identity": True,
            "coverage_proven": True,
            "quantity_semantics_verified": True,
            "timezone_verified": True,
            "manual_samples_verified": True,
        },
    )


@pytest.mark.parametrize("status", ["unknown", "skipped", "blocked"])
def test_missing_or_skipped_never_go(status):
    source, api, history = evidence()
    api["status"] = status
    assert evaluate_gates(source, api, history).state != "go"
    assert evaluate_gates({}, {}, {}).state != "go"


def test_fixture_only_conditional():
    source, api, history = evidence()
    api["live"] = history["live"] = False
    assert evaluate_gates(source, api, history).state == "conditional"


@pytest.mark.parametrize("field", ["coverage_proven", "parser_verified", "stable_identity"])
def test_unknown_history_evidence_never_go(field):
    source, api, history = evidence()
    history[field] = False
    assert evaluate_gates(source, api, history).state != "go"


def test_unauthorized_history_is_no_go():
    source, api, history = evidence()
    history["authorized"] = False
    assert evaluate_gates(source, api, history).state == "no_go"


@pytest.mark.parametrize("field", ["target", "marketplace", "scope", "source_revision"])
def test_go_requires_same_target(field):
    source, api, history = evidence()
    history[field] = "different"
    assert evaluate_gates(source, api, history).state != "go"


def test_go_requires_current_referenced_evidence():
    reports = evidence()
    assert evaluate_gates(*reports).state == "go"
    for field, bad in [("current", False), ("evidence_refs", []), ("captured_at", "")]:
        altered = deepcopy(reports)
        altered[1][field] = bad
        assert evaluate_gates(*altered).state != "go"


def test_independent_expected_target_and_revision_required():
    reports = evidence()
    assert actual_evaluate(*reports).state == "no_go"
    for report in reports:
        report["target"] = "local-windows-access-check"
    assert evaluate_gates(*reports).state == "no_go"


@pytest.mark.parametrize(
    "index,field",
    [
        (1, "entitlements_verified"),
        (1, "pagination_verified"),
        (2, "quantity_semantics_verified"),
        (2, "timezone_verified"),
        (2, "manual_samples_verified"),
    ],
)
def test_required_audit_proof_cannot_be_omitted(index, field):
    reports = evidence()
    del reports[index][field]
    assert evaluate_gates(*reports).state == "no_go"

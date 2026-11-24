"""Safe command line for small, explicitly opted-in diagnostic probes."""

import argparse
import asyncio
import json
import os
from pathlib import Path

import httpx

from tools.feasibility.api_probe import run_api_probe
from tools.feasibility.config import load_probe_settings, probe_config
from tools.feasibility.history_probe import run_history_probe
from tools.feasibility.report import redact_report


async def execute(args):
    # Flags are checked in main BEFORE loading .env: .env cannot silently opt in to network.
    settings = load_probe_settings(Path(".env"), dict(os.environ))
    out = Path("docs/feasibility")
    out.mkdir(parents=True, exist_ok=True)
    process = await asyncio.create_subprocess_exec(
        "git", "rev-parse", "HEAD", stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
    )
    stdout, _ = await process.communicate()
    revision = stdout.decode().strip() or "uncommitted"
    if args.live_api:
        required = ("EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET")
        if any(not settings.get(name) for name in required):
            print("Credentials missing; no values printed and no request made")
            return 2
        config = probe_config(settings)
        report = await run_api_probe(config, httpx.AsyncHTTPTransport(retries=0))
        report.update(
            live=True,
            target=args.target,
            source_revision=revision,
            scope=f"category{config.category_id}:history-unproven",
            current=True,
            evidence_refs=["docs/feasibility/api-evidence.json"],
        )
        safe = redact_report(report)
        (out / "api-evidence.json").write_text(json.dumps(safe, indent=2), encoding="utf-8")
        print(json.dumps(safe, indent=2))
        if report["status"] != "observed" or not report["enrichment"]:
            print("API access check incomplete: no chained history request will be made")
            return 3
        if args.history_from_discovery:
            for item in report["items"]:
                legacy = item.get("legacy_item_id")
                if not legacy:
                    parts = item["item_id"].split("|")
                    legacy = parts[1] if len(parts) == 3 and parts[1].isdecimal() else None
                if legacy:
                    args.history_item = legacy
                    break
            if not args.history_item:
                print("No usable item found: history access remains untested")
                return 3
    if args.history_item:
        report = await run_history_probe(
            args.history_item, live_opt_in=True, authorization_ref=args.access_reference
        )
        report.update(
            live=True,
            target=args.target,
            source_revision=revision,
            current=True,
            marketplace=settings.get("EBAY_MARKETPLACE_ID", "EBAY_US"),
            scope=f"category{settings.get('EBAY_CATEGORY_ID', '200')}:history-unproven",
            evidence_refs=["docs/feasibility/history-evidence.json"],
        )
        safe = redact_report(report)
        (out / "history-evidence.json").write_text(json.dumps(safe, indent=2), encoding="utf-8")
        print(json.dumps(safe, indent=2))
        return 3  # Access alone cannot pass parser/coverage/authorization gates.
    return 0 if args.live_api and report["discovery"] and report["enrichment"] else 3


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live-api", action="store_true")
    parser.add_argument("--history-item")
    parser.add_argument("--history-from-discovery", action="store_true")
    parser.add_argument("--access-reference", default="")
    parser.add_argument("--target", default="local-windows-access-check")
    args = parser.parse_args()
    if not (args.live_api or args.history_item or args.history_from_discovery):
        print("Offline by default. Use --live-api with RUN_EBAY_LIVE_TESTS=1 to check API access.")
        return 0
    if os.environ.get("RUN_EBAY_LIVE_TESTS") != "1":
        parser.error("RUN_EBAY_LIVE_TESTS=1 is required in the process environment")
    if args.history_from_discovery and not args.live_api:
        parser.error("--history-from-discovery requires --live-api")
    if (args.history_item or args.history_from_discovery) and (
        os.environ.get("HUNT_AUTHORIZED_HISTORY") != "1" or not args.access_reference.strip()
    ):
        parser.error("HUNT_AUTHORIZED_HISTORY=1 and --access-reference are required")
    try:
        return asyncio.run(execute(args))
    except ValueError:
        parser.error("Invalid probe configuration; values suppressed")


if __name__ == "__main__":
    raise SystemExit(main())

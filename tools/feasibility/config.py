from pathlib import Path

from dotenv import dotenv_values

from tools.feasibility.api_probe import ProbeConfig


def load_probe_settings(path: Path, environ: dict) -> dict:
    return {**dotenv_values(path, interpolate=False), **environ}


def probe_config(settings: dict) -> ProbeConfig:
    return ProbeConfig(
        client_id=settings.get("EBAY_CLIENT_ID") or "",
        client_secret=settings.get("EBAY_CLIENT_SECRET") or "",
        category_id=settings.get("EBAY_CATEGORY_ID") or "200",
        marketplace=settings.get("EBAY_MARKETPLACE_ID") or "EBAY_US",
        destination_zip=settings.get("EBAY_DESTINATION_ZIP") or "10001",
        **{
            name: int(settings.get(key) or default)
            for name, key, default in [
                ("max_categories", "EBAY_MAX_CATEGORIES", 5),
                ("max_pages_per_category", "EBAY_MAX_PAGES_PER_CATEGORY", 2),
                ("max_total_calls", "EBAY_MAX_TOTAL_CALLS", 12),
                ("page_size", "EBAY_PAGE_SIZE", 2),
                ("max_taxonomy_nodes", "EBAY_MAX_TAXONOMY_NODES", 10000),
                ("candidate_depth", "EBAY_CANDIDATE_DEPTH", 4),
            ]
        },
    )

import os

from tools.feasibility.config import load_probe_settings, probe_config


def test_private_env_loading_does_not_set_process_live_flags(tmp_path):
    path = tmp_path / ".env"
    path.write_text("HUNT_AUTHORIZED_HISTORY=1\nEBAY_MAX_TOTAL_CALLS=1\n", encoding="utf-8")
    before = dict(os.environ)
    settings = load_probe_settings(path, {"EBAY_PAGE_SIZE": "1"})
    assert dict(os.environ) == before
    assert probe_config(settings).max_total_calls == 1
    assert probe_config(settings).page_size == 1


def test_process_overrides_private_file_without_ignoring_budget(tmp_path):
    path = tmp_path / ".env"
    path.write_text("EBAY_MAX_TOTAL_CALLS=12\nEBAY_CATEGORY_ID=200\n", encoding="utf-8")
    config = probe_config(
        load_probe_settings(path, {"EBAY_MAX_TOTAL_CALLS": "2", "EBAY_CATEGORY_ID": "201"})
    )
    assert config.max_total_calls == 2
    assert config.category_id == "201"

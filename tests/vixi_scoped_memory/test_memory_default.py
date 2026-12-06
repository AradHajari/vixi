"""Scoped memory is Vixi's default provider for new homes; homes in use before keep theirs (vixi/backend/memory_default.py)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
import hermes_yaml as yaml

from vixi.backend import memory_default


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    h = tmp_path / "home"
    h.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(h))
    return h


def _provider(home: Path) -> str:
    from hermes_cli.config import load_config
    return load_config()["memory"]["provider"]


def _raw(home: Path) -> dict:
    path = home / "config.yaml"
    return yaml.safe_load(path.read_text(encoding="utf-8")) or {} if path.exists() else {}


def test_new_home_gets_scoped_memory(home: Path) -> None:
    from hermes_cli.config_defaults import DEFAULT_CONFIG
    assert DEFAULT_CONFIG["memory"]["provider"] == "vixi_scoped"
    (home / "config.yaml").write_text("model:\n  default: x\n", encoding="utf-8")  # seeded by the installer
    assert memory_default.keep_existing_choice(home) == "new"
    assert "memory" not in _raw(home)
    assert _provider(home) == "vixi_scoped"
    assert json.loads((home / memory_default.MARKER).read_text())["outcome"] == "new"


def test_home_in_use_keeps_builtin_only(home: Path) -> None:
    (home / "config.yaml").write_text("memory:\n  memory_char_limit: 3000\n", encoding="utf-8")
    (home / "state.db").write_bytes(b"")
    assert memory_default.keep_existing_choice(home) == "kept"
    assert _raw(home)["memory"] == {"memory_char_limit": 3000, "provider": ""}
    assert _provider(home) == ""


def test_chosen_provider_is_never_touched(home: Path) -> None:
    (home / "config.yaml").write_text("memory:\n  provider: honcho\n", encoding="utf-8")
    (home / "memories").mkdir()
    assert memory_default.keep_existing_choice(home) == "chosen"
    assert _raw(home)["memory"] == {"provider": "honcho"}


def test_runs_once_per_home(home: Path) -> None:
    assert memory_default.keep_existing_choice(home) == "new"
    (home / "state.db").write_bytes(b"")  # used afterwards: still a new home that took the default
    assert memory_default.keep_existing_choice(home) == "done"
    assert _provider(home) == "vixi_scoped"


def test_boot_runs_the_check_first(home: Path) -> None:
    from hermes_cli import post_update
    assert post_update.BOOT_HOME_STEPS[0][0] == "vixi_memory_default"
    (home / "state.db").write_bytes(b"")
    assert post_update.run_steps(post_update.BOOT_HOME_STEPS[:1]) == {
        "vixi_memory_default": {"ok": True, "outcome": "kept"}}
    assert _raw(home)["memory"]["provider"] == ""


def test_default_provider_loads(home: Path) -> None:
    from plugins.memory import load_memory_provider
    provider = load_memory_provider(memory_default.DEFAULT_PROVIDER)
    assert provider is not None and provider.name == "vixi_scoped"

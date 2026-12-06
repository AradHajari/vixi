"""Scoped memory is Vixi's default provider for new homes; homes in use before keep built-in memory; an explicit
choice always wins; nothing is written to config.yaml (vixi/backend/memory_default.py)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from vixi.backend import memory_default


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    h = tmp_path / "home"
    h.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(h))
    return h


def _provider() -> str:
    from hermes_cli.config import load_config
    return load_config()["memory"]["provider"]


def _write(home: Path, text: str) -> None:
    (home / "config.yaml").write_text(text, encoding="utf-8")


def test_upstream_default_is_unchanged() -> None:
    from hermes_cli.config_defaults import DEFAULT_CONFIG
    assert DEFAULT_CONFIG["memory"]["provider"] == ""


def test_new_home_gets_scoped_memory(home: Path) -> None:
    _write(home, "model:\n  default: x\n")  # seeded by the installer or a cloud agent's configure step
    assert _provider() == "vixi_scoped"
    assert json.loads((home / memory_default.MARKER).read_text()) == {"provider": "vixi_scoped", "legacy": False}
    assert (home / "config.yaml").read_text(encoding="utf-8") == "model:\n  default: x\n"


def test_home_in_use_keeps_builtin_only(home: Path) -> None:
    config = "memory:\n  memory_char_limit: 3000\n"
    _write(home, config)
    (home / "state.db").write_bytes(b"")
    assert _provider() == ""
    assert (home / "config.yaml").read_text(encoding="utf-8") == config


def test_empty_skeleton_is_a_new_home(home: Path) -> None:
    for name in ("memories", "sessions"):
        (home / name).mkdir()
    assert memory_default.home_default(home) == "vixi_scoped"


def test_decided_once(home: Path) -> None:
    assert memory_default.home_default(home) == "vixi_scoped"
    (home / "state.db").write_bytes(b"")  # used afterwards: still the new home that took the default
    assert memory_default.home_default(home) == "vixi_scoped"


@pytest.mark.parametrize("used", [False, True])
@pytest.mark.parametrize("chosen", ["honcho", "", "vixi_scoped"])
def test_explicit_choice_wins(home: Path, used: bool, chosen: str) -> None:
    if used:
        (home / "memories").mkdir()
        (home / "memories" / "USER.md").write_text("Prefers short answers.", encoding="utf-8")
    _write(home, f"memory:\n  provider: '{chosen}'\n")
    assert _provider() == chosen


@pytest.mark.parametrize("used", [False, True])
def test_saving_the_other_choice_keeps_it(home: Path, used: bool) -> None:
    """Choosing what upstream's default would strip (built-in in a new home, scoped in an old one) is kept."""
    from hermes_cli.config import load_config, save_config
    if used:
        (home / "state.db").write_bytes(b"")
    _write(home, "model:\n  default: x\n")
    config = load_config()
    other = "vixi_scoped" if used else ""
    config["memory"]["provider"] = other
    save_config(config)
    assert _provider() == other
    config = load_config()
    config["model"]["default"] = "y"  # an unrelated save does not write the default
    save_config(config)
    assert _provider() == other


def test_unrelated_save_writes_no_provider(home: Path) -> None:
    import hermes_yaml as yaml
    from hermes_cli.config import load_config, save_config
    _write(home, "model:\n  default: x\n")
    config = load_config()
    config["model"]["default"] = "y"
    save_config(config)
    assert "memory" not in (yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8")) or {})
    assert _provider() == "vixi_scoped"


def test_read_only_home_still_decides(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (home / "sessions").mkdir()
    (home / "sessions" / "s1.json").write_text("{}", encoding="utf-8")

    def refuse(*_a, **_k):
        raise OSError("read-only")
    monkeypatch.setattr(Path, "write_text", refuse)
    assert memory_default.home_default(home) == ""


def test_default_provider_loads(home: Path) -> None:
    from plugins.memory import load_memory_provider
    provider = load_memory_provider(memory_default.DEFAULT_PROVIDER)
    assert provider is not None and provider.name == "vixi_scoped"

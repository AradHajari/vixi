"""Fixtures for the vixi-dlp tests: the plugin imported the way Hermes imports a plugin
(``hermes_plugins.<slug>``), the repo root on ``sys.path``, and a fresh ``HERMES_HOME`` per test."""

from __future__ import annotations

import importlib.util
import sqlite3
import sys
import types
from pathlib import Path

import pytest

PLUGIN_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = PLUGIN_DIR.parents[3]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

MODULE_NAME = "hermes_plugins.vixi_dlp"


def _load_plugin() -> types.ModuleType:
    if MODULE_NAME in sys.modules:
        return sys.modules[MODULE_NAME]
    if "hermes_plugins" not in sys.modules:
        ns = types.ModuleType("hermes_plugins")
        ns.__path__ = []  # type: ignore[attr-defined]
        sys.modules["hermes_plugins"] = ns
    spec = importlib.util.spec_from_file_location(
        MODULE_NAME, PLUGIN_DIR / "__init__.py", submodule_search_locations=[str(PLUGIN_DIR)])
    module = importlib.util.module_from_spec(spec)
    sys.modules[MODULE_NAME] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture(autouse=True)
def _home(monkeypatch, tmp_path):
    (tmp_path / "home").mkdir()
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    yield


@pytest.fixture(scope="session")
def plugin() -> types.ModuleType:
    return _load_plugin()


@pytest.fixture(scope="session")
def mods(plugin):
    return types.SimpleNamespace(**{name: sys.modules[f"{MODULE_NAME}.{name}"]
                                    for name in ("detectors", "policy", "request", "audit")})


class Clock:
    def __init__(self, now: float = 1_800_000_000.0):
        self.now = now

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def audit(mods, tmp_path, clock):
    return mods.audit.AuditLog(lambda: sqlite3.connect(tmp_path / "dlp.db", check_same_thread=False), clock=clock)


class FakeCtx:
    """The parts of the plugin context the plugin uses."""

    plugin_id = "vixi-dlp"

    def __init__(self, settings=None):
        self.settings = dict(settings or {})
        self.hooks, self.middleware, self.commands = {}, {}, {}

    def get_config(self, key, default=None):
        return self.settings.get(key, default)

    def register_hook(self, name, callback, **_):
        self.hooks.setdefault(name, []).append(callback)

    def register_middleware(self, kind, callback):
        self.middleware.setdefault(kind, []).append(callback)

    def register_command(self, name, handler, description="", **_):
        self.commands[name] = handler


@pytest.fixture
def fake_ctx():
    return FakeCtx

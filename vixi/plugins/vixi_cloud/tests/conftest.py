"""Fixtures for the vixi-cloud plugin tests.

These tests live beside the plugin (outside upstream's ``tests/`` tree) so the Vixi layer stays
under ``vixi/``. Upstream's ``tests/conftest.py`` does not apply here, so this file provides the
parts these tests need: the repo root on ``sys.path``, an isolated ``HERMES_HOME``, no inherited
``VIXI_*`` variables, and the plugin imported the way Hermes imports a user plugin
(``hermes_plugins.<slug>`` with relative submodules).
"""

from __future__ import annotations

import importlib.util
import sys
import types
from pathlib import Path

import pytest

PLUGIN_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = PLUGIN_DIR.parent.parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

MODULE_NAME = "hermes_plugins.vixi_cloud"

VIXI_ENV = (
    "VIXI_OIDC_ISSUER", "VIXI_OIDC_CLIENT_ID", "VIXI_OWNER_SUB",
    "VIXI_API_URL", "VIXI_INSTANCE_TOKEN", "VIXI_PUBLIC_URL",
)


def _load_plugin() -> types.ModuleType:
    if MODULE_NAME in sys.modules:
        return sys.modules[MODULE_NAME]
    if "hermes_plugins" not in sys.modules:
        ns = types.ModuleType("hermes_plugins")
        ns.__path__ = []  # type: ignore[attr-defined]
        sys.modules["hermes_plugins"] = ns
    spec = importlib.util.spec_from_file_location(
        MODULE_NAME, PLUGIN_DIR / "__init__.py", submodule_search_locations=[str(PLUGIN_DIR)])
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[MODULE_NAME] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture(autouse=True)
def _isolated_env(monkeypatch, tmp_path_factory):
    for name in VIXI_ENV:
        monkeypatch.delenv(name, raising=False)
    import os
    if not os.environ.get("HERMES_HOME"):
        monkeypatch.setenv("HERMES_HOME", str(tmp_path_factory.mktemp("hermes-home")))
    yield


@pytest.fixture(scope="session")
def plugin() -> types.ModuleType:
    return _load_plugin()


@pytest.fixture(scope="session")
def auth_mod(plugin) -> types.ModuleType:
    return sys.modules[f"{MODULE_NAME}.auth"]


@pytest.fixture(scope="session")
def push_mod(plugin) -> types.ModuleType:
    return sys.modules[f"{MODULE_NAME}.push"]

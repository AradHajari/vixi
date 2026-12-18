"""The upstream-failure ledger stays honest: well-formed, pointing at tests that exist, and applied."""
from __future__ import annotations

import re
from pathlib import Path

import pytest

from tests.vixi_ci import known_failures

ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.parametrize("key", sorted(known_failures.KNOWN_UPSTREAM_FAILURES) or ["<empty>"])
def test_entries_name_an_upstream_test_file_with_a_mode_and_reason(key):
    if key == "<empty>":
        return
    mode, reason = known_failures.KNOWN_UPSTREAM_FAILURES[key]
    assert mode in known_failures._MODES
    assert len(reason.strip()) >= 20, "say why it fails and how the base run showed it"
    path = key.split("::", 1)[0]
    assert path.startswith("tests/") and not path.startswith("tests/vixi_"), "only upstream tests are ledgered"
    assert (ROOT / path).is_file(), f"{path} no longer exists: drop the entry"
    if "::" in key:
        name = re.split(r"[\[:]", key.split("::")[-1])[0]
        assert re.search(rf"def {re.escape(name)}\b|class {re.escape(name)}\b", (ROOT / path).read_text(encoding="utf-8")), key


def test_the_base_is_a_full_commit_id():
    assert re.fullmatch(r"[0-9a-f]{40}", known_failures.UPSTREAM_BASE)


def test_the_hook_is_registered(pytestconfig):
    assert pytestconfig.pluginmanager.is_registered(known_failures) or any(
        getattr(p, "__name__", "") == known_failures.__name__ for p in pytestconfig.pluginmanager.get_plugins())


def test_vixi_tests_keep_vixi_defaults():
    import os

    from vixi.backend import bundled_plugins, memory_default

    assert os.environ.get(bundled_plugins.DEFAULT_ON_ENV) is None
    assert os.environ.get(memory_default.ENABLED_ENV) is None
    assert bundled_plugins.default_on_names() == bundled_plugins.DEFAULT_ON
    assert bundled_plugins.DEFAULT_ON == frozenset()
    assert not memory_default.enabled()


def test_the_override_replaces_the_default_on_set(monkeypatch):
    from vixi.backend import bundled_plugins

    monkeypatch.setenv(bundled_plugins.DEFAULT_ON_ENV, "")
    assert bundled_plugins.default_on_names() == frozenset()
    monkeypatch.setenv(bundled_plugins.DEFAULT_ON_ENV, " a, b ,")
    assert bundled_plugins.default_on_names() == frozenset({"a", "b"})


def test_matching_is_by_node_id_prefix(monkeypatch):
    monkeypatch.setattr(known_failures, "KNOWN_UPSTREAM_FAILURES", {"tests/a/test_b.py::test_c": ("skip", "x" * 20)})
    assert known_failures._entry_for("tests/a/test_b.py::test_c")
    assert known_failures._entry_for("tests/a/test_b.py::test_c[1-2]")
    assert known_failures._entry_for("tests/a/test_b.py::test_cd") is None
    assert known_failures._entry_for("tests/a/test_b.py::test_c_other") is None

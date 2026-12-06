"""Ledger of upstream tests that fail on Vixi's upstream base too (vixi/UPSTREAM-EDITS.md).

Vixi CI (.github/workflows/vixi-ci.yml) runs upstream's whole suite. A test that fails there is either a
Vixi regression, fixed in Vixi, or an upstream failure: it fails the same way on the upstream commit Vixi
is based on (``UPSTREAM_BASE``), on the same runner. Only the second kind goes here, each entry with the
reason and the run that showed it on the base. Upstream test files are never edited for this.

``tests/conftest.py`` registers this module as a pytest plugin. Keys are node ids or node-id prefixes
(a file, a class, a parametrized test without its id); the value is ``(mode, reason)``:
- ``xfail``: the test runs and is expected to fail (strict, so an upstream fix shows up as XPASS and the
  entry gets dropped);
- ``skip``: the test does not run (hangs, or poisons the rest of its file).

``tests/vixi_ci/test_known_failures.py`` checks every entry still names a collected test.
"""
from __future__ import annotations

import pytest

UPSTREAM_BASE = "c3b68572a62ba8173ea554d791de0bf8dbbd3735"

KNOWN_UPSTREAM_FAILURES: dict[str, tuple[str, str]] = {}

_MODES = ("xfail", "skip")


def _entry_for(nodeid: str) -> tuple[str, tuple[str, str]] | None:
    for key, entry in KNOWN_UPSTREAM_FAILURES.items():
        if nodeid == key or nodeid.startswith((key + "::", key + "[")):
            return key, entry
    return None


def pytest_collection_modifyitems(config, items):
    for item in items:
        found = _entry_for(item.nodeid)
        if found is None:
            continue
        _key, (mode, reason) = found
        text = f"Vixi ledger (fails on upstream {UPSTREAM_BASE[:10]} too): {reason}"
        if mode == "skip":
            item.add_marker(pytest.mark.skip(reason=text))
        else:
            item.add_marker(pytest.mark.xfail(reason=text, strict=True))

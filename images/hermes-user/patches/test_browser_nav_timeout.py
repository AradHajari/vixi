"""p56: browser_exec navigation timeout flag (patch text, the preamble's behaviour, and the upstream file when present).

    python -m pytest images/hermes-user/patches/test_browser_nav_timeout.py
"""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import p56_browser_nav_timeout as p56  # noqa: E402


def _namespace():
    """PREAMBLE's module-level code (the template + _vixi_nav_preamble), executed on its own."""
    ns: dict = {"os": os}
    exec(p56.PREAMBLE, ns)
    return ns


def test_default_on_45s_and_explicit_off(monkeypatch):
    monkeypatch.delenv("VIXI_BROWSER_NAV_TIMEOUT_S", raising=False)
    assert "max(t, 45.0)" in _namespace()["_vixi_nav_preamble"]()
    for bad in ("", "abc"):   # empty or garbage: the default
        monkeypatch.setenv("VIXI_BROWSER_NAV_TIMEOUT_S", bad)
        assert "max(t, 45.0)" in _namespace()["_vixi_nav_preamble"]()
    for off in ("0", "-3", "off", "false", "no", "OFF"):
        monkeypatch.setenv("VIXI_BROWSER_NAV_TIMEOUT_S", off)
        assert _namespace()["_vixi_nav_preamble"]() == ""
    monkeypatch.setenv("VIXI_BROWSER_NAV_TIMEOUT_S", "90")
    assert "max(t, 90.0)" in _namespace()["_vixi_nav_preamble"]()


def test_flag_on_rebinds_cdp_for_navigations_only(monkeypatch):
    monkeypatch.setenv("VIXI_BROWSER_NAV_TIMEOUT_S", "45")
    code = _namespace()["_vixi_nav_preamble"]()
    assert "max(t, 45.0)" in code and "__VIXI_NAV_S__" not in code
    seen = []

    def cdp(method, session_id=None, _response_timeout=None, **params):
        seen.append((method, _response_timeout))
        return {}

    g = {"cdp": cdp, "DEFAULT_IPC_RESPONSE_TIMEOUT_SECONDS": 5.0}
    g["goto_url"] = type("F", (), {"__globals__": g})()   # code reads goto_url.__globals__
    exec(code, g)
    exec(code, g)   # idempotent: wraps once
    g["cdp"]("Page.navigate", url="x")
    g["cdp"]("Runtime.evaluate", expression="1")
    g["cdp"]("Page.captureScreenshot", _response_timeout=60.0)
    g["cdp"]("Page.reload", _response_timeout=100.0)
    assert seen == [("Page.navigate", 45.0), ("Runtime.evaluate", 5.0), ("Page.captureScreenshot", 60.0),
                    ("Page.reload", 100.0)]


def test_cap_and_apply_text():
    assert "__VIXI_NAV_S__" in p56.PREAMBLE and "min(seconds, 300.0)" in p56.PREAMBLE
    assert p56.USE_OLD in p56.USE_NEW and p56.DEF_OLD in p56.DEF_NEW


def test_applies_to_the_upstream_tree(tmp_path):
    up = os.environ.get("HERMES_AGENT_REPO") or next(iter(sorted(Path.home().glob(".cache/vixi-cli/rt-*/src"))), None)
    if not up or not (Path(up) / p56.CLI).exists():
        pytest.skip("no upstream tree (HERMES_AGENT_REPO)")
    dst = tmp_path / p56.CLI
    dst.parent.mkdir(parents=True)
    shutil.copy(Path(up) / p56.CLI, dst)
    text = dst.read_text()
    if "Vixi p56" in text:   # a runtime tree that already has the patch: start from the unpatched seams
        pytest.skip("tree already patched")
    p56.apply(tmp_path)
    p56.apply(tmp_path)   # idempotent
    p56.verify(tmp_path)
    compile(dst.read_text(), str(dst), "exec")

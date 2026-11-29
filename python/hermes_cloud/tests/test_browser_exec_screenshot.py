"""QA-107: capture_screenshot() writes shot.png but prints nothing, so upstream's _find_screenshot(stdout, started)
found no image and the model never saw the page. browser.install_screenshot_fallback wraps it: stdout first, then the
newest shot.png the harness wrote since the call started."""
from __future__ import annotations

import os
import sys
import time
import types

from hermes_cloud.hermes_plugin import browser


def fake_upstream(monkeypatch, found=None):
    mod = types.ModuleType("tools.browser_use_cli")
    calls = []

    def _find_screenshot(stdout, started):
        calls.append((stdout, started))
        return found
    mod._find_screenshot = _find_screenshot
    tools = types.ModuleType("tools")
    tools.browser_use_cli = mod
    monkeypatch.setitem(sys.modules, "tools", tools)
    monkeypatch.setitem(sys.modules, "tools.browser_use_cli", mod)
    return mod, calls


def shot(tmp_path, age=0.0):
    d = tmp_path / ".config" / "browser-harness" / "tmp"
    d.mkdir(parents=True, exist_ok=True)
    p = d / "shot.png"
    p.write_bytes(b"\x89PNG")
    t = time.time() - age
    os.utime(p, (t, t))
    return p


def test_silent_helper_falls_back_to_the_fresh_shot(monkeypatch, tmp_path):
    mod, _ = fake_upstream(monkeypatch)
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    assert browser.install_screenshot_fallback() and browser.install_screenshot_fallback()   # idempotent
    started = time.time() - 5
    p = shot(tmp_path)
    assert mod._find_screenshot("", started) == str(p)


def test_a_stale_shot_from_an_earlier_call_is_not_returned(monkeypatch, tmp_path):
    mod, _ = fake_upstream(monkeypatch)
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    browser.install_screenshot_fallback()
    shot(tmp_path, age=600)
    assert mod._find_screenshot("", time.time() - 5) is None


def test_upstream_result_wins(monkeypatch, tmp_path):
    mod, calls = fake_upstream(monkeypatch, found="/x/real.png")
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    browser.install_screenshot_fallback()
    shot(tmp_path)
    assert mod._find_screenshot("out", 1.0) == "/x/real.png" and calls == [("out", 1.0)]


def test_missing_upstream_name_is_harmless(monkeypatch):
    monkeypatch.setitem(sys.modules, "tools.browser_use_cli", types.ModuleType("tools.browser_use_cli"))
    assert browser.install_screenshot_fallback() is False


def test_find_best_skill_rules_qa108_109():
    """QA-108/109: the skill must trigger on 'find me the best X', demand links and shop_rank, forbid guessed URLs and
    cities, and not claim stock can't be checked."""
    from pathlib import Path
    root = Path(__file__).resolve().parents[3] / "images/hermes-user/rootfs/opt/hermes-cloud/skills/shopping"
    fb = (root / "find-best/SKILL.md").read_text()
    assert '"find me the best"' in fb
    assert "never guess a price, date or URL" in fb and "every row has its real URL" in fb
    assert "Always call `shop_rank" in fb and "Never block on a question" in fb and "Never say you cannot check live stock" in fb
    assert "never guess one" in (root / "maps/SKILL.md").read_text()

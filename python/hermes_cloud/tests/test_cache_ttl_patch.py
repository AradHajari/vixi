"""Patch p30 (mixed prompt-cache TTL) against the pinned upstream agent/prompt_caching.py: under a 1h session the stable
prefix (tools, system) keeps the 1h tier and the rolling conversation breakpoints take 5m (round 2b cost-and-capacity).

Point HERMES_AGENT_REPO at a tree of the pinned HERMES_SHA (images/hermes-user/Dockerfile); skipped otherwise."""
import importlib.util
import os
import shutil
import sys
from pathlib import Path

import pytest

PATCHES = Path(__file__).resolve().parents[3] / "images" / "hermes-user" / "patches"
REPO = Path(os.environ.get("HERMES_AGENT_REPO", "/nonexistent"))
FILES = ("agent/prompt_caching.py", "agent/prompt_cache_boundary.py")
pytestmark = pytest.mark.skipif(not all((REPO / f).is_file() for f in FILES),
                                reason="set HERMES_AGENT_REPO to a hermes-agent tree at the pinned sha")


@pytest.fixture()
def caching(tmp_path, monkeypatch):
    for f in FILES:
        (tmp_path / f).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(REPO / f, tmp_path / f)
    (tmp_path / "agent" / "__init__.py").write_text("")
    monkeypatch.syspath_prepend(str(PATCHES))
    spec = importlib.util.spec_from_file_location("p30_mixed_cache_ttl", PATCHES / "p30_mixed_cache_ttl.py")
    p30 = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(p30)
    p30.apply(tmp_path)
    p30.apply(tmp_path)          # re-run is a no-op
    p30.verify(tmp_path)
    for name in [m for m in sys.modules if m == "agent" or m.startswith("agent.")]:
        monkeypatch.delitem(sys.modules, name)
    monkeypatch.syspath_prepend(str(tmp_path))
    import agent.prompt_caching as pc
    return pc


def _ttls(msgs):
    out = []
    for m in msgs:
        for part in m["content"] if isinstance(m.get("content"), list) else []:
            if isinstance(part, dict) and "cache_control" in part:
                out.append((m["role"], part["cache_control"].get("ttl", "5m")))
    return out


MSGS = [{"role": "system", "content": "You are Vixi."}, {"role": "user", "content": "hi"},
        {"role": "assistant", "content": "hello"}, {"role": "user", "content": "more"}]


def test_a_1h_session_keeps_1h_on_the_prefix_and_5m_on_rolling_breakpoints(caching, monkeypatch):
    out = caching.apply_anthropic_cache_control(list(MSGS), cache_ttl="1h", native_anthropic=True)
    assert _ttls(out) == [("system", "1h"), ("user", "5m"), ("assistant", "5m"), ("user", "5m")]
    plan = caching.build_prompt_cache_plan(list(MSGS), [{"name": "t", "input_schema": {}}], cache_ttl="1h",
                                           native_anthropic=True, direct_native_tool_cache=True)
    assert plan.tools[-1]["cache_control"]["ttl"] == "1h" and {t for _, t in _ttls(plan.messages)} == {"5m"}

    assert {t for _, t in _ttls(caching.apply_anthropic_cache_control(list(MSGS), cache_ttl="5m",
                                                                      native_anthropic=True))} == {"5m"}
    monkeypatch.setenv("VIXI_CACHE_ROLLING_TTL", "1h")   # rollback: one TTL everywhere
    assert {t for _, t in _ttls(caching.apply_anthropic_cache_control(list(MSGS), cache_ttl="1h",
                                                                      native_anthropic=True))} == {"1h"}

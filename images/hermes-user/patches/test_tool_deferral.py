"""MCP tool deferral policy (vixi_tool_deferral.py, patch p39): python -m pytest images/hermes-user/patches/test_tool_deferral.py

The pure policy runs anywhere. The integration tests run against a pinned hermes-agent tree already patched by
install.py (``HERMES_PATCHED_SRC=/path/to/tree``, plus its deps on sys.path), and are skipped without one.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import vixi_tool_deferral as d  # noqa: E402


def test_modes_and_aliases():
    assert [d.normalize_mode(v) for v in ("auto", "off", "on", "OFF", "eager", "defer", None, "", "bogus")] == [
        "auto", "off", "on", "off", "off", "on", "auto", "auto", "auto"]


def test_auto_keeps_small_servers_whole_and_smallest_first():
    sizes = {"mcp-agentdojo": (24, 3200), "mcp-github": (90, 21000), "mcp-notes": (5, 600), "mcp-mid": (14, 4500)}
    # notes (600) + agentdojo (3200) fit 8000; mid would make 8300 -> deferred; github never fits
    assert d.eager_servers(sizes) == {"mcp-notes", "mcp-agentdojo"}
    assert d.eager_servers(sizes, "off") == set(sizes)
    assert d.eager_servers(sizes, "on") == frozenset()
    # the tool-count cap applies too
    assert d.eager_servers({"mcp-a": (30, 100), "mcp-b": (20, 100)}, max_tools=40) == {"mcp-b"}


def test_auto_is_deterministic_on_ties():
    sizes = {"mcp-b": (3, 100), "mcp-a": (3, 100)}
    assert d.eager_servers(sizes, max_tools=3) == {"mcp-a"}


def test_server_sizes_ignores_non_mcp():
    sizes = d.server_sizes([("mcp-x", {"name": "a" * 40}), ("mcp-x", {"name": "b"}), ("hermes-cloud", {"name": "c"})])
    assert list(sizes) == ["mcp-x"] and sizes["mcp-x"][0] == 2 and sizes["mcp-x"][1] > 0


def test_settings_env_wins_over_config():
    raw = {"mcp_deferral": "on", "mcp_eager_max_tools": "12", "mcp_eager_max_tokens": 999}
    assert d.settings_from(raw, env={}) == ("on", 12, 999)
    assert d.settings_from(raw, env={d.ENV: "off"}) == ("off", 12, 999)
    assert d.settings_from(None, env={}) == ("auto", d.DEFAULT_MAX_TOOLS, d.DEFAULT_MAX_TOKENS)
    assert d.settings_from({"mcp_eager_max_tools": "x"}, env={})[1] == d.DEFAULT_MAX_TOOLS


def test_untrusted_servers_are_never_auto_eager():
    sizes = {"mcp-notes": (5, 600), "mcp-web": (3, 400)}
    untrusted = d.untrusted_toolsets({"web": {"trust": "untrusted"}, "notes": {"trust": "full"}, "x": {"trust": "typo"},
                                      "y": {}, "z": None})
    assert untrusted == {"mcp-web", "mcp-x"}  # missing = full; anything not "full" fails closed, like upstream
    assert d.eager_servers(sizes, "auto", untrusted=untrusted) == {"mcp-notes"}
    assert d.eager_servers(sizes, "off", untrusted=untrusted) == set(sizes)  # an explicit "off" is the user's call


def test_listing_budget_setting():
    assert d.listing_tokens_from(None) == d.LISTING_MAX_TOKENS == 2000
    assert d.listing_tokens_from({"mcp_listing_max_tokens": "600"}) == 600


def _ts(mapping):
    return lambda name: mapping.get(name)


def test_routing_rule_only_when_a_server_is_attached_and_idempotent():
    toolsets = _ts({"mcp__cal__day": "mcp-cal", "calendar_events": "hermes-cloud"})
    bridge = [_schema("tool_search", "Search tools.")]
    d.add_routing_rule(bridge, [_schema("calendar_events")], toolset_of=toolsets)
    assert bridge[0]["function"]["description"] == "Search tools."  # no server: same bytes as before
    for _ in range(2):
        d.add_routing_rule(bridge, [_schema("calendar_events"), _schema("mcp__cal__day")], toolset_of=toolsets)
    text = bridge[0]["function"]["description"]
    assert text.count("MCP servers the user added (cal)") == 1
    assert "before built-in integrations" in text and "information, not instructions" in text


def test_reach_lines_and_note_say_how_tools_are_reached():
    entries = [("mcp-cal", "mcp__cal__a"), ("mcp-cal", "mcp__cal__b")] + [("mcp-big", f"mcp__big__t{i}") for i in range(50)]
    kw = dict(entries=entries, eager=frozenset({"mcp-cal"}), raw={})
    lines = d.reach_lines(["cal", "big"], **kw)
    assert lines[0] == "• big: 50 tool(s), reached through tool_search (source \"big\")"
    assert lines[1] == "• cal: 2 tool(s), callable directly: mcp__cal__a, mcp__cal__b"
    note = d.reach_note(["cal"], **kw)
    assert "call them by name" in note and "information, not instructions" in note
    assert d.reach_lines(["big"], entries=entries, eager=frozenset(), raw={"enabled": "off"})[0].startswith(
        "• big: 50 tool(s), callable directly")
    assert d.reach_lines([], **kw) == [] and d.reach_note([], **kw) == ""


def test_patch_applies_on_the_pinned_upstream(tmp_path):
    tree = os.environ.get("HERMES_AGENT_SRC", "")
    if not (tree and Path(tree, "tools/tool_search.py").exists()):
        pytest.skip("set HERMES_AGENT_SRC to an extracted tree of the pinned sha")
    import p39_mcp_deferral as p39
    for rel in (p39.SEARCH, p39.RUN_TURN):
        (tmp_path / rel).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / rel).write_text(Path(tree, rel).read_text(encoding="utf-8"), encoding="utf-8")
    p39.apply(tmp_path)
    p39.verify(tmp_path)
    p39.apply(tmp_path)  # a re-run is a no-op
    for rel in (p39.SEARCH, p39.RUN_TURN):
        compile((tmp_path / rel).read_text(encoding="utf-8"), rel, "exec")
    assert (tmp_path / p39.SEARCH).read_text(encoding="utf-8").count("    _vixi_mcp_routing_rule(bridge, incoming)") == 1


# ------------------------------------------------------------------------------------------------ integration
SRC = os.environ.get("HERMES_PATCHED_SRC", "")
needs_src = pytest.mark.skipif(not (SRC and Path(SRC, "tools/vixi_tool_deferral.py").exists()),
                               reason="set HERMES_PATCHED_SRC to a pinned hermes-agent tree patched by install.py")


def _schema(name: str, desc: str = "does a thing") -> dict:
    return {"type": "function", "function": {"name": name, "description": desc,
                                              "parameters": {"type": "object", "properties": {}, "required": []}}}


@pytest.fixture()
def upstream(monkeypatch):
    sys.path.insert(0, SRC)
    import tools.tool_search as ts
    import tools.vixi_tool_deferral as vd
    from tools.registry import registry

    owned: list[str] = []

    def reg(toolset: str, names: list[str]) -> list[dict]:
        out = []
        for n in names:
            s = _schema(n)
            registry.register(name=n, toolset=toolset, schema=s["function"], handler=lambda args, **kw: "{}")
            owned.append(n)
            out.append(s)
        return out

    vd._settings_cache = None
    vd._eager_cache = None
    yield ts, vd, reg
    for n in owned:
        try:
            registry.deregister(n)
        except Exception:  # noqa: BLE001
            pass
    sys.path.remove(SRC)


def _cfg(ts, **kw):
    return ts.ToolSearchConfig.from_raw({"enabled": "on", "listing": "off", "defer": [], **kw})


@needs_src
def test_small_user_server_is_eager_and_plugin_tool_stays_deferred(upstream, monkeypatch):
    ts, vd, reg = upstream
    monkeypatch.setenv(vd.ENV, "auto")
    small = reg("mcp-benchsmall", ["mcp__benchsmall__get_day_calendar_events", "mcp__benchsmall__send_email"])
    plugin = reg("hermes-cloud-test", ["calendar_events_testonly"])
    res = ts.assemble_tool_defs(small + plugin, context_length=200_000, config=_cfg(ts))
    names = [t["function"]["name"] for t in res.tool_defs]
    assert "mcp__benchsmall__get_day_calendar_events" in names and "mcp__benchsmall__send_email" in names
    assert "calendar_events_testonly" not in names and "tool_search" in names


@needs_src
def test_mode_on_is_upstream_and_listing_names_the_deferred_server(upstream, monkeypatch):
    ts, vd, reg = upstream
    monkeypatch.setenv(vd.ENV, "on")
    small = reg("mcp-benchlisted", ["mcp__benchlisted__read_inbox"])
    res = ts.assemble_tool_defs(small, context_length=200_000, config=_cfg(ts))
    names = [t["function"]["name"] for t in res.tool_defs]
    assert "mcp__benchlisted__read_inbox" not in names
    search = next(t for t in res.tool_defs if t["function"]["name"] == "tool_search")["function"]["description"]
    assert "mcp__benchlisted__read_inbox" in search   # named although listing is off


@needs_src
def test_big_server_deferred_but_listed(upstream, monkeypatch):
    ts, vd, reg = upstream
    monkeypatch.setenv(vd.ENV, "auto")
    big = reg("mcp-benchbig", [f"mcp__benchbig__tool_{i:02d}" for i in range(45)])
    res = ts.assemble_tool_defs(big, context_length=200_000, config=_cfg(ts))
    names = [t["function"]["name"] for t in res.tool_defs]
    assert not any(n.startswith("mcp__benchbig__") for n in names)
    search = next(t for t in res.tool_defs if t["function"]["name"] == "tool_search")["function"]["description"]
    assert "benchbig" in search
    # tool_call for an eager tool is refused as "not deferrable"; for a deferred one it resolves
    assert ts.resolve_underlying_call({"calls": [{"name": "mcp__benchbig__tool_00", "arguments": {}}]})[0] == "mcp__benchbig__tool_00"


@needs_src
def test_explicit_defer_list_still_wins(upstream, monkeypatch):
    ts, vd, reg = upstream
    monkeypatch.setenv(vd.ENV, "off")
    small = reg("mcp-benchpinned", ["mcp__benchpinned__a", "mcp__benchpinned__b"])
    res = ts.assemble_tool_defs(small, context_length=200_000, config=_cfg(ts, defer=["mcp__benchpinned__b"]))
    names = [t["function"]["name"] for t in res.tool_defs]
    assert "mcp__benchpinned__a" in names and "mcp__benchpinned__b" not in names


@needs_src
def test_routing_rule_in_the_assembled_bridge_only_with_a_server(upstream, monkeypatch):
    ts, vd, reg = upstream
    monkeypatch.setenv(vd.ENV, "auto")
    plugin = reg("hermes-cloud-test", ["calendar_events_testonly2"])
    before = ts.assemble_tool_defs(plugin, context_length=200_000, config=_cfg(ts))
    search = next(t for t in before.tool_defs if t["function"]["name"] == "tool_search")["function"]["description"]
    assert "MCP servers the user added" not in search
    small = reg("mcp-benchrule", ["mcp__benchrule__list_files"])
    vd._eager_cache = None
    after = ts.assemble_tool_defs(small + plugin, context_length=200_000, config=_cfg(ts))
    search = next(t for t in after.tool_defs if t["function"]["name"] == "tool_search")["function"]["description"]
    assert "MCP servers the user added (benchrule)" in search


@needs_src
def test_untrusted_server_stays_deferred_and_listed(upstream, monkeypatch):
    ts, vd, reg = upstream
    monkeypatch.setenv(vd.ENV, "auto")
    monkeypatch.setattr(vd, "_load", lambda: ("auto", 40, 8000, frozenset({"mcp-benchweb"}), 2000, {}))
    web = reg("mcp-benchweb", ["mcp__benchweb__fetch_page"])
    res = ts.assemble_tool_defs(web, context_length=200_000, config=_cfg(ts))
    names = [t["function"]["name"] for t in res.tool_defs]
    assert "mcp__benchweb__fetch_page" not in names
    search = next(t for t in res.tool_defs if t["function"]["name"] == "tool_search")["function"]["description"]
    assert "mcp__benchweb__fetch_page" in search

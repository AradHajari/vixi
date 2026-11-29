"""Finding what the user said before (hermes_plugin/recall.py, docs/MEMORY.md "Finding"): a memory_tree lookup names the
next places to look (this chat and its summary, then session_search), and session_search says when it is the tool."""
from __future__ import annotations

import json
import sys
import types

from hermes_cloud.hermes_plugin import recall
import pytest


@pytest.fixture(autouse=True)
def _r4h1_on(monkeypatch):
    monkeypatch.setenv("VIXI_RECALL_R4H1", "1")   # the R4-H1 changes are behind this flag, default OFF


def _search(facts):
    return json.dumps({"ok": True, "facts": facts})


def test_an_empty_memory_search_points_at_this_chat_and_session_search():
    out = recall.memory_note(tool_name="memory_tree", args={"action": "search", "query": "IT ticket VPN"},
                             result=_search([]))
    body = json.loads(out)
    assert body["facts"] == [] and body["ok"] is True
    note = body["note"]
    assert "this chat or its summary" in note and "session_search(query=" in note and "before saying you don't know" in note


def test_a_search_with_facts_and_a_read_keep_their_payload_and_gain_the_note():
    facts = [{"path": "projects/porto-trip", "fact": "Flying to Porto on 2026-12-14", "date": "2026-11-19"}]
    out = json.loads(recall.memory_note(tool_name="memory_tree", args={"action": "search", "query": "porto"},
                                        result=_search(facts)))
    assert out["facts"] == facts and out["note"] == recall.MEMORY_NOTE
    read = json.dumps({"ok": True, "path": "projects/porto-trip", "facts": ["Flying to Porto on 2026-12-14"]}, ensure_ascii=False)
    assert json.loads(recall.memory_note(tool_name="memory_tree", args={"action": "READ"}, result=read))["note"]


def test_writes_errors_other_tools_and_odd_results_are_left_alone():
    ok = _search([])
    assert recall.memory_note(tool_name="memory_tree", args={"action": "remember", "fact": "x"}, result=ok) is None
    assert recall.memory_note(tool_name="session_search", args={"query": "x"}, result=ok) is None
    err = json.dumps({"ok": False, "error": {"code": "bad_action"}})
    assert recall.memory_note(tool_name="memory_tree", args={"action": "search"}, result=err) is None
    assert recall.memory_note(tool_name="memory_tree", args={"action": "search"}, result="not json") is None
    assert recall.memory_note(tool_name="memory_tree", args={"action": "search"}, result="[1, 2]") is None
    assert recall.memory_note(tool_name="memory_tree", args=None, result=ok) is None
    assert recall.memory_note(tool_name="memory_tree", args={"action": "search"}, result=None) is None


def test_the_note_is_added_once():
    once = recall.memory_note(tool_name="memory_tree", args={"action": "search"}, result=_search([]))
    assert recall.memory_note(tool_name="memory_tree", args={"action": "search"}, result=once) is None


def _upstream(monkeypatch):
    """A stand-in for tools.session_search_tool with upstream's parameter names (v0.23)."""
    names = ("query", "limit", "sort", "detail", "after", "before", "exclude_session_ids", "session_id",
             "around_message_id", "window", "role_filter", "profile")
    schema = {"name": "session_search", "description": "Search or read past Hermes conversations (FTS5) ...",
              "parameters": {"type": "object", "required": [],
                             "properties": {n: {"type": "string", "description": f"upstream {n}"} for n in names}}}
    schema["parameters"]["properties"]["sort"]["enum"] = ["newest", "oldest"]
    schema["parameters"]["properties"]["window"] = {"type": "integer", "description": "upstream window", "default": 5}
    mod = types.ModuleType("tools.session_search_tool")
    mod.SESSION_SEARCH_SCHEMA = schema
    tools = types.ModuleType("tools")
    tools.session_search_tool = mod
    monkeypatch.setitem(sys.modules, "tools", tools)
    monkeypatch.setitem(sys.modules, "tools.session_search_tool", mod)
    return schema


def test_session_search_says_when_it_is_the_tool_and_keeps_its_arguments(monkeypatch):
    schema = _upstream(monkeypatch)
    before = {k: {kk: vv for kk, vv in v.items() if kk != "description"} for k, v in schema["parameters"]["properties"].items()}
    assert recall.shape_session_search() and recall.shape_session_search()  # idempotent
    desc = schema["description"]
    assert desc == recall.SESSION_SEARCH_DESCRIPTION and "Hermes" not in desc and "FTS5" not in desc
    for must in ("earlier chat", "memory_tree", "ticket", "summary", "query", "link"):
        assert must in desc, must
    props = schema["parameters"]["properties"]
    assert {k: {kk: vv for kk, vv in v.items() if kk != "description"} for k, v in props.items() if k != "date"} == before
    assert props["date"] == {"type": "string", "description": recall.DATE_PARAM["description"]}   # R4-H1, p42 maps it
    assert all(not p["description"].startswith("upstream") for p in props.values())
    assert schema["parameters"]["required"] == [] and props["window"]["default"] == 5


def test_session_search_texts_are_short(monkeypatch):
    schema = _upstream(monkeypatch)
    recall.shape_session_search()
    size = len(json.dumps(schema))
    assert size < 3300, size  # upstream v0.23: ~5,000 chars; R4-H1 +RECALL_RULE (~470) and date (~150): ~3,200


def test_without_upstream_nothing_changes_and_register_never_raises(monkeypatch):
    monkeypatch.setitem(sys.modules, "tools", None)
    monkeypatch.setitem(sys.modules, "tools.session_search_tool", None)
    monkeypatch.setitem(sys.modules, "tools.registry", None)
    assert recall.shape_session_search() is False
    hooks = []

    class Ctx:
        def register_hook(self, name, fn):
            hooks.append((name, fn))

    recall.register(Ctx())
    assert hooks == [("transform_tool_result", recall.memory_note), ("pre_tool_call", recall.pre_tool_call)]

    class Broken:
        def register_hook(self, *_a, **_k):
            raise RuntimeError("old gateway")

    recall.register(Broken())


def _chat(monkeypatch, chat_type="", platform=""):
    """The gateway's per-turn session variables (gateway.session_context.get_session_env)."""
    env = {"HERMES_SESSION_CHAT_TYPE": chat_type, "HERMES_SESSION_PLATFORM": platform}
    ctxmod = types.ModuleType("gateway.session_context")
    ctxmod.get_session_env = lambda name, default="": env.get(name, default)
    gw = types.ModuleType("gateway")
    gw.session_context = ctxmod
    monkeypatch.setitem(sys.modules, "gateway", gw)
    monkeypatch.setitem(sys.modules, "gateway.session_context", ctxmod)


def test_a_chat_others_read_never_searches_the_users_other_chats(monkeypatch):
    for kind, platform in (("group", "telegram"), ("channel", "slack"), ("thread", "discord"), ("", "shared")):
        _chat(monkeypatch, kind, platform)
        assert recall.shared_chat(), (kind, platform)
        block = recall.pre_tool_call(tool_name="session_search", args={"query": "salary"})
        assert block["action"] == "block" and "private" in block["message"]
        note = json.loads(recall.memory_note(tool_name="memory_tree", args={"action": "search"}, result=_search([])))["note"]
        assert note == recall.MEMORY_NOTE_SHARED and "session_search" not in note
    assert recall.pre_tool_call(tool_name="memory_tree", args={"action": "search"}) is None


def test_the_users_own_chat_may_search_past_chats(monkeypatch):
    for kind, platform in (("dm", "api_server"), ("", "api_server"), ("dm", "telegram"), ("", "")):
        _chat(monkeypatch, kind, platform)
        assert not recall.shared_chat()
        assert recall.pre_tool_call(tool_name="session_search", args={"query": "VPN ticket"}) is None
        note = json.loads(recall.memory_note(tool_name="memory_tree", args={"action": "search"}, result=_search([])))["note"]
        assert note == recall.MEMORY_NOTE
    monkeypatch.setitem(sys.modules, "gateway.session_context", None)   # outside the gateway: not shared
    assert not recall.shared_chat() and recall.pre_tool_call(tool_name="session_search") is None


def test_the_plugin_registers_it():
    from pathlib import Path
    src = (Path(recall.__file__).parent / "__init__.py").read_text(encoding="utf-8")
    assert "recall.register(ctx)" in src

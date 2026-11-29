"""route_deferred (vixi_bridge.py, patch p05) on stub tool calls: python -m pytest images/hermes-user/patches/test_vixi_bridge.py"""
from __future__ import annotations

import json
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent))
import vixi_bridge  # noqa: E402

VALID = {"terminal", "share_file", "payment_state", "tool_search", "tool_describe", "tool_call"}
DEFERRED = {"payment_status", "chart_create", "todo_list"}


def call(name, arguments, cid="call_1"):
    return SimpleNamespace(id=cid, function=SimpleNamespace(name=name, arguments=arguments))


def test_deferred_direct_call_is_routed_through_tool_call():
    tc = call("chart_create", '{"kind": "bar", "values": [3, 5, 2]}')
    assert vixi_bridge.route_deferred(None, [tc], VALID, scoped=DEFERRED) == ["chart_create"]
    assert tc.id == "call_1" and tc.function.name == "tool_call"
    assert json.loads(tc.function.arguments) == {"calls": [{"name": "chart_create", "arguments": {"kind": "bar", "values": [3, 5, 2]}}]}


def test_dict_and_empty_arguments():
    a, b = call("todo_list", {"todos": []}), call("payment_status", "", "call_2")
    assert vixi_bridge.route_deferred(None, [a, b], VALID, scoped=DEFERRED) == ["todo_list", "payment_status"]
    assert json.loads(b.function.arguments)["calls"][0]["arguments"] == {}


def test_hallucinated_or_out_of_scope_name_is_untouched():
    tc = call("make_coffee", "{}")
    assert vixi_bridge.route_deferred(None, [tc], VALID, scoped=DEFERRED) == []
    assert tc.function.name == "make_coffee" and tc.function.arguments == "{}"


def test_bad_json_is_left_for_upstream():
    for raw in ('{"kind": ', "[1, 2]"):
        tc = call("chart_create", raw)
        assert vixi_bridge.route_deferred(None, [tc], VALID, scoped=DEFERRED) == []
        assert tc.function.name == "chart_create" and tc.function.arguments == raw


def test_no_rewrite_without_tool_search():
    tc = call("chart_create", "{}")
    assert vixi_bridge.route_deferred(None, [tc], VALID - {"tool_call"}, scoped=DEFERRED) == []
    assert tc.function.name == "chart_create"


def test_visible_calls_and_mixed_batches():
    eager, deferred = call("terminal", '{"command": "ls"}'), call("chart_create", "{}", "call_2")
    assert vixi_bridge.route_deferred(None, [eager, deferred], VALID, scoped=DEFERRED) == ["chart_create"]
    assert eager.function.name == "terminal" and deferred.function.name == "tool_call"


def test_runs_before_name_repair():
    # payment_status is deferred and looks like the visible payment_state: upstream's fuzzy repair (cutoff 0.7) would
    # turn it into the wrong tool. Routed first, nothing is left for the repair to touch.
    from difflib import get_close_matches
    assert get_close_matches("payment_status", VALID, n=1, cutoff=0.7) == ["payment_state"]
    tc = call("payment_status", '{"id": "pay_1"}')
    vixi_bridge.route_deferred(None, [tc], VALID, scoped=DEFERRED)
    assert tc.function.name == "tool_call" and tc.function.name in VALID


def test_scope_comes_from_the_executor(monkeypatch):
    fake = SimpleNamespace(_tool_search_scoped_names=lambda agent: frozenset(agent.scope))
    monkeypatch.setitem(sys.modules, "agent", SimpleNamespace(tool_executor=fake))
    monkeypatch.setitem(sys.modules, "agent.tool_executor", fake)
    tc = call("chart_create", "{}")
    assert vixi_bridge.route_deferred(SimpleNamespace(scope={"chart_create"}), [tc], VALID) == ["chart_create"]
    monkeypatch.delitem(sys.modules, "agent.tool_executor")
    monkeypatch.setitem(sys.modules, "agent", None)
    other = call("chart_create", "{}")
    assert vixi_bridge.route_deferred(SimpleNamespace(scope=set()), [other], VALID) == []  # no scope known: route nothing


# ---- compact_parameters + p07_bridge_text (R3-C1): an argument error carries the schema a retry needs
CRON = {"type": "object", "required": ["action"], "properties": {
    "action": {"type": "string", "enum": ["create", "list", "update", "pause", "resume", "remove", "run"],
               "description": "What to do. create schedules a job; list shows them. Long tail of prose " * 4},
    **{f"opt_{i}": {"type": "string", "description": "An optional argument that explains itself at length. " * 6}
       for i in range(18)},
    "questions": {"type": "array", "description": "The questions.", "items": {
        "type": "object", "required": ["prompt_md", "answer"], "properties": {
            "prompt_md": {"type": "string", "description": "The question text in Markdown. Use LaTeX for math."},
            "answer": {"type": "string"}, "deep": {"type": "object", "properties": {"x": {"type": "string"}}}}}}}}


def test_compact_parameters_fits_and_keeps_what_a_retry_needs():
    out = vixi_bridge.compact_parameters(CRON)
    raw = json.dumps(out, ensure_ascii=False, separators=(",", ":"))
    assert len(raw) <= vixi_bridge.COMPACT_MAX_CHARS < len(json.dumps(CRON))
    assert out["required"] == ["action"]
    assert out["properties"]["action"]["enum"][:2] == ["create", "list"]
    item = out["properties"]["questions"]["items"]
    assert item["required"] == ["prompt_md", "answer"] and set(item["properties"]) == {"prompt_md", "answer", "deep"}
    assert "properties" not in item["properties"]["deep"]  # one level of nesting only


def test_compact_parameters_small_schema_keeps_descriptions_and_odd_input_passes():
    small = {"type": "object", "required": ["q"], "properties": {"q": {"type": "string", "description": "Query. More."}}}
    assert vixi_bridge.compact_parameters(small)["properties"]["q"] == {"type": "string", "description": "Query."}
    assert vixi_bridge.compact_parameters(None) is None and vixi_bridge.compact_parameters({"x": 1}) == {"x": 1}


def _upstream_file(tmp_path, rel):
    import os
    import re
    import subprocess
    import pytest
    repo = Path(os.environ.get("HERMES_AGENT_REPO") or Path.home() / "dev/hermes-agent-prs")
    sha = re.search(r"^ARG HERMES_SHA=([0-9a-f]{40})", (Path(__file__).resolve().parents[1] / "Dockerfile").read_text(),
                    re.M).group(1)
    tree = os.environ.get("HERMES_AGENT_SRC")  # an extracted tree of the pinned sha (codeload tarball)
    try:
        src = ((Path(tree) / rel).read_text(encoding="utf-8") if tree else
               subprocess.run(["git", "-C", str(repo), "show", f"{sha}:{rel}"], capture_output=True, text=True,
                              check=True).stdout)
    except (OSError, subprocess.CalledProcessError):
        pytest.skip("hermes-agent clone at the pinned sha not available")
    f = tmp_path / rel
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(src, encoding="utf-8")


def test_p07_rewrites_the_bridge_text_and_the_error_schema(tmp_path, monkeypatch):
    import p07_bridge_text as p07
    for rel in (p07.SEARCH, p07.VALIDATION):
        _upstream_file(tmp_path, rel)
    p07.apply(tmp_path)
    p07.verify(tmp_path)
    p07.apply(tmp_path)  # a re-run is a no-op
    text = (tmp_path / p07.SEARCH).read_text(encoding="utf-8")
    assert "(a tool a leaf names is called by \"\n        \"its name)" in text and "loads schemas and" not in text
    assert "only after a call came back with a schema error" in text and "Rarely needed" in text
    assert 'VIXI_NAMED_TOOLS = ""' in text and "    desc += VIXI_NAMED_TOOLS\n    if not listing:" in text
    val = (tmp_path / p07.VALIDATION).read_text(encoding="utf-8")
    start = val.index("def _vixi_compact")
    body = val[start:val.index("\n\n\ndef ", val.index("def _validation_error"))]
    monkeypatch.setitem(sys.modules, "agent", type(sys)("agent"))
    monkeypatch.setitem(sys.modules, "agent.vixi_bridge", vixi_bridge)
    ns = {"Any": object, "tool_error": lambda msg, **kw: json.dumps({"error": msg, **kw})}
    exec(body, ns)
    err = json.loads(ns["_validation_error"]("missing questions", path="arguments", constraint="required",
                                             parameters=CRON))
    assert err["parameters"] == vixi_bridge.compact_parameters(CRON)
    assert "call the tool again by its name" in err["hint"] and "tool_describe needed" in err["hint"]


def test_nested_calls_envelope_in_a_direct_call_is_unwrapped():
    nested = json.dumps({"calls": json.dumps([{"arguments": {"action": "connect", "id": "microsoft"}, "name": "payment_status"}])})
    tc = call("payment_status", nested)
    vixi_bridge.route_deferred(None, [tc], VALID, scoped=DEFERRED)
    assert json.loads(tc.function.arguments) == {"calls": [{"name": "payment_status", "arguments": {"action": "connect", "id": "microsoft"}}]}
    tc2 = call("payment_status", {"calls": [{"name": "payment_status", "arguments": {"a": 1}}]})
    vixi_bridge.route_deferred(None, [tc2], VALID, scoped=DEFERRED)
    assert json.loads(tc2.function.arguments)["calls"][0]["arguments"] == {"a": 1}


def test_nested_envelope_inside_a_model_written_tool_call_and_real_args_untouched():
    inner = {"calls": '[{"arguments": {"tab": "1"}, "name": "todo_list"}]'}
    tc = call("tool_call", {"calls": [{"name": "todo_list", "arguments": inner}]})
    vixi_bridge.route_deferred(None, [tc], VALID, scoped=DEFERRED)
    assert json.loads(tc.function.arguments) == {"calls": [{"name": "todo_list", "arguments": {"tab": "1"}}]}
    # a tool that really has a `calls` argument next to others is not touched
    assert vixi_bridge.unwrap_nested("x", {"calls": [1], "other": 2}) == {"calls": [1], "other": 2}
    assert vixi_bridge.unwrap_nested("x", {"calls": [{"name": "y", "arguments": {"a": 1}}]}) == {"calls": [{"name": "y", "arguments": {"a": 1}}]}

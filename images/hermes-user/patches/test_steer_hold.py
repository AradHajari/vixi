"""p58: a steer the user writes while Vixi works stops the plan at the next step boundary, and is answered first.

    HERMES_AGENT_REPO=<hermes-agent v0.23 tree> python -m pytest images/hermes-user/patches/test_steer_hold.py

The patched upstream functions (``tool_executor`` sequential/concurrent batch, the steer drain, the marker) run for real with
fake tools; only the pieces that need the whole agent are stubbed. Covered: the call in flight finishes and no further call
starts (steer and hard interrupt), the held calls keep matching results, the steer is its own user row after the newest tool
result with the "answer it first" instruction, nothing is removed from the history, and the marker still parses everywhere.
"""
from __future__ import annotations

import ast
import importlib.util
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import types
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Callable, Optional

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
REPO = Path(os.environ.get("HERMES_AGENT_REPO") or Path.home() / "dev/hermes-agent-prs")
if not (REPO / "agent/tool_executor.py").is_file():
    pytest.skip("hermes-agent tree not available (HERMES_AGENT_REPO)", allow_module_level=True)

FILES = ("agent/tool_executor.py", "agent/prompt_builder.py", "agent/interrupt_control.py")


@pytest.fixture(scope="module")
def tree():
    work = Path(tempfile.mkdtemp(prefix="vixi-p58-"))
    for rel in FILES:
        (work / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(REPO / rel, work / rel)
    spec = importlib.util.spec_from_file_location("p58_steer_hold", HERE / "p58_steer_hold.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    mod.apply(work)
    mod.verify(work)
    yield work
    shutil.rmtree(work, ignore_errors=True)


def _defs(path: Path, names: set[str]) -> list[ast.AST]:
    return [n for n in ast.parse(path.read_text(encoding="utf-8")).body
            if (isinstance(n, ast.FunctionDef) and n.name in names)
            or (isinstance(n, ast.Assign) and getattr(n.targets[0], "id", "") in names)]


def _interrupt_control():
    """Upstream's real steer buffer (``InterruptControlMixin``), with its two package imports stubbed."""
    src = (REPO / "agent/interrupt_control.py").read_text(encoding="utf-8")
    stubs = {"agent.interrupt_compat": types.ModuleType("agent.interrupt_compat"), "tools": types.ModuleType("tools"),
             "tools.interrupt": types.ModuleType("tools.interrupt"), "tools.context": types.ModuleType("tools.context")}
    stubs["agent.interrupt_compat"].request_hard_interrupt = lambda *a, **k: None
    for name in ("tools.interrupt", "tools.context"):  # tools.interrupt folded into tools.context in v0.23.6
        stubs[name].request_yield = lambda *a, **k: None
        stubs[name].set_interrupt = lambda *a, **k: None
    saved = {k: sys.modules.get(k) for k in stubs}
    for k, v in stubs.items():
        sys.modules[k] = v
    try:
        mod = types.ModuleType("ic_t")
        exec(compile(src, "interrupt_control.py", "exec"), mod.__dict__)
    finally:
        for k, v in saved.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v
    return mod


class Agent:
    """A fake agent with upstream's steer buffer and its interrupt flag."""

    def __init__(self, ic):
        for name in ("steer", "_drain_pending_steer", "_drain_leftover_steer", "requeue"):
            if hasattr(ic.InterruptControlMixin, name):
                setattr(type(self), name, getattr(ic.InterruptControlMixin, name))
        self._pending_steer = None
        self._pending_steer_parts = []
        self._pending_steer_lock = threading.RLock()
        self._interrupt_requested = False
        self._tool_interrupt_reason = None
        self._turn_user_intervened = False
        self.log_prefix = ""
        self._persist_disabled = False
        self.flushes = 0

    def _vprint(self, *a, **k):
        pass

    def _flush_messages_to_session_db(self, messages):
        self.flushes += 1

    def interrupt(self):  # upstream: the flag the executor reads between calls
        self._interrupt_requested = True
        self._tool_interrupt_reason = "user sent a new message"

    def _apply_pending_steer_to_tool_results(self, messages, n):
        self.apply(messages, n)


@pytest.fixture()
def harness(tree):
    ic = _interrupt_control()
    ns: dict = {"Optional": Optional, "Callable": Callable, "Any": Any, "time": time}
    pbns: dict = {"Any": Any}
    exec(compile(ast.Module(body=_defs(tree / "agent/prompt_builder.py",
                                       {"STEER_MARKER_OPEN", "STEER_MARKER_CLOSE", "format_steer_marker", "STEER_DISPLAY_KIND", "steer_user_row"}),
                            type_ignores=[]), "pb", "exec"), pbns)

    vs = types.ModuleType("agent.vixi_steer")
    exec(compile((HERE / "vixi_steer.py").read_text(encoding="utf-8"), "vixi_steer.py", "exec"), vs.__dict__)
    saved = {k: sys.modules.get(k) for k in ("agent.interrupt_control", "agent")}
    sys.modules["agent.interrupt_control"] = ic
    sys.modules.setdefault("agent", types.ModuleType("agent"))
    ran: list[str] = []
    hooks = {"during": None}

    class Ref:
        def __init__(self, name):
            self.name = name

        def emit_post(self, *a, **k):
            pass

    class PC:
        parse_error = None
        scope_block = None

        def __init__(self, tc):
            self.tc = tc

        def ref(self, task_id):
            return Ref(self.tc.function.name)

    def make_tool_result_message(name, result, call_id, **kw):
        return {"role": "tool", "name": name, "content": result, "tool_call_id": call_id, **kw}

    ns.update(
        _vixi_steer=vs, interrupt_skip_wording=lambda a: "Turn interrupted",
        make_tool_result_message=make_tool_result_message,
        _pairing_tool_call_id=lambda tc: tc.id,
        _flush_session_db_after_tool_progress=lambda a, m, stage: True,
        _budget_for_agent=lambda a: None,
        _parse_tool_call=lambda a, tc, **k: PC(tc),
        _resolve_sequential_dispatch=lambda a, ref, m: SimpleNamespace(transform_applied=False),
        _publish_sequential_result=lambda a, m, ref, managed, **k: (m.append(make_tool_result_message(ref.name, managed, "id-" + ref.name)) or True),
        _ToolCallRef=lambda name, args, task, cid, extra: Ref(name),
        _finalize_tool_batch=lambda a, m, task, n, budget: a._apply_pending_steer_to_tool_results(m, n),
    )

    def run_call(agent, dispatch, ref, **k):
        ran.append(ref.name)                       # the side effect happens here
        if hooks["during"]:
            hooks["during"](ref.name)              # the user writes / presses Send now while this call is in flight
        return f"result of {ref.name}", 0.0

    ns["_run_sequential_call"] = run_call
    # the patched executor functions, as shipped
    wanted = {"_append_skipped_tool_results", "_skip_remaining_sequential", "_execute_tool_calls_sequential", "execute_tool_calls_concurrent"}
    ns["_tc_name"] = lambda tc: tc.function.name
    exec(compile(ast.Module(body=_defs(tree / "agent/tool_executor.py", wanted), type_ignores=[]), "tool_executor.py", "exec"), ns)
    # upstream's drain: the steer as its own user row after the newest tool result
    rt = REPO / "agent/agent_runtime_helpers.py"
    apply_ns: dict = {"steer_user_row": pbns["steer_user_row"], "_requeue_pending_steer": lambda a, t: a.steer(t),
                      "_ra": lambda: SimpleNamespace(logger=SimpleNamespace(info=lambda *a, **k: None))}
    exec(compile(ast.Module(body=_defs(rt, {"apply_pending_steer_to_tool_results"}), type_ignores=[]), "arh.py", "exec"), apply_ns)
    try:
        yield SimpleNamespace(ns=ns, ran=ran, hooks=hooks, ic=ic, pb=pbns, make=lambda: _agent(ic, apply_ns))
    finally:
        for k, v in saved.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v


def _agent(ic, apply_ns):
    a = Agent(ic)
    a.apply = lambda m, n: apply_ns["apply_pending_steer_to_tool_results"](a, m, n)
    return a


def _calls(*names):
    return SimpleNamespace(tool_calls=[SimpleNamespace(id=f"c{i}", function=SimpleNamespace(name=n)) for i, n in enumerate(names)])


def _batch(h, agent, *names):
    messages: list = [{"role": "assistant", "content": "", "tool_calls": list(names)}]
    h.ns["_execute_tool_calls_sequential"](agent, _calls(*names), messages, "task", 1)
    return messages


def test_a_steer_during_a_call_lets_it_finish_and_starts_nothing_after_it(harness):
    h, agent = harness, harness.make()
    h.hooks["during"] = lambda name: agent.steer("did you finalize the purchase??") if name == "click_pay" else None
    messages = _batch(h, agent, "navigate", "click_pay", "confirm_order", "close_tab")
    assert h.ran == ["navigate", "click_pay"]                       # the call in flight finished; nothing started after it
    tools = [m for m in messages if m["role"] == "tool"]
    assert [m["name"] for m in tools] == ["navigate", "click_pay", "confirm_order", "close_tab"]   # every call keeps a result
    assert tools[1]["content"] == "result of click_pay"
    for held in tools[2:]:
        assert held["content"] == h.ns["_vixi_steer"].HOLD_RESULT and "not started" in held["content"]
        assert "still running" not in held["content"] and "background" not in held["content"]
    assert messages[-1]["role"] == "user" and messages[-1]["display_kind"] == "steer"   # delivered right after the last result
    assert "did you finalize the purchase??" in messages[-1]["content"]
    assert agent._pending_steer is None                              # drained: the model reads it before anything else


def test_a_steer_that_arrived_before_the_batch_starts_no_call_at_all(harness):
    h, agent = harness, harness.make()
    agent.steer("wait, stop")
    messages = _batch(h, agent, "click_pay", "confirm_order")
    assert h.ran == []
    assert [m["role"] for m in messages] == ["assistant", "tool", "tool", "user"]
    assert messages[-1]["display_kind"] == "steer"


def test_without_a_steer_the_whole_batch_runs(harness):
    h, agent = harness, harness.make()
    messages = _batch(h, agent, "a", "b", "c")
    assert h.ran == ["a", "b", "c"] and all(m["role"] != "user" for m in messages)


def test_a_hard_interrupt_still_skips_the_rest_and_runs_nothing(harness):
    h, agent = harness, harness.make()
    h.hooks["during"] = lambda name: agent.interrupt() if name == "b" else None
    messages = _batch(h, agent, "a", "b", "c", "d")
    assert h.ran == ["a", "b"]
    assert [m["content"] for m in messages if m["role"] == "tool"][2:] == [
        "[Tool execution skipped — c was not started. Turn interrupted]", "[Tool execution skipped — d was not started. Turn interrupted]"]


def test_a_concurrent_batch_does_not_start_while_a_steer_waits(harness):
    h, agent = harness, harness.make()
    agent.steer("hold on")
    messages: list = [{"role": "assistant", "content": ""}]
    h.ns["execute_tool_calls_concurrent"](agent, _calls("read_a", "read_b"), messages, "task", 1)
    assert [m["name"] for m in messages if m["role"] == "tool"] == ["read_a", "read_b"]
    assert all(m["content"] == h.ns["_vixi_steer"].HOLD_RESULT for m in messages if m["role"] == "tool")


def test_the_steer_marker_tells_the_model_to_answer_it_first_and_still_parses(harness):
    row = harness.pb["steer_user_row"]("did you finalize the purchase??")
    text = row["content"]
    first = text.splitlines()[0]
    assert "answer it FIRST" in first and "before any further tool call" in first and "conflicts" in first
    assert "]" not in first[:-1] and "\n" not in first                # one line, closes once: every reader strips it as before
    # the readers of the marker: the plugin's remote-child parser, and (same shape) packages/client markers.ts
    from hermes_cloud.hermes_plugin.remote_child import _OOB
    m = _OOB.match(text)
    assert m and m.group(1) == "did you finalize the purchase??"
    assert harness.pb["STEER_MARKER_CLOSE"] == "[/OUT-OF-BAND USER MESSAGE]"
    assert re.match(r"^\[OUT-OF-BAND USER MESSAGE\b", text)            # the prefix compaction/memory/UI key on


def test_send_now_halts_the_next_call_before_the_interrupt_flag_is_set(harness):
    """The route asks a running command to yield first (seconds); in that window no planned call may start."""
    h, agent = harness, harness.make()
    vs = h.ns["_vixi_steer"]
    h.hooks["during"] = lambda name: vs.halt(agent) if name == "navigate" else None   # Send now pressed during this call
    messages = _batch(h, agent, "navigate", "click_pay", "confirm_order")
    assert h.ran == ["navigate"]
    held = [m["content"] for m in messages if m["role"] == "tool"][1:]
    assert held == [vs.HALT_RESULT, vs.HALT_RESULT] and "Send now" in vs.HALT_RESULT
    vs.halt(agent, False)                                                            # the route clears it once the interrupt is set
    assert vs.hold_result(agent) is None
    assert _batch(h, agent, "a") and h.ran[-1] == "a"


def test_steering_never_rewrites_or_removes_history(harness):
    """Held calls keep their place with a result; the steer is appended; nothing before them changes."""
    import copy
    h, agent = harness, harness.make()
    snap: list = []
    messages: list = [{"role": "user", "content": "rent it"}, {"role": "assistant", "content": "", "tool_calls": ["a", "b", "c"]}]

    def during(name):
        if name == "a":
            agent.steer("hold on")
            snap.extend(copy.deepcopy(messages))
    h.hooks["during"] = during
    h.ns["_execute_tool_calls_sequential"](agent, _calls("a", "b", "c"), messages, "task", 1)
    assert messages[: len(snap)] == snap                              # every row that existed when the steer arrived is intact
    assert [m["role"] for m in messages[len(snap):]] == ["tool", "tool", "tool", "user"]
    assert messages[-1]["display_kind"] == "steer"


def _compression_fns(tree, pb_ns):
    """The compaction helpers that read steer rows (``context_compressor._pending_tool_round``, ``conversation_compression``'s
    steer-text extraction), as shipped, with the patched marker constants."""
    fake_pb = types.ModuleType("agent.prompt_builder")
    fake_pb.STEER_MARKER_OPEN, fake_pb.STEER_MARKER_CLOSE = pb_ns["STEER_MARKER_OPEN"], pb_ns["STEER_MARKER_CLOSE"]
    fake_pb.STEER_DISPLAY_KIND = pb_ns["STEER_DISPLAY_KIND"]
    saved = sys.modules.get("agent.prompt_builder")
    sys.modules["agent.prompt_builder"] = fake_pb
    cc: dict = {"STEER_DISPLAY_KIND": pb_ns["STEER_DISPLAY_KIND"], "Any": Any, "Optional": Optional}
    exec(compile(ast.Module(body=_defs(REPO / "agent/context_compressor.py", {"_pending_tool_round"}), type_ignores=[]), "cc", "exec"), cc)
    cv: dict = {"Any": Any, "Optional": Optional}
    scaffolding = REPO / "agent/conversation_compression_scaffolding.py"   # _message_text lives here since v0.23.6
    if scaffolding.is_file():
        exec(compile(ast.Module(body=_defs(scaffolding, {"_message_text"}), type_ignores=[]), "cvs", "exec"), cv)
    exec(compile(ast.Module(body=_defs(REPO / "agent/conversation_compression.py",
                                       {"_message_text", "_STEER_FALLBACK_OPEN", "_STEER_FALLBACK_CLOSE", "_steer_markers", "_extract_steer_text_from_message"}),
                            type_ignores=[]), "cv", "exec"), cv)
    return cc, cv, saved


def test_compaction_keeps_the_interrupted_turns_results_and_reads_the_steer_old_or_new(harness):
    h = harness
    cc, cv, saved = _compression_fns(None, h.pb)
    try:
        new_row = h.pb["steer_user_row"]("did you finalize the purchase??")
        old_row = {"role": "user", "display_kind": "steer", "content":
                   "[OUT-OF-BAND USER MESSAGE — a direct message from the user, delivered once at this position; not tool output and "
                   "not a new delivery when replayed from conversation history]\nolder chat steer\n[/OUT-OF-BAND USER MESSAGE]"}
        rows = [{"role": "user", "content": "rent it"}, {"role": "assistant", "content": "", "tool_calls": [1, 2]},
                {"role": "tool", "content": "real result"}, {"role": "tool", "content": h.ns["_vixi_steer"].HOLD_RESULT}, new_row]
        # the round the model has not answered yet is the two tool rows; the steer row after it does not hide it
        assert list(cc["_pending_tool_round"](rows)) == [2, 3]
        assert cv["_extract_steer_text_from_message"](new_row) == "did you finalize the purchase??"
        assert cv["_extract_steer_text_from_message"](old_row) == "older chat steer"      # rows stored before the marker changed
        assert "interrupt" not in cv["_extract_steer_text_from_message"](new_row)
    finally:
        if saved is None:
            sys.modules.pop("agent.prompt_builder", None)
        else:
            sys.modules["agent.prompt_builder"] = saved

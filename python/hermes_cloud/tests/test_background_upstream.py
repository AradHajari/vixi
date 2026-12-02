"""Background processes in Vixi chats against the REAL upstream tree (v0.23.6) patched with p15 (docs/BACKGROUND.md).

Runs only with the patched upstream importable (PYTHONPATH=<patched hermes-agent tree>:<this package>); skipped
otherwise. Real processes (sleep/echo), upstream's own terminal tool, process registry, gateway drain
(``gateway.run._drain_gateway_watch_events``), wait policy and response filter; only the sidecar POST is a fake.
"""
from __future__ import annotations

import importlib.util
import json
import os
import tempfile
import time

import pytest

def _importable(name: str) -> bool:
    try:   # find_spec on a dotted name raises (not None) when the parent package itself is missing
        return importlib.util.find_spec(name) is not None
    except ImportError:
        return False


if not _importable("tools.vixi_bg"):
    pytest.skip("patched upstream hermes-agent (p15) is not importable", allow_module_level=True)
_HOME_BEFORE = os.environ.get("HERMES_HOME")
os.environ["HERMES_HOME"] = tempfile.mkdtemp(prefix="vixi-bg-")

from gateway.run import _drain_gateway_watch_events  # noqa: E402
from gateway.session_context import set_session_vars  # noqa: E402


def clear_session_vars(tokens):
    """Put the session vars back to unset (upstream's clear sets "" on purpose, which would leak into later test files)."""
    for tok in reversed(tokens):
        tok.var.reset(tok)
from tools import vixi_bg  # noqa: E402
from tools.process_manage_tool import _handle_process, process_registry  # noqa: E402
from tools.terminal_tool import terminal_tool  # noqa: E402

from hermes_cloud.hermes_plugin import background as bg  # noqa: E402

CHAT = "20261108_120000_abcd12"


class Ctx:
    def __init__(self):
        self.hooks = {}

    def register_hook(self, name, fn):
        self.hooks.setdefault(name, []).append(fn)


@pytest.fixture(scope="module", autouse=True)
def _home():
    yield
    if _HOME_BEFORE is None:
        os.environ.pop("HERMES_HOME", None)
    else:
        os.environ["HERMES_HOME"] = _HOME_BEFORE


@pytest.fixture()
def chat():
    """An API-server turn of a Vixi chat, bound exactly as api_server._bind_api_server_session binds it."""
    ctx = Ctx()
    bg.register(ctx)
    bg._pending.clear()
    bg._claims.clear()
    tokens = set_session_vars(platform="api_server", chat_id=CHAT, session_key=CHAT, session_id=CHAT,
                              async_delivery=False, cron_session="", session_history_delivery="1")
    yield ctx
    clear_session_vars(tokens)
    process_registry.kill_all(source="test")
    vixi_bg.install(None)


def drain():
    """What the gateway's watcher loop does every 2 s."""
    return _drain_gateway_watch_events(process_registry.completion_queue)


def until(fn, timeout=15.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        drain()
        v = fn()
        if v:
            return v
        time.sleep(0.1)
    raise AssertionError("timed out")


def run(cmd, **kw):
    return json.loads(terminal_tool(command=cmd, task_id="t-bg", **kw))


def posted():
    calls = []

    def post(chat, text):
        calls.append((chat, text))
        return 202, {"runId": "run_1"}
    return calls, post


def deliver(post, later=5.0):
    return bg.deliver_due(now=time.monotonic() + later, post=post)


def test_explicit_background_notifies_with_exit_code_and_output(chat):
    r = run("sleep 0.5; echo built ok", background=True, notify_on_complete=True)
    assert r["notify_on_complete"] is True and "notify_unsupported" not in r
    proc = r["session_id"]
    assert bg._claims[proc]["chat"] == CHAT
    until(lambda: bg.pending_for(CHAT))
    calls, post = posted()
    assert deliver(post) == 1
    (to, text), = calls
    assert to == CHAT and text.startswith(vixi_bg.BANNER)
    assert proc in text and "exit code 0 (success)" in text and "built ok" in text and "sleep 0.5" in text
    assert bg.pending_for(CHAT) == 0
    assert any(r["id"] == proc and r["exitCode"] == 0 for r in json.load(open(bg.finished_file())))


def test_failure_exit_code_is_reported(chat):
    r = run("echo boom >&2; exit 3", background=True, notify_on_complete=True)
    until(lambda: bg.pending_for(CHAT))
    calls, post = posted()
    deliver(post)
    assert "FAILED: exit code 3" in calls[0][1] and "boom" in calls[0][1] and r["session_id"] in calls[0][1]


def test_slow_foreground_moves_to_background_instead_of_killed(chat):
    t0 = time.monotonic()
    r = run("sleep 2; echo finally done", timeout=1)
    assert time.monotonic() - t0 < 2.0
    assert r["status"] == "yielded_to_background" and r["moved_to_background_after_s"] == 1
    assert "time limit" in r["note"] and r["session_id"] in r["note"] and r["exit_code"] is None
    proc = r["session_id"]
    assert process_registry.get(proc) is not None and not process_registry.get(proc).exited
    until(lambda: bg.pending_for(CHAT))
    calls, post = posted()
    deliver(post)
    assert "exit code 0" in calls[0][1] and "finally done" in calls[0][1]


def test_watch_pattern_fires_while_process_keeps_running(chat):
    r = run("echo booting; sleep 0.5; echo 'server ready on :8080'; sleep 30", background=True,
            watch_patterns=["server ready"])
    proc = r["session_id"]
    until(lambda: bg.pending_for(CHAT))
    calls, post = posted()
    deliver(post)
    assert "server ready on :8080" in calls[0][1] and "still running" in calls[0][1]
    assert not process_registry.get(proc).exited


def test_wait_with_pattern_and_timeout(chat):
    proc = run("sleep 0.3; echo step one; sleep 0.3; echo READY now; sleep 30", background=True,
               notify_on_complete=True)["session_id"]
    res = json.loads(_handle_process({"action": "wait", "session_id": proc, "pattern": "READY", "timeout": 10},
                                     task_id="t-bg"))
    assert res["status"] == "matched" and res["running"] is True and "READY now" in res["line"]
    res = json.loads(_handle_process({"action": "wait", "session_id": proc, "pattern": "never printed", "timeout": 1},
                                     task_id="t-bg"))
    assert res["status"] == "timeout" and res["running"] is True
    plain = json.loads(_handle_process({"action": "wait", "session_id": proc, "timeout": 1}, task_id="t-bg"))
    assert plain["status"] == "timeout"


def test_blocked_agent_waits_and_the_consumed_completion_is_not_delivered_again(chat):
    proc = run("sleep 0.5; echo result=42", background=True, notify_on_complete=True)["session_id"]
    res = json.loads(_handle_process({"action": "wait", "session_id": proc, "timeout": 10}, task_id="t-bg"))
    assert res["status"] == "exited" and "result=42" in res["output"]
    drain()
    calls, post = posted()
    deliver(post)
    assert calls == []


def test_stop_by_agent_sends_no_notice(chat):
    proc = run("sleep 30", background=True, notify_on_complete=True)["session_id"]
    json.loads(_handle_process({"action": "kill", "session_id": proc}, task_id="t-bg"))
    time.sleep(0.5)
    drain()
    calls, post = posted()
    deliver(post)
    assert calls == [] and bg.pending_for(CHAT) == 0


def test_stop_by_user_is_told_on_the_next_turn_not_as_a_turn(chat):
    proc = run("sleep 30", background=True, notify_on_complete=True)["session_id"]
    os.makedirs(bg.stop_dir(), exist_ok=True)
    open(bg.stop_dir() / proc, "w").write("1")
    bg._check_stops()
    until(lambda: bg.pending_for(CHAT))
    calls, post = posted()
    deliver(post)
    assert calls == []                                  # passive: no turn of its own
    ctx = bg.pre_llm_call(session_id=CHAT, user_message="what happened?")
    assert "stopped by the user" in ctx["context"]
    assert json.load(open(bg.finished_file()))[-1]["stoppedBy"] == "user"


def test_two_processes_at_once_coalesce_into_one_turn(chat):
    a = run("sleep 0.3; echo A-done", background=True, notify_on_complete=True)["session_id"]
    b = run("sleep 0.4; echo B-done", background=True, notify_on_complete=True)["session_id"]
    until(lambda: bg.pending_for(CHAT) == 2)
    calls, post = posted()
    assert deliver(post) == 2 and len(calls) == 1
    assert a in calls[0][1] and b in calls[0][1] and "2 background processes" in calls[0][1]


def test_notice_mid_turn_rides_the_next_tool_result(chat):
    proc = run("sleep 0.2; echo tests passed", background=True, notify_on_complete=True)["session_id"]
    until(lambda: bg.pending_for(CHAT))
    fn = chat.hooks["transform_tool_result"][0]
    out = fn(tool_name="read_file", args={}, result=json.dumps({"content": "x"}), session_id=CHAT)
    data = json.loads(out)
    assert data["content"] == "x" and proc in data["background_notice"] and "tests passed" in data["background_notice"]
    assert fn(tool_name="read_file", args={}, result="{}", session_id="other-chat") is None
    calls, post = posted()
    deliver(post)
    assert calls == []                                  # delivered once, mid-turn


def test_busy_chat_keeps_the_notice_until_the_turn_ends(chat):
    run("echo done", background=True, notify_on_complete=True)
    until(lambda: bg.pending_for(CHAT))
    answers = [(409, {"error": {"code": "run_active"}}), (202, {"runId": "r"})]
    calls = []

    def post(chat_id, text):
        calls.append(text)
        return answers.pop(0)
    assert deliver(post, later=5) == 0 and bg.pending_for(CHAT) == 1
    assert deliver(post, later=6) == 0                  # retry waits BUSY_RETRY_S
    assert deliver(post, later=8) == 1 and len(calls) == 2 and bg.pending_for(CHAT) == 0


def test_user_turn_starting_first_carries_pending_notices(chat):
    run("echo hello-from-bg", background=True, notify_on_complete=True)
    until(lambda: bg.pending_for(CHAT))
    assert bg.pre_llm_call(session_id=CHAT, user_message=vixi_bg.BANNER + " x") is None   # the notice turn itself
    ctx = bg.pre_llm_call(session_id=CHAT, user_message="hi")
    assert "hello-from-bg" in ctx["context"] and bg.pending_for(CHAT) == 0


def test_repeated_polls_promote_to_notify_in_a_vixi_chat(chat):
    proc = run("sleep 30", background=True)["session_id"]        # started silently
    assert proc not in bg._claims
    for _ in range(3):
        res = json.loads(_handle_process({"action": "poll", "session_id": proc}, task_id="t-bg"))
    assert res.get("notify_on_complete") is True and "Do NOT call process_manage" in res["note"]
    assert proc in bg._claims and process_registry.get(proc).notify_on_complete


def test_watch_action_on_a_running_process(chat):
    proc = run("sleep 0.6; echo 'listening on 3000'; sleep 30", background=True)["session_id"]
    res = json.loads(_handle_process({"action": "watch", "session_id": proc, "pattern": "listening"}, task_id="t-bg"))
    assert res["status"] == "watching"
    until(lambda: bg.pending_for(CHAT))
    calls, post = posted()
    deliver(post)
    assert "listening on 3000" in calls[0][1]


def test_notice_turn_is_stored_as_internal_not_as_the_users_message():
    from types import SimpleNamespace

    from gateway.response_filters import INTERNAL_NOTIFICATION_DISPLAY_KIND, display_kind_for_event
    ev = SimpleNamespace(text=vixi_bg.BANNER + " A background process ...", internal=True, metadata={})
    assert display_kind_for_event(ev) == INTERNAL_NOTIFICATION_DISPLAY_KIND


def test_outside_a_vixi_chat_upstream_behaviour_is_unchanged():
    vixi_bg.install(None)
    tokens = set_session_vars(platform="api_server", chat_id=CHAT, session_key=CHAT, session_id=CHAT,
                              async_delivery=False, cron_session="")
    try:
        r = run("echo x", background=True, notify_on_complete=True)
        assert r["notify_on_complete"] is False and "notify_unsupported" in r
        r = run("sleep 3", timeout=1)
        assert r["exit_code"] == 124
    finally:
        clear_session_vars(tokens)
        process_registry.kill_all(source="test")


def test_delegated_child_keeps_upstream_rules(chat):
    from agent import delegation_context
    if not hasattr(delegation_context, "delegated_child_context"):
        pytest.skip("no delegated_child_context helper in this upstream")
    with delegation_context.delegated_child_context():
        assert vixi_bg.chat_id() == "" and not vixi_bg.can_deliver()


# ------------------------------------------------------------------ Send now / Stop / who stopped it (feat/next-stop)
def _send_now_module():
    import importlib.util as ilu
    from pathlib import Path
    path = Path(__file__).resolve().parents[3] / "images" / "hermes-user" / "patches" / "vixi_interrupt.py"
    spec = ilu.spec_from_file_location("vixi_interrupt_bg_test", path)
    mod = ilu.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class _TurnAgent:
    """The two attributes Send now reads off AIAgent (agent_init: _tool_worker_threads + its lock)."""
    def __init__(self):
        import threading
        self._tool_worker_threads = set()
        self._tool_worker_threads_lock = threading.Lock()


def _in_worker(agent, fn, out):
    """Run ``fn`` on a tool worker thread the way tool_executor._registered_tool_worker does (same session vars)."""
    import contextvars
    import threading
    ctx = contextvars.copy_context()

    def body():
        tid = threading.current_thread().ident
        with agent._tool_worker_threads_lock:
            agent._tool_worker_threads.add(tid)
        try:
            out["result"] = ctx.run(fn)
        finally:
            with agent._tool_worker_threads_lock:
                agent._tool_worker_threads.discard(tid)
    t = threading.Thread(target=body, daemon=True)
    t.start()
    return t


def test_send_now_moves_a_running_foreground_command_to_the_background(chat):
    vi = _send_now_module()
    agent, out = _TurnAgent(), {}
    t = _in_worker(agent, lambda: run("echo started; sleep 4; echo send-now-done", timeout=60), out)
    time.sleep(1.5)
    t0 = time.monotonic()
    n = vi.yield_running_steps(agent)
    assert n == 1, (out, t.is_alive(), round(time.monotonic() - t0, 2))
    assert time.monotonic() - t0 < 2.5
    t.join(timeout=5)
    r = out["result"]
    assert r["status"] == "yielded_to_background" and "started" in r["output"]
    proc = r["session_id"]
    assert "sent a message" in r["note"] and proc in r["note"]
    assert not process_registry.get(proc).exited and bg._claims[proc]["chat"] == CHAT
    until(lambda: bg.pending_for(CHAT))                  # it kept running, and its end is a notice turn
    calls, post = posted()
    assert deliver(post) == 1 and "send-now-done" in calls[0][1] and "exit code 0" in calls[0][1]


def test_send_now_with_no_tool_running_is_instant(chat):
    vi = _send_now_module()
    t0 = time.monotonic()
    assert vi.yield_running_steps(_TurnAgent()) == 0 and time.monotonic() - t0 < 0.1


def test_send_now_leaves_a_step_that_cannot_yield_alone_and_withdraws_the_request(chat):
    from tools import context as interrupt_mod   # tools.interrupt before v0.23.6
    vi = _send_now_module()
    agent, out = _TurnAgent(), {}
    t = _in_worker(agent, lambda: time.sleep(1.8) or "quick tool", out)
    time.sleep(0.1)
    tid = next(iter(agent._tool_worker_threads))
    assert vi.yield_running_steps(agent, take_s=0.3) == 0
    with interrupt_mod._lock:
        assert tid not in interrupt_mod._yield_threads
    t.join(timeout=5)
    assert out["result"] == "quick tool"


def test_turn_stop_closes_every_background_process_of_the_chat(chat):
    a = run("sleep 30", background=True, notify_on_complete=True)["session_id"]
    b = run("sleep 30", background=True)["session_id"]          # started without notify: not claimed
    tokens = set_session_vars(platform="api_server", chat_id="other", session_key="other", session_id="other",
                              async_delivery=False, cron_session="")
    try:
        other = run("sleep 30", background=True, notify_on_complete=True)["session_id"]
    finally:
        clear_session_vars(tokens)
    os.makedirs(bg.stop_chat_dir(), exist_ok=True)
    open(bg.stop_chat_dir() / CHAT, "w").write("run_x")
    bg._check_stops()
    assert process_registry.get(a).exited and process_registry.get(b).exited
    assert not process_registry.get(other).exited              # another chat's process is not this Stop's
    until(lambda: bg.pending_for(CHAT))
    calls, post = posted()
    deliver(post)
    assert calls == []                                         # no notice turn for a Stop
    rows = {r["id"]: r for r in json.load(open(bg.finished_file()))}
    assert rows[a]["stoppedBy"] == "user" and rows[b]["stoppedBy"] == "user"
    from hermes_cloud.activity import background_finished_list
    listed = {r["id"]: r for r in background_finished_list(bg._home())}
    assert listed[a]["stoppedBy"] == "user" and listed[b]["stoppedBy"] == "user"


def test_agent_kill_is_listed_as_stopped_by_vixi(chat):
    proc = run("sleep 30", background=True, notify_on_complete=True)["session_id"]
    _handle_process({"action": "kill", "session_id": proc}, task_id="t-bg")
    until(lambda: any(r.get("id") == proc for r in json.load(open(bg.finished_file()))))
    row = [r for r in json.load(open(bg.finished_file())) if r["id"] == proc][-1]
    assert row["stoppedBy"] == "vixi"
    from hermes_cloud.activity import background_finished_list
    assert [r for r in background_finished_list(bg._home()) if r["id"] == proc][0]["stoppedBy"] == "vixi"
    calls, post = posted()
    deliver(post)
    assert calls == []


def test_laptop_command_end_arrives_as_an_event_file(chat):
    bg.claim_node("nproc_abc123def456", CHAT, "npm run build", "Alex's Mac")
    os.makedirs(bg.events_dir(), exist_ok=True)
    (bg.events_dir() / "nproc_abc123def456.json").write_text(json.dumps({
        "type": "completion", "session_id": "nproc_abc123def456", "command": "npm run build", "exit_code": 0,
        "output": "built in 41s", "where": "computer", "stopped_by": None}))
    bg._check_stops()
    calls, post = posted()
    assert deliver(post) == 1
    assert "on the user's computer" in calls[0][1] and "built in 41s" in calls[0][1] and "exit code 0" in calls[0][1]
    row = json.load(open(bg.finished_file()))[-1]
    assert row["where"] == "computer" and row["stoppedBy"] is None

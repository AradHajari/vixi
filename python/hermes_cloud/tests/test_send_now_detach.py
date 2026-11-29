"""QA-019: Send now moves the whole running turn to the background (image patch p19, ``vixi_detach.py``).

The module is loaded from images/hermes-user/patches (it has no upstream import at load). The agent is a fake with
upstream's shape: it persists through ``_flush_messages_to_session_db_unlocked`` (honouring ``_persist_disabled`` and
upstream's ``_DB`` write-once marker), streams through ``stream_delta_callback``, reports tool steps through
``tool_progress_callback``, blocks inside a step until the test lets it go, and holds upstream's durable session turn
lease for its whole ``run_conversation`` (one turn per session at a time; a renewal that finds the row gone interrupts
the turn as "lease lost"). Covered: a process running, a tool
running, the answer still streaming, a reload mid-way (splice), two Send nows in a row, Stop, and no Send now at all.
"""
from __future__ import annotations

import importlib.util
import json
import sys
import threading
import time
import types
from pathlib import Path

import pytest

PATCHES = Path(__file__).resolve().parents[3] / "images" / "hermes-user" / "patches"
CHAT = "20261109_120000_qa0190"


@pytest.fixture()
def vd(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    spec = importlib.util.spec_from_file_location("vixi_detach_t", PATCHES / "vixi_detach.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    monkeypatch.setattr(mod, "enabled", lambda: True)
    # The plugin bridge (tools.vixi_bg) records what the plugin would get.
    got: list = []
    fake_bg = types.ModuleType("tools.vixi_bg")
    fake_bg._call = lambda name, *a, **k: got.append((name, a, k))
    tools = types.ModuleType("tools")
    tools.vixi_bg = fake_bg
    monkeypatch.setitem(sys.modules, "tools", tools)
    monkeypatch.setitem(sys.modules, "tools.vixi_bg", fake_bg)
    mod._plugin_calls = got
    return mod


class Leases:
    """state.db ``session_turn_leases`` for one session (upstream ``hermes_state_compression``): a turn waits in
    ``acquire`` until the row is free; release and renewal are holder-qualified."""

    def __init__(self) -> None:
        self.cv = threading.Condition()
        self.holder: str | None = None

    def acquire(self, holder: str, wait_s: float = 10.0) -> bool:
        with self.cv:
            self.cv.wait_for(lambda: self.holder is None, wait_s)
            if self.holder is not None:
                return False
            self.holder = holder
            return True

    def refresh_session_turn_lease(self, session_id: str, holder: str) -> bool:
        with self.cv:
            return self.holder == holder

    def release_session_turn_lease(self, session_id: str, holder: str) -> None:
        with self.cv:
            if self.holder == holder:
                self.holder = None
                self.cv.notify_all()


class Lease:
    """``agent/turn_facade_lease.DurableTurnLease``: what p19 keeps on the agent as ``_vixi_turn_lease``."""

    def __init__(self, db: Leases, session_id: str, holder: str):
        self.db, self.session_id, self.holder = db, session_id, holder
        self.stop = threading.Event()

    def stop_refresher(self) -> None:
        self.stop.set()

    def refresh_tick(self, agent) -> None:
        if not self.stop.is_set() and not self.db.refresh_session_turn_lease(self.session_id, self.holder):
            agent.interrupt("Session turn lease lost; stopping to protect the transcript.")


class DB:
    """The session store: rows in write order (``id`` like SessionDB's autoincrement)."""

    def __init__(self, history: list[dict]):
        self.rows: list[dict] = []
        self.leases = Leases()
        for m in history:
            self.add(m)

    def add(self, m: dict) -> None:
        m["_DB"] = True
        self.rows.append({"id": len(self.rows) + 1, "session_id": CHAT, "timestamp": time.time(),
                          **{k: v for k, v in m.items() if not k.startswith("_")}})


class FakeAgent:
    """Runs ``script`` (a list of steps) like AIAgent.run_conversation: persists each finished message, streams text."""

    def __init__(self, db: DB, script: list[tuple]):
        self.db, self.script = db, script
        self._session_persist_lock = threading.RLock()
        self._session_messages: list = []
        self._streamed_assistant_text_parts: list[str] = []
        self.stream_delta_callback = None
        self._stream_callback = None
        self.tool_progress_callback = None
        self.reasoning_callback = None
        self.interim_assistant_callback = None
        self.status_callback = lambda *a, **k: None
        self._persist_disabled = False
        self.interrupted = threading.Event()
        self.gates: dict[str, threading.Event] = {}
        self.at: dict[str, threading.Event] = {}
        self.steer: str | None = None

    def gate(self, name: str) -> threading.Event:
        self.at.setdefault(name, threading.Event())
        return self.gates.setdefault(name, threading.Event())

    # upstream surface
    def _flush_messages_to_session_db_unlocked(self, messages, conversation_history=None):
        if self._persist_disabled:
            return None
        for m in messages:
            if isinstance(m, dict) and not m.get("_DB"):
                self.db.add(m)
        return True

    def _persist(self, messages):
        with self._session_persist_lock:
            self._session_messages = messages
            self._flush_messages_to_session_db_unlocked(messages)

    def _drain_pending_steer(self):
        s, self.steer = self.steer, None
        return s

    def interrupt(self, *a, **k):
        self.interrupted.set()
        for g in self.gates.values():
            g.set()

    def _wait(self, name: str) -> None:
        self.gate(name)
        self.at[name].set()
        self.gates[name].wait(10)

    def _delta(self, text: str) -> None:
        self._streamed_assistant_text_parts.append(text)
        if self.stream_delta_callback:
            self.stream_delta_callback(text)

    def run_conversation(self, message, conversation_history=None, task_id=None):
        # TurnFacadeMixin.run_conversation: admit the session turn lease (skipped for a persistence-isolated agent),
        # run, then stop its refresher and release it.
        lease = None
        if not self._persist_disabled:
            holder = f"pid=1:turn={id(self)}:{time.monotonic()}"
            if not self.db.leases.acquire(holder):
                return {"final_response": "", "messages": [], "interrupted": True, "completed": False, "lease_timeout": True}
            lease = Lease(self.db.leases, CHAT, holder)
            self._active_session_turn_lease_holder = holder
            self._vixi_turn_lease = lease   # p19's seam in admit_durable_turn_lease
        try:
            return self._run(message, conversation_history, lease)
        finally:
            if lease is not None:
                lease.stop_refresher()
                self.db.leases.release_session_turn_lease(CHAT, lease.holder)
                if getattr(self, "_active_session_turn_lease_holder", None) == lease.holder:
                    self._active_session_turn_lease_holder = None

    def _run(self, message, conversation_history, lease):
        messages = [dict(m) for m in (conversation_history or [])]
        for m, h in zip(messages, conversation_history or []):
            m["_DB"] = h.get("_DB", True)
        messages.append({"role": "user", "content": message})
        self._persist(messages)
        final = ""
        for step in self.script:
            if self.interrupted.is_set():
                return {"final_response": "", "messages": messages, "interrupted": True, "completed": False}
            kind = step[0]
            if kind == "tool":
                _, call_id, name, gate, output = step
                messages.append({"role": "assistant", "content": "",
                                 "tool_calls": [{"id": call_id, "type": "function", "function": {"name": name, "arguments": "{}"}}]})
                self._persist(messages)
                self._streamed_assistant_text_parts = []
                if self.tool_progress_callback:
                    self.tool_progress_callback("tool.started", name, "running", {}, tool_call_id=call_id)
                self._wait(gate)
                if lease is not None:
                    lease.refresh_tick(self)   # the periodic renewal ran while the step did
                if self.interrupted.is_set():
                    return {"final_response": "", "messages": messages, "interrupted": True, "completed": False}
                messages.append({"role": "tool", "tool_call_id": call_id, "content": output})
                if self.tool_progress_callback:
                    self.tool_progress_callback("tool.completed", name, output, None, tool_call_id=call_id)
                self._persist(messages)
            elif kind == "text":
                _, parts, gate = step
                for i, p in enumerate(parts):
                    self._delta(p)
                    if i == 0 and gate:
                        self._wait(gate)
                final = "".join(parts)
                messages.append({"role": "assistant", "content": final})
                self._streamed_assistant_text_parts = []
                self._persist(messages)
        if self.interrupted.is_set():
            return {"final_response": "", "messages": messages, "interrupted": True, "completed": False}
        return {"final_response": final, "messages": messages, "completed": True}


def start(vd, agent, text, history):
    """The FIFO thread: runs the wrapped turn; returns (thread, box) where box gets the result and when it came."""
    box: dict = {}

    def run():
        box["result"] = vd.run_conversation(agent, text, {"conversation_history": history, "task_id": CHAT},
                                            session_id=CHAT, session_key="agent:main:api_server:" + CHAT,
                                            runner=types.SimpleNamespace(_evict_cached_agent=lambda k: box.setdefault("evicted", k)))
        box["at"] = time.monotonic()
    th = threading.Thread(target=run, daemon=True)
    th.start()
    return th, box


def history_of(db: DB) -> list[dict]:
    """What the next turn reads from the store (upstream's conversation history)."""
    return [{k: v for k, v in r.items() if k in ("role", "content", "tool_calls", "tool_call_id")} | {"_DB": True}
            for r in db.rows]


def send_now(vd, agent, run_id):
    t0 = time.monotonic()
    turn = vd.request(agent, run_id)
    assert turn is not None
    assert vd.wait_detached(turn)
    return turn, time.monotonic() - t0


def sinks(events: list):
    return {"delta": lambda t: events.append(("delta", t)),
            "tool_progress": lambda *a, **k: events.append(("tool", a[0], a[1] if len(a) > 1 else None)),
            "reasoning": lambda t: events.append(("reasoning", t)),
            "commentary": lambda t, **k: events.append(("commentary", t)),
            "terminal": lambda status, final, bt: events.append(("terminal", status, final, bt))}


def wait_until(fn, timeout=5.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if fn():
            return True
        time.sleep(0.01)
    return False


def roles(rows):
    return [(r["role"], str(r.get("content") or "")[:30]) for r in rows]


# ------------------------------------------------------------------------------------------------ process running
@pytest.mark.parametrize("tool,output", [("terminal", '{"output": "done", "exit_code": 0}'),
                                         ("web_extract", '{"results": [{"title": "Hanseatic League"}]}')])
def test_send_now_while_a_step_runs_answers_at_once_and_the_step_finishes_in_place(vd, tool, output):
    db = DB([])
    a1 = FakeAgent(db, [("tool", "call_1", tool, "step", output), ("text", ["It printed done."], None)])
    th, box = start(vd, a1, "run sleep 120 && echo done", [])
    assert a1.gate("step") and a1.at["step"].wait(5)          # the step is running
    turn, took = send_now(vd, a1, "run_1")
    th.join(2)
    assert "result" in box and took < 1.0, took               # the FIFO got its result at once: the session is free
    res = box["result"]
    assert res["vixi_background_turn"] == turn.id
    assert box.get("evicted")                                 # the next turn gets its own agent
    # The transcript the next turn reads: user, the call, a tool result that names the background turn.
    assert [r["role"] for r in db.rows] == ["user", "assistant", "tool"]
    assert turn.id in db.rows[-1]["content"] and "still running" in db.rows[-1]["content"]
    assert a1._persist_disabled is True
    assert not a1.interrupted.is_set()                        # nothing was stopped
    # The run's stream takes the rest; the next turn runs while the step is still going.
    ev: list = []
    assert vd.adopt_stream("run_1", "msg_1", sinks(ev)) is turn
    a2 = FakeAgent(db, [("text", ["NOW-1"], None)])
    th2, box2 = start(vd, a2, "Reply with exactly NOW-1.", history_of(db))
    th2.join(5)
    # Smoke `sendnow`: the next turn is admitted while the step still runs (the detach handed the session turn lease
    # back), it does not wait for the background turn to end.
    assert "result" in box2 and not box2["result"].get("lease_timeout"), box2
    assert box2["result"]["final_response"] == "NOW-1"
    assert a1._vixi_turn_lease.stop.is_set()                  # its refresher stopped before the row was released
    assert [r["role"] for r in db.rows] == ["user", "assistant", "tool", "user", "assistant"]
    assert vd.running(CHAT)[0]["id"] == turn.id               # listed as a background item meanwhile
    # The step ends: its output and the answer finish in the ORIGINAL turn's place.
    a1.gates["step"].set()
    assert wait_until(lambda: any(e[0] == "terminal" for e in ev))
    assert not a1.interrupted.is_set()                        # never stopped as "lease lost" after the release
    assert ("terminal", "done", "It printed done.", turn.id) in ev
    assert ("delta", "It printed done.") in ev
    assert len(db.rows) == 5                                  # the background turn never wrote into the session
    spliced = vd.splice(CHAT, [dict(r) for r in db.rows])
    assert roles(spliced) == [("user", "run sleep 120 && echo done"), ("assistant", ""), ("tool", output[:30]),
                              ("assistant", "It printed done."), ("user", "Reply with exactly NOW-1."),
                              ("assistant", "NOW-1")]
    assert spliced[3]["vixi_background_turn"]["status"] == "done"
    assert vd.running(CHAT) == []
    name, args, _ = vd._plugin_calls[-1]
    assert name == "turn_finished" and args[0]["id"] == turn.id and args[0]["final"] == "It printed done."


# ------------------------------------------------------------------------------------------------ text streaming
def test_send_now_while_the_answer_streams_keeps_streaming_in_place(vd):
    db = DB([])
    a1 = FakeAgent(db, [("text", ["The Hanseatic League ", "was a trade network."], "mid")])
    th, box = start(vd, a1, "explain the Hanse", [])
    assert a1.gate("mid") and a1.at["mid"].wait(5)
    turn, took = send_now(vd, a1, "run_1")
    th.join(2)
    assert took < 1.0 and box["result"]["final_response"] == "The Hanseatic League "
    # The next turn's context holds the partial answer and a note that it is still being written.
    assert db.rows[-1]["role"] == "assistant" and db.rows[-1]["content"].startswith("The Hanseatic League")
    assert turn.id in db.rows[-1]["content"]
    ctx = vd.context_for(CHAT)
    assert turn.id in ctx and "explain the Hanse" in ctx
    # Text written between the detach and the stream taking over is not lost.
    a1.gates["mid"].set()
    assert wait_until(lambda: turn.done.is_set())
    ev: list = []
    vd.adopt_stream("run_1", "msg_1", sinks(ev))
    assert ("delta", "was a trade network.") in ev
    assert ev[-1] == ("terminal", "done", "The Hanseatic League was a trade network.", turn.id)
    spliced = vd.splice(CHAT, [dict(r) for r in db.rows])
    assert [(r["role"], r["content"]) for r in spliced] == [
        ("user", "explain the Hanse"), ("assistant", "The Hanseatic League was a trade network.")]


# ------------------------------------------------------------------------------------------------ refresh mid-way
def test_reload_mid_way_shows_the_turn_so_far_in_place(vd):
    db = DB([])
    a1 = FakeAgent(db, [("tool", "call_1", "terminal", "step", "pip ok"), ("text", ["Installed ", "pandas."], "w")])
    start(vd, a1, "pip install pandas", [])
    a1.gate("step")
    assert a1.at["step"].wait(5)
    turn, _ = send_now(vd, a1, "run_1")
    vd.adopt_stream("run_1", "msg_1", sinks([]), events=types.SimpleNamespace(seq=41))
    db.add({"role": "user", "content": "what time is it"})
    db.add({"role": "assistant", "content": "Noon."})
    # Reload while the step still runs: the call shows as running, in place; follow the run live from seq 41.
    s1 = vd.splice(CHAT, [dict(r) for r in db.rows])
    assert [r["role"] for r in s1] == ["user", "assistant", "tool", "user", "assistant"]
    assert s1[2]["vixi_running"] is True and s1[2]["content"] == ""
    assert s1[2]["vixi_background_turn"] == {"id": turn.id, "run_id": "run_1", "status": "running", "seq": 41}
    # Reload while it writes its answer: the step's result and the text so far, still above the newer messages.
    a1.gates["step"].set()
    assert a1.gate("w") and a1.at["w"].wait(5)
    s2 = vd.splice(CHAT, [dict(r) for r in db.rows])
    assert roles(s2) == [("user", "pip install pandas"), ("assistant", ""), ("tool", "pip ok"),
                         ("assistant", "Installed "), ("user", "what time is it"), ("assistant", "Noon.")]
    assert s2[3]["vixi_background_turn"]["status"] == "running"
    a1.gates["w"].set()
    assert wait_until(lambda: turn.done.is_set() and vd.running(CHAT) == [])
    s3 = vd.splice(CHAT, [dict(r) for r in db.rows])
    assert roles(s3)[3] == ("assistant", "Installed pandas.")
    # The client's rows: upstream's projection drops unknown keys, ours are put back.
    rows = vd.response_rows(lambda m: {k: m[k] for k in ("id", "role", "content") if k in m}, CHAT,
                            [dict(r) for r in db.rows])
    assert rows[3]["vixi_background_turn"]["status"] == "done" and rows[3]["id"] == f"{turn.id}:0"


# ------------------------------------------------------------------------------------------------ two Send nows
def test_two_send_nows_in_a_row_keep_start_order(vd):
    db = DB([])
    a1 = FakeAgent(db, [("tool", "c1", "terminal", "g1", "one"), ("text", ["first done"], None)])
    start(vd, a1, "first", [])
    a1.gate("g1")
    assert a1.at["g1"].wait(5)
    t1, took1 = send_now(vd, a1, "run_1")
    a2 = FakeAgent(db, [("tool", "c2", "web_search", "g2", "two"), ("text", ["second done"], None)])
    start(vd, a2, "second", history_of(db))
    a2.gate("g2")
    assert a2.at["g2"].wait(5)
    t2, took2 = send_now(vd, a2, "run_2")
    assert took1 < 1.0 and took2 < 1.0 and t1.id != t2.id
    ctx = vd.context_for(CHAT)
    assert t1.id in ctx and t2.id in ctx
    a3 = FakeAgent(db, [("text", ["third done"], None)])
    th3, box3 = start(vd, a3, "third", history_of(db))
    th3.join(5)
    assert box3["result"]["final_response"] == "third done"
    # They end in reverse order; the chat still reads in start order.
    a2.gates["g2"].set()
    assert wait_until(lambda: t2.done.is_set())
    a1.gates["g1"].set()
    assert wait_until(lambda: t1.done.is_set() and vd.running(CHAT) == [])
    spliced = vd.splice(CHAT, [dict(r) for r in db.rows])
    assert roles(spliced) == [("user", "first"), ("assistant", ""), ("tool", "one"), ("assistant", "first done"),
                              ("user", "second"), ("assistant", ""), ("tool", "two"), ("assistant", "second done"),
                              ("user", "third"), ("assistant", "third done")]


# ------------------------------------------------------------------------------------------------ stop / no send now
def test_stop_on_the_chat_stops_its_background_turns(vd):
    db = DB([])
    a1 = FakeAgent(db, [("tool", "c1", "terminal", "g", "x"), ("text", ["never"], None)])
    start(vd, a1, "long", [])
    a1.gate("g")
    assert a1.at["g"].wait(5)
    turn, _ = send_now(vd, a1, "run_1")
    ev: list = []
    vd.adopt_stream("run_1", "msg_1", sinks(ev))
    assert vd.stop_chat(CHAT) == [turn.id]
    assert wait_until(lambda: any(e[0] == "terminal" for e in ev))
    assert ev[-1][:2] == ("terminal", "stopped")
    assert json.loads((vd.store_dir() / f"{CHAT}.json").read_text())[turn.id]["status"] == "stopped"


def test_without_send_now_the_turn_is_unchanged(vd):
    db = DB([])
    a1 = FakeAgent(db, [("text", ["plain"], None)])
    th, box = start(vd, a1, "hi", [])
    th.join(5)
    assert box["result"] == {"final_response": "plain", "messages": box["result"]["messages"], "completed": True}
    assert vd.request(a1, "run_x") is None and vd.running() == [] and vd.splice(CHAT, db.rows) == db.rows

    class Boom(FakeAgent):
        def run_conversation(self, *a, **k):
            raise ValueError("provider down")
    with pytest.raises(ValueError):
        vd.run_conversation(Boom(db, []), "x", {}, session_id=CHAT)


def test_unread_steers_go_back_to_the_app(vd):
    db = DB([])
    a1 = FakeAgent(db, [("tool", "c1", "terminal", "g", "x"), ("text", ["ok"], None)])
    start(vd, a1, "long", [])
    a1.gate("g")
    assert a1.at["g"].wait(5)
    a1.steer = "also do Y"
    turn, _ = send_now(vd, a1, "run_1")
    assert turn.pending_steer == "also do Y" and a1.steer is None
    a1.gates["g"].set()


# ================================================================================ durable history (context DESIGN CON-1)
class StateDB(DB):
    """``DB`` plus upstream's ``SessionDB.rewrite_pruned_rows`` (hermes_state_prune_rewrite): each ``(original,
    replacement)`` resolves to one active row (a tool row by its call id, anything else by role + content); a row whose
    content changed since is refused (stale) before anything is written; the row keeps its id and place."""

    def __init__(self, history, *, fail: Exception | None = None):
        super().__init__(history)
        self.fail = fail
        self.rewrites: list = []

    def rewrite_pruned_rows(self, session_id, pairs):
        if self.fail is not None:
            raise self.fail
        hits = []
        for old, new in pairs:
            if old.get("role") == "tool" and old.get("tool_call_id"):
                rows = [r for r in self.rows if r["role"] == "tool" and r.get("tool_call_id") == old["tool_call_id"]]
            else:
                rows = [r for r in self.rows if r["role"] == old.get("role") and r.get("content") == old.get("content")]
            if len(rows) != 1:
                raise LookupError(f"unresolved {old.get('role')}")
            if rows[0].get("content") != old.get("content"):
                raise ValueError("stale")
            hits.append((rows[0], new))
        for row, new in hits:
            row["content"] = new["content"]
        self.rewrites.append((session_id, pairs))
        return len(hits)


def _detached_step(vd, db, script, text="run the long job"):
    a1 = FakeAgent(db, script)
    a1._session_db = db
    a1.session_id = CHAT
    start(vd, a1, text, [])
    a1.gate(script[0][3] if script[0][0] == "tool" else script[0][2])
    assert a1.at[script[0][3] if script[0][0] == "tool" else script[0][2]].wait(5)
    turn, _ = send_now(vd, a1, "run_1")
    return a1, turn


def test_a_finished_background_turn_is_written_into_the_chats_own_history(vd):
    """Before: the placeholder said "still running" in state.db forever; the result lived only in bg-turns json and an
    in-memory notice (lost on restart, never read by a later turn of another device). Now the placeholder becomes the
    step's own result plus what the turn did and its final answer, in place."""
    db = StateDB([])
    a1, turn = _detached_step(vd, db, [("tool", "c1", "terminal", "g", '{"output": "built 42 files", "exit_code": 0}'),
                                        ("tool", "c2", "web_extract", "g2", '{"title": "Release notes"}'),
                                        ("text", ["Build done: 42 files, notes fetched."], None)])
    a1.gate("g2").set()
    ev: list = []
    vd.adopt_stream("run_1", "msg_1", sinks(ev))
    a2 = FakeAgent(db, [("text", ["NOW-1"], None)])
    th2, _ = start(vd, a2, "meanwhile: what time is it?", history_of(db))
    th2.join(5)
    a1.gates["g"].set()
    assert wait_until(lambda: turn.done.is_set())
    assert turn.in_history is True
    tool_row = db.rows[2]
    assert tool_row["role"] == "tool" and tool_row["tool_call_id"] == "c1"
    body = tool_row["content"]
    assert body.startswith('{"output": "built 42 files"')                 # its own result
    assert turn.id in body and "finished" in body and "still running" not in body
    assert "web_extract -> " in body and "Release notes" in body          # its later steps
    assert "Build done: 42 files, notes fetched." in body                 # its final answer
    assert "Full record: .hermes-cloud/bg-turns/" in body
    assert [r["role"] for r in db.rows] == ["user", "assistant", "tool", "user", "assistant"]   # no row added
    # Every device's GET still shows the real rows in place (the bt id is still in the row).
    spliced = vd.splice(CHAT, [dict(r) for r in db.rows])
    assert roles(spliced)[:2] == [("user", "run the long job"), ("assistant", "")]
    assert spliced[2]["content"].startswith('{"output": "built 42 files"')
    assert any(r.get("vixi_background_turn", {}).get("status") == "done" for r in spliced)
    name, args, _ = vd._plugin_calls[-1]
    assert name == "turn_finished" and args[0]["inHistory"] is True
    assert not list(vd.running_dir().glob("bt_*.json"))                  # checkpoint gone


def test_the_text_placeholder_becomes_the_answer(vd):
    db = StateDB([])
    a1, turn = _detached_step(vd, db, [("text", ["The Hanseatic League ", "was a trade network."], "mid")])
    vd.adopt_stream("run_1", "msg_1", sinks([]))
    a1.gates["mid"].set()
    assert wait_until(lambda: turn.done.is_set())
    row = db.rows[1]
    assert row["role"] == "assistant"
    assert row["content"].startswith("The Hanseatic League was a trade network.")
    assert "still being written" not in row["content"] and turn.id in row["content"]


def test_a_refused_rewrite_leaves_the_notice_as_the_only_channel(vd):
    db = StateDB([], fail=RuntimeError("PruneRowStaleError"))
    a1, turn = _detached_step(vd, db, [("tool", "c1", "terminal", "g", "ok"), ("text", ["done"], None)])
    vd.adopt_stream("run_1", "msg_1", sinks([]))
    a1.gates["g"].set()
    assert wait_until(lambda: turn.done.is_set())
    assert turn.in_history is False and turn.id in db.rows[2]["content"]
    assert vd._plugin_calls[-1][1][0]["inHistory"] is False               # the agent still hears it (notice)


def test_the_running_turn_is_checkpointed_for_a_restart(vd):
    db = StateDB([])
    a1, turn = _detached_step(vd, db, [("tool", "c1", "terminal", "g", "out-1"), ("tool", "c2", "web_search", "g2", "x"),
                                        ("text", ["fin"], None)])
    vd.adopt_stream("run_1", "msg_1", sinks([]))
    ck = json.loads((vd.running_dir() / f"{turn.id}.json").read_text())
    assert ck["chat"] == CHAT and ck["runId"] == "run_1" and ck["placeholders"][-1]["tool_call_id"] == "c1"
    a1.gates["g"].set()
    assert wait_until(lambda: "web_search" in (vd.running_dir() / f"{turn.id}.json").read_text())
    ck = json.loads((vd.running_dir() / f"{turn.id}.json").read_text())
    assert ck["lastTool"] == "web_search" and any(m.get("content") == "out-1" for m in ck["messages"])
    a1.gates["g2"].set()
    assert wait_until(lambda: turn.done.is_set())


def _fresh_process(vd, monkeypatch):
    """The same HERMES_HOME, a new gateway process: a second copy of the module, nothing running in it."""
    spec = importlib.util.spec_from_file_location("vixi_detach_t2", PATCHES / "vixi_detach.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    monkeypatch.setattr(mod, "enabled", lambda: True)
    mod._plugin_calls = vd._plugin_calls
    return mod


@pytest.fixture()
def journal(tmp_path, monkeypatch):
    """The real p04 journal module, importable as the gateway imports it."""
    spec = importlib.util.spec_from_file_location("gateway.platforms.vixi_events", PATCHES / "vixi_events.py")
    ve = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ve)
    gw, plat = types.ModuleType("gateway"), types.ModuleType("gateway.platforms")
    gw.__path__, plat.__path__ = [], []
    plat.vixi_events = ve
    for name, m in (("gateway", gw), ("gateway.platforms", plat), ("gateway.platforms.vixi_events", ve)):
        monkeypatch.setitem(sys.modules, name, m)
    return ve


def _events(ve, run_id):
    j = ve.Journal(CHAT)
    try:
        return [(n, json.loads(p)) for n, p in j.db.execute(
            "SELECT name, payload FROM events WHERE session=? ORDER BY seq", (CHAT,)).fetchall()
            if json.loads(p).get("run_id") == run_id]
    finally:
        j.close()


def test_a_restart_closes_a_dead_background_turn_honestly(vd, monkeypatch, journal):
    """Before: the process died with the turn, its placeholder said "still running" forever and every device showed it
    running. Now the next gateway start closes it: placeholder rewritten as stopped by a restart (with what it did and
    the answer it was writing), its partial rows kept, its run ended in the journal, the agent told."""
    db = StateDB([])
    a1, turn = _detached_step(vd, db, [("tool", "c1", "terminal", "g", "compiled ok"),
                                        ("tool", "c2", "deploy", "g2", "never"), ("text", ["never"], None)])
    vd.adopt_stream("run_1", "msg_1", sinks([]))
    a1.gates["g"].set()
    assert wait_until(lambda: "deploy" in (vd.running_dir() / f"{turn.id}.json").read_text())
    vd2 = _fresh_process(vd, monkeypatch)
    try:
        # Before reconcile ran: GET never shows it running.
        spliced = vd2.splice(CHAT, [dict(r) for r in db.rows])
        assert all(r.get("vixi_background_turn", {}).get("status") != "running" for r in spliced)
        assert vd2.reconcile_dead(lambda: db) == [turn.id]
        body = db.rows[2]["content"]
        assert body.startswith("compiled ok") and turn.id in body
        assert "stopped by a restart" in body and "did not finish" in body and "last step was deploy" in body
        assert "still running" not in body
        rec = json.loads((vd2.store_dir() / f"{CHAT}.json").read_text())[turn.id]
        assert rec["status"] == "stopped" and rec["stoppedBy"] == "restart" and rec["inHistory"] is True
        assert any(m.get("content") == "compiled ok" for m in rec["messages"])
        names = [n for n, _ in _events(journal, "run_1")]
        assert names[-2:] == ["assistant.completed", "run.cancelled"]
        assert not _events(journal, "run_1")[-1][1].get("restarted")      # an honest stop, not "Continue"
        call = [c for c in vd._plugin_calls if c[0] == "turn_finished"][-1][1][0]
        assert call["stoppedBy"] == "restart" and call["status"] == "stopped" and call["lastTool"] == "deploy"
        assert not list(vd2.running_dir().glob("bt_*.json"))
        assert vd2.reconcile_dead(lambda: db) == []                        # once
        assert len(_events(journal, "run_1")) == len(names)
    finally:
        vd.stop(turn.id, "user")                                           # the "dead" process's thread
        a1.interrupt()
        assert wait_until(lambda: turn.done.is_set())


def test_a_dead_turn_whose_end_was_recorded_is_not_closed_twice(vd, monkeypatch):
    db = StateDB([])
    a1, turn = _detached_step(vd, db, [("tool", "c1", "terminal", "g", "ok"), ("text", ["fin"], None)])
    vd.adopt_stream("run_1", "msg_1", sinks([]))
    ck = (vd.running_dir() / f"{turn.id}.json").read_text()
    a1.gates["g"].set()
    assert wait_until(lambda: turn.done.is_set())
    (vd.running_dir() / f"{turn.id}.json").write_text(ck)                 # died between store write and unlink
    content = db.rows[2]["content"]
    vd2 = _fresh_process(vd, monkeypatch)
    assert vd2.reconcile_dead(lambda: db) == []
    assert db.rows[2]["content"] == content
    assert json.loads((vd2.store_dir() / f"{CHAT}.json").read_text())[turn.id]["status"] == "done"


def test_an_edit_supersedes_the_background_turns_it_cut(vd):
    """session_edit's rewind -> background.rewind_chat -> supersede: a background turn of a cut turn stops, and its end
    reaches neither the history nor the agent (the turn that asked for it is no longer in the chat)."""
    db = StateDB([])
    a1, turn = _detached_step(vd, db, [("tool", "c1", "terminal", "g", "ok"), ("text", ["fin"], None)])
    vd.adopt_stream("run_1", "msg_1", sinks([]))
    assert vd.supersede(CHAT, turn.started_at + 3600) == []                # started before the edited message: kept
    calls = len(vd._plugin_calls)
    assert vd.supersede(CHAT, turn.started_at - 1) == [turn.id]
    assert wait_until(lambda: turn.done.is_set())
    assert turn.superseded and not turn.in_history and db.rewrites == []
    assert [c for c in vd._plugin_calls[calls:] if c[0] == "turn_finished"] == []
    rec = json.loads((vd.store_dir() / f"{CHAT}.json").read_text())[turn.id]
    assert rec["status"] == "stopped" and rec["superseded"] is True


def test_result_pairs_are_bounded():
    spec = importlib.util.spec_from_file_location("vixi_detach_rp", PATCHES / "vixi_detach.py")
    vd = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(vd)
    ph = {"role": "tool", "tool_call_id": "c0", "content": vd.TOOL_NOTE.format(bt="bt_1")}
    rows = [{"role": "tool", "tool_call_id": "c0", "content": "x" * 5000}]
    for i in range(1, 9):
        rows += [{"role": "assistant", "content": "", "tool_calls": [{"id": f"c{i}", "function": {"name": f"t{i}"}}]},
                 {"role": "tool", "tool_call_id": f"c{i}", "content": "y" * 1000}]
    (old, new), = vd.result_pairs("bt_1", CHAT, "done", [ph], rows, "z" * 9000, ended_at=0)
    assert old is ph and new["tool_call_id"] == "c0" and "bt_1" in new["content"]
    assert "last 4 of 8" in new["content"] and "t1 ->" not in new["content"] and "t8 ->" in new["content"]
    assert len(new["content"]) < vd.RESULT_HEAD + vd.STEPS_LISTED * (vd.STEP_RESULT_MAX + 20) + vd.FINAL_MAX + 600

"""Background coding runs (coder_bg): the parent is never blocked, questions and results come back as wake mail, the run is
followed again after a gateway restart, and a claimed handoff without the call is caught."""
from __future__ import annotations

import json
import threading
import time
from types import SimpleNamespace

import pytest

from hermes_cloud.hermes_plugin import client, coder_bg, factory, swarm_store
from hermes_cloud.hermes_plugin import time_common as tc


class FakeNode:
    """A durable node: events are fed by the test; everything the plugin asks is recorded."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []
        self.events: list[dict] = []
        self.state = "running"
        self.result: dict | None = None
        self.cv = threading.Condition()
        self.durable = True

    def push(self, *evs: dict, state: str | None = None, result: dict | None = None) -> None:
        with self.cv:
            for e in evs:
                self.events.append({**e, "seq": len(self.events) + 1})
            if state:
                self.state, self.result = state, result
            self.cv.notify_all()

    def __call__(self, action: str, body: dict, timeout: float = 60.0) -> dict:
        args = dict(body.get("args") or {})
        self.calls.append((action, args))
        if action == "coder-start":
            if not self.durable:
                return {"ok": False, "error": {"code": "no_durable", "message": "old"}}
            return {"ok": True, "node_id": "dev1", "node": "Mac", "result": {"run_id": "nr1", "cwd": args.get("cwd")}}
        if action == "coder-events":
            after = int(args.get("after") or 0)
            with self.cv:
                self.cv.wait_for(lambda: len(self.events) > after or self.state != "running", timeout=0.2)
                evs = self.events[after:]
                return {"ok": True, "result": {"events": evs, "cursor": len(self.events), "state": self.state if not evs or self.state != "running" else "running",
                                               **({"result": self.result} if self.state == "finished" else {}), "pending": {}}}
        if action == "coder-send":
            how = "answer" if args.get("question_id") else "live"
            if how == "answer":
                self.push({"type": "question.answered", "id": args["question_id"], "text": args["text"]})
            return {"ok": True, "result": {"delivered": True, "how": how}}
        return {"ok": True, "result": {}}


@pytest.fixture
def env(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    st = swarm_store.Store(tmp_path / "swarm.db")
    monkeypatch.setattr(swarm_store, "default", lambda: st)
    monkeypatch.setattr(tc, "call", lambda *a, **k: (200, {"project": None, "codingReady": {"ready": ["claude-code", "codex"], "computer": True}}))
    calls: list = []

    def node_action(action, body):
        calls.append((action, dict(body)))
        if action == "scratch":
            return {"ok": True, "result": {"folder": "/h/Vixi/scratch/c", "changes": "A  out.html" if body.get("status") else ""}}
        if action == "coder":
            return {"ok": True, "result": {"run_id": "old1", "outcome": "completed", "summary": "legacy done"}}
        return {"ok": True, "result": {"exit_code": 0, "stdout": "", "stderr": ""}}
    monkeypatch.setattr(client, "node_action", node_action)
    fake = FakeNode()
    monkeypatch.setattr(coder_bg, "node", fake)
    monkeypatch.setattr(coder_bg, "POLL_WAIT_S", 0.05)
    factory._FAILED.clear(); factory._INFLIGHT.clear()
    return SimpleNamespace(st=st, fake=fake, calls=calls)


def until(fn, timeout=5.0):
    end = time.time() + timeout
    while time.time() < end:
        v = fn()
        if v:
            return v
        time.sleep(0.02)
    raise AssertionError("condition not met")


def root_mail(st: swarm_store.Store, chat: str) -> list[dict]:
    run = st.active_run(chat) or st.ensure_run(chat)
    return st.unread(run["id"], "root")


def test_returns_at_once_and_question_wakes_the_parent_then_answer_reaches_the_agent(env):
    r = factory.delegate({"agent": "claude-code", "task": "build the course", "why": "Build the course"}, "chat1")
    assert r["ok"] and r["status"] == "running" and r["id"].startswith("coder:claude-code-")
    env.fake.push({"type": "run.started"}, {"type": "question", "id": "q1", "text": "Dark or light theme?", "options": ["dark", "light"]})
    m = until(lambda: [x for x in root_mail(env.st, "chat1") if x["kind"] == "question"])[0]
    assert "Dark or light theme?" in m["body"] and m["meta"]["wake"] is True and "code_run(action=\"answer\"" in m["body"]
    member = env.st.find_member(r["id"])
    assert member["status"] == "waiting"
    st = coder_bg.code_run({"action": "status"}, "chat1")
    assert st["open_questions"][0]["question_id"] == "q1"
    out = coder_bg.code_run({"action": "answer", "text": "dark"}, "chat1")
    assert out["ok"] and out["how"] == "answer"
    send = next(a for k, a in env.fake.calls if k == "coder-send")
    assert send == {"run_id": "nr1", "text": "dark", "question_id": "q1"}
    until(lambda: env.st.find_member(r["id"])["status"] == "running")
    # the end: one wake mail with the compact report, the member settled, subscription cost not counted as Vixi spend
    env.fake.push({"type": "usage", "cost_usd": 1.25, "input_tokens": 50_000, "output_tokens": 9_000},
                  {"type": "message", "text": "Built SOEN-321-Crash-Course.html (11 lectures).", "final": True},
                  {"type": "run.finished", "outcome": "completed"},
                  state="finished", result={"outcome": "completed", "summary": "Built SOEN-321-Crash-Course.html (11 lectures).",
                                            "cost_usd": 1.25, "usage": {"input_tokens": 50_000, "output_tokens": 9_000}})
    end = until(lambda: [x for x in root_mail(env.st, "chat1") if "finished: completed" in x["body"]])[0]
    assert "Crash-Course.html" in end["body"] and "$1.25" in end["body"] and end["meta"]["wake"] is True
    assert "50k in" in end["body"]
    m = until(lambda: env.st.find_member(r["id"]) if env.st.find_member(r["id"])["status"] == "done" else None)
    assert m["cost_usd"] == 1.25 and m["input_tokens"] == 50_000
    run = env.st.get_run(m["run_id"])
    assert not (run.get("spent_usd") or 0)          # the user's own plan: never Vixi spend
    # the transcript is the audit trail: the answer is in it
    from hermes_cloud.hermes_plugin import swarm_transcripts as tr
    rows, _, _ = tr.read(m["run_id"], r["id"])
    assert any("Vixi answered: dark" in str(x.get("content")) for x in rows)


def test_wait_returns_when_finished_and_consumes_the_wake_mail(env):
    r = factory.delegate({"agent": "codex", "task": "tiny", "why": "Tiny task"}, "chat2")

    def finish():
        time.sleep(0.2)
        env.fake.push({"type": "message", "text": "ok", "final": True}, state="finished",
                      result={"outcome": "completed", "summary": "ok", "cost_usd": None})
    threading.Thread(target=finish, daemon=True).start()
    out = coder_bg.code_run({"action": "wait", "id": r["id"], "timeout_s": 5}, "chat2")
    assert out["state"] == "finished" and "report" in out
    until(lambda: not [x for x in root_mail(env.st, "chat2") if "finished" in x["body"]])


def test_steer_from_the_member_chat_and_stop(env):
    r = factory.delegate({"agent": "claude-code", "task": "long job", "why": "Long job"}, "chat3")
    m = env.st.find_member(r["id"])
    env.st.send(m["run_id"], "user", r["id"], "also add a summary table", kind="steer", resolve=False)
    until(lambda: any(k == "coder-send" and a.get("text") == "also add a summary table" for k, a in env.fake.calls))
    assert coder_bg.code_run({"action": "stop", "id": r["id"]}, "chat3")["ok"]
    assert any(k == "coder-cancel" for k, _ in env.fake.calls)
    env.fake.push({"type": "run.finished", "outcome": "cancelled"}, state="finished", result={"outcome": "cancelled"})
    until(lambda: env.st.find_member(r["id"])["status"] in ("stopped", "done"))


def test_restart_leaves_durable_runs_alone_and_reattaches(env, monkeypatch):
    monkeypatch.setattr(coder_bg, "_spawn", lambda h: None)
    r = factory.delegate({"agent": "claude-code", "task": "survive", "why": "Survive a restart"}, "chat4")
    m = env.st.find_member(r["id"])
    # a plain helper of a dead gateway is interrupted; the durable coding run is not
    env.st.record_child_start("chat4", "sa_plain", goal="x", run_id=m["run_id"])
    with env.st.tx() as c:
        c.execute("UPDATE members SET gw_boot='old-boot' WHERE run_id=?", (m["run_id"],))
    env.st.reconcile_boot("new-boot")
    assert env.st.get_member(m["run_id"], "sa_plain")["status"] == "interrupted"
    assert env.st.get_member(m["run_id"], r["id"])["status"] == "running"
    spawned = []
    monkeypatch.setattr(coder_bg, "_spawn", lambda h: spawned.append(h["mid"]))
    assert coder_bg.reattach_all() == 1 and spawned == [r["id"]]


def test_old_node_falls_back_to_the_blocking_path_in_the_background(env):
    env.fake.durable = False
    r = factory.delegate({"agent": "codex", "task": "legacy", "why": "Legacy run"}, "chat5")
    assert r["ok"] and r["status"] == "running"
    end = until(lambda: [x for x in root_mail(env.st, "chat5") if "legacy done" in x["body"]])[0]
    assert end["meta"]["wake"] is True
    assert any(k == "coder" for k, _ in env.calls)


def test_handoff_claim_without_the_call_gets_one_nudge(monkeypatch):
    monkeypatch.setattr(tc, "attribution", lambda sid: {"vixi_session": sid})
    monkeypatch.setattr(coder_bg, "active_in_chat", lambda r: [])
    factory.pre_llm_call(session_id="c9")
    said = "All 4 source files are ready. I'm handing them off to Claude Code now to build the course."
    out = factory.pre_verify(session_id="c9", final_response=said)
    assert out and out["action"] == "continue" and "code_delegate" in out["message"]
    assert factory.pre_verify(session_id="c9", final_response=said) is None       # once per turn
    factory.pre_llm_call(session_id="c9")
    factory._LAUNCHED["c9"] = time.time() + 1                                       # this turn did call it
    assert factory.pre_verify(session_id="c9", final_response=said) is None
    factory.pre_llm_call(session_id="c9")
    assert factory.pre_verify(session_id="c9", final_response="I can't hand this to Claude Code: it is not connected.") is None


def test_code_run_without_runs_says_so(env):
    out = coder_bg.code_run({"action": "status"}, "nochat")
    assert out["ok"] is False and out["error"]["code"] == "not_found"
    assert json.loads(coder_bg.handle({"action": "list"}, session_id="nochat"))["runs"] == []

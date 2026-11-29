"""Laptop commands that outlive their step (hermes_cloud/node_jobs.py + plugin node_run / node_process).

The sidecar side (NodeJobs) runs on a real event loop with a fake ``HandsRouter.invoke`` (a command that runs until it
is told to finish, or is cancelled = tool.cancel). The plugin side (``_node_run_job``) talks to it through a fake
``client`` that routes the socket calls to the same NodeJobs, as agent.py's ``node_tool`` / ``node_job`` do.
"""
from __future__ import annotations

import asyncio
import json
import threading
import time

import pytest

from hermes_cloud import node_jobs
from hermes_cloud.hermes_plugin import background as bg


class FakeLaptop:
    """Each command runs until ``finish(code)``; a cancel is the node's tool.cancel (kills the tree)."""

    def __init__(self):
        self.calls, self.done, self.cancelled = [], {}, []

    async def invoke(self, *, ref, tool, args, listener=None, **kw):
        cmd = args["command"]
        self.calls.append((ref, tool, cmd, kw.get("timeout_s")))
        ev = self.done.setdefault(cmd, asyncio.Event())
        if listener:
            listener("stdout", f"started {cmd}\n")
        try:
            await ev.wait()
        except asyncio.CancelledError:
            self.cancelled.append(cmd)
            raise
        return {"node": "Alex's Mac", "ok": True, "result": {"exit_code": 0, "stdout": f"{cmd} ok", "stderr": ""}}


class Loop:
    def __init__(self):
        self.loop = asyncio.new_event_loop()
        self.t = threading.Thread(target=self.loop.run_forever, daemon=True)
        self.t.start()

    def run(self, coro_or_fn):
        async def wrap():
            return await coro_or_fn() if callable(coro_or_fn) else await coro_or_fn
        return asyncio.run_coroutine_threadsafe(wrap(), self.loop).result(timeout=40)

    def close(self):
        self.loop.call_soon_threadsafe(self.loop.stop)


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    # A delivery thread started by an earlier test file reads HERMES_HOME every tick and would take this test's events.
    for name in ("deliver_due", "_check_stops"):
        real = getattr(bg, name)
        monkeypatch.setattr(bg, name, lambda *a, _real=real, **k: None if threading.current_thread().name == "vixi-background" else _real(*a, **k))
    bg._claims.clear()
    bg._pending.clear()
    bg._loaded = True
    lp, laptop = Loop(), FakeLaptop()
    jobs = node_jobs.NodeJobs(tmp_path, laptop.invoke)
    yield tmp_path, lp, laptop, jobs
    lp.close()


def finish(lp, laptop, cmd):
    async def go():
        laptop.done.setdefault(cmd, asyncio.Event()).set()
    lp.run(go)


def test_background_job_keeps_running_is_listed_and_reports_its_end(env):
    home, lp, laptop, jobs = env

    async def start():
        j = jobs.start("mac", "npm run build", {"ref": "mac", "tool": "terminal", "args": {"command": "npm run build"},
                                                "timeout_s": node_jobs.JOB_MAX_S}, "chat1")
        return j.id, await jobs.wait(j.id, 0.2)
    jid, first = lp.run(start)
    assert first["running"] is True and laptop.calls[0][3] == node_jobs.JOB_MAX_S
    assert lp.run(jobs.wait(jid, 0.1))["running"]
    assert jobs.background(jid, "chat1") == {"ended": False, "job": jid}
    row, = jobs.running()
    assert row["id"] == jid and row["where"] == "computer" and row["sessionId"] == "chat1"
    assert "started npm run build" in jobs.status(jid)["tail"]["stdout"]
    finish(lp, laptop, "npm run build")
    time.sleep(0.2)
    evt = json.loads((home / ".hermes-cloud" / "bg-events" / f"{jid}.json").read_text())
    assert evt["session_id"] == jid and evt["exit_code"] == 0 and "npm run build ok" in evt["output"]
    assert evt["stopped_by"] is None and jobs.running() == []


def test_quick_command_returns_its_result_and_is_forgotten(env):
    _home, lp, laptop, jobs = env

    async def go():
        j = jobs.start("mac", "ls", {"ref": "mac", "tool": "terminal", "args": {"command": "ls"}}, "c")
        laptop.done.setdefault("ls", asyncio.Event()).set()
        return j.id, await jobs.wait(j.id, 2)
    jid, res = lp.run(go)
    assert res["ok"] is True and res["result"]["exit_code"] == 0 and not jobs.owns(jid)


def test_person_stop_cancels_on_the_node(env):
    home, lp, laptop, jobs = env

    async def go():
        j = jobs.start("mac", "sleep 999", {"ref": "mac", "tool": "terminal", "args": {"command": "sleep 999"}}, "c")
        await asyncio.sleep(0.05)
        return j.id
    jid = lp.run(go)
    jobs.background(jid, "c")
    async def stop():
        return jobs.stop(jid, "user")   # on the loop, as agent.py's route runs it
    assert lp.run(stop) is True
    time.sleep(0.2)
    assert laptop.cancelled == ["sleep 999"]
    evt = json.loads((home / ".hermes-cloud" / "bg-events" / f"{jid}.json").read_text())
    assert evt["stopped_by"] == "user" and evt["completion_reason"] == "killed"


class FakeClient:
    """The plugin's socket calls, answered like agent.py's node_tool / node_job."""

    def __init__(self, lp, jobs):
        self.lp, self.jobs = lp, jobs

    def node_action(self, action, body):
        async def go():
            j = self.jobs.start(body.get("node"), body["command"], {"ref": body.get("node"), "tool": "terminal",
                                                                     "args": {"command": body["command"]}}, body.get("session_id"))
            return await self.jobs.wait(j.id, float(body["job_wait_s"]))
        assert body.get("job") is True and "background" not in body
        return self.lp.run(go)

    def call(self, method, path, body=None, timeout=30):
        parts = path.split("/")   # /nodes/jobs/<id>/<verb>
        jid, verb = parts[3], parts[4] if len(parts) > 4 else ""
        if verb == "wait":
            return 200, self.lp.run(self.jobs.wait(jid, float(body["wait_s"]), body.get("since")))
        if verb == "background":
            return 200, self.jobs.background(jid, body["chat"], body.get("why"))
        if verb == "stop":
            async def stop():
                return {"stopped": self.jobs.stop(jid, body["by"])}
            return 200, self.lp.run(stop)
        return 200, self.jobs.status(jid)

    @staticmethod
    def _err(payload, status):
        return f"{status} {payload}"


@pytest.fixture()
def plugin(env, monkeypatch):
    import hermes_cloud.hermes_plugin as hp
    _home, lp, _laptop, jobs = env
    fake = FakeClient(lp, jobs)
    monkeypatch.setattr(hp, "client", fake)
    monkeypatch.setattr(bg, "_ensure_thread", lambda: None)
    return hp


def test_send_now_yield_moves_a_laptop_command_to_the_background(env, plugin, monkeypatch):
    _home, lp, laptop, jobs = env
    asked = iter([False, False, True])
    monkeypatch.setattr(plugin, "_yield_requested", lambda: next(asked, True))
    res = plugin._node_run_job({"command": "pytest -x", "node": "mac", "session_id": "chat1"}, "chat1")
    assert res["status"] == "moved_to_background" and res["job"].startswith("nproc_")
    assert "sent a message" in res["note"] and bg._claims[res["job"]]["where"] == "computer"
    assert jobs.running()[0]["id"] == res["job"] and laptop.cancelled == []


def test_turn_stop_stops_the_running_laptop_command_and_keeps_backgrounded_ones(env, plugin, monkeypatch):
    """QA r3 #14/#29: the app's Stop on a computer turn left its node_run going as "1 running in background". Stop
    (Agent._close_chat_background -> NodeJobs.stop_chat) now ends the chat's command that was the turn's step, whether
    the sidecar sees the Stop first (still foreground) or the plugin noticed the interrupt first (moved by "stop"). A
    command started with background=true, another chat's, and one moved at its timeout keep running."""
    home, lp, laptop, jobs = env
    kept = plugin._node_run_job({"command": "server", "node": "mac", "background": True, "session_id": "chat1"}, "chat1")
    timed = plugin._node_run_job({"command": "long", "node": "mac", "timeout_s": 1, "session_id": "chat1"}, "chat1")
    other = plugin._node_run_job({"command": "other chat", "node": "mac", "background": True, "session_id": "chat2"}, "chat2")

    async def start_fg():   # the Stop reaches the sidecar while the step still polls: the job is in the foreground
        return jobs.start("mac", "loop 90", {"ref": "mac", "tool": "terminal", "args": {"command": "loop 90"}}, "chat1").id
    fg = lp.run(start_fg)
    monkeypatch.setattr(plugin, "_interrupted", lambda: True)   # the plugin notices the interrupt first
    moved = plugin._node_run_job({"command": "make all", "node": "mac", "session_id": "chat1"}, "chat1")
    # 2026-11-23 (owner): Send now and Stop end the step's laptop command at once, in the plugin, with the turn.
    assert moved["status"] == "interrupted" and "stopped" in moved["note"]

    async def stop():
        return jobs.stop_chat("chat1")
    assert set(lp.run(stop)) == {fg}                 # the sidecar's Stop still ends the one still in the foreground
    time.sleep(0.2)
    assert sorted(laptop.cancelled) == ["loop 90", "make all"]
    assert {r["id"] for r in jobs.running()} == {kept["job"], timed["job"], other["job"]}
    assert lp.run(jobs.wait(fg, 0.1))["error"]["code"] == "cancelled"


def test_timeout_and_background_flag(env, plugin):
    _home, lp, laptop, jobs = env
    res = plugin._node_run_job({"command": "long", "node": "mac", "timeout_s": 1, "session_id": "c"}, "c")
    assert res["status"] == "moved_to_background" and "1s limit" in res["note"]
    res = plugin._node_run_job({"command": "server", "node": "mac", "background": True, "session_id": "c"}, "c")
    assert res["status"] == "moved_to_background" and "Started in the background" in res["note"]
    assert {r["command"] for r in jobs.running()} == {"long", "server"}


def test_vixi_kill_is_listed_stopped_by_vixi_without_a_notice(env, plugin):
    home, lp, laptop, jobs = env
    res = plugin._node_run_job({"command": "tail -f log", "node": "mac", "background": True, "session_id": "c"}, "c")
    job = res["job"]
    out = plugin._node_process({"action": "kill", "id": job})
    assert out == {"stopped": True}
    time.sleep(0.2)
    assert laptop.cancelled == ["tail -f log"]
    bg._check_stops()   # the event file the sidecar wrote
    row = json.load(open(bg.finished_file()))[-1]
    assert row["id"] == job and row["stoppedBy"] == "vixi" and row["where"] == "computer"
    assert bg.pending_for("c") == 0
    assert plugin._node_process({"action": "kill", "id": "proc_123456"})["error"]["code"] == "invalid"


def test_background_job_survives_as_a_lost_notice_after_a_restart(env):
    """Jobs lived only in memory: after a sidecar restart the chat never heard about its background command."""
    home, lp, laptop, jobs = env

    async def start():
        bgj = jobs.start("dev-mac", "npm run build", {"ref": "dev-mac", "tool": "terminal", "args": {"command": "npm run build"}},
                         "chat1", node_label="Alex's Mac")
        fg = jobs.start("dev-mac", "ls", {"ref": "dev-mac", "tool": "terminal", "args": {"command": "ls"}}, "chat1")
        await asyncio.sleep(0.05)
        return bgj.id, fg.id
    bg_id, fg_id = lp.run(start)
    jobs.background(bg_id, "chat1")
    saved = {r["id"]: r for r in json.loads((home / ".hermes-cloud" / "node-jobs.json").read_text())["jobs"]}
    assert saved[bg_id]["state"] == "background" and saved[bg_id]["chat"] == "chat1" and saved[bg_id]["device"] == "dev-mac"
    assert saved[fg_id]["state"] == "running"
    bg.claim_node(bg_id, "chat1", "npm run build", "Alex's Mac")       # what the plugin did when it moved it

    again = node_jobs.NodeJobs(home, laptop.invoke)                    # the sidecar restarted
    assert again.lost == [bg_id] and not again.owns(bg_id)
    assert not (home / ".hermes-cloud" / "node-jobs.json").exists()
    evt = json.loads((home / ".hermes-cloud" / "bg-events" / f"{bg_id}.json").read_text())
    assert evt["completion_reason"] == "lost_on_restart" and evt["exit_code"] is None and evt["where"] == "computer"
    assert not (home / ".hermes-cloud" / "bg-events" / f"{fg_id}.json").exists()   # still in its step: the poll's 404 tells it
    bg._check_stops()                                                  # the gateway plugin takes the event
    assert bg.pending_for("chat1") == 1
    body = bg._pending["chat1"][0].body
    assert "Vixi restarted while it was running" in body and "may still be running on that computer" in body
    assert node_jobs.NodeJobs(home, laptop.invoke).lost == []          # reported once

    async def end():
        laptop.done.setdefault("ls", asyncio.Event()).set()
        return await jobs.wait(fg_id, 2)
    assert lp.run(end)["ok"] is True
    saved = json.loads((home / ".hermes-cloud" / "node-jobs.json").read_text())["jobs"]
    assert [r["id"] for r in saved] == [bg_id]                         # a finished job leaves the file


def test_wait_returns_the_output_since_the_last_offset(env):
    """QA r5 #10: /wait carries what the command printed since the caller's offset, so the step can show it live."""
    _home, lp, laptop, jobs = env

    async def go():
        j = jobs.start("mac", "build", {"ref": "mac", "tool": "terminal", "args": {"command": "build"}}, "c")
        first = await jobs.wait(j.id, 0.1)
        j.listen("stdout", "step 1\n"); j.listen("stderr", "warn\n")
        second = await jobs.wait(j.id, 0.05, first["offset"])
        third = await jobs.wait(j.id, 0.05, second["offset"])
        laptop.done.setdefault("build", asyncio.Event()).set()
        return first, second, third, await jobs.wait(j.id, 2, third["offset"])
    first, second, third, final = lp.run(go)
    assert first["output"] == {"stdout": "started build\n"} and first["offset"] == {"stdout": 14}
    assert second["output"] == {"stdout": "step 1\n", "stderr": "warn\n"}
    assert third["output"] == {} and third["running"]
    assert final["ok"] is True and "output" not in final


def test_node_run_reports_new_output_lines_to_the_running_call(env, plugin, monkeypatch):
    """QA r5 #10: the node_run tool row showed only a cursor. Each slice's new last line goes to the call's progress
    reporter (throttled to about 1/s) and the final result is unchanged."""
    slices = [{"running": True, "job": "nproc_abc123", "output": {"stdout": "a\nb\n"}, "offset": {"stdout": 4}},
              {"running": True, "job": "nproc_abc123", "output": {"stdout": "c\n"}, "offset": {"stdout": 6}},   # within 1 s
              {"running": True, "job": "nproc_abc123", "output": {}, "offset": {"stdout": 6}},
              {"running": True, "job": "nproc_abc123", "output": {"stderr": "oops\n"}, "offset": {"stdout": 6, "stderr": 5}},
              {"running": True, "job": "nproc_abc123", "output": {}, "offset": {"stdout": 6, "stderr": 5}}]
    final = {"ok": True, "result": {"exit_code": 0, "stdout": "a\nb\nc\n", "stderr": "oops\n"}}
    sent = []

    class Scripted:
        def node_action(self, action, body):
            return {"running": True, "job": "nproc_abc123", "output": {}, "offset": {}}

        def call(self, method, path, body=None, timeout=30):
            sent.append(body.get("since"))
            now[0] += 0.5   # each slice: 0.5 s
            return 200, (slices.pop(0) if slices else final)

    now = [0.0]
    monkeypatch.setattr(plugin, "client", Scripted())
    monkeypatch.setattr(plugin, "_interrupted", lambda: False)
    monkeypatch.setattr(plugin, "_yield_requested", lambda: False)
    seen = []
    res = plugin._node_run_job({"command": "make", "node": "mac"}, "c", clock=lambda: now[0],
                               progress=lambda *a: seen.append(a))
    assert res == {"ok": True, "result": {"exit_code": 0, "stdout": "a\nb\nc\n", "stderr": "oops\n"}}
    assert [m for _n, _t, m in seen] == ["b", "c", "oops"]
    assert sent[:2] == [{}, {"stdout": 4}]




def test_send_now_never_stops_the_persons_commands(env, plugin):
    """Owner 2026-11-25 (chat api_1795603617, three laptop servers killed 40 ms after a Send now): the tunnel's
    after-forward hook for POST /v1/runs/:id/interrupt must leave every job running; only the app's Stop closes any."""
    import types
    from hermes_cloud.agent import Agent
    _home, lp, laptop, jobs = env
    a = plugin._node_run_job({"command": "sam api", "node": "mac", "background": True, "session_id": "chat1"}, "chat1")
    calls: list = []
    me = types.SimpleNamespace(session_reporter=types.SimpleNamespace(after_api=lambda *x: None), node_jobs=jobs,
                               _close_chat_background=lambda r: calls.append(("close", r)),
                               _stop_chat_wakes=lambda r: calls.append(("wakes", r)))

    async def hook():
        Agent.after_forwarded(me, "POST", "/v1/runs/run_1/interrupt", 200)
        await asyncio.sleep(0.2)
    lp.run(hook)
    assert calls == []
    assert {r["id"] for r in jobs.running()} == {a["job"]}

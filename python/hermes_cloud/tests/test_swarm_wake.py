"""wake_me and send_to(root, wake=true) (docs/SWARM.md §14.5): the durable wakes table, every condition, the sidecar
starting a hidden [VIXI WAKE] continuation turn (409 retry, overdue at boot), nextCronFireAt for a sleeping instance."""
from __future__ import annotations

import asyncio
import json
import sqlite3
import time

import pytest

from hermes_cloud import activity
from hermes_cloud.hermes_plugin import swarm, swarm_events, swarm_store, swarm_wake
from hermes_cloud.swarm import store as st
from hermes_cloud.swarm.wake import WakeStep
from hermes_cloud.swarm.watcher import SwarmWatcher


def journal(home):
    db = sqlite3.connect(home / "vixi-events.sqlite")
    db.execute("CREATE TABLE IF NOT EXISTS events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, "
               "PRIMARY KEY(session, seq))")
    db.execute("CREATE TABLE IF NOT EXISTS runs (session TEXT PRIMARY KEY, run_id TEXT, state TEXT, updated REAL)")
    db.commit()
    return db


def set_run(db, session, run_id, state, updated=None):
    db.execute("INSERT OR REPLACE INTO runs VALUES (?,?,?,?)", (session, run_id, state, updated or time.time()))
    db.commit()


class Host:
    def __init__(self, home):
        self.home, self.started, self.status = home, [], 202
        self.jdb = journal(home)

    async def start_message(self, sid, body):
        self.started.append((sid, json.loads(body)["message"]))
        if self.status == 202:
            set_run(self.jdb, sid, f"chat_{len(self.started)}", "running")
            return 202, {"runId": f"chat_{len(self.started)}"}
        return self.status, {"error": {"code": "run_active"}}


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    store = st.Store(tmp_path / "swarm.db", emitter=swarm_events.Emitter(lambda *a: None))
    st.set_default(store)
    store.heartbeat([])                    # the gateway is up
    host = Host(tmp_path)
    clock = [time.time()]
    step = WakeStep(store, tmp_path, host.start_message, clock=lambda: clock[0])
    yield store, host, step, clock
    st.set_default(None)


def wake(params, **kw):
    kw.setdefault("session_id", "chat")
    return swarm_wake.call(params, **kw)


def run(coro):
    return asyncio.run(coro)


# ---------------------------------------------------------------------------------------------- the tool
def test_wake_me_writes_a_durable_row_and_tells_the_root_to_end_its_turn(env):
    store, *_ = env
    r = wake({"after_s": 30, "note": "check the build"})
    assert r["ok"] and r["wake_id"].startswith("w") and "End your turn" in r["next"] and r["due_at"].endswith("Z")
    assert "in 30 s" in r["when"]
    # durable: a fresh Store on the same file (another process, or after a restart) sees it
    other = swarm_store.Store(store.path, emitter=swarm_events.Emitter(lambda *a: None))
    (w,) = swarm_wake.pending(other)
    assert w["session_id"] == "chat" and w["note"] == "check the build" and w["due_at"] == pytest.approx(time.time() + 30, abs=5)
    assert w["run_id"] is None and store.runs_for("chat") == []   # no run card for a plain timed wake


def test_wake_me_validates(env):
    store, *_ = env
    assert wake({"note": "x"})["error"]["code"] == "invalid"                                   # no when
    assert wake({"after_s": 30})["error"]["code"] == "invalid"                                 # no note
    assert wake({"after_s": 30, "at": "2030-01-01T00:00:00Z", "note": "x"})["error"]["code"] == "invalid"
    assert wake({"at": "2001-01-01T00:00:00Z", "note": "x"})["error"]["code"] == "invalid"     # past
    assert wake({"at": "tomorrow", "note": "x"})["error"]["code"] == "invalid"
    assert wake({"on": {"member_done": ["sa_x"]}, "note": "x"})["error"]["code"] == "no_run"   # no helpers yet
    assert wake({"on": {"session_done": "chat"}, "note": "x"})["error"]["code"] == "invalid"   # this chat
    assert wake({"on": {"mail": {}, "process": "p"}, "note": "x"})["error"]["code"] == "invalid"  # one event
    at = wake({"at": "2030-01-01T09:00:00+01:00", "note": "x"})
    assert at["ok"] is False   # more than 7 days ahead
    for _ in range(swarm_wake.MAX_PENDING_PER_CHAT):
        assert wake({"after_s": 60, "note": "x"})["ok"]
    full = wake({"after_s": 60, "note": "x"})
    assert full["error"]["code"] == "too_many" and "cancel" in full["error"]["hint"]


def test_helpers_get_a_plain_refusal(env):
    store, *_ = env
    store.ensure_run("chat")
    store.record_child_start("chat", "sa_kid", child_session_id="kid", goal="Build")
    r = wake({"after_s": 30, "note": "x"}, session_id="kid")
    assert r["ok"] is False and "helpers use wait_for_message" in r["error"]["message"]
    assert swarm_wake.pending(store) == []


def test_cancel_one_or_all(env):
    store, *_ = env
    a = wake({"after_s": 60, "note": "a"})["wake_id"]
    wake({"after_s": 90, "note": "b"})
    wake({"after_s": 90, "note": "elsewhere"}, session_id="other")
    assert wake({"cancel": a})["cancelled"] == [a]
    assert [w["note"] for w in swarm_wake.pending(store, "chat")] == ["b"]
    assert wake({"cancel": "w9999"})["error"]["code"] == "not_found"
    assert len(wake({"cancel": "all"})["cancelled"]) == 1
    assert swarm_wake.pending(store, "chat") == [] and len(swarm_wake.pending(store, "other")) == 1


def test_root_waiting_is_set_and_cleared_when_the_store_has_set_waiting(env, monkeypatch):
    store, host, step, clock = env
    rid = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="Build the app")
    calls = []
    monkeypatch.setattr(store, "set_waiting", lambda run, member, w: calls.append((run, member, w)), raising=False)
    assert wake({"on": {"member_done": ["Build"]}, "note": "merge"})["ok"]     # goal prefix resolves to sa_a
    assert calls[-1][:2] == (rid, "root") and calls[-1][2]["kind"] == "event" and "sa_a" in calls[-1][2]["detail"]
    store.record_child_finish("sa_a", run_id=rid, status="completed", summary="built")
    assert run(step.step()) == 1
    assert calls[-1] == (rid, "root", None)


def test_pre_llm_call_lists_pending_wakes_for_the_root_only(env):
    store, *_ = env
    assert swarm_wake.pre_llm_call(session_id="chat") is None
    wake({"after_s": 600, "note": "check the build"})
    ctx = swarm_wake.pre_llm_call(session_id="chat")["context"]
    assert "check the build" in ctx and "cancel" in ctx
    store.ensure_run("chat")
    store.record_child_start("chat", "sa_kid", child_session_id="kid", goal="Build")
    assert swarm_wake.pre_llm_call(session_id="kid") is None


# ---------------------------------------------------------------------------------------------- firing
def test_timed_wake_fires_a_hidden_continuation_turn_once(env):
    store, host, step, clock = env
    wake({"after_s": 30, "note": "check the build"})
    assert run(step.step()) == 0 and host.started == []
    assert step.next_due == pytest.approx(clock[0] + 30, abs=2)
    clock[0] += 31
    assert run(step.step()) == 1
    (sid, text), = host.started
    assert sid == "chat" and text.startswith("[VIXI WAKE] check the build — it is time") and "not a message from the person" in text
    (row,) = store.conn().execute("SELECT status, chat_run_id FROM wakes").fetchall()
    assert tuple(row) == ("fired", "chat_1")
    set_run(host.jdb, "chat", "chat_1", "completed")
    assert run(step.step()) == 0 and len(host.started) == 1 and step.next_due is None


def test_busy_chat_is_skipped_then_409_retried(env):
    store, host, step, clock = env
    wake({"after_s": 5, "note": "n"})
    clock[0] += 6
    set_run(host.jdb, "chat", "r_user", "running")       # the person's own turn runs: never fire into it
    assert run(step.step()) == 0 and host.started == []
    set_run(host.jdb, "chat", "r_user", "completed")
    host.status = 409                                     # a race: the chat got busy between check and start
    assert run(step.step()) == 0 and len(host.started) == 1
    assert step.next_due == pytest.approx(clock[0] + 2, abs=0.1)
    assert run(step.step()) == 0 and len(host.started) == 1   # held for BUSY_RETRY_S
    host.status = 202
    clock[0] += 2.5
    assert run(step.step()) == 1 and len(host.started) == 2
    assert swarm_wake.pending(store) == []


def test_errors_back_off_and_persist(env):
    store, host, step, clock = env
    wake({"after_s": 5, "note": "n"})
    clock[0] += 6
    host.status = 502
    assert run(step.step()) == 0
    (w,) = swarm_wake.pending(store)
    assert w["tries"] == 1 and w["next_try"] == pytest.approx(clock[0] + 3, abs=0.1) and w["first_hit"]
    clock[0] += 1
    run(step.step())
    assert len(host.started) == 1
    host.status = 202
    clock[0] += 3
    assert run(step.step()) == 1


def test_member_done_board_item_mail_session_done_and_process(env, monkeypatch):
    store, host, step, clock = env
    rid = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="Build")
    store.record_child_start("chat", "sa_b", child_session_id="kb", goal="Test")
    store.add_items(rid, [{"title": "build"}], created_by="root")
    assert wake({"on": {"member_done": ["sa_a", "sa_b"]}, "note": "merge"})["ok"]
    assert run(step.step()) == 0
    store.record_child_finish("sa_a", run_id=rid, status="completed", summary="built it")
    assert run(step.step()) == 0                          # all of them, not any
    store.record_child_finish("sa_b", run_id=rid, status="failed", summary="tests red")
    assert run(step.step()) == 1
    text = host.started[-1][1]
    assert text.startswith('[VIXI WAKE] merge — helpers sa_a (done): built it (whole result: board_read(member="sa_a")); '
                           'sa_b (failed): tests red (whole result: board_read(member="sa_b")) finished')
    set_run(host.jdb, "chat", "x", "completed")

    assert wake({"on": {"board_item": {"id": "b1", "status": "done"}}, "note": "ship"})["ok"]
    assert run(step.step()) == 0
    store.claim(rid, "b1", caller="root")
    store.update_item(rid, "b1", caller="root", status="done", output="app.zip")
    assert run(step.step()) == 1 and "board item b1 is now done: app.zip" in host.started[-1][1]
    set_run(host.jdb, "chat", "x", "completed")

    assert wake({"on": {"mail": {"from": "sa_a"}}, "note": "read it"})["ok"]
    store.send(rid, "sa_b", "root", "not this one")
    assert run(step.step()) == 0
    store.send(rid, "sa_a", "root", "output is in ~/out")
    assert run(step.step()) == 1 and "a message from sa_a arrived: output is in ~/out" in host.started[-1][1]
    set_run(host.jdb, "chat", "x", "completed")

    set_run(host.jdb, "taxes", "t_old", "completed", updated=time.time() - 100)   # finished before the wake
    assert wake({"on": {"session_done": "taxes"}, "note": "compare"})["ok"]
    assert run(step.step()) == 0
    set_run(host.jdb, "taxes", "t_new", "running")
    assert run(step.step()) == 0
    set_run(host.jdb, "taxes", "t_new", "completed")
    assert run(step.step()) == 1 and "chat taxes finished its turn" in host.started[-1][1]
    set_run(host.jdb, "chat", "x", "completed")

    live = {"proc_1"}
    monkeypatch.setattr(step, "_live_processes", lambda: set(live))
    assert wake({"on": {"process": "proc_1"}, "note": "deploy"})["ok"]
    assert run(step.step()) == 0
    live.clear()
    assert run(step.step()) == 1 and "process proc_1 ended" in host.started[-1][1]
    assert swarm_wake.pending(store) == []


def test_event_with_a_deadline_fires_at_the_time_and_event_only_expires(env):
    store, host, step, clock = env
    store.ensure_run("chat")
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="Build")
    assert wake({"on": {"member_done": ["sa_a"]}, "after_s": 60, "note": "check on it"})["ok"]
    assert wake({"on": {"member_done": ["sa_a"]}, "note": "quiet"}, session_id="chat")["ok"]
    clock[0] += 61
    assert run(step.step()) == 1
    assert "time's up and it has not happened yet (when helper sa_a finishes)" in host.started[-1][1]
    set_run(host.jdb, "chat", "x", "completed")
    clock[0] += swarm_wake.EVENT_MAX_S
    assert run(step.step()) == 0
    assert store.conn().execute("SELECT status FROM wakes WHERE note='quiet'").fetchone()[0] == "expired"


def test_several_due_in_one_chat_make_one_turn(env):
    store, host, step, clock = env
    wake({"after_s": 5, "note": "one"})
    wake({"after_s": 6, "note": "two"})
    clock[0] += 7
    assert run(step.step()) == 1
    text = host.started[0][1]
    assert text.startswith("[VIXI WAKE] one — ") and "\nAlso: two — " in text


def test_overdue_wake_fires_at_boot_once_the_gateway_is_up(env, tmp_path):
    store, host, step, clock = env
    wake({"after_s": 5, "note": "after the nap"})
    store.kv_set("gateway", {"boot": "old"})
    with store.tx() as c:   # the last heartbeat is from before the instance slept
        c.execute("UPDATE kv SET updated_at=? WHERE key='gateway'", (time.time() - 3600,))
    # a fresh sidecar (new process after the wake): its watcher's first scan
    w = SwarmWatcher(st.Store(store.path, emitter=swarm_events.Emitter(lambda *a: None)), tmp_path, host.start_message)
    w.wakes.clock = lambda: time.time() + 10
    run(w.wakes.step())
    assert host.started == []                  # gateway not up yet: no failed try, no backoff
    store.heartbeat([])                        # the gateway's swarm thread starts (commits swarm.db: the loop wakes)
    run(w.scan())
    assert [s for s, _ in host.started] == ["chat"] and "after the nap" in host.started[0][1]


def test_watcher_loop_wakes_at_the_due_time_without_a_file_change(env, tmp_path):
    store, host, step, clock = env

    async def go():
        w = SwarmWatcher(store, tmp_path, host.start_message, poll_s=0.05)
        wake({"after_s": 5, "note": "soon"})
        with store.tx() as c:
            c.execute("UPDATE wakes SET due_at=?", (time.time() + 0.6,))
        task = asyncio.create_task(w.loop())
        t0 = time.time()
        while not host.started and time.time() - t0 < 5:
            await asyncio.sleep(0.05)
        task.cancel()
        return time.time() - t0
    took = run(go())
    assert host.started and host.started[0][1].startswith("[VIXI WAKE] soon") and took < 3


# ---------------------------------------------------------------------------------------------- send_to wake
def test_send_to_root_with_wake_starts_a_turn_once(env):
    store, host, step, clock = env
    rid = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="Build")
    r = swarm.call("send_to", {"to": "root", "text": "pick A or B?", "wake": True}, session_id="ka")
    assert r["ok"] and "woken" in r["note"]
    plain = swarm.call("send_to", {"to": "root", "text": "fyi"}, session_id="ka")
    assert "note" not in plain
    assert run(step.step()) == 1
    (sid, text), = host.started
    assert sid == "chat" and text.startswith("[VIXI WAKE] A helper needs you now — sa_a sent you: pick A or B?")
    set_run(host.jdb, "chat", "chat_1", "completed")
    assert run(step.step()) == 0               # marked woken: never a second turn for the same message
    # root asking a helper with wake=true: no flag (only helpers wake the root)
    swarm.call("send_to", {"to": "sa_a", "text": "A", "wake": True}, session_id="chat")
    rows = store.conn().execute("SELECT to_id, meta FROM messages ORDER BY id").fetchall()
    assert json.loads(rows[0][1])["wake"] is True and "woke" in json.loads(rows[0][1])
    assert "wake" not in json.loads(rows[-1][1] or "{}")
    _ = rid


def test_send_to_wake_waits_while_the_root_turn_runs(env):
    store, host, step, clock = env
    store.ensure_run("chat")
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="Build")
    set_run(host.jdb, "chat", "r1", "running")
    swarm.call("send_to", {"to": "root", "text": "need you", "wake": True}, session_id="ka")
    assert run(step.step()) == 0
    set_run(host.jdb, "chat", "r1", "completed")
    assert run(step.step()) == 1


# ---------------------------------------------------------------------------------------------- sleeping instance
def test_next_cron_fire_includes_the_next_timed_wake(env, tmp_path):
    store, *_ = env
    assert activity.next_cron_fire(tmp_path) is None
    wake({"after_s": 600, "note": "later"})
    wake({"after_s": 120, "note": "sooner"})
    store.ensure_run("chat")
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="Build")
    wake({"on": {"member_done": ["sa_a"]}, "note": "event only"})   # no time: nothing to wake the instance for
    got = activity.next_cron_fire(tmp_path)
    assert got == pytest.approx(time.time() + 120, abs=5)
    (tmp_path / "cron").mkdir()
    (tmp_path / "cron" / "jobs.json").write_text(json.dumps({"jobs": [{"next_run_at": time.time() + 60}]}))
    assert activity.next_cron_fire(tmp_path) == pytest.approx(time.time() + 60, abs=5)
    snap = activity.compute_snapshot(instance_id="i", home=tmp_path, state=activity.ActivityState(), health=None)
    assert snap["nextCronFireAt"]
    wake({"cancel": "all"})
    (tmp_path / "cron" / "jobs.json").unlink()
    assert activity.next_cron_fire(tmp_path) is None


def test_next_due_at_never_creates_the_db(tmp_path):
    assert swarm_wake.next_due_at(tmp_path / "swarm.db") is None
    assert not (tmp_path / "swarm.db").exists()


def test_prefix_is_hidden_everywhere_it_must_be():
    from pathlib import Path
    root = Path(__file__).resolve().parents[3]
    ts = (root / "packages/client/src/activity.ts").read_text(encoding="utf-8")
    assert "VIXI WAKE\\]" in ts
    from hermes_cloud.hermes_plugin import workspaces
    assert workspaces.is_internal("[VIXI WAKE] check the build — it is time")
    bg = (root / "images/hermes-user/patches/vixi_bg.py").read_text(encoding="utf-8")
    assert '"[VIXI WAKE]"' in bg and swarm_wake.PREFIX == "[VIXI WAKE]"


def test_snapshot_reports_wake_kind_and_live_vs_parked_helpers(env, tmp_path):
    """Activity snapshot fields for control's idle decision (docs/SWARM.md §14.5): nextWakeKind, helpers{live,parked}."""
    store, *_ = env
    snap = lambda: activity.compute_snapshot(instance_id="i", home=tmp_path, state=activity.ActivityState(), health=None)
    s = snap()
    assert s["nextCronFireAt"] is None and s["nextWakeKind"] is None and s["helpers"] == {"live": 0, "parked": 0}
    rid = store.ensure_run("chat")["id"]
    for mid in ("sa_live", "sa_mail", "sa_time", "sa_parent", "sa_slot"):
        store.record_child_start("chat", mid, child_session_id=f"k_{mid}", goal=mid)
    c = store.conn()
    if "waiting_on" not in {r[1] for r in c.execute("PRAGMA table_info(members)").fetchall()}:
        c.execute("ALTER TABLE members ADD COLUMN waiting_on TEXT")   # lane comms' column (swarm_store on lane/wire)
    for mid, kind in (("sa_mail", "mail"), ("sa_time", "time"), ("sa_parent", "children"), ("sa_slot", "slot")):
        with store.tx() as cx:
            cx.execute("UPDATE members SET waiting_on=? WHERE run_id=? AND id=?", (json.dumps({"kind": kind}), rid, mid))
    s = snap()
    assert s["helpers"] == {"live": 2, "parked": 3}      # sa_live + sa_slot work (or are about to); the rest wait
    store.record_child_finish("sa_live", run_id=rid, status="completed")
    store.record_child_finish("sa_slot", run_id=rid, status="completed")
    assert snap()["helpers"] == {"live": 0, "parked": 3}  # fully parked: may sleep
    wake({"after_s": 300, "note": "check"})
    s = snap()
    assert s["nextWakeKind"] == "wake_me" and s["nextCronFireAt"].endswith("Z")
    (tmp_path / "cron").mkdir()
    (tmp_path / "cron" / "jobs.json").write_text(json.dumps({"jobs": [{"next_run_at": time.time() + 60}]}))
    assert snap()["nextWakeKind"] == "cron"
    store.set_run_status(rid, "done")                    # a finished run's leftovers never count
    assert snap()["helpers"] == {"live": 0, "parked": 0}


# ---------------------------------------------------------------------------------------------- a wake that cannot start
class Payload(Host):
    """start_message answering a fixed status with a payload (the gateway's or the usage gate's)."""

    def __init__(self, home):
        super().__init__(home)
        self.payload = None

    async def start_message(self, sid, body):
        if self.status == 202:
            return await super().start_message(sid, body)
        self.started.append((sid, json.loads(body)["message"]))
        return self.status, self.payload


@pytest.fixture
def penv(env, tmp_path):
    store, _host, _step, clock = env
    host = Payload(tmp_path)
    step = WakeStep(store, tmp_path, host.start_message, clock=lambda: clock[0])
    return store, host, step, clock


@pytest.mark.parametrize("status", [400, 403, 404])
def test_a_wake_whose_chat_cannot_take_a_turn_fails_at_once(penv, status):
    """Review #8/#22: a deleted chat (404 session_not_found) or any refusal that will never change is final: the row is
    settled failed on the first try, not retried for 6 h with a past due time keeping the instance awake."""
    store, host, step, clock = penv
    wake({"after_s": 30, "note": "check the deploy"})
    clock[0] += 31
    host.status, host.payload = status, {"error": {"code": "session_not_found" if status == 404 else "invalid"}}
    assert run(step.step()) == 0
    (row,) = store.conn().execute("SELECT status, tries, reason FROM wakes").fetchall()
    assert row[0] == "failed" and row[1] == 0 and str(status) in row[2]
    clock[0] += 3600
    assert run(step.step()) == 0 and len(host.started) == 1 and step.next_due is None
    assert swarm_wake.snapshot_info(tmp_db(store))["next_due"] is None


def tmp_db(store):
    return store.path


def test_a_backing_off_wake_never_reports_a_past_fire_time(penv):
    """Review #8: while a wake backs off (gateway errors), the snapshot reports its next try, never the past due time
    (control reads nextCronFireAt <= now as due and would never let the instance sleep)."""
    store, host, step, clock = penv
    wake({"after_s": 30, "note": "n"})
    due = swarm_wake.pending(store)[0]["due_at"]
    clock[0] = due + 600                                    # the instance slept through it: fires 10 min late
    host.status, host.payload = 502, {"error": {"code": "upstream"}}
    run(step.step())
    (w,) = swarm_wake.pending(store)
    assert w["next_try"] == pytest.approx(clock[0] + 3, abs=0.1)
    got = swarm_wake.snapshot_info(store.path)["next_due"]
    assert got > due and got == pytest.approx(w["next_try"], abs=0.01)


def test_the_plan_limit_parks_a_wake_until_the_allowance_resets(penv):
    """Review #22: 429 plan_limit is not hammered every minute for 6 h: the wake waits for the reset (resetsAt), the
    snapshot reports that time (the instance may sleep until then), and it fires once the allowance is back."""
    store, host, step, clock = penv
    wake({"after_s": 30, "note": "check the price"})
    clock[0] += 31
    resets = clock[0] + 5 * 3600
    host.status = 429
    host.payload = {"error": {"code": "plan_limit", "message": "used up",
                              "details": {"resetsAt": activity.iso_z(resets)}}}
    assert run(step.step()) == 0
    (w,) = swarm_wake.pending(store)
    assert w["next_try"] == pytest.approx(resets, abs=1) and step.next_due == pytest.approx(resets, abs=1)
    assert swarm_wake.snapshot_info(store.path)["next_due"] == pytest.approx(resets, abs=1)
    for _ in range(3):
        clock[0] += 600
        run(step.step())
    assert len(host.started) == 1                           # not one more try before the reset
    clock[0] = resets + 1
    host.status = 202
    assert run(step.step()) == 1 and swarm_wake.pending(store) == []


def test_the_plan_limit_without_a_reset_time_waits_for_midnight_utc(penv):
    store, host, step, clock = penv
    wake({"after_s": 30, "note": "n"})
    clock[0] += 31
    host.status, host.payload = 429, {"error": {"code": "plan_limit"}}
    run(step.step())
    (w,) = swarm_wake.pending(store)
    midnight = (int(clock[0] // 86400) + 1) * 86400
    assert w["next_try"] == pytest.approx(midnight, abs=1)


def test_expired_and_given_up_wakes_clear_the_roots_waiting(penv):
    """Review #25: the root member stops showing what a dropped wake waited for (and the run card hears it)."""
    store, host, step, clock = penv
    rid = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="Build")
    root = lambda: store.get_member(rid, "root")["waiting_on"]
    assert wake({"on": {"member_done": ["sa_a"]}, "note": "merge"})["ok"]
    assert root()["kind"] == "event"
    emitted = []
    orig = store.emit_run
    store.emit_run = lambda run_, **kw: emitted.append(kw.get("member")) or orig(run_, **kw)
    clock[0] += swarm_wake.EVENT_MAX_S + 1
    assert run(step.step()) == 0
    assert store.conn().execute("SELECT status FROM wakes").fetchone()[0] == "expired"
    assert root() is None and any(m and m["id"] == "root" for m in emitted)
    assert wake({"after_s": 30, "note": "check"})["ok"] and root()["kind"] == "time"
    clock[0] += 31
    host.status, host.payload = 500, {"error": {"code": "upstream"}}
    run(step.step())
    clock[0] += step_give_up() + 100
    run(step.step())
    assert store.conn().execute("SELECT status FROM wakes WHERE note='check'").fetchone()[0] == "failed"
    assert root() is None


def step_give_up():
    from hermes_cloud.swarm import wake as wake_mod
    return wake_mod.GIVE_UP_S


# ---------------------------------------------------------------------------------------------- stop / restart
def test_stopping_a_run_cancels_its_wakes(env, tmp_path, monkeypatch):
    """Review #20: the person's Stop on the run (and the plan-limit stop, the same SwarmHTTP.stop) cancels the run's
    wakes: no '[VIXI WAKE] … helpers sa_a (stopped); sa_b (stopped) finished … Carry on' turn right after the Stop,
    and no timed one an hour later."""
    from hermes_cloud.swarm import http as swarm_http
    store, host, step, clock = env
    monkeypatch.setattr(swarm_http, "CONTROL_WAIT_S", 0.05)
    api = swarm_http.SwarmHTTP(tmp_path, start_message=host.start_message, store=store)
    rid = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="Build", background=True)
    store.record_child_start("chat", "sa_b", child_session_id="kb", goal="Test", background=True)
    assert wake({"on": {"member_done": ["sa_a", "sa_b"]}, "note": "merge and deploy"})["ok"]
    assert wake({"after_s": 3600, "note": "check again"})["ok"]
    wake({"after_s": 60, "note": "another chat"}, session_id="other")
    run(api.stop(rid, None))
    rows = dict(store.conn().execute("SELECT note, status FROM wakes").fetchall())
    assert rows == {"merge and deploy": "cancelled", "check again": "cancelled", "another chat": "pending"}
    assert store.get_member(rid, "root")["waiting_on"] is None
    clock[0] += 4000
    assert run(step.step()) == 0 or all(s != "chat" for s, _ in host.started)
    assert [s for s, _ in host.started] == ["other"]


def test_a_stopped_run_never_fires_its_event_wakes(env):
    """Review #20 safety net: a run that ended 'stopped' (whatever stopped it) never gets a member_done / board_item /
    mail wake-up telling the root to carry on."""
    store, host, step, clock = env
    rid = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="Build")
    store.add_items(rid, [{"title": "build"}], created_by="root")
    assert wake({"on": {"member_done": ["sa_a"]}, "note": "merge"})["ok"]
    assert wake({"on": {"board_item": {"id": "b1"}}, "note": "ship"})["ok"]
    store.request_stop(rid, None)
    store.record_child_finish("sa_a", run_id=rid, status="interrupted")
    store.set_run_status(rid, "stopped")
    assert run(step.step()) == 0 and host.started == []
    assert {r[0] for r in store.conn().execute("SELECT status FROM wakes").fetchall()} == {"cancelled"}


def test_a_helper_the_person_stopped_is_not_work_to_carry_on(env):
    """Lead (a) / review #20: one helper stopped by the person (its own Stop) ends 'stopped'. A wake on it alone is
    dropped; with others it fires, names it as stopped by the person and never says to carry on with it."""
    store, host, step, clock = env
    rid = store.ensure_run("chat")["id"]
    for mid in ("sa_a", "sa_b", "sa_c"):
        store.record_child_start("chat", mid, child_session_id=f"k{mid}", goal=mid, background=True)
    assert wake({"on": {"member_done": ["sa_a"]}, "note": "use a"})["ok"]
    assert wake({"on": {"member_done": ["sa_b", "sa_c"]}, "note": "merge b and c"})["ok"]
    for mid in ("sa_a", "sa_b"):
        store.request_stop(rid, mid)
        store.record_child_finish(mid, run_id=rid, status="interrupted")   # upstream's word for an interrupt
    assert store.get_member(rid, "sa_a")["status"] == "stopped"
    assert run(step.step()) == 0 and host.started == []
    assert store.conn().execute("SELECT status FROM wakes WHERE note='use a'").fetchone()[0] == "cancelled"
    store.record_child_finish("sa_c", run_id=rid, status="completed", summary="tested")
    assert run(step.step()) == 1
    text = host.started[-1][1]
    assert "sa_b (stopped by the person)" in text and "sa_c (done): tested" in text
    assert "The person stopped sa_b: do not start it again" in text and "Carry on with the task" not in text


def test_member_done_follows_the_resume_chain_after_a_restart(env, tmp_path):
    """Review #23: a restart interrupts sa_a; auto-resume re-dispatches it as sa_b (resume_of=sa_a). The wake on sa_a
    waits for sa_b instead of firing 'sa_a (interrupted) finished' while the work goes on."""
    store, host, step, clock = env
    rid = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="Build", background=True)
    assert wake({"on": {"member_done": ["sa_a"]}, "note": "merge"})["ok"]
    store.reconcile_boot("new-boot")
    assert store.get_member(rid, "sa_a")["status"] == "interrupted" and store.get_run(rid)["status"] == "interrupted"
    assert run(step.step()) == 0                         # the watcher will resume it: not finished
    w = SwarmWatcher(store, tmp_path, host.start_message)
    w.wakes = step
    run(w.resume_step())                                 # [VIXI RESUME] turn
    assert host.started and host.started[-1][1].startswith("[VIXI RESUME]")
    store.record_child_start("chat", "sa_b", child_session_id="kb", goal="Build", background=True, resume_of="sa_a")
    set_run(host.jdb, "chat", "chat_1", "completed")      # the resume turn ended; sa_b works on
    assert run(step.step()) == 0
    store.record_child_finish("sa_b", run_id=rid, status="completed", summary="built")
    assert run(step.step()) == 1 and "sa_a (done, resumed as sa_b): built" in host.started[-1][1]


def test_member_done_counts_an_interrupted_helper_once_nothing_will_resume_it(env, tmp_path):
    store, host, step, clock = env
    rid = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="Build", background=True)
    assert wake({"on": {"member_done": ["sa_a"]}, "note": "merge"})["ok"]
    store.reconcile_boot("new-boot")
    with store.tx() as c:   # both automatic resume tries were used up
        c.execute("UPDATE runs SET resume_attempts=2, resumed_at=? WHERE id=?", (time.time(), rid))
    assert run(step.step()) == 1 and "sa_a (interrupted)" in host.started[-1][1]
    # a run that never auto-resumes (foreground helpers): interrupted is finished at once, as §14.5 says
    set_run(host.jdb, "chat", "x", "completed")
    rid2 = store.ensure_run("chat2")["id"]
    store.record_child_start("chat2", "sa_x", child_session_id="kx", goal="Look", background=False)
    assert wake({"on": {"member_done": ["sa_x"]}, "note": "look"}, session_id="chat2")["ok"]
    store.reconcile_boot("newer-boot")
    assert not store.get_run(rid2)["auto_resume"]
    assert run(step.step()) == 1 and "sa_x (interrupted)" in host.started[-1][1]


def test_parked_helpers_deadlines_are_in_next_cron_fire_at(env, tmp_path):
    """Review #24: a helper parked in wait_for_message(until=+20 min) (or an ask_user timeout) must be woken at its
    deadline when the instance hibernates: the earliest parked deadline is nextCronFireAt (kind wake_me). A deadline
    long past (a parked row nobody wakes any more) never reads as 'due now' forever."""
    store, *_ = env
    snap = lambda: activity.compute_snapshot(instance_id="i", home=tmp_path, state=activity.ActivityState(), health=None)
    rid = store.ensure_run("chat")["id"]
    for mid in ("sa_wait", "sa_ask", "sa_old", "sa_open"):
        store.record_child_start("chat", mid, child_session_id=f"k_{mid}", goal=mid)
    now = time.time()
    store.set_waiting(rid, "sa_wait", {"kind": "mail", "until": now + 1200, "detail": "sa_build"}, status="waiting")
    store.set_waiting(rid, "sa_ask", {"kind": "answer", "until": now + 600, "detail": "which plan?"}, status="waiting")
    store.set_waiting(rid, "sa_old", {"kind": "time", "until": now - 3600, "detail": "stuck"}, status="waiting")
    store.set_waiting(rid, "sa_open", {"kind": "mail", "detail": "anyone"}, status="waiting")
    s = snap()
    assert s["helpers"] == {"live": 0, "parked": 4}
    assert s["nextWakeKind"] == "wake_me"
    assert activity.parse_ts(s["nextCronFireAt"]) == pytest.approx(now + 600, abs=1)
    assert wake({"after_s": 300, "note": "check"})["ok"]          # an earlier timed wake still wins
    assert activity.parse_ts(snap()["nextCronFireAt"]) == pytest.approx(now + 300, abs=2)
    store.set_run_status(rid, "stopped")
    with store.tx() as c:
        c.execute("UPDATE wakes SET status='cancelled'")
    assert snap()["nextCronFireAt"] is None                      # a closed run's leftovers never count


# ---------------------------------------------------------------------------------------------- one continuation
def test_wake_me_refuses_to_wait_for_a_whole_background_batch(env, monkeypatch):
    """Review #35: a background delegate_task batch already reports back by itself ([ASYNC DELEGATION BATCH COMPLETE]
    then the merge turn). wake_me(member_done) over all of it would start a second, racing continuation."""
    store, host, step, clock = env
    rid = store.ensure_run("chat")["id"]
    for mid in ("sa_a", "sa_b", "sa_c"):
        store.record_child_start("chat", mid, child_session_id=f"k{mid}", goal=mid, background=True)
    batches = {rid: [[("sa_a", False), ("sa_b", False)], [("sa_c", False)]]}
    monkeypatch.setattr(swarm_wake, "_batches", lambda run: batches.get(run, []))
    out = wake({"on": {"member_done": ["sa_a", "sa_b"]}, "note": "merge"})
    assert not out["ok"] and out["error"]["code"] == "reports_back_by_itself"
    assert "sa_a, sa_b" in out["error"]["message"] and "some helpers" in out["error"]["hint"]
    assert not wake({"on": {"member_done": ["sa_c"]}, "after_s": 3600, "note": "x"})["ok"]
    batches[rid][0][0] = ("sa_a", True)      # sa_a finished: waiting for sa_b alone is the whole rest of its batch
    assert not wake({"on": {"member_done": ["sa_b"]}, "note": "merge"})["ok"]
    assert swarm_wake.pending(store) == []
    batches[rid][0][0] = ("sa_a", False)
    out = wake({"on": {"member_done": ["sa_a"]}, "note": "start the report from a"})   # some helpers early: fine
    assert out["ok"]
    assert swarm_wake.pending(store)[0]["cond"]["batches"] == [["sa_a", "sa_b"]]


def test_a_member_done_wake_whose_batch_already_reported_back_is_dropped(env, monkeypatch):
    """Review #35, the race wake_me cannot see coming: wake on sa_a (to act early); sa_b finishes first, then sa_a, so
    the batch completes with it and its own result turn follows. The wake is not a second continuation."""
    store, host, step, clock = env
    rid = store.ensure_run("chat")["id"]
    for mid in ("sa_a", "sa_b", "sa_c", "sa_d"):
        store.record_child_start("chat", mid, child_session_id=f"k{mid}", goal=mid, background=True)
    monkeypatch.setattr(swarm_wake, "_batches", lambda run: [[("sa_a", False), ("sa_b", False)],
                                                             [("sa_c", False), ("sa_d", False)]])
    assert wake({"on": {"member_done": ["sa_a"]}, "note": "start from a"})["ok"]
    assert wake({"on": {"member_done": ["sa_c"]}, "note": "start from c"})["ok"]
    store.record_child_finish("sa_b", run_id=rid, status="completed", summary="b")
    store.record_child_finish("sa_a", run_id=rid, status="completed", summary="a")
    store.record_child_finish("sa_c", run_id=rid, status="completed", summary="c")   # sa_d still works: act early
    assert run(step.step()) == 1
    assert "start from c" in host.started[-1][1] and "start from a" not in host.started[-1][1]
    rows = dict(store.conn().execute("SELECT note, status FROM wakes").fetchall())
    assert rows == {"start from a": "cancelled", "start from c": "fired"}


def test_wake_me_refuses_a_process_that_reports_back_by_itself(env, monkeypatch):
    import sys
    import types
    store, *_ = env
    sessions = {"proc_n": types.SimpleNamespace(notify_on_complete=True),
                "proc_q": types.SimpleNamespace(notify_on_complete=False)}
    reg = types.ModuleType("tools.process_registry")
    reg.process_registry = types.SimpleNamespace(get=sessions.get)
    monkeypatch.setitem(sys.modules, "tools", types.ModuleType("tools"))
    monkeypatch.setitem(sys.modules, "tools.process_registry", reg)
    out = wake({"on": {"process": "proc_n"}, "note": "check the build"})
    assert not out["ok"] and out["error"]["code"] == "reports_back_by_itself"
    assert wake({"on": {"process": "proc_q"}, "note": "check the build"})["ok"]


def test_a_helper_the_person_stopped_stays_stopped_through_a_restart(env, tmp_path):
    """Lead (a): the person stops sa_a (and with it its own helper sa_a1); a restart then cuts the gateway before the
    interrupt landed. Both end 'stopped' (never 'interrupted'), the automatic resume does not re-dispatch them, and a
    member_done wake on sa_a is dropped instead of saying 'carry on'."""
    store, host, step, clock = env
    rid = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="Build", background=True)
    store.record_child_start("ka", "sa_a1", child_session_id="ka1", goal="Lint")
    store.record_child_start("chat", "sa_b", child_session_id="kb", goal="Test", background=True)
    assert store.get_member(rid, "sa_a1")["parent_id"] == "sa_a"
    assert wake({"on": {"member_done": ["sa_a"]}, "note": "use a"})["ok"]
    assert set(store.request_stop(rid, "sa_a")) == {"sa_a", "sa_a1"}
    store.reconcile_boot("new-boot")
    got = {m: store.get_member(rid, m)["status"] for m in ("sa_a", "sa_a1", "sa_b")}
    assert got == {"sa_a": "stopped", "sa_a1": "stopped", "sa_b": "interrupted"}
    w = SwarmWatcher(store, tmp_path, host.start_message)
    w.wakes = step
    run(w.resume_step())
    resume = [t for _, t in host.started if t.startswith("[VIXI RESUME]")]
    assert len(resume) == 1 and "sa_b" in resume[0] and "sa_a" not in resume[0].replace("sa_b", "")
    assert run(step.step()) == 0
    assert store.conn().execute("SELECT status FROM wakes").fetchone()[0] == "cancelled"


# ---------------------------------------------------------------------------------------------- third review (ifix2-wake)
@pytest.mark.parametrize("fail", ["504", "plan_limit"])
def test_an_event_wake_whose_event_lapsed_after_a_failed_try_never_keeps_the_instance_awake(penv, fail):
    """#3 of the third review: a mail wake fails to start once (a 504, or parked by the plan limit), then a later turn
    reads the mail. It goes back to plain waiting (no past retry time reported as due: the instance may sleep) and
    expires after its 24 h like any event-only wake, instead of staying pending forever."""
    store, host, step, clock = penv
    rid = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="Build", background=True)
    assert wake({"on": {"mail": {}}, "note": "read it"})["ok"]
    store.send(rid, "sa_a", "root", "output is in ~/out")
    if fail == "504":
        host.status, host.payload = 504, {"error": {"code": "timeout"}}
    else:
        host.status = 429
        host.payload = {"error": {"code": "plan_limit", "details": {"resetsAt": activity.iso_z(clock[0] + 8 * 3600)}}}
    assert run(step.step()) == 0 and len(host.started) == 1
    (w,) = swarm_wake.pending(store)
    assert w["next_try"] is not None
    store.conn().execute("UPDATE messages SET read_at=? WHERE to_id='root'", (clock[0] + 1,))   # the late turn read it
    store.conn().commit()
    clock[0] += 3600
    assert run(step.step()) == 0 and len(host.started) == 1
    (w,) = swarm_wake.pending(store)
    assert w["next_try"] is None and w["first_hit"] is None
    assert swarm_wake.snapshot_info(store.path)["retry_at"] == []
    assert activity.next_fire(store.path.parent, now=clock[0]) == (None, None)
    clock[0] += swarm_wake.EVENT_MAX_S
    assert run(step.step()) == 0 and len(host.started) == 1
    assert store.conn().execute("SELECT status FROM wakes").fetchone()[0] == "expired"


def test_a_stale_event_retry_time_is_not_reported_as_due(penv):
    """#3 of the third review, the snapshot side: an event-only wake's retry time is reported while it is fresh, and
    one more than PARKED_STALE_S past (nobody retries it) never reads as due now."""
    store, host, step, clock = penv
    store.ensure_run("chat")
    assert wake({"on": {"mail": {}}, "note": "n"})["ok"]
    now = time.time()
    store.conn().execute("UPDATE wakes SET next_try=?, first_hit=?, tries=1", (now + 30, now))
    store.conn().commit()
    assert activity.next_fire(store.path.parent, now=now) == (pytest.approx(now + 30), "wake_me")
    store.conn().execute("UPDATE wakes SET next_try=?", (now - 2 * activity.PARKED_STALE_S,))
    store.conn().commit()
    assert activity.next_fire(store.path.parent, now=now) == (None, None)


def test_a_plan_limit_park_does_not_count_toward_giving_up(penv):
    """#6 of the third review: a 16 h park, then the first try after the reset gets another plan_limit (control's
    window has not rolled yet) or a 5xx while the instance comes up. The wake keeps its place: a new resetsAt re-parks
    it, a resetsAt already past is looked at again in minutes, and the 6 h give-up starts at the first failure after
    the allowance is back."""
    from hermes_cloud.swarm import wake as wake_mod
    store, host, step, clock = penv
    assert wake({"after_s": 30, "note": "remind me about the invoice"})["ok"]
    clock[0] += 31
    resets = clock[0] + 16 * 3600
    host.status = 429
    host.payload = {"error": {"code": "plan_limit", "details": {"resetsAt": activity.iso_z(resets)}}}
    run(step.step())
    (w,) = swarm_wake.pending(store)
    assert w["next_try"] == pytest.approx(resets, abs=1) and w["first_hit"] is None
    clock[0] = resets + 1                                   # control still says reached, with the old resetsAt
    run(step.step())
    (w,) = swarm_wake.pending(store)
    assert w["next_try"] == pytest.approx(clock[0] + wake_mod.PLAN_LIMIT_RECHECK_S, abs=1)   # not the next midnight
    resets2 = clock[0] + 20 * 3600                          # a new window: used up again
    host.payload = {"error": {"code": "plan_limit", "details": {"resetsAt": activity.iso_z(resets2)}}}
    clock[0] = w["next_try"] + 1
    run(step.step())
    (w,) = swarm_wake.pending(store)
    assert w["next_try"] == pytest.approx(resets2, abs=1) and w["first_hit"] is None
    clock[0] = resets2 + 1                                  # back, but the gateway is still coming up
    host.status, host.payload = 502, {"error": {"code": "upstream"}}
    run(step.step())
    (w,) = swarm_wake.pending(store)
    assert w["first_hit"] == pytest.approx(clock[0], abs=1) and w["next_try"] == pytest.approx(clock[0] + 3, abs=1)
    clock[0] += 4
    host.status = 202
    assert run(step.step()) == 1 and swarm_wake.pending(store) == []
    assert store.conn().execute("SELECT status FROM wakes").fetchone()[0] == "fired"


def test_a_run_stop_cancels_its_wakes_before_helpers_can_end_and_fire_one(env, tmp_path, monkeypatch):
    """#4 of the third review: while SwarmHTTP.stop waits on the gateway and the remote stops, helpers end 'stopped'
    and the watcher keeps ticking with the run still running. A member_done wake must not fire a '[VIXI WAKE] … Take
    the next step' turn in that window: the run's wakes are cancelled before anything else."""
    from hermes_cloud.swarm import http as swarm_http
    store, host, step, clock = env
    monkeypatch.setattr(swarm_http, "CONTROL_WAIT_S", 0.05)
    rid = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="Build", background=True)
    store.record_child_start("chat", "sa_b", child_session_id="kb", goal="Test", background=True)
    store.record_child_finish("sa_a", run_id=rid, status="completed", summary="built")
    assert wake({"on": {"member_done": ["sa_a", "sa_b"]}, "note": "merge and deploy"})["ok"]
    seen = []

    async def remote_stop(mid, notice):         # a laptop helper: one relay round trip per member
        store.record_child_finish(mid, run_id=rid, status="interrupted")
        seen.append((store.get_run(rid)["status"], await step.step()))

    api = swarm_http.SwarmHTTP(tmp_path, start_message=host.start_message, store=store, remote_stop=remote_stop)
    run(api.stop(rid, None))
    assert seen and seen[0][0] != "stopped" and host.started == []
    assert store.conn().execute("SELECT status, reason FROM wakes").fetchone()[:] == ("cancelled", "stopped by the person")


def test_a_mail_wake_ignores_the_automatic_finished_notice(env):
    """#5 of the third review: the 'Finished (…)' notice a helper's end sends root is not mail. (a) The person stops
    sa_b: a mail wake from sa_b is cancelled, never '… Finished (stopped) … Carry on'. (b) mail:{} does not fire on a
    helper's end (its batch reports back by itself), only on a message a helper wrote; a mail wake from a helper that
    ended without writing is cancelled."""
    from hermes_cloud.hermes_plugin import swarm_a2
    store, host, step, clock = env
    rid = store.ensure_run("chat")["id"]
    for mid in ("sa_a", "sa_b", "sa_c", "sa_d"):
        store.record_child_start("chat", mid, child_session_id=f"k{mid}", goal=mid, background=True)
    assert wake({"on": {"mail": {"from": "sa_b"}}, "note": "use b's answer"})["ok"]
    assert wake({"on": {"mail": {}}, "note": "any news"})["ok"]
    assert wake({"on": {"mail": {"from": "sa_d"}}, "note": "use d's answer"})["ok"]
    store.request_stop(rid, "sa_b")
    swarm_a2.record_child_finish("sa_b", status="interrupted", summary="was halfway")
    swarm_a2.record_child_finish("sa_a", status="completed", summary="a done")
    swarm_a2.record_child_finish("sa_d", status="completed", summary="d done")
    assert run(step.step()) == 0 and host.started == []
    rows = {r[0]: (r[1], r[2]) for r in store.conn().execute("SELECT note, status, reason FROM wakes")}
    assert rows["use b's answer"] == ("cancelled", "the person stopped sa_b")
    assert rows["use d's answer"][0] == "cancelled" and rows["any news"][0] == "pending"
    store.send(rid, "sa_c", "root", "found the bug")
    assert run(step.step()) == 1
    assert "a message from sa_c arrived: found the bug" in host.started[-1][1]

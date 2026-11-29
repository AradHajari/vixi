"""swarm.db store (docs/SWARM.md §2, §9): CAS, claim races, deps, cross-connection wait, offload, lineage, budget,
boot reconciliation."""
from __future__ import annotations

import json
import threading
import time

import pytest

from hermes_cloud.swarm import store as st
from hermes_cloud.hermes_plugin import swarm_events


class Capture:
    def __init__(self):
        self.events = []

    def __call__(self, session, name, payload):
        self.events.append((session, name, json.loads(json.dumps(payload, default=str))))

    def names(self):
        return [n for _, n, _ in self.events]


@pytest.fixture
def cap():
    return Capture()


@pytest.fixture
def s(tmp_path, cap):
    return st.Store(tmp_path / "swarm.db", emitter=swarm_events.Emitter(cap))


def test_ensure_run_creates_once_with_root_member(s, cap):
    a = s.ensure_run("chat1", title="Test my app")
    b = s.ensure_run("chat1")
    assert a["id"] == b["id"] and a["id"].startswith("run_") and len(a["id"]) == 16
    assert [m["id"] for m in s.members(a["id"])] == ["root"]
    assert cap.events[0][0] == "chat1" and cap.events[0][1] == "swarm.run"
    assert cap.events[0][2]["members_count"] == 0
    s.set_run_status(a["id"], "done")
    assert s.ensure_run("chat1")["id"] != a["id"]          # a finished run is never reused


def test_board_cas_conflict_and_owner_rule(s):
    run = s.ensure_run("c")["id"]
    (it,) = s.add_items(run, [{"title": "Build the app"}], created_by="root")
    assert it["id"] == "b1" and it["version"] == 1 and it["status"] == "todo"
    up = s.update_item(run, "b1", caller="root", status="doing", version=1)
    assert up["version"] == 2 and up["owner"] == "root"
    with pytest.raises(st.SwarmError) as e:
        s.update_item(run, "b1", caller="root", status="done", version=1)
    assert e.value.code == "conflict" and e.value.data["item"]["version"] == 2
    with pytest.raises(st.SwarmError) as e:
        s.update_item(run, "b1", caller="sa_x", status="done")
    assert e.value.code == "not_owner"
    done = s.update_item(run, "b1", caller="root", status="done", output={"ok": True}, note="shipped")
    assert done["output"] == {"ok": True} and done["notes"][0]["text"] == "shipped"


def test_claim_respects_deps_and_reservations(s):
    run = s.ensure_run("c")["id"]
    s.add_items(run, [{"title": "build"}, {"title": "test", "deps": ["b1"]}, {"title": "mine", "owner": "sa_b"}],
                created_by="root")
    with pytest.raises(st.SwarmError) as e:
        s.claim(run, "b2", caller="sa_a")
    assert e.value.code == "deps_pending" and e.value.data["pending"] == ["b1"]
    with pytest.raises(st.SwarmError) as e:
        s.claim(run, "b3", caller="sa_a")
    assert e.value.code == "taken"
    assert s.claim(run, "b3", caller="sa_b")["owner"] == "sa_b"
    s.claim(run, "b1", caller="sa_a")
    s.update_item(run, "b1", caller="sa_a", status="done")
    assert s.claim(run, "b2", caller="sa_a")["status"] == "claimed"
    with pytest.raises(st.SwarmError):
        s.add_items(run, [{"title": "x", "deps": ["b99"]}], created_by="root")


def test_two_threads_racing_for_one_item_only_one_wins(tmp_path):
    path = tmp_path / "swarm.db"
    s0 = st.Store(path, emitter=swarm_events.Emitter(lambda *a: None))
    run = s0.ensure_run("c")["id"]
    s0.add_items(run, [{"title": f"t{i}"} for i in range(20)], created_by="root")
    wins: dict[str, list[str]] = {"a": [], "b": []}
    barrier = threading.Barrier(2)

    def worker(name):
        s = st.Store(path, emitter=swarm_events.Emitter(lambda *a: None))   # own connection(s), like two processes
        barrier.wait()
        for i in range(1, 21):
            try:
                s.claim(run, f"b{i}", caller=name)
                wins[name].append(f"b{i}")
            except st.SwarmError as e:
                assert e.code == "taken"
    ts = [threading.Thread(target=worker, args=(n,)) for n in ("a", "b")]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert sorted(wins["a"] + wins["b"], key=lambda x: int(x[1:])) == [f"b{i}" for i in range(1, 21)]
    assert not set(wins["a"]) & set(wins["b"])


def test_board_is_bounded(s, monkeypatch):
    from hermes_cloud.hermes_plugin import swarm_store
    monkeypatch.setattr(swarm_store, "MAX_BOARD_ITEMS", 3)
    run = s.ensure_run("c")["id"]
    s.add_items(run, [{"title": "a"}, {"title": "b"}], created_by="root")
    with pytest.raises(st.SwarmError) as e:
        s.add_items(run, [{"title": "c"}, {"title": "d"}], created_by="root")
    assert e.value.code == "board_full"


def test_wait_wakes_on_a_message_from_another_connection(tmp_path):
    path = tmp_path / "swarm.db"
    gw = st.Store(path, emitter=swarm_events.Emitter(lambda *a: None))
    side = st.Store(path, emitter=swarm_events.Emitter(lambda *a: None))   # a second process, in effect
    run = gw.ensure_run("c")["id"]
    gw.record_child_start("c", "sa_pc", child_session_id="child-pc", goal="Test on the PC")
    gw.record_child_start("c", "sa_mac", child_session_id="child-mac", goal="Build on the Mac")
    got = {}

    def waiter():
        t0 = time.monotonic()
        got["r"] = gw.wait(run, "sa_pc", timeout_s=5, from_id="sa_mac")
        got["dt"] = time.monotonic() - t0
    t = threading.Thread(target=waiter)
    t.start()
    time.sleep(0.4)
    assert gw.get_member(run, "sa_pc")["status"] == "waiting"
    side.send(run, "sa_root_noise", "sa_pc", "unrelated", resolve=False)   # filtered out by from
    side.send(run, "sa_mac", "sa_pc", "build ready")
    t.join(5)
    assert [m["body"] for m in got["r"]["messages"]] == ["build ready"] and got["dt"] < 2
    assert gw.get_member(run, "sa_pc")["status"] == "running"
    assert gw.wait(run, "sa_pc", timeout_s=0.3, from_id="sa_mac")["timed_out"]   # taken: not returned twice
    assert [m["body"] for m in gw.take(run, "sa_pc")] == ["unrelated"]


def test_send_resolves_goal_prefix_and_broadcasts(s):
    run = s.ensure_run("c")["id"]
    s.record_child_start("c", "sa_1", child_session_id="k1", goal="Build on the Mac")
    s.record_child_start("c", "sa_2", child_session_id="k2", goal="Test on Windows")
    assert s.send(run, "root", "build on", "go")[0]["to"] == "sa_1"
    with pytest.raises(st.SwarmError) as e:
        s.send(run, "root", "nobody", "x")
    assert e.value.code == "unknown_to" and "sa_1" in e.value.hint
    rows = s.send(run, "sa_1", "*", "hello all")
    assert sorted(m["to"] for m in rows) == ["root", "sa_2"]


def test_big_values_are_offloaded_to_files(s, tmp_path):
    run = s.ensure_run("c")["id"]
    big = "x" * (40 * 1024)
    (m,) = s.send(run, "root", "user", big)
    assert m["ref"] and m["ref"].startswith(f"swarm/{run}/") and len(m["body"]) <= st.PREVIEW_MAX
    assert s.read_ref(m["ref"]) == big
    s.add_items(run, [{"title": "big"}], created_by="root")
    it = s.update_item(run, "b1", caller="root", output={"log": big})
    assert it["output_ref"] and json.loads(s.read_ref(it["output_ref"]))["log"] == big
    with pytest.raises(st.SwarmError):
        s.read_ref("../state.db")
    with pytest.raises(st.SwarmError) as e:
        s.send(run, "root", "user", "y" * (st.MESSAGE_MAX + 1))
    assert e.value.code == "too_large"


def test_lineage_member_lifecycle_and_board_item_follow(s, cap):
    run = s.ensure_run("root-chat", budget_usd=1.0)["id"]
    s.add_items(run, [{"title": "build"}], created_by="root")
    r = s.record_child_start("root-chat", "sa_a", child_session_id="kid-a", goal="Build", node="Mac", board_item="b1")
    assert r["run_id"] == run and r["parent_id"] == "root" and r["depth"] == 1
    assert s.member_for_session("kid-a") == {"run_id": run, "member_id": "sa_a", "root_session_id": "root-chat"}
    assert s.lineage_root("kid-a") == "root-chat" and s.lineage_root("root-chat") is None
    assert s.get_item(run, "b1")["owner"] == "sa_a" and s.get_item(run, "b1")["status"] == "doing"
    g = s.record_child_start("kid-a", "sa_g", child_session_id="kid-g", goal="grandchild")   # depth 2 via lineage
    assert g["run_id"] == run and g["parent_id"] == "sa_a" and g["depth"] == 2
    assert s.lineage_root("kid-g") == "root-chat"
    fin = s.record_child_finish("sa_a", status="completed", summary="built", result={"status": "done"}, cost_usd=0.1)
    assert fin["member"]["status"] == "done" and fin["member"]["result"] == {"status": "done"}
    assert s.get_item(run, "b1")["status"] == "done" and s.get_item(run, "b1")["output"] == "built"
    assert s.get_run(run)["spent_usd"] == pytest.approx(0.1)
    member_events = [p["member"]["id"] for _, n, p in cap.events if n == "swarm.run" and "member" in p]
    assert "sa_a" in member_events and all(sess == "root-chat" for sess, _, _ in cap.events)
    assert st.Store.lineage_root(s, "unknown") is None


def test_budget_flags_fire_exactly_once(s, cap):
    run = s.ensure_run("c", budget_usd=1.0)["id"]
    a = s.add_spend(run, 0.5)
    assert not a["crossed_80"] and not a["over"]
    b = s.add_spend(run, 0.35)
    assert b["crossed_80"] and not b["crossed_100"]
    assert not s.add_spend(run, 0.05)["crossed_80"]
    c = s.add_spend(run, 0.2)
    assert c["crossed_100"] and c["over"] and not c["crossed_80"]
    assert not s.add_spend(run, 0.1)["crossed_100"]
    assert s.spawn_allowed(run)[0] is False
    notices = [p["text"] for _, n, p in cap.events if n == "swarm.notice"]
    assert len(notices) == 2 and "80%" in notices[0]
    assert [m["kind"] for m in s.unread(run, "root")] == ["system", "system"]
    s.patch_run(run, budget_usd=5)
    assert s.spawn_allowed(run)[0] is True


def test_reconcile_boot_interrupts_children_of_a_dead_gateway(s, cap):
    run = s.ensure_run("c", auto_resume=True)["id"]
    s.add_items(run, [{"title": "a"}], created_by="root")
    s.record_child_start("c", "sa_1", child_session_id="k1", goal="A", board_item="b1")
    s.record_child_start("c", "sa_2", child_session_id="k2", goal="B")
    s.record_child_finish("sa_2", status="done")
    assert s.reconcile_boot(st.BOOT) == []                       # same process: nothing to do
    assert s.reconcile_boot("other-boot") == [run]
    assert s.get_member(run, "sa_1")["status"] == "interrupted" and s.get_member(run, "sa_2")["status"] == "done"
    assert s.get_run(run)["status"] == "interrupted" and s.get_item(run, "b1")["status"] == "todo"
    assert [r["id"] for r in s.interrupted_runs()] == [run]
    assert any(n == "swarm.notice" and "restarted" in p["text"] for _, n, p in cap.events)
    # a resumed member clears the interruption
    s.record_child_start("c", "sa_1b", child_session_id="k1b", goal="A", resume_of="sa_1", board_item="b1")
    assert s.interrupted_members(run) == [] and s.get_run(run)["status"] == "running"
    assert s.get_item(run, "b1")["owner"] == "sa_1b"


def test_stop_flag_ends_a_wait_and_finishes_as_stopped(s):
    run = s.ensure_run("c")["id"]
    s.record_child_start("c", "sa_1", child_session_id="k1", goal="A")
    assert s.request_stop(run) == ["sa_1"]
    assert s.wait(run, "sa_1", timeout_s=2)["stopped"]
    assert s.record_child_finish("sa_1", status="interrupted")["member"]["status"] == "stopped"


def test_answer_reaches_the_askers_mailbox_once(s):
    run = s.ensure_run("c")["id"]
    s.record_child_start("c", "sa_1", child_session_id="k1", goal="A")
    (q,) = s.send(run, "sa_1", "user", "Which browser?", kind="question", meta={"options": ["Chrome", "Safari"]})
    s.answer(run, q["id"], "Chrome")
    with pytest.raises(st.SwarmError) as e:
        s.answer(run, q["id"], "Safari")
    assert e.value.code == "answered"
    got = s.wait(run, "sa_1", timeout_s=1, kind="answer", reply_to=q["id"])
    assert got["messages"][0]["body"] == "Chrome"


def test_control_channel_is_taken_once(tmp_path):
    path = tmp_path / "swarm.db"
    a, b = st.Store(path), st.Store(path)
    rid = a.control_request("stop", run_id="r", member_id="m")
    assert len(b.control_take()) == 1 and a.control_take() == []
    b.control_done(rid, {"ok": True})
    assert a.control_result(rid, 1) == {"ok": True}


def test_journal_append_takes_the_next_seq(tmp_path):
    import sqlite3
    db = sqlite3.connect(tmp_path / "vixi-events.sqlite")
    db.execute("CREATE TABLE events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, PRIMARY KEY(session, seq))")
    db.execute("INSERT INTO events VALUES ('c', 7, 'run.started', '{}', 0)")
    db.commit()
    assert swarm_events.journal_append("c", "swarm.notice", {"text": "hi"}, h=tmp_path) == 8
    row = db.execute("SELECT name, payload FROM events WHERE seq=8").fetchone()
    assert row[0] == "swarm.notice" and json.loads(row[1])["text"] == "hi"


def test_run_events_are_throttled_but_status_changes_are_not():
    got = []
    e = swarm_events.Emitter(lambda s, n, p: got.append(p["spent_usd"]))
    for i in range(5):
        e.emit("c", "swarm.run", {"run_id": "r", "status": "running", "spent_usd": i})
    assert got == [0]
    e.emit("c", "swarm.run", {"run_id": "r", "status": "done", "spent_usd": 9})
    assert got == [0, 9]
    e.emit("c", "swarm.run", {"run_id": "r", "status": "done", "spent_usd": 10})
    e._last_run[("r", None)] = (time.monotonic() - 2, None)
    e.flush()
    assert got == [0, 9, 10]


def test_module_helpers_are_fail_soft(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "missing"))
    st.set_default(None)
    assert st.lineage_root("x") is None and st.member_for_session("x") is None and not (tmp_path / "missing" / "swarm.db").exists()
    assert st.root_session_of("x") == "x"
    st.set_default(None)


def test_delegation_watcher_is_store_driven(tmp_path):
    import httpx
    from hermes_cloud import delegation
    from hermes_cloud.delegation import DelegationWatcher
    s = st.Store(tmp_path / "swarm.db", emitter=swarm_events.Emitter(lambda *a: None))
    w = DelegationWatcher(tmp_path / "state.db", "http://api", lambda: "k", httpx.AsyncClient(), grace_s=0.0, swarm=s)
    t = 1000.0
    assert w.due(w._tick(), t)                         # first look
    assert not w.due(w._tick(), t + 1)                 # nothing finished: no state.db read
    s.ensure_run("c")
    s.record_child_start("c", "sa_1", child_session_id="k", goal="g")
    s.record_child_finish("sa_1", status="done")
    assert w.due(w._tick(), t + 2)                     # a child finished: scan now ...
    assert not w.due(w._tick(), t + 3)
    assert w.due(w._tick(), t + 2 + delegation.POLL_S)  # ... and keep scanning while hot
    assert not w.due(w._tick(), t + 2 + delegation.HOT_S + 10)
    assert w.due(w._tick(), t + 2 + delegation.POLL_S + delegation.IDLE_POLL_S)   # the slow net


def test_background_helpers_auto_resume_and_redispatch_is_matched(s, monkeypatch):
    """Top-level helpers run in the background: their run resumes by itself; the resume turn's new helpers are
    recorded as resuming the interrupted ones (same goal first, then the oldest) even without resume_of."""
    from hermes_cloud.hermes_plugin import swarm_a2
    monkeypatch.setattr(swarm_a2, "_s", lambda: s)
    rid = swarm_a2.record_child_start(None, "root1", "root", "sa-0", "c0", "sleep three times", None, 1, "m", None,
                                      background=True)
    swarm_a2.record_child_start(rid, "root1", "root", "sa-1", "c1", "other goal", None, 1, "m", None, background=True)
    assert s.get_run(rid)["auto_resume"]
    with s.tx() as c:
        c.execute("UPDATE members SET status='interrupted' WHERE kind='child'")
        s._derive_status(c, rid)
    assert s.get_run(rid)["status"] == "interrupted"
    swarm_a2.record_child_start(None, "root1", "root", "sa-2", "c2", "other goal", None, 1, "m", None, background=True)
    swarm_a2.record_child_start(None, "root1", "root", "sa-3", "c3", "reworded", None, 1, "m", None, background=True)
    by = {m["id"]: m for m in s.members(rid)}
    assert by["sa-2"]["resume_of"] == "sa-1" and by["sa-3"]["resume_of"] == "sa-0"
    assert s.get_run(rid)["status"] == "running" and not s.interrupted_members(rid)


def test_run_snapshot_and_event_carry_the_team_choice(s, cap):
    """QA-023: the run card reads `choice` on the run (GET runs/<id>) and on swarm.run, not only inside spec."""
    r = s.ensure_run("chat-c", spec={"choice": {"mode": "smart", "cap": 3, "used": 2, "plan": "free", "via": "timer"}})
    want = {"mode": "smart", "cap": 3, "used": 2, "plan": "free", "via": "timer"}
    assert s.snapshot(r["id"])["run"]["choice"] == want
    s.emit_run(s.get_run(r["id"]), force=True)
    assert cap.events[-1][2]["choice"] == want
    plain = s.ensure_run("chat-d")
    assert s.snapshot(plain["id"])["run"]["choice"] is None


def test_a_replayed_signed_control_row_is_refused(tmp_path):
    """Item 64: a copy of a signed row (or the row with taken_at reset) must not steer twice; a stale one neither."""
    import sqlite3
    path = tmp_path / "swarm.db"
    key = st.control_key_from("k" * 40)
    sidecar, gateway = st.Store(path), st.Store(path)
    sidecar.control_key = gateway.control_key = key
    rid = sidecar.control_request("steer", run_id="r", member_id="m", body={"text": "go"})
    assert [r["signed"] for r in gateway.control_take()] == [True]
    db = sqlite3.connect(path)
    db.execute("UPDATE control SET taken_at=NULL WHERE id=?", (rid,))
    db.execute("INSERT INTO control (kind, run_id, member_id, body, created_at, sig) "
               "SELECT kind, run_id, member_id, body, created_at, sig FROM control WHERE id=?", (rid,))
    old = time.time() - st.CONTROL_FRESH_S - 5
    db.execute("INSERT INTO control (kind, run_id, member_id, body, created_at, sig) VALUES ('steer','r','m',?,?,?)",
               ('{"text":"go"}', old, st.control_sig(key, "steer", "r", "m", '{"text":"go"}', old)))
    db.commit()
    db.close()
    assert [r["signed"] for r in gateway.control_take()] == [False, False, False]
    fresh = sidecar.control_request("steer", run_id="r", member_id="m", body={"text": "again"})
    assert [(r["id"], r["signed"]) for r in gateway.control_take()] == [(fresh, True)]


def test_resume_never_moves_a_helper_off_the_computer_the_person_named(s, tmp_path):
    """QA r3 #52: B (named in the request) went offline mid-helper; the resume turn told the model to re-run it on
    another computer. A helper on a device the person named stays interrupted ("That computer went offline") and is
    left out of the resume turn; a helper the lead placed on a device is still re-placed."""
    import asyncio
    import sqlite3
    from hermes_cloud.swarm.watcher import NAMED_LOST_STEP, SwarmWatcher
    db = sqlite3.connect(tmp_path / "state.db")
    db.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, timestamp REAL)")
    db.execute("INSERT INTO messages (session_id, role, content, timestamp) VALUES ('root1', 'user', ?, ?)",
               ("Use delegate_task with one task whose node is \"Alex's MacBook Pro\": run the tests.", time.time() - 5))
    db.commit()
    db.close()
    rid = s.ensure_run("root1", auto_resume=True)["id"]
    s.record_child_start("root1", "sa-named", child_session_id="k1", goal="run the tests", node="Alex’s MacBook Pro")
    s.record_child_start("root1", "sa-placed", child_session_id="k2", goal="lint", node="Studio")
    with s.tx() as c:
        c.execute("UPDATE members SET status='interrupted' WHERE kind='child'")
        s._derive_status(c, rid)
    for mid, dev in (("sa-named", "d-b"), ("sa-placed", "d-studio")):
        s.kv_set(f"host_lost:{mid}", {"device": dev, "at": time.time()})
    sent = []

    async def start_message(sid, body):
        sent.append(json.loads(body)["message"])
        return 202, {"runId": "r2"}
    w = SwarmWatcher(s, tmp_path, start_message)
    status, _ = asyncio.run(w.resume(s.get_run(rid)))
    assert status == 202 and len(sent) == 1
    assert "sa-placed" in sent[0] and "pick another connected computer" in sent[0]
    assert "sa-named" not in sent[0] and "MacBook" not in sent[0]
    named = s.get_member(rid, "sa-named")
    assert named["status"] == "interrupted" and named["step"] == NAMED_LOST_STEP
    # the next try (or a run with only that helper left) never re-dispatches it
    sent.clear()
    with s.tx() as c:
        c.execute("UPDATE members SET status='done' WHERE id='sa-placed'")   # the re-placed helper finished
    with s.tx() as c:
        s._derive_status(c, rid)
    attempts = s.resume_attempts(rid)
    status, payload = asyncio.run(w.resume(s.get_run(rid)))
    assert sent == [] and payload["started"] is False
    assert s.get_run(rid)["status"] == "interrupted" and s.resume_attempts(rid) == attempts + 1   # not "running"
    # the person's own Resume is their answer: the helper goes back in the resume turn
    status, _ = asyncio.run(w.resume(s.get_run(rid), by_user=True))
    assert status == 202 and "sa-named" in sent[0]


def test_a_device_name_counts_as_named_only_as_whole_words(s, tmp_path):
    import sqlite3
    from hermes_cloud.swarm.watcher import SwarmWatcher
    db = sqlite3.connect(tmp_path / "state.db")
    db.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, timestamp REAL)")
    db.execute("INSERT INTO messages (session_id, role, content, timestamp) VALUES ('root1', 'user', ?, ?)",
               ("pip install the machine learning deps on ALEX’S  macbook pro", time.time() - 5))
    db.commit()
    db.close()
    w = SwarmWatcher(s, tmp_path, None)
    assert w._person_named("root1", "Alex's MacBook Pro", None)
    assert not w._person_named("root1", "Pi", None) and not w._person_named("root1", "Mac", None)

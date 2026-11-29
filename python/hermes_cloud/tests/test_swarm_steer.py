"""Talking to one helper and waiting without polling (docs/SWARM.md §14.4, §14.5, §14.3 waiting_on): a steer ends any
wait at once and is delivered once, a finished helper answers 409, ``until`` conditions, event-driven waits (counted
queries), ``waiting_on`` set / cleared / emitted, the 16 KB mail cap, the stop cascade."""
from __future__ import annotations

import asyncio
import json
import sqlite3
import threading
import time
import types

import pytest

from hermes_cloud.hermes_plugin import swarm, swarm_a2, swarm_events, swarm_store
from hermes_cloud.swarm.http import SwarmHTTP


class Capture:
    def __init__(self):
        self.events = []

    def __call__(self, session, name, payload):
        self.events.append((session, name, json.loads(json.dumps(payload, default=str))))

    def members(self, mid):
        return [p["member"] for _, n, p in self.events if n == "swarm.run" and (p.get("member") or {}).get("id") == mid]


@pytest.fixture
def cap():
    return Capture()


@pytest.fixture
def s(tmp_path, monkeypatch, cap):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    store = swarm_store.Store(tmp_path / "swarm.db", emitter=swarm_events.Emitter(cap))
    swarm_store.set_default(store)
    run = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_w", child_session_id="kw", goal="Test on the PC")
    store.record_child_start("chat", "sa_s", child_session_id="ks", goal="Build on the Mac")
    store.run_id = run
    yield store
    swarm_store.set_default(None)


def call(name, params=None, **kw):
    return swarm.call(name, params or {}, **kw)


def in_thread(fn):
    out = {}

    def run():
        t0 = time.monotonic()
        out["r"] = fn()
        out["at"] = time.monotonic()
        out["dt"] = out["at"] - t0
    t = threading.Thread(target=run, daemon=True)
    t.start()
    out["t"] = t
    return out


def until_true(pred, timeout=3.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if pred():
            return True
        time.sleep(0.01)
    return False


# ------------------------------------------------------------------------------------------------- steer wakes a wait
def test_steer_ends_a_wait_filtered_on_another_sender_at_once_and_only_once(s):
    run = s.run_id
    s.watch_beat()   # as in the gateway: the waiter only reads swarm.db when notified (no 250 ms poll)
    w = in_thread(lambda: call("wait_for_message", {"from": "sa_s", "timeout_s": 10}, session_id="kw"))
    assert until_true(lambda: s.get_member(run, "sa_w")["status"] == "waiting")
    t_write = time.monotonic()
    msg = s.record_steer(run, "user", "sa_w", "Skip the UI tests, ship the build", live=False)
    w["t"].join(5)
    r = w["r"]
    assert w["at"] - t_write < 0.1, w["at"] - t_write             # in-process: woken by the write itself
    assert r["steered"] is True and [m["text"] for m in r["messages"]] == ["Skip the UI tests, ship the build"]
    assert "direct instruction" in r["hint"] and "The person" in r["hint"]
    assert s.get_message(msg["id"])["read_at"] is not None          # taken = read
    again = call("wait_for_message", {"timeout_s": 0.2}, session_id="kw")
    assert again["messages"] == [] and again["timed_out"]           # never a second time
    assert call("board_read", {"include_messages": True}, session_id="kw")["messages"] == []


def test_a_steer_that_landed_live_wakes_the_wait_without_repeating_its_text(s):
    run = s.run_id
    s.watch_beat()
    w = in_thread(lambda: call("wait_for_message", {"from": "sa_s", "timeout_s": 10}, session_id="kw"))
    assert until_true(lambda: s.get_member(run, "sa_w")["status"] == "waiting")
    s.record_steer(run, "user", "sa_w", "Use staging", live=True)
    w["t"].join(5)
    r = w["r"]
    assert r["steered"] and r["messages"] == [] and "comes right after this result" in r["hint"]
    assert w["dt"] < 5
    assert s.take(run, "sa_w") == []                                # the mailbox never hands it over again


def test_a_live_steer_buffered_before_the_wait_returns_it_at_once(s):
    """The person steered while the helper's model was thinking; it then called wait_for_message: upstream holds the
    text until the tool returns, so the wait must return now (steer_pending), not after its timeout."""
    agent = types.SimpleNamespace(_pending_steer="Use staging", _touch_activity=lambda desc: None)
    from hermes_cloud.hermes_plugin import delegation_ext as dx
    dx._MEMBERS["sa_w"] = types.SimpleNamespace(child=lambda: agent)
    try:
        t0 = time.monotonic()
        r = call("wait_for_message", {"from": "sa_s", "timeout_s": 10}, session_id="kw")
        assert r["steered"] and r["messages"] == [] and time.monotonic() - t0 < 1
        agent._pending_steer = None
        w = in_thread(lambda: call("wait_for_message", {"from": "sa_s", "timeout_s": 10}, session_id="kw"))
        time.sleep(0.2)
        agent._pending_steer = "And use the beta build"             # the gateway's live steer: it notifies
        s.notify()
        w["t"].join(5)
        assert w["r"]["steered"] and w["dt"] < 2
    finally:
        dx._MEMBERS.pop("sa_w", None)


def test_a_proxied_wait_wakes_on_a_live_steer_from_just_before_it(s):
    """A remote helper's wait runs here as a proxy and cannot see the host's buffered steer: a live steer recorded just
    before the call still ends it (the host holds the text behind this tool otherwise). A gateway wait that can see
    its agent's buffer (steer_pending) only counts newer ones."""
    run = s.run_id
    s.record_steer(run, "user", "sa_w", "Use staging", live=True)
    t0 = time.monotonic()
    r = s.wait(run, "sa_w", timeout_s=5, from_id="sa_s")
    assert r["steered"] and r["live_steer"] and time.monotonic() - t0 < 1
    r = s.wait(run, "sa_w", timeout_s=0.3, from_id="sa_s", steer_pending=lambda: False)
    assert r["timed_out"] and not r["steered"]


def test_a_live_steer_wakes_one_proxied_wait_only_and_never_expires_a_later_question(s, monkeypatch):
    """Review #10/#11: a remote helper's proxied wait cannot see the host's buffer, so it counts a live steer from the
    last 10 s. Once one wait reported it, the next wait / ask_user in that window returned steered at once (no text
    followed) and the new question card expired with "Got your direct message instead of an answer"."""
    run = s.run_id
    s.record_steer(run, "user", "sa_w", "Ask me which build to ship first", live=True)
    r = call("wait_for_message", {"timeout_s": 5}, session_id="kw")          # as the broker calls it: no agent here
    assert r["steered"] and r["messages"] == [] and "comes right after this result" in r["hint"]
    again = call("wait_for_message", {"timeout_s": 0.3}, session_id="kw")
    assert again["timed_out"] and not again.get("steered"), again           # was: steered again in 0.0 s
    monkeypatch.setattr(swarm, "ASK_MIN_S", 0.1)
    a = call("ask_user", {"question": "Which build first?", "timeout_s": 0.3}, session_id="kw")
    assert not a.get("steered"), a                                           # was: steered, card expired at once
    notes = [m for m in s.unread(run, "user") if m["kind"] == "system"]
    assert not any(m["meta"].get("steered") for m in notes)
    s.record_steer(run, "user", "sa_w", "Actually ship the Mac build", live=True)   # a new steer still wakes once
    assert call("wait_for_message", {"timeout_s": 5}, session_id="kw")["steered"]
    assert not call("wait_for_message", {"timeout_s": 0.2}, session_id="kw").get("steered")


def test_ask_user_is_ended_by_a_steer_and_its_card_expires(s):
    run = s.run_id
    w = in_thread(lambda: call("ask_user", {"question": "Window or aisle?", "options": ["Window", "Aisle"]},
                               session_id="kw"))
    assert until_true(lambda: any(m["kind"] == "question" for m in s.unread(run, "user")))
    # the question row lands just before the member's waiting_on: wait for both
    assert until_true(lambda: (s.get_member(run, "sa_w")["waiting_on"] or {}).get("kind") == "answer")
    s.record_steer(run, "user", "sa_w", "Book any seat, I don't mind", live=False)
    w["t"].join(5)
    r = w["r"]
    assert r["answered"] is False and r["steered"] and r["messages"][0]["text"] == "Book any seat, I don't mind"
    q = s.get_message(r["question_id"])
    assert q["read_at"] is not None                                 # the card is closed: a late answer gets 409
    note = [m for m in s.unread(run, "user") if m["kind"] == "system"][-1]
    assert note["meta"].get("steered") and note["meta"].get("expired")


def test_root_steers_through_send_to_live_first_then_the_record(s, monkeypatch):
    run = s.run_id
    seen = []
    monkeypatch.setattr(swarm, "_steer_live", lambda mid, text: seen.append((mid, text)) or True)
    r = call("send_to", {"to": "sa_w", "text": "wrap up", "kind": "steer"}, session_id="chat")
    assert r["ok"] and r["live"] and seen == [("sa_w", "wrap up")]
    row = s.get_message(r["sent"][0]["id"])
    assert row["kind"] == "steer" and row["read_at"] is not None and row["meta"] == {"live": True}
    assert s.take(run, "sa_w") == []                                # no second copy through its mail
    monkeypatch.setattr(swarm, "_steer_live", lambda mid, text: False)
    r = call("send_to", {"to": "sa_w", "text": "and lint", "kind": "steer"}, session_id="chat")
    assert not r["live"] and [m["body"] for m in s.take(run, "sa_w")] == ["and lint"]
    s.record_child_finish("sa_s", status="done")
    r = call("send_to", {"to": "sa_s", "text": "one more", "kind": "steer"}, session_id="chat")
    assert r["error"]["code"] == "finished"


# ------------------------------------------------------------------------------------------------- the HTTP route
class _Reg:
    def __init__(self, live):
        self.live, self.calls = set(live), []

    def steer_subagent(self, i, text):
        self.calls.append((i, text))
        return i in self.live

    def interrupt_subagent(self, i):
        return i in self.live

    def list_active_subagents(self):
        return [{"subagent_id": i} for i in self.live]


class _Gateway:
    """The plugin's channel loop in a thread against the same db (the gateway process, in effect)."""

    def __init__(self, store, reg, monkeypatch):
        monkeypatch.setattr(swarm, "_registry", lambda: reg)
        self.store, self.stop = store, threading.Event()
        self.t = threading.Thread(target=self.run, daemon=True)

    def run(self):
        g = swarm_store.Store(self.store.path, emitter=swarm_events.Emitter(lambda *a: None))
        g.heartbeat([])
        while not self.stop.is_set():
            swarm.control_step(g)
            self.stop.wait(0.05)

    def __enter__(self):
        self.t.start()
        return self

    def __exit__(self, *a):
        self.stop.set()
        self.t.join(2)


async def _post(api, path, body):
    status, _, raw = await api.handle_public("POST", "/hermes-cloud/swarm/" + path, {}, json.dumps(body).encode())
    return status, json.loads(raw)


def _api(s, tmp_path):
    async def start_message(sid, body):
        return 202, {"runId": "x"}
    return SwarmHTTP(tmp_path, start_message=start_message, store=s)


async def test_http_steer_reports_live_and_delivered(s, tmp_path, monkeypatch):
    run = s.run_id
    api = _api(s, tmp_path)
    with _Gateway(s, _Reg({"sa_w"}), monkeypatch):
        await asyncio.sleep(0.1)
        status, body = await _post(api, f"runs/{run}/members/sa_w/steer", {"text": "use staging"})
    assert status == 200 and body["live"] is True and body["delivered"] is True
    assert body["message"]["kind"] == "steer" and body["message"]["read_at"] is not None
    assert s.take(run, "sa_w") == []                                # landed live: its mail never repeats it


async def test_http_steer_to_a_helper_blocked_in_a_wait_is_taken_by_the_wait(s, tmp_path, monkeypatch):
    run = s.run_id
    api = _api(s, tmp_path)
    with _Gateway(s, _Reg(set()), monkeypatch):                     # the registry does not take it (not live)
        w = in_thread(lambda: call("wait_for_message", {"from": "sa_s", "timeout_s": 10}, session_id="kw"))
        assert await asyncio.to_thread(until_true, lambda: s.get_member(run, "sa_w")["status"] == "waiting")
        status, body = await _post(api, f"runs/{run}/members/sa_w/steer", {"text": "skip the tests"})
    w["t"].join(5)
    assert status == 200 and body["live"] is False and body["delivered"] is True
    assert w["r"]["steered"] and w["r"]["messages"][0]["text"] == "skip the tests"


async def test_http_steer_to_a_finished_helper_is_409_and_stores_nothing(s, tmp_path):
    run = s.run_id
    api = _api(s, tmp_path)
    s.record_child_finish("sa_w", status="done", summary="done")
    before = s.conn().execute("SELECT COUNT(*) FROM messages WHERE kind='steer'").fetchone()[0]
    status, body = await _post(api, f"runs/{run}/members/sa_w/steer", {"text": "one more thing"})
    assert status == 409 and body["error"]["code"] == "finished" and body["status"] == "done"
    assert s.conn().execute("SELECT COUNT(*) FROM messages WHERE kind='steer'").fetchone()[0] == before
    assert [m for m in s.unread(run, "root")] == []                 # nothing routed to the parent


# ------------------------------------------------------------------------------------------------- until conditions
def test_until_member_done_returns_when_one_finishes_and_ignores_plain_mail(s):
    run = s.run_id
    w = in_thread(lambda: call("wait_for_message", {"until": {"member_done": ["sa_s"]}, "timeout_s": 10},
                               session_id="kw"))
    assert until_true(lambda: s.get_member(run, "sa_w")["status"] == "waiting")
    wo = s.get_member(run, "sa_w")["waiting_on"]
    assert wo["kind"] == "event" and wo["detail"] == "Build on the Mac to finish" and wo["until"] > time.time()
    s.send(run, "sa_s", "sa_w", "halfway there")                    # mail does not end an until-wait
    time.sleep(0.2)
    assert w["t"].is_alive()
    s.record_child_finish("sa_s", status="done", summary="Built app.zip")
    w["t"].join(5)
    met = w["r"]["met"]["member_done"]
    assert met[0]["id"] == "sa_s" and met[0]["status"] == "done" and "Built" in met[0]["summary"]
    assert [m["body"] for m in s.take(run, "sa_w")] == ["halfway there"]   # left unread for later


def test_a_teammates_message_reaches_a_helper_waiting_on_until(s):
    """Review #33 (SWARM.md §0 flagship): the PC helper waited with until={member_done: [mac]}; the Mac helper's
    "build ready at <path>" did not end the wait, the timeout said "Nothing yet" with the message unread, and the
    `met` result never mentioned it. until.mail ends the wait on their message; every result counts unread mail."""
    run = s.run_id
    s.send(run, "sa_s", "sa_w", "build ready at ~/out/app.zip")
    r = call("wait_for_message", {"until": {"member_done": ["sa_s"]}, "timeout_s": 0.3}, session_id="kw")
    assert r["timed_out"] and r["unread"] == 1 and "1 unread message" in r["hint"], r
    assert "Nothing yet" not in r["hint"] and "board_read(include_messages=true)" in r["hint"]
    s.record_child_finish("sa_s", status="done", summary="Built")
    r = call("wait_for_message", {"until": {"member_done": ["sa_s"]}}, session_id="kw")
    assert r["met"] and r["unread"] == 1 and "1 unread message" in r["hint"], r
    assert call("wait_for_message", {"timeout_s": 0.2}, session_id="kw")["unread"] == 0   # taken by that plain wait
    r = call("wait_for_message", {"timeout_s": 0.2}, session_id="kw")
    assert r["timed_out"] and r["unread"] == 0 and r["hint"].startswith("Nothing yet")


def test_a_wait_for_a_teammates_message_ends_when_that_teammate_finishes(s):
    """Real-model eval (evals/swarm/realmodel_local.py pair): a helper waited wait_for_message(from=<peer>, 600 s)
    after the peer had sent its last message and finished; it sat out the whole timeout. Its last mail comes first."""
    run = s.run_id
    w = in_thread(lambda: call("wait_for_message", {"from": "sa_s", "timeout_s": 10}, session_id="kw"))
    assert until_true(lambda: s.get_member(run, "sa_w")["status"] == "waiting")
    s.record_child_finish("sa_s", status="done", summary="Tests pass")
    w["t"].join(5)
    assert not w["t"].is_alive()
    r = w["r"]
    assert r["met"]["member_done"][0]["id"] == "sa_s" and "will send nothing more" in r["hint"], r
    s.send(run, "sa_s", "sa_w", "42 passed")                         # its last mail still comes first
    r = call("wait_for_message", {"from": "sa_s", "timeout_s": 5}, session_id="kw")
    assert [m["text"] for m in r["messages"]] == ["42 passed"] and not r.get("met")
    r = call("wait_for_message", {"from": "root", "timeout_s": 0.2}, session_id="kw")   # root: no member_done
    assert r["timed_out"] and not r.get("met")


def test_until_mail_ends_an_until_wait_on_that_members_message(s):
    run = s.run_id
    s.record_child_start("chat", "sa_x", child_session_id="kx", goal="Other")
    w = in_thread(lambda: call("wait_for_message", {"until": {"member_done": ["sa_s"], "mail": {"from": "sa_s"}},
                                                    "timeout_s": 10}, session_id="kw"))
    assert until_true(lambda: s.get_member(run, "sa_w")["status"] == "waiting")
    assert "a message from Build on the Mac" in s.get_member(run, "sa_w")["waiting_on"]["detail"]
    s.send(run, "sa_x", "sa_w", "unrelated")                         # another member's mail does not end it
    time.sleep(0.2)
    assert w["t"].is_alive()
    call("send_to", {"to": "sa_w", "text": "build ready at ~/out/app.zip"}, session_id="ks")
    w["t"].join(5)
    r = w["r"]
    assert [m["text"] for m in r["messages"]] == ["build ready at ~/out/app.zip"] and r["unread"] == 1
    r = call("wait_for_message", {"until": {"mail": {}}, "timeout_s": 5}, session_id="kw")   # any message
    assert [m["text"] for m in r["messages"]] == ["unrelated"]
    s.send(run, "root", "sa_w", "Use the staging DB")                 # after send_to(root, wake=true): from root
    assert call("wait_for_message", {"until": {"mail": {"from": "root"}}, "timeout_s": 5},
                session_id="kw")["messages"][0]["text"] == "Use the staging DB"


def test_until_board_item_and_at(s):
    run = s.run_id
    (item,) = s.add_items(run, [{"title": "Build"}], created_by="root")
    w = in_thread(lambda: call("wait_for_message", {"until": {"board_item": {"id": item["id"], "status": "done"}}},
                               session_id="kw"))
    assert until_true(lambda: s.get_member(run, "sa_w")["status"] == "waiting")
    s.update_item(run, item["id"], caller="root", status="doing")
    time.sleep(0.1)
    assert w["t"].is_alive()
    s.update_item(run, item["id"], caller="root", status="done")
    w["t"].join(5)
    assert w["r"]["met"] == {"board_item": {"id": item["id"], "status": "done"}}
    t0 = time.monotonic()
    r = call("wait_for_message", {"until": {"at": time.time() + 0.3}}, session_id="kw")
    assert "at" in r["met"] and 0.25 < time.monotonic() - t0 < 2
    iso = time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime(time.time() - 5))
    assert "at" in call("wait_for_message", {"until": {"at": iso}}, session_id="kw")["met"]
    assert call("wait_for_message", {"until": {"board_item": {"id": "b99"}}}, session_id="kw")["error"]["code"] == "not_found"
    assert call("wait_for_message", {"until": {"member_done": ["sa_w"]}}, session_id="kw")["error"]["code"] == "invalid"


def test_until_session_done(s, tmp_path):
    db = sqlite3.connect(tmp_path / "vixi-events.sqlite")
    db.execute("CREATE TABLE runs (session TEXT PRIMARY KEY, run_id TEXT, state TEXT, updated REAL)")
    db.execute("INSERT INTO runs VALUES ('other', 'chat_1', 'completed', 0)")
    db.commit()
    r = call("wait_for_message", {"until": {"session_done": "other"}, "timeout_s": 5}, session_id="kw")
    assert r["met"]["session_done"]["state"] == "not running"       # idle: nothing to wait for
    db.execute("UPDATE runs SET run_id='chat_2', state='running'")
    db.commit()
    w = in_thread(lambda: call("wait_for_message", {"until": {"session_done": "other"}, "timeout_s": 10},
                               session_id="kw"))
    time.sleep(0.3)
    assert w["t"].is_alive()
    db.execute("UPDATE runs SET state='completed'")
    db.commit()
    w["t"].join(5)
    assert w["r"]["met"]["session_done"] == {"session": "other", "state": "completed"}
    assert call("wait_for_message", {"until": {"session_done": "chat"}}, session_id="kw")["error"]["code"] == "invalid"


def test_until_allows_an_hour_and_plain_waits_stay_at_ten_minutes(s, monkeypatch):
    got = []
    monkeypatch.setattr(s, "wait", lambda run, to, **kw: got.append(kw) or
                        {"messages": [], "board_changed": False, "timed_out": True, "stopped": False})
    call("wait_for_message", {"timeout_s": 3000}, session_id="kw")
    call("wait_for_message", {"timeout_s": 3000, "until": {"member_done": "sa_s"}}, session_id="kw")
    call("wait_for_message", {"until": {"member_done": "build on the mac"}}, session_id="kw")
    assert got[0]["max_s"] == 600 and got[0]["timeout_s"] == 600
    assert got[1]["max_s"] == 3600 and got[1]["timeout_s"] == 3000 and got[1]["until"] == {"member_done": ["sa_s"]}
    assert got[2]["timeout_s"] == swarm.UNTIL_DEFAULT_S and got[2]["until"] == {"member_done": ["sa_s"]}


def test_the_main_chat_cannot_block_its_turn_in_wait_for_message(s, monkeypatch):
    """Review #36: wait_for_message is eager in the root's tools and had no root check, so the main chat could block
    its turn up to an hour (until + timeout_s 3600: no wake turns, steers queued behind it, the instance kept awake)."""
    got = []
    monkeypatch.setattr(s, "wait", lambda run, to, **kw: got.append(kw) or
                        {"messages": [], "board_changed": False, "timed_out": True, "stopped": False})
    r = call("wait_for_message", {"until": {"member_done": ["sa_s"]}, "timeout_s": 3600}, session_id="chat")
    assert r["ok"] is False and r["error"]["code"] == "root_uses_wake_me" and "wake_me" in r["error"]["hint"], r
    assert got == []
    r = call("wait_for_message", {"timeout_s": 600}, session_id="chat")
    assert got[0]["timeout_s"] == swarm.ROOT_WAIT_MAX_S and got[0]["max_s"] == swarm.ROOT_WAIT_MAX_S
    assert r["timed_out"] and "wake_me" in r["hint"]
    call("wait_for_message", {"timeout_s": 600}, session_id="kw")             # helpers keep their limits
    assert got[1]["timeout_s"] == 600
    assert swarm.SCHEMAS["wait_for_message"]["description"].startswith("Helpers only")


# ------------------------------------------------------------------------------------------------- event-driven
def _count_in_thread(s, fn):
    """Run ``fn`` in a thread, counting its swarm.db statements that read the mailbox and its condition wake-ups."""
    stats = {"mail_reads": 0, "wakes": 0}
    tid = []
    orig = s.cond.wait

    def counting(timeout=None):
        r = orig(timeout)
        if tid and threading.get_ident() == tid[0]:
            stats["wakes"] += 1
        return r
    s.cond.wait = counting

    def run():
        tid.append(threading.get_ident())
        s.conn().set_trace_callback(lambda sql: stats.__setitem__(
            "mail_reads", stats["mail_reads"] + ("to_id='sa_w'" in sql)))   # the expanded statement
        stats["r"] = fn()
    t = threading.Thread(target=run, daemon=True)
    t.start()
    return t, stats


def test_a_watched_wait_reads_swarm_db_only_when_notified(s):
    run = s.run_id
    s.watch_beat()
    t, stats = _count_in_thread(s, lambda: s.wait(run, "sa_w", timeout_s=2.0, from_id="sa_s"))
    t.join(5)
    assert stats["r"]["timed_out"]
    assert stats["mail_reads"] == 1, stats      # one read at the start; the old loop read it 8 times in 2 s
    assert stats["wakes"] <= 1, stats           # one sleep to the deadline (the old loop woke 8 times)


def test_another_processes_write_reaches_a_watched_wait_through_the_watcher_notify(s):
    run = s.run_id
    other = swarm_store.Store(s.path, emitter=swarm_events.Emitter(lambda *a: None))   # the sidecar, in effect
    s.watch_beat()
    w = in_thread(lambda: s.wait(run, "sa_w", timeout_s=10, from_id="sa_s"))
    assert until_true(lambda: s.get_member(run, "sa_w")["status"] == "waiting")
    other.send(run, "sa_s", "sa_w", "build ready")                  # no notify reaches this process's waiter ...
    time.sleep(0.3)
    assert w["t"].is_alive()
    s.notify()                                                       # ... until the watcher sees the file change
    w["t"].join(5)
    assert [m["body"] for m in w["r"]["messages"]] == ["build ready"]


def test_the_gateway_loop_is_the_watcher(s):
    run = s.run_id
    other = swarm_store.Store(s.path, emitter=swarm_events.Emitter(lambda *a: None))
    swarm.start_gateway_thread()
    try:
        assert until_true(s.watched)
        w = in_thread(lambda: call("wait_for_message", {"from": "sa_s", "timeout_s": 10}, session_id="kw"))
        assert until_true(lambda: s.get_member(run, "sa_w")["status"] == "waiting")
        t_write = time.monotonic()
        other.send(run, "sa_s", "sa_w", "build ready")
        w["t"].join(5)
        assert w["r"]["messages"][0]["text"] == "build ready" and w["at"] - t_write < 1.0
    finally:
        swarm.stop_gateway_thread(join=2)


def test_keepalive_tells_upstream_a_long_wait_is_alive(s, monkeypatch):
    monkeypatch.setattr(swarm_store, "KEEPALIVE_S", 0.1)
    touched = []
    agent = types.SimpleNamespace(_pending_steer=None, _touch_activity=lambda desc: touched.append(desc))
    from hermes_cloud.hermes_plugin import delegation_ext as dx
    dx._MEMBERS["sa_w"] = types.SimpleNamespace(child=lambda: agent)
    try:
        call("wait_for_message", {"timeout_s": 0.5}, session_id="kw")
    finally:
        dx._MEMBERS.pop("sa_w", None)
    assert len(touched) >= 2 and touched[0] == "waiting for a message"


# ------------------------------------------------------------------------------------------------- waiting_on
def test_waiting_on_is_set_emitted_and_cleared(s, cap):
    run = s.run_id
    w = in_thread(lambda: call("wait_for_message", {"from": "sa_s", "board": True, "timeout_s": 10}, session_id="kw"))
    assert until_true(lambda: s.get_member(run, "sa_w")["status"] == "waiting")
    wo = s.get_member(run, "sa_w")["waiting_on"]
    assert wo["kind"] == "mail" and wo["detail"] == "a message from Build on the Mac or a board change"
    assert time.time() + 8 < wo["until"] < time.time() + 11
    snap = s.snapshot(run)
    assert next(m for m in snap["members"] if m["id"] == "sa_w")["waiting_on"] == wo
    s.send(run, "sa_s", "sa_w", "ready")
    w["t"].join(5)
    m = s.get_member(run, "sa_w")
    assert m["status"] == "running" and m["waiting_on"] is None
    seen = [x.get("waiting_on") for x in cap.members("sa_w")]
    assert seen[-2] == wo and seen[-1] is None                      # both ends went out on swarm.run (forced)


def test_set_waiting_shapes_and_status(s, cap):
    run = s.run_id
    assert s.set_waiting(run, "sa_w", {"kind": "approval", "detail": "run npm publish"}, status="waiting")
    assert s.get_member(run, "sa_w")["status"] == "waiting"
    assert not s.set_waiting(run, "sa_w", {"kind": "approval", "detail": "run npm publish"})   # unchanged: no write
    with pytest.raises(swarm_store.SwarmError):
        s.set_waiting(run, "sa_w", {"kind": "nap"})
    assert swarm_a2.set_waiting("sa_w", {"kind": "slot", "detail": "a free slot"})            # A2's shape, by id
    assert s.get_member(run, "sa_w")["waiting_on"] == {"kind": "slot", "detail": "a free slot"}
    s.member_progress("sa_w", run_id=run, status="running")                                   # working again
    assert s.get_member(run, "sa_w")["waiting_on"] is None
    assert swarm_a2.set_waiting(run, "sa_w", {"kind": "children", "detail": "2 helpers"}, status="waiting")
    s.record_child_finish("sa_w", status="done")
    assert s.get_member(run, "sa_w")["waiting_on"] is None and not s.set_waiting(run, "sa_w", {"kind": "mail"})
    assert cap.members("sa_w")[-1]["waiting_on"] is None


# ------------------------------------------------------------------------------------------------- mail cap
def test_mail_is_capped_at_16_kb_per_call_and_the_rest_waits(s):
    run = s.run_id
    for i in range(5):
        s.send(run, "sa_s", "sa_w", f"{i}" + "x" * 6000)
    r = call("wait_for_message", {"timeout_s": 1}, session_id="kw")
    assert [m["text"][0] for m in r["messages"]] == ["0", "1"] and r["more"] == 3 and "3 more" in r["hint"]
    assert sum(len(m["text"]) for m in r["messages"]) <= swarm_store.MAIL_INLINE_MAX
    b = call("board_read", {"include_messages": True}, session_id="kw")
    assert [m["text"][0] for m in b["messages"]] == ["2", "3"] and b["more"] == 1 and b["unread"] == 1
    r = call("wait_for_message", {"timeout_s": 1}, session_id="kw")
    assert [m["text"][0] for m in r["messages"]] == ["4"] and "more" not in r
    big = "y" * (40 * 1024)                                          # one body over 16 KB: a preview + its ref
    s.send(run, "sa_s", "sa_w", big)
    r = call("wait_for_message", {"timeout_s": 1}, session_id="kw")
    assert r["messages"][0]["ref"] and len(r["messages"][0]["text"]) <= swarm_store.PREVIEW_MAX


# ------------------------------------------------------------------------------------------------- stop cascade
def test_stopping_a_helper_flags_its_whole_subtree(s):
    run = s.run_id
    s.record_child_start("kw", "sa_k1", child_session_id="kk1", goal="Kid 1")       # sa_w's own helpers
    s.record_child_start("kw", "sa_k2", child_session_id="kk2", goal="Kid 2")
    s.record_child_start("kk1", "sa_g1", child_session_id="kg1", goal="Grandkid")
    s.record_child_finish("sa_k2", status="done")
    assert s.get_member(run, "sa_g1")["parent_id"] == "sa_k1" and s.get_member(run, "sa_k1")["parent_id"] == "sa_w"
    ids = s.request_stop(run, "sa_w")
    assert ids[0] == "sa_w" and sorted(ids) == ["sa_g1", "sa_k1", "sa_w"]           # not the finished one
    assert s.stop_requested(run, "sa_g1") and not s.stop_requested(run, "sa_s")
    assert s.wait(run, "sa_g1", timeout_s=2)["stopped"]


# ------------------------------------------------------------------------------------------------- review-instance #18, #19
async def test_http_steer_racing_the_helpers_completion_is_409_and_stores_nothing(s, tmp_path, monkeypatch):
    """#18: the helper closed steering (finishing) or finished between the sidecar's check and the gateway's attempt:
    409 finished (the app offers the main chat), never 200 delivered:false with an unread row nobody reads."""
    run = s.run_id
    api = _api(s, tmp_path)

    class Finishing(_Reg):
        def steer_subagent(self, i, text):
            self.calls.append((i, text))
            return False
    reg = Finishing(set())
    reg._active_subagents = {"sa_w": {"subagent_id": "sa_w", "accepting_steer": False}}   # closed, not finished yet
    with _Gateway(s, reg, monkeypatch):
        await asyncio.sleep(0.1)
        status, body = await _post(api, f"runs/{run}/members/sa_w/steer", {"text": "one more thing"})
    assert status == 409 and body["error"]["code"] == "finished"
    assert s.conn().execute("SELECT COUNT(*) FROM messages WHERE kind='steer'").fetchone()[0] == 0

    class Finished(_Reg):
        def steer_subagent(self, i, text):
            s.record_child_finish(i, status="done")       # child_finished ran meanwhile
            return False
    with _Gateway(s, Finished(set()), monkeypatch):
        await asyncio.sleep(0.1)
        status, body = await _post(api, f"runs/{run}/members/sa_s/steer", {"text": "and lint"})
    assert status == 409 and body["error"]["code"] == "finished" and body["status"] == "done"
    assert s.conn().execute("SELECT COUNT(*) FROM messages WHERE kind='steer'").fetchone()[0] == 0


async def test_http_steer_the_gateway_took_at_the_deadline_is_not_delivered_twice(s, tmp_path, monkeypatch):
    """#19: the gateway claimed the row just before the wait ended and answered just after; control_cancel fails (taken).
    The sidecar waits for that answer: live, recorded read, no unread mailbox copy (no double delivery)."""
    from hermes_cloud.swarm import http as swarm_http

    run = s.run_id
    api = _api(s, tmp_path)
    monkeypatch.setattr(swarm_http, "CONTROL_WAIT_S", 0.4)
    reg = _Reg({"sa_w"})
    monkeypatch.setattr(swarm, "_registry", lambda: reg)
    stop = threading.Event()

    def slow_gateway():
        g = swarm_store.Store(s.path, emitter=swarm_events.Emitter(lambda *a: None))
        g.heartbeat([])
        while not stop.is_set():
            reqs = g.control_take()
            if reqs:
                time.sleep(0.45)                          # taken before the deadline, answered after it
                for r in reqs:
                    g.control_done(r["id"], swarm.handle_request(g, r))
            stop.wait(0.05)
    s.heartbeat([])                                       # a live gateway: the sidecar waits CONTROL_WAIT_S
    t = threading.Thread(target=slow_gateway, daemon=True)
    t.start()
    try:
        status, body = await _post(api, f"runs/{run}/members/sa_w/steer", {"text": "use staging"})
    finally:
        stop.set()
        t.join(3)
    assert reg.calls == [("sa_w", "use staging")]          # applied live by the gateway
    assert status == 200 and body["live"] is True and body["message"]["read_at"] is not None
    assert s.take(run, "sa_w") == []                       # ... and never a second time from the mailbox


async def test_http_steer_nobody_took_is_withdrawn_and_left_for_the_helpers_next_wait(s, tmp_path, monkeypatch):
    from hermes_cloud.swarm import http as swarm_http

    run = s.run_id
    api = _api(s, tmp_path)
    monkeypatch.setattr(swarm_http, "CONTROL_WAIT_S", 0.2)
    status, body = await _post(api, f"runs/{run}/members/sa_w/steer", {"text": "use staging"})   # no gateway at all
    assert status == 200 and body["live"] is False and body["message"]["read_at"] is None
    assert [m["body"] for m in s.take(run, "sa_w")] == ["use staging"]


async def test_http_steer_a_blocked_wait_took_before_the_reply_is_delivered(s, tmp_path, monkeypatch):
    """Flaky before (lane E: 5/10 failures): the blocked wait took the unread steer and the helper ran again before the
    handler re-read the member, so ``delivered`` came back false. It is decided from the steer row (taken = read)."""
    run = s.run_id
    api = _api(s, tmp_path)
    assert s.set_waiting(run, "sa_w", {"kind": "mail", "detail": "a message"}, status="waiting")
    record = s.record_steer

    def record_then_taken(*a, **kw):
        m = record(*a, **kw)
        assert [x["id"] for x in s.take(run, "sa_w")] == [m["id"]]     # the blocked wait took it at once ...
        s.member_progress("sa_w", run_id=run, status="running")        # ... and the helper runs again
        return m
    monkeypatch.setattr(s, "record_steer", record_then_taken)
    with _Gateway(s, _Reg(set()), monkeypatch):                         # not live: the registry does not take it
        await asyncio.sleep(0.1)
        t0 = time.monotonic()
        status, body = await _post(api, f"runs/{run}/members/sa_w/steer", {"text": "skip the tests"})
    assert status == 200 and body["live"] is False and body["delivered"] is True
    assert time.monotonic() - t0 < 1.0                                  # no wait for a take that already happened

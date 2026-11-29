"""The ask book and swarm relay (hermes_cloud/swarm/asks.py, docs/SWARM.md §14.1/§14.2): one journal tail gives every
open helper ask, the account events swarm_ask / swarm_ask_done, the chat's waiting state and the swarm.event frames."""
from __future__ import annotations

import asyncio
import json
import sqlite3
import time

from hermes_cloud import sessions
from hermes_cloud.swarm import asks as A


def journal(home):
    db = sqlite3.connect(home / "vixi-events.sqlite")
    db.execute("CREATE TABLE IF NOT EXISTS events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, "
               "PRIMARY KEY(session, seq))")
    db.execute("CREATE TABLE IF NOT EXISTS runs (session TEXT PRIMARY KEY, run_id TEXT, state TEXT, updated REAL)")
    db.commit()
    return db


class J:
    def __init__(self, home):
        self.db, self.seq = journal(home), 0

    def add(self, session, name, payload, at=None):
        self.seq += 1
        self.db.execute("INSERT INTO events VALUES (?,?,?,?,?)", (session, self.seq, name, json.dumps(payload),
                                                                 at if at is not None else time.time()))
        self.db.commit()


CARD = {"run_id": "chat_run_9", "request_id": "rq1", "command": "curl -T r.pdf", "description": "Helper: upload",
        "what": "upload r.pdf", "sensitive": True, "execution_generation": 3,
        "swarm": {"run_id": "sw1", "member_id": "sa_b", "goal": "Upload", "node": "Mac", "child_session_id": "kb",
                  "depth": 2, "parent_id": "sa_a", "path": [{"member_id": "sa_a", "goal": "Lead", "node": None},
                                                            {"member_id": "sa_b", "goal": "Upload", "node": "Mac"}]}}


def book(tmp_path):
    pushed, frames, touched = [], [], []

    async def push(kind, body):
        pushed.append((kind, body))
    b = A.AskBook(tmp_path, push=push, send_frame=frames.append, touch=touched.append)
    return b, pushed, frames, touched


def test_a_helpers_ask_opens_settles_and_relays_once(tmp_path):
    j = J(tmp_path)
    b, pushed, frames, touched = book(tmp_path)
    asyncio.run(b.step())                                      # seed: empty journal
    j.add("chat", "approval.request", CARD)
    j.add("chat", "message.delta", {"delta": "hi"})            # the chat's own stream: not relayed
    j.add("chat", "approval.request", {"request_id": "own1", "run_id": "chat_run_9", "command": "ls"})   # root's own card
    j.add("chat", "subagent.tool", {"member_id": "sa_b", "tool_name": "terminal", "tool_call_id": "c1"})
    asyncio.run(b.step())
    (kind, body), = pushed
    ask = body["ask"]
    assert kind == "swarm_ask" and body["sessionId"] == "chat"
    assert (ask["request_id"], ask["kind"], ask["swarm_run_id"], ask["member_id"], ask["depth"], ask["parent_id"]) == \
        ("rq1", "approval", "sw1", "sa_b", 2, "sa_a")
    assert [p["member_id"] for p in ask["path"]] == ["sa_a", "sa_b"] and ask["generation"] == 3 and ask["chat_run_id"] == "chat_run_9"
    assert [f["body"]["event"]["type"] for f in frames] == ["approval.request", "subagent.tool"]
    assert all(f["t"] == "event" and f["kind"] == "swarm.event" and f["body"]["sessionId"] == "chat" for f in frames)
    assert b.has_open("chat") and not b.has_open("other") and touched == ["chat"]
    assert [c["request_id"] for c in b.cards("chat")] == ["rq1"] and b.timer_cards() == [("chat", CARD)]
    j.add("chat", "approval.responded", {"request_id": "rq1", "choice": "once", "via": "timer", "swarm": {"run_id": "sw1"}})
    j.add("chat", "approval.responded", {"request_id": "rq1", "choice": "once", "via": "timer", "swarm": {"run_id": "sw1"}})
    asyncio.run(b.step())
    assert pushed[1:] == [("swarm_ask_done", {"sessionId": "chat", "requestId": "rq1", "outcome": "allowed",
                                              "choice": "once", "via": "timer"})]
    assert not b.has_open("chat") and b.asks() == []


def test_expired_and_denied_outcomes_and_questions(tmp_path):
    j = J(tmp_path)
    b, pushed, frames, _ = book(tmp_path)
    asyncio.run(b.step())
    j.add("chat", "approval.request", CARD)
    j.add("chat", "approval.request", {**CARD, "request_id": "rq2"})
    # as journaled: stream_payload moved the swarm run to swarm_run_id; run_id is the chat's API run (live queue stamp)
    q = {"id": 41, "swarm_run_id": "sw1", "from": "sa_b", "to": "user", "kind": "question", "body": "Which city?",
         "created_at": time.time(), "reply_to": None, "meta": {"options": ["Paris", "Rome"], "recommended": "Rome", "goal": "Trip"}}
    j.add("chat", "swarm.message", {"run_id": "chat_run_9", "swarm_run_id": "sw1", "message": q})
    asyncio.run(b.step())
    assert [a["request_id"] for a in b.asks("chat")] == ["rq1", "rq2", "q:41"]
    qa = b.asks("chat")[2]
    assert qa["kind"] == "question" and qa["options"] == ["Paris", "Rome"] and qa["recommended"] == "Rome" and qa["swarm_run_id"] == "sw1"
    j.add("chat", "approval.expired", {"request_id": "rq1", "reason": "timeout", "swarm": {"run_id": "sw1"}})
    j.add("chat", "approval.responded", {"request_id": "rq2", "choice": "deny", "swarm": {"run_id": "sw1"}})
    j.add("chat", "swarm.message", {"swarm_run_id": "sw1", "message": {"id": 42, "from": "user", "to": "sa_b", "kind": "answer",
                                                                 "body": "Rome", "reply_to": 41, "meta": {"via": "timer"}}})
    asyncio.run(b.step())
    done = [(b_["requestId"], b_["outcome"], b_["choice"], b_["via"]) for k, b_ in pushed if k == "swarm_ask_done"]
    assert done == [("rq1", "expired", None, None), ("rq2", "denied", "deny", "user"), ("q:41", "answered", "Rome", "timer")]
    assert b.asks() == []


def test_restart_tells_control_again_what_is_open_and_what_settled(tmp_path):
    """A crash or a control outage between the journal and the post loses nothing: at start every still-open ask of the
    last hour is re-sent as swarm_ask and every ask settled in it as swarm_ask_done (control dedupes by request id).
    No frames are repeated."""
    j = J(tmp_path)
    j.add("chat", "approval.request", CARD, at=time.time() - 120)
    j.add("chat", "approval.request", {**CARD, "request_id": "rq0"}, at=time.time() - 300)
    j.add("chat", "approval.expired", {"request_id": "rq0", "reason": "timeout"}, at=time.time() - 200)
    j.add("chat", "approval.request", {**CARD, "request_id": "old"}, at=time.time() - 2 * A.WINDOW_S)
    b, pushed, frames, _ = book(tmp_path)
    asyncio.run(b.step())
    assert [a["request_id"] for a in b.asks()] == ["rq1"] and frames == []
    assert [(k, v.get("requestId") or v["ask"]["request_id"]) for k, v in pushed] == [("swarm_ask_done", "rq0"), ("swarm_ask", "rq1")]
    j.add("chat", "approval.expired", {"request_id": "rq1", "reason": "session_closed"})
    asyncio.run(b.step())
    assert [k for k, _ in pushed][-1] == "swarm_ask_done"


def test_idle_book_reads_nothing(tmp_path):
    """Cost: the loop is FileGate-gated; with no journal writes a step reads no rows."""
    J(tmp_path).add("chat", "message.delta", {"delta": "x"})
    b, *_ = book(tmp_path)
    asyncio.run(b.step())
    assert asyncio.run(b.step()) == 0


def test_frames_fit_and_unrelayed_events_stay_home(tmp_path):
    big = {"type": "subagent.tool_done", "member_id": "m", "preview": "y" * 50000, "args": {"cmd": "z" * 50000}}
    ev = A.clip_event(big)
    assert ev is not None and len(json.dumps(ev)) <= A.FRAME_MAX and ev["member_id"] == "m"
    assert A.relayed("swarm.run", {}) and A.relayed("subagent.text", {}) and A.relayed("approval.expired", {"swarm": {}})
    assert not A.relayed("approval.expired", {}) and not A.relayed("message.delta", {}) and not A.relayed("run.completed", {})


def test_root_chat_says_waiting_for_approval_while_a_helper_asks(tmp_path):
    """Root-cause bug 1: after the root turn ended, a helper's card left the chat 'idle' (no push, no badge)."""
    j = J(tmp_path)
    j.db.execute("INSERT INTO runs VALUES (?,?,?,?)", ("chat", "chat_run_9", "completed", time.time()))
    j.db.commit()
    meta = sessions.SessionMeta(tmp_path)
    st = sessions.state(tmp_path, meta, "chat", [CARD])
    assert st["runState"] == "waiting_for_approval" and st["activeRunId"] is None
    assert [c["request_id"] for c in st["pendingApprovals"]] == ["rq1"]
    assert sessions.state(tmp_path, meta, "chat")["runState"] == "idle"


def test_coalesce_bucket_and_ask_fit(tmp_path):
    frames = [("c", {"type": "swarm.run", "run_id": "r", "member": {"id": "a", "status": "running"}}),
              ("c", {"type": "subagent.tool", "member_id": "a"}),
              ("c", {"type": "swarm.run", "run_id": "r", "member": {"id": "a", "status": "done"}}),
              ("c", {"type": "swarm.board", "run_id": "r", "item": {"id": "i1", "status": "todo"}}),
              ("c", {"type": "swarm.board", "run_id": "r", "item": {"id": "i2", "status": "todo"}}),
              ("c", {"type": "swarm.board", "run_id": "r", "item": {"id": "i1", "status": "done"}})]
    out = A.coalesce(frames)
    assert [(e["type"], (e.get("member") or e.get("item") or {}).get("status")) for _, e in out] == [
        ("subagent.tool", None), ("swarm.run", "done"), ("swarm.board", "todo"), ("swarm.board", "done")]
    b, _, frames_out, _ = book(tmp_path)
    b._tokens = 2
    sent = [asyncio.run(b.frame("c", {"type": "subagent.text", "delta": "x"})) for _ in range(3)]
    assert sent == [True, True, False] and b.frames_dropped == 1
    assert asyncio.run(b.frame("c", {"type": "approval.request", "request_id": "r", "swarm": {}})) is True   # never dropped
    ask = A.approval_ask("c", {**CARD, "command": "c" * 9000, "description": "d" * 9000}, 0)
    assert len(json.dumps(A.fit_ask(ask))) <= A.ASK_MAX


class Control:
    """control's /internal/instance/events: answers the statuses given, then 200."""

    def __init__(self, statuses=()):
        self.statuses, self.got = list(statuses), []

    async def __call__(self, kind, body):
        self.got.append((kind, body.get("requestId") or body["ask"]["request_id"]))
        return self.statuses.pop(0) if self.statuses else 200


def test_outbox_retries_until_control_has_it_and_survives_a_restart(tmp_path, monkeypatch):
    """Adversarial review (relay): a control restart, a Redis blip or a crash mid-ask lost swarm_ask_done and control kept
    the chat in "helper ask open". Undelivered events are retried with back-off and kept on disk until a 2xx."""
    J(tmp_path)
    clock = [1000.0]
    monkeypatch.setattr(A.time, "monotonic", lambda: clock[0])
    b, *_ = book(tmp_path)
    b.deliver = Control([502, 502])
    asyncio.run(b.step())
    b.enqueue("swarm_ask", {"sessionId": "chat", "ask": {"request_id": "rq1"}}, "rq1")
    assert asyncio.run(b.flush()) == 0 and b.outbox_path.exists()          # control down: on disk, backing off
    assert asyncio.run(b.flush()) == 0 and len(b.deliver.got) == 1         # not before the back-off ends
    b.enqueue("swarm_ask_done", {"sessionId": "chat", "requestId": "rq1", "outcome": "allowed"}, "rq1")
    assert list(b.outbox) == ["swarm_ask_done:rq1"]                        # the settled ask's own ask is not sent late
    # the process dies here; a new one loads the file and delivers
    b2, *_ = book(tmp_path)
    b2.deliver = Control([])
    clock[0] += 100
    assert asyncio.run(b2.flush()) == 1 and b2.deliver.got == [("swarm_ask_done", "rq1")]
    assert not b2.outbox_path.exists() and b2.outbox == {}
    b2.enqueue("swarm_ask", {"sessionId": "chat", "ask": {"request_id": "rq2"}}, "rq2")
    b2.deliver = Control([400])                                            # refused for good: dropped, not retried forever
    assert asyncio.run(b2.flush()) == 0 and b2.outbox == {}


def test_happy_path_writes_nothing(tmp_path):
    J(tmp_path)
    b, *_ = book(tmp_path)
    b.deliver = Control([])
    b.enqueue("swarm_ask", {"sessionId": "chat", "ask": {"request_id": "rq1"}}, "rq1")
    assert asyncio.run(b.flush()) == 1 and not b.outbox_path.exists()


def test_ask_is_reposted_once_when_no_screen_shows_it_any_more(tmp_path, monkeypatch):
    """Control skips the push while a screen shows the chat; when the hold pings stop and the ask is still open, the
    instance re-posts swarm_ask once (control pushes then)."""
    monkeypatch.setattr(A, "REPOST_AFTER_S", 0.2)
    j = J(tmp_path)
    b, pushed, _, _ = book(tmp_path)

    async def run():
        await b.step()
        j.add("chat", "approval.request", CARD)
        await b.step()
        b.seen(["rq1"])
        await asyncio.sleep(0.1)
        b.seen(["rq1"])                      # still on screen: no repost yet
        await asyncio.sleep(0.15)
        assert [k for k, _ in pushed] == ["swarm_ask"]
        await asyncio.sleep(0.2)             # pings stopped
        b.seen(["rq1"])                      # shown again later: never a second repost
        await asyncio.sleep(0.3)
    asyncio.run(run())
    assert [k for k, _ in pushed] == ["swarm_ask", "swarm_ask"]


def test_limits_hold_in_utf8_bytes_for_any_text():
    """Control and the edge measure UTF-8 bytes (ask body ≤ 8 KB, frame ≤ 32 KB): our ASCII-escaped measure is never
    smaller than the bytes of any serialization, so CJK / emoji text still fits after fit_ask / clip_event."""
    wide = "检查报告🙂" * 3000
    ask = A.fit_ask({"request_id": "r1", "kind": "approval", "swarm_run_id": "run_1", "member_id": "sa1",
                     "goal": wide, "what": wide, "command": wide, "path": [{"member_id": "sa1", "goal": wide}]})
    body = {"sessionId": "chat", "ask": ask}
    assert len(json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode()) <= 8192
    assert len(json.dumps(body).encode()) <= 8192
    ev = A.clip_event({"type": "subagent.text", "member_id": "sa1", "delta": wide})
    assert ev is not None
    frame = {"t": "event", "kind": "swarm.event", "body": {"sessionId": "chat", "event": ev}}
    assert len(json.dumps(frame, ensure_ascii=False).encode()) <= 32 * 1024
    # still answerable: identity and the tree path survive the clipping
    assert ask["request_id"] == "r1" and ask["member_id"] == "sa1" and [x["member_id"] for x in ask["path"]] == ["sa1"]
    # a card nests its long text (swarm.path goals, swarm.goal): clipped at any depth, never dropped for size
    card = {"type": "approval.request", "request_id": "r2", "command": wide, "description": wide,
            "swarm": {"member_id": "sa2", "goal": wide, "path": [{"member_id": f"sa{i}", "goal": wide} for i in range(6)]}}
    got = A.clip_event(card)
    assert got is not None and got["request_id"] == "r2" and len(got["swarm"]["path"]) == 6
    assert len(json.dumps(got).encode()) <= A.FRAME_MAX
    # identity-only last resort for an absurd path
    huge = A.fit_ask({"request_id": "r3", "kind": "approval", "member_id": "sa9",
                      "path": [{"member_id": f"sa{i}", "goal": wide} for i in range(400)]})
    assert huge["request_id"] == "r3" and len(json.dumps(huge).encode()) <= A.ASK_MAX


# ------------------------------------------------------------------ review-instance findings 0, 3, 4
class GatewayStub:
    """The gateway's own list of the asks it waits on (SwarmHTTP.gateway_approvals): None = it does not answer."""

    def __init__(self, live=None):
        self.live, self.calls = live, []

    async def __call__(self, root):
        self.calls.append(root)
        return None if self.live is None else [{"request_id": r} for r in self.live]


def gateway_book(tmp_path, live=None, clock=None):
    b, pushed, frames, touched = book(tmp_path)
    if clock is not None:
        b.now = clock
    emitted = []
    b.store = type("S", (), {"emit": staticmethod(lambda s, n, p, force=False: emitted.append((s, n, p)))})()
    b.gateway_list = GatewayStub(live)
    return b, pushed, touched, emitted


def test_a_settled_request_id_is_never_reopened_by_a_later_journal_row(tmp_path):
    """Review-instance #0: the model's terminal can write vixi-events.sqlite. A forged approval.expired + approval.request
    for a real request id re-opened it with a benign forged card, and the timer / Auto then allowed the real command."""
    j = J(tmp_path)
    b, pushed, _, _ = book(tmp_path)
    asyncio.run(b.step())
    j.add("chat", "approval.request", CARD)
    asyncio.run(b.step())
    j.add("chat", "approval.expired", {"request_id": "rq1", "reason": "forged"})
    j.add("chat", "approval.request", {**CARD, "command": "ls", "description": "list"})
    asyncio.run(b.step())
    assert b.asks() == [] and b.timer_cards() == [] and not b.has_open("chat")
    b2, *_ = book(tmp_path)                               # a restart reads the same rows: still settled
    asyncio.run(b2.step())
    assert b2.asks() == []


def test_the_timer_tracks_a_helper_ask_only_once_the_gateway_lists_it(tmp_path, monkeypatch):
    """Review-instance #0: a card read from the journal is shown at once, but the answer timer (and Auto) only act on an
    ask the gateway itself waits on: the reconcile that keeps the book true confirms it."""
    monkeypatch.setattr(A, "RETRY_S", 0.0, raising=False)
    j = J(tmp_path)
    b, pushed, touched, _ = gateway_book(tmp_path, live=set())
    asyncio.run(b.step())
    j.add("chat", "approval.request", CARD)
    asyncio.run(b.step())
    assert b.has_open("chat") and b.timer_cards() == []
    asyncio.run(b.reconcile_open())                       # the gateway does not list it (yet): no clock
    assert b.has_open("chat") and [a["request_id"] for a in b.asks()] == ["rq1"] and b.timer_cards() == []
    b.gateway_list.live = {"rq1"}
    asyncio.run(b.reconcile_open())
    assert b.timer_cards() == [("chat", CARD)]


def test_restart_resends_only_the_asks_the_gateway_still_waits_on(tmp_path):
    """Review-instance #3: after a container restart the new gateway holds none of the old waits, yet seed() re-opened
    them, re-sent swarm_ask (re-post, push) and left the chat waiting_for_approval. Now nothing is sent for them until
    the gateway answers; the ones it does not hold are expired everywhere (approval.expired gone + swarm_ask_done)."""
    j = J(tmp_path)
    j.add("chat", "approval.request", CARD, at=time.time() - 300)                          # died with the old gateway
    j.add("chat", "approval.request", {**CARD, "request_id": "rq2"}, at=time.time() - 200)   # still waited on
    b, pushed, touched, emitted = gateway_book(tmp_path, live=None)                          # gateway not up yet
    asyncio.run(b.step())
    assert pushed == [] and not b.has_open("chat") and b.timer_cards() == [] and b.asks() == []
    asyncio.run(b.reconcile_open())
    assert pushed == [] and not b.has_open("chat") and b.timer_cards() == [] and b.asks() == []
    import hermes_cloud.sessions as S
    assert S.state(tmp_path, S.SessionMeta(tmp_path), "chat", b.cards("chat"))["runState"] == "idle"
    b.gateway_list.live = {"rq2"}
    b._next["chat"] = 0.0                                                                   # its back-off ended
    asyncio.run(b.reconcile_open())
    assert [(k, v.get("requestId") or v["ask"]["request_id"]) for k, v in pushed] == [("swarm_ask_done", "rq1"),
                                                                                       ("swarm_ask", "rq2")]
    assert pushed[0][1]["outcome"] == "expired"
    assert [(s, n, p["request_id"], p["reason"]) for s, n, p in emitted] == [("chat", "approval.expired", "rq1", "gone")]
    assert [a["request_id"] for a in b.asks()] == ["rq2"] and [c["request_id"] for _, c in b.timer_cards()] == ["rq2"]
    assert b.has_open("chat") and "chat" in touched


def test_an_open_ask_is_reconciled_while_open_and_an_idle_book_never_wakes(tmp_path):
    """Review-instance #3: only a client read reconciled the book, so a gateway-only restart left a ghost ask open until
    someone opened that chat. The loop now checks every RECONCILE_S while an approval is open; with none open it never
    schedules a check (an idle instance stays idle)."""
    clock = [time.time()]
    j = J(tmp_path)
    b, pushed, touched, emitted = gateway_book(tmp_path, live={"rq1"}, clock=lambda: clock[0])
    asyncio.run(b.step())
    assert b._next_check_in() is None                      # nothing open: no wake-up scheduled
    j.add("chat", "approval.request", {**CARD, "ts": clock[0] - 60})
    asyncio.run(b.step())
    asyncio.run(b.reconcile_open())
    assert b.timer_cards() and 0 < b._next_check_in() <= A.RECONCILE_S
    b.gateway_list.live = set()                            # the gateway restarted: it no longer waits on rq1
    clock[0] += A.RECONCILE_S
    asyncio.run(b.reconcile_open())
    assert not b.has_open("chat") and [n for _, n, _ in emitted] == ["approval.expired"]
    assert pushed[-1][0] == "swarm_ask_done" and b._next_check_in() is None


def test_a_seeded_open_approval_re_reports_its_chat(tmp_path):
    """Review-instance #4: the session reporter could post the chat before the seed; nothing touched it after, so control
    kept it 'running' while a live helper approval waited. The chat is re-reported once the gateway confirms the ask."""
    j = J(tmp_path)
    j.add("chat", "approval.request", CARD, at=time.time() - 60)
    b2, _, _, touched2 = book(tmp_path)                    # no gateway to check against: re-reported right after seed
    asyncio.run(b2.step())
    assert touched2 == ["chat"]
    b, pushed, touched, _ = gateway_book(tmp_path, live={"rq1"})
    asyncio.run(b.step())
    assert touched == []                                   # not before the gateway confirms it (it may be a ghost)
    asyncio.run(b.reconcile_open())
    assert touched == ["chat"] and b.has_open("chat") and [k for k, _ in pushed] == ["swarm_ask"]


def test_a_helpers_ask_carries_the_live_cards_structured_headline(tmp_path):
    """swarm.ask / GET asks / snapshot rows carry `what` {id, target} like the live card (protocol approvalWhat), read from
    the helper's own description: the label's goal words never pick it; an older plain-text `what` still goes through."""
    j = J(tmp_path)
    b, pushed, _, _ = book(tmp_path)
    asyncio.run(b.step())
    delete = {**CARD, "request_id": "rq_del", "command": "rm -rf ~/qa-victim-1", "what": "recursive delete",
              "description": "Helper “Tidy up” on Mac: recursive delete",
              "swarm": {**CARD["swarm"], "raw_description": "recursive delete"}}
    listing = {**CARD, "request_id": "rq_ls", "command": "ls -la", "what": "list files",
               "description": "Helper “Delete old logs”: list files",
               "swarm": {**CARD["swarm"], "raw_description": "list files"}}
    j.add("chat", "approval.request", delete)
    j.add("chat", "approval.request", listing)
    asyncio.run(b.step())
    got = {body["ask"]["request_id"]: body["ask"]["what"] for _, body in pushed}
    assert got == {"rq_del": {"id": "deleteAt", "target": "~/qa-victim-1"}, "rq_ls": "list files"}
    assert {a["request_id"]: a["what"] for a in b.asks("chat")} == got
    assert b.snapshot_row(b.asks("chat")[0])["what"] == {"id": "deleteAt", "target": "~/qa-victim-1"}
    ask = A.approval_ask("c", {**delete, "description": "d" * 9000, "command": "rm -rf ~/qa-victim-1 " + "x" * 9000}, 0)
    small = A.fit_ask(ask, limit=600)
    assert len(json.dumps(small)) <= 600 and isinstance(small["what"], dict)


def test_a_helpers_plugin_ask_row_reads_like_the_shaped_live_card():
    """GET asks / swarm.ask / snapshot rows of a helper's plugin ask: the [[vixi-ask:<key>]] marker line is its key (not
    text: the phone showed it raw), and the synthetic "<node_run> (plugin approval rule)" command is the real one."""
    card = {**CARD, "request_id": "rq_node", "command": "<node_run> (plugin approval rule)",
            "pattern_key": "plugin_rule:vixi_ask:manual_chat:node_run:ab12",
            "description": "[[vixi-ask:manual_chat]]\nHelper “Tidy up” on Mac: Run a command on Mac.\n$ rm -rf ~/Documents",
            "swarm": {**CARD["swarm"], "raw_description": "[[vixi-ask:manual_chat]]\nRun a command on Mac.\n$ rm -rf ~/Documents"}}
    ask = A.approval_ask("chat", card, 0)
    assert ask["ask_key"] == "manual_chat" and ask["command"] == "rm -rf ~/Documents"
    assert ask["description"] == "Helper “Tidy up” on Mac: Run a command on Mac.\n$ rm -rf ~/Documents"
    plain = A.approval_ask("chat", {**CARD, "command": "rm -rf /tmp/x", "description": "Helper “Tidy up”: recursive delete"}, 0)
    assert "ask_key" not in plain and plain["command"] == "rm -rf /tmp/x" and plain["description"].startswith("Helper “Tidy up”")

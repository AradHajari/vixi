"""Helpers' events and live feed (docs/SWARM.md §14.3): swarm_feed (relay to the ROOT chat, watched text batches, ring),
the per-member swarm.run throttle, the member watch route and the transcript reply."""
from __future__ import annotations

import json
import sqlite3
import threading
import time

import pytest

from hermes_cloud.hermes_plugin import swarm_events, swarm_feed
from hermes_cloud.swarm import store as st
from tests.test_swarm_http import env, req  # noqa: F401  (fixture + helper)


class Clock:
    def __init__(self, t=1000.0):
        self.t = t

    def __call__(self):
        return self.t


def feed(**kw):
    posts, emitted = [], []
    f = swarm_feed.Feed(post=posts.append, emit=lambda s, n, p: emitted.append((s, n, p)), **kw)
    return f, posts, emitted


ID = {"member_id": "sa_b", "subagent_id": "sa_b", "swarm_run_id": "run_1", "parent_id": "sa_a", "depth": 2,
      "child_session_id": "k_b"}


# ------------------------------------------------------------------------------------------ relay to the ROOT chat
def test_relay_journals_helper_events_on_the_root_chat_and_never_the_text():
    lineage = {"k_a": "chat"}
    f, posts, emitted = feed(resolve=lineage.get, run_of=lambda mid: None)
    assert f.relay("subagent.start", {**ID, "preview": "go"}, "k_a") is True        # depth 2: parent is helper k_a
    assert f.relay("subagent.tool", {**ID, "tool_name": "terminal", "tool_call_id": "c1"}, "k_a")
    assert f.relay("subagent.text", {**ID, "delta": "hmm"}, "k_a")
    assert f.relay("subagent.tool_done", {**ID, "tool_call_id": "c1", "duration_ms": 5}, "k_a")
    assert f.relay("subagent.complete", {**ID, "status": "completed"}, "k_a")
    assert [(s, n) for s, n, _ in emitted] == [("chat", "subagent.start"), ("chat", "subagent.tool"),
                                               ("chat", "subagent.tool_done"), ("chat", "subagent.complete")]
    assert all(p["member_id"] == "sa_b" and p["parent_id"] == "sa_a" and p["depth"] == 2 for _, _, p in emitted)
    assert posts == []                                                             # nobody watches sa_b


def test_relay_fills_the_member_and_run_and_resolves_a_root_chat_to_itself():
    f, _, emitted = feed(resolve=lambda sid: None, run_of={"sa_x": "run_9"}.get)
    f.relay("subagent.start", {"subagent_id": "sa_x", "depth": 1}, "chat")
    ((sid, name, p),) = emitted
    assert (sid, name, p["member_id"], p["swarm_run_id"]) == ("chat", "subagent.start", "sa_x", "run_9")
    assert f.relay("subagent.start", {"depth": 1}, "chat") is False               # no identity: not ours to send
    assert "chat" not in f.roots                                                   # "not a helper" is never cached


def test_a_helpers_root_is_resolved_once():
    calls = []

    def resolve(sid):
        calls.append(sid)
        return "chat"

    f, _, _ = feed(resolve=resolve, run_of=lambda m: "r")
    for _ in range(5):
        f.relay("subagent.tool", dict(ID), "k_a")
    assert calls == ["k_a"]


def test_without_a_live_root_turn_the_event_lands_in_the_root_journal(tmp_path, monkeypatch):
    """The main path: background helpers outlive the root turn (it ends ~0.1 s after the spawn). The sink falls back to
    one journal row on the ROOT chat; the sidecar's journal tail carries it to the screens."""
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setattr(swarm_events, "EMITTER", swarm_events.Emitter())
    f = swarm_feed.Feed(post=lambda b: None, resolve={"k_a": "chat"}.get, run_of=lambda m: None)
    f.relay("subagent.tool", {**ID, "tool_name": "terminal", "tool_call_id": "c1"}, "k_a")
    f.relay("subagent.text", {**ID, "delta": "never journaled"}, "k_a")
    f.relay("subagent.tool_done", {**ID, "tool_call_id": "c1", "duration_ms": 12, "preview": "ok"}, "k_a")
    db = sqlite3.connect(tmp_path / "vixi-events.sqlite")
    rows = db.execute("SELECT session, seq, name, payload FROM events ORDER BY seq").fetchall()
    assert [(s, q, n) for s, q, n, _ in rows] == [("chat", 1, "subagent.tool"), ("chat", 2, "subagent.tool_done")]
    body = json.loads(rows[1][3])
    assert body["member_id"] == "sa_b" and body["depth"] == 2 and body["tool_call_id"] == "c1" and body["seq"] == 2


def test_the_default_resolver_reads_the_store_lineage(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    s = st.Store(tmp_path / "swarm.db")
    st.set_default(s)
    try:
        s.record_child_start("chat", "sa_a", child_session_id="k_a", goal="A", depth=1)
        s.record_child_start("k_a", "sa_b", child_session_id="k_b", goal="B", depth=2, parent_id="sa_a")
        f = swarm_feed.Feed(post=lambda b: None, emit=lambda *a: None)
        assert f.root_of("k_b") == "chat" and f.root_of("k_a") == "chat" and f.root_of("chat") == "chat"
    finally:
        st.set_default(None)


# ------------------------------------------------------------------------------------------ watched text: batching
def test_unwatched_text_only_fills_the_ring():
    f, posts, _ = feed()
    f.text("chat", ID, "hello ")
    f.text("chat", ID, "world")
    assert f.live_text("sa_b") == "hello world" and f.pending == {} and f.thread is None and posts == []


def test_an_expired_watch_counts_as_unwatched():
    f, _, _ = feed()
    f.set_watched({"sa_b": time.time() - 1})
    assert f.is_watched("sa_b") is False
    f.set_watched({"sa_b": time.time() + 20})
    assert f.is_watched("sa_b") is True


def test_batches_go_out_at_most_four_a_second_per_member_and_flush_before_a_tool():
    clock = Clock()
    f = swarm_feed.Feed(post=lambda b: None, clock=clock)
    f._ensure_sender = lambda: None                    # drive _due() by hand
    f.set_watched({"sa_b": time.time() + 20, "sa_c": time.time() + 20})
    f.text("chat", ID, "a")
    f.text("chat", {**ID, "member_id": "sa_c", "subagent_id": "sa_c"}, "x")
    due, wait = f._due()
    assert sorted(m for m, _ in due) == ["sa_b", "sa_c"] and wait is None    # two members, both at once
    f.text("chat", ID, "b")
    clock.t += 0.1
    due, wait = f._due()
    assert due == [] and wait == pytest.approx(0.15)                        # 4/s: the next one 0.25 s after the last
    f.flush("sa_b")                                                         # a tool call: send now
    due, _ = f._due()
    assert [(m, b.text) for m, b in due] == [("sa_b", "b")]
    assert f.live_text("sa_b") is None                                      # persisted with the assistant message


def test_the_sender_thread_posts_identity_delta_and_seq_and_drops_when_unwatched():
    posted, got = [], threading.Event()

    def post(body):
        posted.append(body)
        got.set()

    f = swarm_feed.Feed(post=post)
    f.set_watched({"sa_b": time.time() + 20})
    f.text("chat", ID, "partial answer")
    assert got.wait(2)
    body = posted[0]
    assert body["session_id"] == "chat"
    gen = body["event"]["gen"]
    assert body["event"] == {"type": "subagent.text", **ID, "delta": "partial answer", "seq": 1, "gen": gen, "at": 0}
    got.clear()
    f.text("chat", ID, " and the rest")
    f.flush("sa_b", final=True)                          # completion: the last batch keeps the member's seq
    assert got.wait(2)
    deadline = time.time() + 2
    while "sa_b" in f.seq and time.time() < deadline:
        time.sleep(0.01)
    assert posted[1]["event"]["seq"] == 2 and posted[1]["event"]["delta"] == " and the rest"
    assert (posted[1]["event"]["gen"], posted[1]["event"]["at"]) == (gen, len("partial answer"))
    assert "sa_b" not in f.seq and "sa_b" not in f.stats
    f.set_watched({})                                    # the screen went away: nothing more is posted
    f.text("chat", ID, "more")
    assert f.pending == {}
    f.stop(join=1)
    assert len(posted) == 2


def test_a_slow_sidecar_keeps_only_the_newest_text():
    f, _, _ = feed()
    f._ensure_sender = lambda: None
    f.set_watched({"sa_b": time.time() + 20})
    f.text("chat", ID, "x" * (swarm_feed.BATCH_MAX + 10))
    b = f.pending["sa_b"]
    assert len(b.text) == swarm_feed.BATCH_MAX and b.dropped is True


# ------------------------------------------------------------------------------------------ watch rows
def test_watch_rows_set_clear_and_expire(tmp_path):
    s = st.Store(tmp_path / "swarm.db")
    s.kv_set("watch:sa_old", {"until": time.time() - 5})
    wid, until = swarm_feed.set_watch(s, "sa_b")
    assert until == pytest.approx(time.time() + 20, abs=2)
    assert set(swarm_feed.read_watched(s)) == {"sa_b"}
    assert s.kv_get("watch:sa_old")[0] is None                     # expired rows go in the same transaction
    assert swarm_feed.read_watched(s, now=until + 1) == {}       # past `until`: unwatched
    assert swarm_feed.clear_watch(s, "sa_b", wid) is True and swarm_feed.clear_watch(s, "sa_b", wid) is False


async def test_watch_route(env):  # noqa: F811
    api, host, store, events = env
    run = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="A")
    status, body = await req(api, "POST", f"runs/{run}/members/sa_a/watch")
    assert (status, body) == (200, {"ok": True, "ttl_s": 20, "watch_id": body["watch_id"]})
    assert store.kv_get("watch:sa_a")[0]["until"] > time.time() + 15
    status, body = await req(api, "DELETE", f"runs/{run}/members/sa_a/watch?watch_id={body['watch_id']}")
    assert status == 200 and body["removed"] is True and store.kv_get("watch:sa_a")[0] is None
    assert (await req(api, "POST", f"runs/{run}/members/root/watch"))[0] == 404
    assert (await req(api, "POST", f"runs/{run}/members/sa_nope/watch"))[0] == 404


# ------------------------------------------------------------------------------------------ transcript
async def test_transcript_cursor_after_and_live_text(env):  # noqa: F811
    api, host, store, events = env
    run = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="A")
    rows = [{"role": "user", "content": "go", "timestamp": 10.5}, {"role": "assistant", "content": "ok", "timestamp": 11.25}]

    async def gateway_get(path):
        host.gets = [*getattr(host, "gets", []), path]
        if path.startswith("/api/vixi/subagents/"):
            return 200, {"member_id": "sa_a", "live_text": "writing the rep"}
        return 200, {"messages": rows}

    api.gateway_get = gateway_get
    status, body = await req(api, "GET", f"members/sa_a/transcript?run={run}")
    assert status == 200 and body["cursor"] == "11.25" and body["source"] == "gateway" and body["status"] == "running"
    assert body["live_text"] == "writing the rep" and [m["content"] for m in body["messages"]] == ["go", "ok"]
    assert host.gets == ["/api/vixi/subagents/sa_a/live", "/api/sessions/ka/messages?inline_images=false"]
    rows.append({"role": "assistant", "content": "done", "timestamp": 12.0})
    status, body = await req(api, "GET", f"members/sa_a/transcript?run={run}&after=11.25")
    assert [m["content"] for m in body["messages"]] == ["done"] and body["cursor"] == "12.0"
    store.record_child_finish("sa_a", run_id=run, status="done")
    host.gets = []
    status, body = await req(api, "GET", f"members/sa_a/transcript?run={run}")
    assert body["live_text"] is None and host.gets == ["/api/sessions/ka/messages?inline_images=false"]


async def test_transcript_of_a_compacted_helper_reads_from_the_tip(env, tmp_path):  # noqa: F811
    api, host, store, events = env
    run = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="A")
    db = sqlite3.connect(tmp_path / "state.db")
    db.execute("CREATE TABLE sessions (id TEXT PRIMARY KEY, parent_session_id TEXT, source TEXT, model_config TEXT, "
               "end_reason TEXT, started_at REAL, ended_at REAL)")
    fork = json.dumps({"_delegate_from": "chat"})
    db.executemany("INSERT INTO sessions VALUES (?,?,?,?,?,?,?)", [
        ("ka", "chat", "subagent", fork, "compression", 1, 2),
        ("ka2", "ka", "subagent", fork, "compression", 2, 3),         # continuation (inherits the marker of ka)
        ("kx", "ka2", "subagent", json.dumps({"_delegate_from": "ka2"}), None, 3, None),   # ka2's own helper
        ("ka3", "ka2", "subagent", fork, None, 3, None),
    ])
    db.commit()
    await req(api, "GET", f"members/sa_a/transcript?run={run}")
    assert host.gets[-1] == "/api/sessions/ka3/messages?inline_images=false"


async def test_transcript_of_a_remote_helper_comes_from_the_kept_copy(env, monkeypatch):  # noqa: F811
    import sys
    import types

    api, host, store, events = env
    run = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_r", child_session_id="kr", goal="R", node="mac")
    mod = types.ModuleType("hermes_cloud.hermes_plugin.swarm_transcripts")
    mod.read = lambda run_id, member_id, *, after=None, home=None: ([{"role": "assistant", "content": "far"}], 7, False)
    monkeypatch.setitem(sys.modules, "hermes_cloud.hermes_plugin.swarm_transcripts", mod)
    import hermes_cloud.hermes_plugin as pkg
    monkeypatch.setattr(pkg, "swarm_transcripts", mod, raising=False)
    status, body = await req(api, "GET", f"members/sa_r/transcript?run={run}")
    assert status == 200 and body["source"] == "remote" and body["cursor"] == "7" and body["messages"][0]["content"] == "far"


# ------------------------------------------------------------------------------------------ swarm.run throttle
def run_ev(status="running", member=None, mstatus="running"):
    p = {"run_id": "r", "status": status, "spent_usd": 0.1}
    if member:
        p["member"] = {"id": member, "status": mstatus}
    return p


def test_swarm_run_throttle_is_per_member():
    sent = []
    e = swarm_events.Emitter(lambda s, n, p: sent.append(p))
    e.emit("chat", "swarm.run", run_ev(member="sa_a"))
    e.emit("chat", "swarm.run", run_ev(member="sa_b"))                  # another member, same second: goes out
    e.emit("chat", "swarm.run", run_ev(member="sa_a"))                  # same member, same second: held
    e.emit("chat", "swarm.run", {**run_ev(member="sa_b"), "member": {"id": "sa_b", "status": "running", "step": "s2"}})
    assert [p["member"]["id"] for p in sent] == ["sa_a", "sa_b"]
    e.emit("chat", "swarm.run", run_ev(member="sa_a", mstatus="done"))  # a member status change goes out at once
    assert [p["member"]["id"] for p in sent] == ["sa_a", "sa_b", "sa_a"]
    for k in list(e._last_run):
        e._last_run[k] = (time.monotonic() - 2, e._last_run[k][1])
    e.flush()
    assert len(sent) == 4 and sent[-1]["member"] == {"id": "sa_b", "status": "running", "step": "s2"}   # newest held


def test_a_held_member_update_never_carries_an_older_run_status():
    sent = []
    e = swarm_events.Emitter(lambda s, n, p: sent.append(p))
    e.emit("chat", "swarm.run", run_ev(member="sa_a"))
    e.emit("chat", "swarm.run", {**run_ev(member="sa_a"), "spent_usd": 0.2})       # held
    e.emit("chat", "swarm.run", run_ev(status="paused"))                          # run-level change: at once
    for k in list(e._last_run):
        e._last_run[k] = (time.monotonic() - 2, e._last_run[k][1])
    e.flush()
    assert [p["status"] for p in sent] == ["running", "paused", "paused"] and sent[-1]["member"]["id"] == "sa_a"


# ------------------------------------------------------------------------------------------ review-instance #9, #12
async def test_watch_renewals_are_passive_and_a_finished_helper_answers_404(env):  # noqa: F811
    """#9: a helper view renews its lease every 15 s: no user activity (it kept an instance with a parked helper awake
    for days); a member that no longer runs answers 404 (the client's watch loop stops for good)."""
    api, host, store, events = env
    bumps = []
    api.on_activity = lambda: bumps.append(1)
    run = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="A")
    status, body = await req(api, "POST", f"runs/{run}/members/sa_a/watch")
    assert status == 200
    assert (await req(api, "DELETE", f"runs/{run}/members/sa_a/watch?watch_id={body['watch_id']}"))[0] == 200
    assert bumps == []
    await req(api, "POST", f"runs/{run}/messages", {"to": "sa_a", "text": "hi"})   # a real action still counts
    assert bumps == [1]
    store.record_child_finish("sa_a", run_id=run, status="done")
    status, body = await req(api, "POST", f"runs/{run}/members/sa_a/watch")
    assert status == 404 and body["status"] == "done"
    assert swarm_feed.read_watched(store) == {}


async def test_a_renewal_with_time_left_writes_nothing(env):  # noqa: F811
    """#9: a renewal whose lease still has > 10 s left is answered from the row (no swarm.db write, no wake-up)."""
    api, host, store, events = env
    run = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="A")
    status, body = await req(api, "POST", f"runs/{run}/members/sa_a/watch")
    wid = body["watch_id"]
    stamp = store.conn().execute("SELECT updated_at FROM kv WHERE key='watch:sa_a'").fetchone()[0]
    status, again = await req(api, "POST", f"runs/{run}/members/sa_a/watch", {"watch_id": wid})
    assert status == 200 and again["watch_id"] == wid and 10 <= again["ttl_s"] <= 20
    assert store.conn().execute("SELECT updated_at FROM kv WHERE key='watch:sa_a'").fetchone()[0] == stamp


async def test_each_screen_holds_its_own_watch_lease(env):  # noqa: F811
    """#12: two screens watch one helper; one closes (DELETE with its watch_id): the other keeps its live text. A DELETE
    without a watch_id (an older client) never stops another screen: its lease runs out by itself."""
    api, host, store, events = env
    run = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_a", child_session_id="ka", goal="A")
    _, desk = await req(api, "POST", f"runs/{run}/members/sa_a/watch", {})
    _, phone = await req(api, "POST", f"runs/{run}/members/sa_a/watch", {})
    assert desk["watch_id"] and phone["watch_id"] and desk["watch_id"] != phone["watch_id"]
    status, body = await req(api, "DELETE", f"runs/{run}/members/sa_a/watch?watch_id={phone['watch_id']}")
    assert status == 200 and body["removed"] is True
    assert set(swarm_feed.read_watched(store)) == {"sa_a"}                       # the desktop still watches
    status, body = await req(api, "DELETE", f"runs/{run}/members/sa_a/watch")    # legacy: no watch_id
    assert status == 200 and body["removed"] is False and set(swarm_feed.read_watched(store)) == {"sa_a"}
    status, body = await req(api, "DELETE", f"runs/{run}/members/sa_a/watch", {"watch_id": desk["watch_id"]})
    assert body["removed"] is True and swarm_feed.read_watched(store) == {}
    assert store.kv_get("watch:sa_a")[0] is None                                 # the last lease took the row


def test_watch_leases_per_member_expire_and_read_the_old_row_shape(tmp_path):
    s = st.Store(tmp_path / "swarm.db")
    s.kv_set("watch:sa_old", {"until": time.time() + 30})                        # a row of the one-lease shape
    assert set(swarm_feed.read_watched(s)) == {"sa_old"}
    a, _ = swarm_feed.set_watch(s, "sa_b")
    b, _ = swarm_feed.set_watch(s, "sa_b", ttl_s=1)
    row = s.kv_get("watch:sa_b")[0]
    assert set(row["leases"]) == {a, b} and row["until"] == max(row["leases"].values())
    assert swarm_feed.read_watched(s, now=time.time() + 5) == {"sa_b": row["leases"][a], "sa_old": pytest.approx(time.time() + 30, abs=2)}
    time.sleep(1.1)
    c, _ = swarm_feed.set_watch(s, "sa_b")                                        # b expired: pruned on this write
    assert set(s.kv_get("watch:sa_b")[0]["leases"]) == {a, c}
    assert swarm_feed.clear_watch(s, "sa_b", "nope") is False and swarm_feed.clear_watch(s, "sa_b", None) is False
    assert swarm_feed.set_watch(s, "sa_b", watch_id="bad id!")[0] not in ("bad id!", a, c)   # not a lease id: a new one


# ------------------------------------------------------------------------------------------ review-instance #14, #16, #17
def splice(state, ev):
    """What a screen does with positions (§14.3): {gen, end, text} from the transcript's live_gen / live_end / live_text,
    then each subagent.text {gen, at, delta}. Returns "gap" when it must re-read the transcript."""
    if state["gen"] is not None and ev["gen"] < state["gen"]:
        return "old"
    if state["gen"] is None or ev["gen"] > state["gen"]:
        if ev["at"] != 0:
            return "gap"
        state.update(gen=ev["gen"], end=0, text="")
    if ev["at"] > state["end"]:
        return "gap"
    state["text"] += ev["delta"][state["end"] - ev["at"]:]
    state["end"] = max(state["end"], ev["at"] + len(ev["delta"]))
    return "ok"


def js_len(text):
    """A JS screen's ``text.length``: UTF-16 code units."""
    return len(text.encode("utf-16-le")) // 2


def js_splice(state, ev):
    """splice() as a JS screen runs it (§14.3): ``length`` / ``slice`` count UTF-16 code units."""
    if state["gen"] is not None and ev["gen"] < state["gen"]:
        return "old"
    if state["gen"] is None or ev["gen"] > state["gen"]:
        if ev["at"] != 0:
            return "gap"
        state.update(gen=ev["gen"], end=0, text="")
    if ev["at"] > state["end"]:
        return "gap"
    units = ev["delta"].encode("utf-16-le")[2 * (state["end"] - ev["at"]):]
    state["text"] += units.decode("utf-16-le")
    state["end"] = max(state["end"], ev["at"] + js_len(ev["delta"]))
    return "ok"


def drain(f, posts):
    deadline = time.time() + 3
    while time.time() < deadline:
        with f.cond:
            if not f.pending:
                break
        time.sleep(0.01)
    time.sleep(0.05)
    return [b["event"] for b in posts]


def test_opening_a_chat_mid_reply_neither_drops_nor_repeats_text():
    """#14: the screen read live_text, then text streamed BEFORE its watch took effect (in the ring, never posted), then
    the watch, then more text: positions + the ring sent at watch start splice to exactly the ring."""
    posts = []
    f = swarm_feed.Feed(post=posts.append)
    f.text("chat", ID, "Hello world, ")
    read = f.live_state("sa_b")                                            # GET transcript (t1)
    assert read["live_text"] == "Hello world, " and read["live_end"] == 13 and isinstance(read["live_gen"], int)
    f.text("chat", ID, "this is ")                                         # before the gateway saw the watch
    f.set_watched({"sa_b": time.time() + 20})                              # the watch takes effect (t_r)
    f.text("chat", ID, "the reply.")
    events = drain(f, posts)
    assert all(isinstance(e["gen"], int) and isinstance(e["at"], int) for e in events)
    state = {"gen": read["live_gen"], "end": read["live_end"], "text": read["live_text"]}
    assert [splice(state, e) for e in events] == ["ok"] * len(events)
    assert state["text"] == "Hello world, this is the reply." == f.live_text("sa_b")
    f.stop(join=1)


def test_a_flush_starts_a_new_generation_and_old_batches_are_recognisable():
    f, _, _ = feed()
    f._ensure_sender = lambda: None
    f.set_watched({"sa_b": time.time() + 20})
    f.text("chat", ID, "before the tool")
    g1 = f.live_state("sa_b")["live_gen"]
    f.flush("sa_b")                                                        # the assistant message was persisted
    after = f.live_state("sa_b")
    assert after["live_text"] is None and after["live_end"] == 0 and after["live_gen"] > g1
    f.text("chat", ID, "next")
    (mid, b), = f._due()[0]
    assert [(g, at, t) for g, at, t in b.segs] == [(g1, 0, "before the tool"), (after["live_gen"], 0, "next")]


def test_a_big_batch_goes_out_as_several_whole_events_that_fit_a_frame():
    """#16: the sidecar clips any frame over 8 KB to 999 chars; a batch is split into events of <= ~6 KB escaped, with
    consecutive seq and positions, so nothing is ever clipped."""
    from hermes_cloud.swarm import asks

    for text in ("x" * 9000, "漢字" * 750 + "🙂" * 300, 'line "x"\n' * 900):
        posts = []
        f = swarm_feed.Feed(post=posts.append)
        f._ensure_sender = lambda: None
        f.set_watched({"sa_b": time.time() + 20})
        f.text("chat", ID, text)
        f._ensure_sender = swarm_feed.Feed._ensure_sender.__get__(f)
        f.flush("sa_b", final=True)
        f._ensure_sender()
        events = drain(f, posts)
        assert len(events) > 1 and "".join(e["delta"] for e in events) == text
        assert [e["seq"] for e in events] == list(range(1, len(events) + 1))
        assert [e["at"] for e in events] == [sum(js_len(x["delta"]) for x in events[:i]) for i in range(len(events))]
        assert all(asks.clip_event(e) is e for e in events)                 # each fits: never clipped
        f.stop(join=1)


def test_the_ring_restarts_at_a_new_model_turn():
    """#17: the schema-retry turn of a helper (no tool event in between) restarts the ring (vixi_events.new_turn ->
    flush): live_text is only the retry's text, never the persisted first answer again."""
    f, _, _ = feed()
    f.relay("subagent.start", {**ID}, "chat")
    f.text("chat", ID, "Here is my prose answer.")
    f.flush("sa_b")                                                        # p31: the retry turn starts
    f.text("chat", ID, '{"status":"done","summary":"x"}')
    assert f.live_text("sa_b") == '{"status":"done","summary":"x"}'


# ------------------------------------------------------------------------------------------ review-instance #14, #15 (route)
async def test_transcript_returns_positions_and_a_remote_helpers_live_text(env, monkeypatch):  # noqa: F811
    import sys
    import types

    api, host, store, events = env
    run = store.ensure_run("chat")["id"]
    store.record_child_start("chat", "sa_r", child_session_id="kr", goal="R", node="mac")
    mod = types.ModuleType("hermes_cloud.hermes_plugin.swarm_transcripts")
    mod.read = lambda run_id, member_id, *, after=None, home=None: ([{"role": "user", "content": "R"}], 7, False)
    monkeypatch.setitem(sys.modules, "hermes_cloud.hermes_plugin.swarm_transcripts", mod)
    import hermes_cloud.hermes_plugin as pkg
    monkeypatch.setattr(pkg, "swarm_transcripts", mod, raising=False)
    gets = []

    async def gateway_get(path):
        gets.append(path)
        return 200, {"member_id": "sa_r", "live_text": "The answer is long and ", "live_gen": 42, "live_end": 23}

    api.gateway_get = gateway_get
    status, body = await req(api, "GET", f"members/sa_r/transcript?run={run}")
    assert status == 200 and body["source"] == "remote" and body["live_text"] == "The answer is long and "
    assert body["live_gen"] == 42 and body["live_end"] == 23 and gets == ["/api/vixi/subagents/sa_r/live"]
    store.record_child_finish("sa_r", run_id=run, status="done")
    gets.clear()
    status, body = await req(api, "GET", f"members/sa_r/transcript?run={run}")
    assert body["live_text"] is None and gets == []                       # finished: the transcript has it all


def test_positions_count_utf16_code_units_so_a_js_splice_keeps_every_emoji_and_letter():
    """review-instance-fixes #14 (§14.3): gen / at / live_end count UTF-16 code units, what JS length / slice count. With
    code points a screen's splice after 'Done 🚀 ' cut the next delta's first letter ('Done 🚀 uild ok.')."""
    posts = []
    f = swarm_feed.Feed(post=posts.append)
    f._ensure_sender = lambda: None
    f.set_watched({"sa_b": time.time() + 20})
    f.text("chat", ID, "Hi 🙂 ")
    read = f.live_state("sa_b")
    assert read["live_end"] == js_len("Hi 🙂 ") == 6
    for piece in ("Done 🚀 ", "build ok. ", "Next: tests."):
        f.text("chat", ID, piece)
    f._ensure_sender = swarm_feed.Feed._ensure_sender.__get__(f)
    f._ensure_sender()
    events = drain(f, posts)
    state = {"gen": read["live_gen"], "end": read["live_end"], "text": read["live_text"]}
    assert all(js_splice(state, e) == "ok" for e in events)
    assert state["text"] == "Hi 🙂 Done 🚀 build ok. Next: tests." == f.live_text("sa_b")
    assert f.live_state("sa_b")["live_end"] == js_len(state["text"])
    assert swarm_feed.chunks("🙂" * 4000)[1][0] == 2 * len(swarm_feed.chunks("🙂" * 4000)[0][1])   # offsets in units
    f.stop(join=1)

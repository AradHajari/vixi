"""Session reporter -> control POST /internal/instance/sessions, and the sidecar's /meta + /messages routes
(cross-device contract, Sidecar)."""
import asyncio
import json
import shutil
import sqlite3
import tempfile
import time
from pathlib import Path

import pytest

from hermes_cloud import outcomes
from hermes_cloud.agent import Agent
from hermes_cloud.config import Settings
from fakes import API_KEY, TOKEN, make_fake_api, make_fake_control, send_json, send_stream_head

MAC = "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b"
DAY_AGO = time.time() - 86400


@pytest.fixture
async def agent(monkeypatch):
    d = Path(tempfile.mkdtemp(prefix="hc", dir="/tmp"))
    api = make_fake_api()
    control = make_fake_control()
    posted: list = []

    # The gateway's chats (id -> session fields) and control's index, both mutable by the tests.
    gw: dict = {"s1": {"title": "Trip plan", "started_at": DAY_AGO, "last_active": DAY_AGO + 60}}
    index: list = []

    async def sessions_report(req, w):
        assert req.headers.get("authorization") == f"Instance {TOKEN}"
        posted.append(req.json())
        await send_json(w, 200, {"applied": len(req.json().get("sessions", [])), "deleted": len(req.json().get("deleted", [])), "sockets": 1})

    async def sessions_index(req, w):
        assert req.headers.get("authorization") == f"Instance {TOKEN}"
        await send_json(w, 200, {"sessions": index})

    async def session_get(req, w):
        path = req.path.split("?", 1)[0]
        if path == "/api/sessions":
            data = [{"id": k, **v} for k, v in gw.items() if not (v.get("archived") or v.get("hidden"))]
            await send_json(w, 200, {"object": "list", "data": data, "has_more": False})
            return
        sid = path.rsplit("/", 1)[1]
        if sid not in gw:
            await send_json(w, 404, {"error": {"code": "not_found", "message": "Session not found"}})
            return
        await send_json(w, 200, {"object": "hermes.session", "session": {"id": sid, **gw[sid]}})

    async def chat_stream(req, w):
        sid = req.path.split("/")[3]
        if sid == "busy":
            await send_json(w, 409, {"error": {"code": "run_active", "message": "running", "run_id": "run_old"}})
            return
        api.state.setdefault("bodies", []).append(req.json())
        await send_stream_head(w)
        for name in ("run.started", "message.started", "assistant.delta", "done"):
            w.write(f"event: {name}\ndata: {json.dumps({'run_id': 'run_new', 'session_id': sid})}\n\n".encode())
            await w.drain()
            await asyncio.sleep(0.02)

    control.routes.insert(0, ("POST", "/internal/instance/sessions", sessions_report))
    control.routes.insert(0, ("GET", "/internal/instance/sessions", sessions_index))
    api.routes.insert(0, ("POST", "/api/sessions/", chat_stream))
    api.routes.insert(0, ("GET", "/api/sessions", session_get))
    await api.start()
    await control.start()
    home = d / "data"
    home.mkdir()
    (home / ".env").write_text(f"API_SERVER_KEY={API_KEY}\n")
    s = Settings(api_url=control.base, instance_token=TOKEN, instance_id="inst_1", hermes_home=home,
                 api_host="127.0.0.1", api_port=api.port, socket_path=d / "a.sock", report_interval=60, poll_interval=0.2)
    a = Agent(s, proc=d / "noproc")
    a.gw, a.index = gw, index   # test handles
    yield a, api, posted, home
    await a.http.aclose()
    await control.stop()
    await api.stop()
    shutil.rmtree(d, ignore_errors=True)


def _journal(home: Path, session: str, run_id: str, state: str, seqs: int):
    db = sqlite3.connect(home / "vixi-events.sqlite")
    db.execute("CREATE TABLE IF NOT EXISTS events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, PRIMARY KEY(session, seq))")
    db.execute("CREATE TABLE IF NOT EXISTS runs (session TEXT PRIMARY KEY, run_id TEXT, state TEXT, updated REAL)")
    with db:
        for i in range(1, seqs + 1):
            db.execute("INSERT OR REPLACE INTO events VALUES (?, ?, 'assistant.delta', '{}', ?)", (session, i, time.time()))
        db.execute("INSERT OR REPLACE INTO runs VALUES (?, ?, ?, ?)", (session, run_id, state, time.time()))
    db.close()


async def test_reporter_posts_changed_sessions_with_contract_shape(agent):
    a, _, posted, home = agent
    status, _, body = await a.handle_tunnel_local("PUT", "/hermes-cloud/sessions/s1/meta", {},
                                                  json.dumps({"origin": {"kind": "node", "deviceId": MAC, "name": "MacBook", "os": "macos"}}).encode())
    assert status == 200 and json.loads(body)["origin"]["deviceId"] == MAC
    _journal(home, "s1", "run_1", "running", 4)
    rep = a.session_reporter
    rep.scan()
    assert await rep.flush()
    (batch,) = posted
    (row,) = batch["sessions"]
    assert set(row) == {"id", "title", "origin", "runState", "runId", "lastSeq", "lastActive", "devices"}
    assert row["devices"] == [{"deviceId": MAC, "state": "connected", "isDefault": True, "lastUsedAt": None}]
    assert row["id"] == "s1" and row["title"] == "Trip plan" and row["runState"] == "running" and row["runId"] == "run_1"
    assert row["lastSeq"] == 4 and row["origin"] == {"kind": "node", "deviceId": MAC, "name": "MacBook", "os": "macos"}
    assert isinstance(row["lastActive"], int) and abs(row["lastActive"] - time.time() * 1000) < 60_000
    rep.scan()
    assert await rep.flush() and len(posted) == 1                # nothing changed: nothing sent
    _journal(home, "s1", "run_1", "completed", 6)
    time.sleep(0.01)
    rep.scan()
    await rep.flush()
    assert posted[-1]["sessions"][0]["runState"] == "completed" and posted[-1]["sessions"][0]["lastSeq"] == 6
    # a second meta write is ignored (first wins) and does not re-report
    status, _, body = await a.handle_tunnel_local("PUT", "/hermes-cloud/sessions/s1/meta", {},
                                                  json.dumps({"origin": {"kind": "cloud", "deviceId": None, "name": "Vixi cloud", "os": None}}).encode())
    assert json.loads(body)["origin"]["kind"] == "node" and not rep._dirty
    status, _, _ = await a.handle_tunnel_local("PUT", "/hermes-cloud/sessions/s1/meta", {}, b'{"origin": {"kind": "x"}}')
    assert status == 400


async def test_a_forks_first_report_names_its_parent_once(agent):
    a, _, posted, _home = agent
    a.gw["f1"] = {"title": "Trip plan #2", "started_at": DAY_AGO, "last_active": DAY_AGO + 90}
    rep = a.session_reporter
    rep.forked("f1", "s1")
    assert await rep.flush()
    (row,) = posted[-1]["sessions"]
    assert row["id"] == "f1" and row["forkOf"] == "s1"
    rep.touch("f1")
    assert await rep.flush()
    assert all("forkOf" not in r for b in posted[1:] for r in b["sessions"])   # sent once, then forgotten


async def test_devices_routes_validate_connect_disconnect_and_report(agent):
    from hermes_cloud.hands import Node
    a, _, posted, _ = agent
    PC = "11111111-2222-4333-8444-555555555555"
    a.hands.nodes[MAC] = Node(device_id=MAC, name="MacBook", os="macos", caps=["terminal"])
    a.hands.nodes[PC] = Node(device_id=PC, name="Gaming PC", os="windows", caps=["terminal"])
    a.hands.nodes["b1"] = Node(device_id="b1", name="Chrome", os="chrome", caps=["browser"])
    base = "/hermes-cloud/sessions/s1/devices"

    async def call(method, path, body=b""):
        status, _, out = await a.handle_tunnel_local(method, path, {}, body)
        return status, json.loads(out)

    assert await call("GET", base) == (200, {"devices": [], "defaultDeviceId": None})
    await a.handle_tunnel_local("PUT", "/hermes-cloud/sessions/s1/meta", {},
                                json.dumps({"origin": {"kind": "node", "deviceId": MAC, "name": "MacBook", "os": "macos"}}).encode())
    st, v = await call("GET", base)
    assert v["defaultDeviceId"] == MAC and v["devices"][0]["addedBy"] == "origin"
    st, v = await call("PUT", f"{base}/{PC}", b'{"default": true}')
    assert st == 200 and v["defaultDeviceId"] == PC and [d["addedBy"] for d in v["devices"]] == ["origin", "user"]
    st, v = await call("DELETE", f"{base}/{PC}")
    assert v["defaultDeviceId"] == MAC and v["devices"][1]["state"] == "disconnected"
    assert (await call("PUT", f"{base}/b1"))[0] == 404                      # a browser is not a device here
    assert (await call("PUT", f"{base}/nope"))[1]["error"]["code"] == "not_found"
    assert (await call("PUT", f"{base}/{PC}", b'{"default": 1}'))[0] == 400
    assert (await call("POST", base))[0] == 405
    # a node call that reaches a computer stamps it; a new computer joins as addedBy agent
    LNX = "22222222-2222-4333-8444-555555555555"
    await a._device_used("s1", {"ok": True, "node_id": LNX})
    v = (await call("GET", base))[1]
    lnx = next(d for d in v["devices"] if d["deviceId"] == LNX)
    assert lnx["addedBy"] == "agent" and lnx["lastUsedAt"] and v["defaultDeviceId"] == MAC
    a.session_reporter.scan()
    assert await a.session_reporter.flush()
    devs = posted[-1]["sessions"][0]["devices"]
    assert {d["deviceId"]: d["state"] for d in devs} == {MAC: "connected", PC: "disconnected", LNX: "connected"}


async def test_messages_starts_a_run_and_passes_409_through(agent):
    a, api, _, _ = agent
    status, _, body = await a.handle_tunnel_local("POST", "/hermes-cloud/sessions/s9/messages", {},
                                                  json.dumps({"message": "hello", "metadata": {"x": 1}}).encode())
    assert status == 202 and json.loads(body) == {"runId": "run_new"}
    # Default thinking = medium (sf2: Default/Fast/Best = medium/low/high), sent with every run.
    assert api.state["bodies"] == [{"message": "hello", "metadata": {"x": 1}, "model_options": {"reasoning": {"enabled": True, "effort": "medium"}}}]
    status, _, body = await a.handle_tunnel_local("POST", "/hermes-cloud/sessions/busy/messages", {}, b'{"message": "hi"}')
    assert status == 409 and json.loads(body)["error"] == {"code": "run_active", "message": "running", "run_id": "run_old"}
    status, _, _ = await a.handle_tunnel_local("POST", "/hermes-cloud/sessions/s9/messages", {}, b'{}')
    assert status == 400
    await asyncio.gather(*a._message_tasks)


async def test_stream_route_honours_last_event_id(agent):
    a, _, _, home = agent
    _journal(home, "s1", "run_1", "running", 5)
    status, hdrs, gen = await a.handle_tunnel_local("GET", "/hermes-cloud/sessions/s1/stream?after=1",
                                                    {"Last-Event-ID": "3"}, b"")
    assert status == 200 and hdrs["content-type"] == "text/event-stream"
    buf = b""
    async for chunk in gen:
        buf += chunk
        if buf.count(b"id: ") >= 2:
            break
    await gen.aclose()
    assert b"id: 4\n" in buf and b"id: 5\n" in buf and b"id: 3\n" not in buf


def _events(home: Path, session: str, events: list[tuple[str, dict, float]], *, run: tuple[str, str] | None = None):
    """Seed the journal with real event names / payloads (and optionally the runs row)."""
    db = sqlite3.connect(home / "vixi-events.sqlite")
    db.execute("CREATE TABLE IF NOT EXISTS events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, PRIMARY KEY(session, seq))")
    db.execute("CREATE TABLE IF NOT EXISTS runs (session TEXT PRIMARY KEY, run_id TEXT, state TEXT, updated REAL)")
    with db:
        start = db.execute("SELECT COALESCE(MAX(seq), 0) FROM events WHERE session=?", (session,)).fetchone()[0]
        for i, (name, payload, at) in enumerate(events, start + 1):
            db.execute("INSERT INTO events VALUES (?, ?, ?, ?, ?)", (session, i, name, json.dumps({**payload, "seq": i}), at))
        if run:
            db.execute("INSERT OR REPLACE INTO runs VALUES (?, ?, ?, ?)", (session, run[0], run[1], time.time()))
    db.close()


def _due_now(rep):
    """Fast-forward the title re-checks."""
    for due in rep._rechecks.values():
        due[:] = [0.0 for _ in due]


async def test_title_is_reread_after_each_run_even_when_one_is_known(agent):
    a, _, posted, home = agent
    rep = a.session_reporter
    a.gw["s1"]["title"] = "Use the terminal tool to run exactly"   # derived from the first words
    _journal(home, "s1", "run_1", "running", 2)
    rep.scan()
    await rep.flush()
    assert posted[-1]["sessions"][0]["title"] == "Use the terminal tool to run exactly"
    time.sleep(0.01)
    _journal(home, "s1", "run_1", "completed", 3)
    rep.scan()
    await rep.flush()
    a.gw["s1"]["title"] = "Sleep then touch a file"                 # the model's title lands a few seconds later
    _due_now(rep)
    rep.scan()
    await rep.flush()
    assert posted[-1]["sessions"][0]["title"] == "Sleep then touch a file"


async def test_rename_through_the_tunnel_is_reported(agent):
    a, _, posted, _ = agent
    rep = a.session_reporter
    a.gw["s1"]["title"] = "QA web rename"
    rep.after_api("PATCH", "/api/sessions/s1", 200)
    rep.after_api("PATCH", "/api/sessions/s2", 409)    # refused: nothing to report
    assert rep._dirty == {"s1"}
    await rep.flush()
    (row,) = posted[-1]["sessions"]
    assert row["id"] == "s1" and row["title"] == "QA web rename" and "deleted" not in posted[-1]


async def test_renaming_an_old_chat_keeps_its_last_activity(agent):
    """A chat with no runs row and no journal (from before p04, Telegram, cron): a rename must not report it as active
    now, or every device would move it to the top of Today."""
    a, _, posted, _ = agent
    rep = a.session_reporter
    a.gw["s1"]["title"] = "Renamed"
    rep.after_api("PATCH", "/api/sessions/s1", 200)
    await rep.flush()
    (row,) = posted[-1]["sessions"]
    assert row["lastActive"] == int((DAY_AGO + 60) * 1000) and row["runState"] == "idle"
    # Only started_at known: that is used.
    a.gw["s2"] = {"title": "Cron chat", "started_at": DAY_AGO}
    rep.touch("s2")
    await rep.flush()
    assert posted[-1]["sessions"][0]["lastActive"] == int(DAY_AGO * 1000)
    # The gateway can't answer and nothing is journaled: the last reported time, else nothing (skipped, not "now").
    a.gw.clear()
    rep.info = _unknown
    rep.touch("s1")
    rep.touch("s9")
    n = len(posted)
    await rep.flush()
    assert len(posted) == n + 1 and [(r["id"], r["lastActive"]) for r in posted[-1]["sessions"]] == [("s1", int((DAY_AGO + 60) * 1000))]
    assert not rep._dirty


async def _unknown(_sid):
    return None


async def test_delete_through_the_tunnel_is_reported_and_forgotten(agent):
    a, _, posted, home = agent
    rep = a.session_reporter
    await a.handle_tunnel_local("PUT", "/hermes-cloud/sessions/s1/meta", {},
                                json.dumps({"origin": {"kind": "node", "deviceId": MAC, "name": "MacBook", "os": "macos"}}).encode())
    assert a.session_meta.get("s1")
    del a.gw["s1"]
    rep.after_api("DELETE", "/api/sessions/s1?x=1", 204)
    rep.after_api("DELETE", "/api/sessions/s3", 409)   # active turn: the gateway refused, the chat stays
    await rep.flush()
    assert posted[-1] == {"deleted": ["s1"]}
    assert a.session_meta.get("s1") is None and not rep._dirty and not rep._deleted
    # A late run-state replay can't resurrect it: the row's GET is 404, so it goes out as a delete again.
    _journal(home, "s1", "run_9", "completed", 1)
    rep.touch("s1")
    await rep.flush()
    assert posted[-1] == {"deleted": ["s1"]}


async def test_dirty_session_the_gateway_no_longer_has_is_reported_deleted(agent):
    a, _, posted, _ = agent
    rep = a.session_reporter
    a.gw["s2"] = {"title": "Archived", "archived": True}
    rep.touch("gone")
    rep.touch("s1")
    rep.touch("s2")
    await rep.flush()
    (body,) = posted
    assert [r["id"] for r in body["sessions"]] == ["s1"] and body["deleted"] == ["gone", "s2"]


async def test_a_helper_session_is_never_a_chat_row(agent):
    """QA-OTHER-2: a delegate_task child (source subagent / is_internal_child) that got a run row must not be listed
    (the owner saw a failed "Subagent: RUN CONTEXT ... #2" chat); one control already lists is removed by reconcile."""
    a, _, posted, home = agent
    rep = a.session_reporter
    old = int(time.time() * 1000) - 3600_000
    a.gw["helper"] = {"title": "Subagent: RUN CONTEXT (run run_0aa8; you are... #2", "source": "subagent",
                      "parent_session_id": "s1", "started_at": DAY_AGO}
    a.gw["child"] = {"title": "Research", "source": "api_server", "is_internal_child": True, "started_at": DAY_AGO}
    _journal(home, "helper", "run_h", "failed", 2)
    rep.scan()
    rep.touch("child")
    a.index[:] = [{"id": "helper", "title": "Subagent: RUN CONTEXT", "lastActive": old},
                  {"id": "s1", "title": "Trip plan", "lastActive": old}]
    await rep.reconcile()
    await rep.flush()
    (body,) = posted
    assert not body.get("sessions")
    assert sorted(body["deleted"]) == ["child", "helper"]


async def test_reconcile_heals_ghosts_and_stale_titles(agent):
    a, _, posted, _ = agent
    rep = a.session_reporter
    old = int(time.time() * 1000) - 3600_000
    a.index[:] = [{"id": "ghost", "title": "Deleted chat", "lastActive": old},
                  {"id": "fresh", "title": None, "lastActive": int(time.time() * 1000)},   # just created: not yet listed
                  {"id": "s1", "title": "Use the terminal tool", "lastActive": old}]
    await rep.reconcile()
    assert rep._dirty == {"ghost", "s1"}
    await rep.flush()
    (body,) = posted
    assert body["deleted"] == ["ghost"]
    assert [(r["id"], r["title"]) for r in body["sessions"]] == [("s1", "Trip plan")]
    # In sync: nothing to do.
    a.index[:] = [{"id": "s1", "title": "Trip plan", "lastActive": old}]
    await rep.reconcile()
    assert not rep._dirty


async def test_send_now_is_not_served_as_the_persons_stop(agent):
    """Send now / a steer that ends the turn (POST /interrupt) also ends run.cancelled; it must never read "you stopped it"."""
    a, _, posted, home = agent
    rep = a.session_reporter
    t0 = time.time() - 20
    for rid in ("run_sn", "run_sn_fb", "run_stop"):
        um = json.dumps({"role": "user", "content": f"go {rid}"})
        _events(home, rid, [
            ("run.started", {"run_id": rid, "session_id": rid, "user_message": um, "ts": t0}, t0),
            ("run.cancelled", {"run_id": rid, "interrupted": True, "ts": t0 + 9}, t0 + 9),
        ], run=(rid, "cancelled"))
    rep.after_api("POST", "/v1/runs/run_sn/interrupt", 202)
    rep.after_api("POST", "/v1/runs/run_sn_fb/interrupt", 202)
    await rep.drain()
    outcomes.note_stop(home, "run_sn_fb", time.time() + 6)    # the client's own fallback Stop after the grace
    outcomes.note_stop(home, "run_stop", time.time())          # a real Stop
    rep.scan()
    by = {}
    for sid in ("run_sn", "run_sn_fb", "run_stop"):
        _, _, body = await a.handle_tunnel_local("GET", f"/hermes-cloud/sessions/{sid}/runs", {}, b"")
        (r,) = json.loads(body)["runs"]
        assert r["state"] == "cancelled"
        by[sid] = r.get("by")
    assert by == {"run_sn": "send_now", "run_sn_fb": "send_now", "run_stop": None}


async def test_runs_route_serves_the_stopped_outcome(agent):
    a, _, posted, home = agent
    rep = a.session_reporter
    t0 = time.time() - 20
    rid = "run_7ef7"
    um = json.dumps({"role": "user", "content": "Use the terminal tool to run exactly: `sleep 45`"})
    _events(home, "s1", [
        ("run.started", {"run_id": rid, "session_id": "s1", "user_message": um, "ts": t0}, t0),
        ("tool.started", {"run_id": rid, "tool_call_id": "c0", "tool_name": "read_file", "ts": t0 + 1}, t0 + 1),
        ("tool.completed", {"run_id": rid, "tool_call_id": "c0", "ts": t0 + 1.5}, t0 + 1.5),
        ("tool.started", {"run_id": rid, "tool_call_id": "c1", "tool_name": "terminal", "args": {"command": "sleep 600"},
                          "preview": "sleep 600", "ts": t0 + 2}, t0 + 2),
        ("tool.failed", {"run_id": rid, "tool_call_id": "c1", "is_error": True, "ts": t0 + 9.47}, t0 + 9.47),
        ("run.cancelled", {"run_id": rid, "interrupted": True, "ts": t0 + 9.69}, t0 + 9.69),
    ], run=(rid, "cancelled"))
    # The user's Stop, seen at the tunnel (after_api stamps "now"; here it is pinned to just before the kill).
    rep.after_api("POST", "/v1/runs/run_other/stop", 202)
    rep.after_api("POST", "/v1/runs/run_refused/stop", 404)
    await rep.drain()   # sqlite writes are queued off the event loop
    db = sqlite3.connect(home / "vixi-session-meta.sqlite")
    assert [r[0] for r in db.execute("SELECT run_id FROM run_outcomes WHERE stop_at IS NOT NULL")] == ["run_other"]
    db.close()
    outcomes.note_stop(home, rid, t0 + 9.3)
    rep.scan()
    status, _, body = await a.handle_tunnel_local("GET", "/hermes-cloud/sessions/s1/runs", {}, b"")
    assert status == 200
    (run,) = json.loads(body)["runs"]
    assert run["runId"] == rid and run["state"] == "cancelled" and run["stoppedCalls"] == ["c1"] and run["error"] is None
    # The killed step itself, for a transcript that never stored its call.
    assert run["stoppedSteps"] == [{"callId": "c1", "name": "terminal", "args": {"command": "sleep 600"},
                                    "preview": "sleep 600", "startedAt": int((t0 + 2) * 1000)}]
    assert run["userText"] == "Use the terminal tool to run exactly: `sleep 45`"
    assert run["startedAt"] == int(t0 * 1000) and run["endedAt"] == int((t0 + 9.69) * 1000)
    # Wrong method -> 405; another chat has none.
    assert (await a.handle_tunnel_local("POST", "/hermes-cloud/sessions/s1/runs", {}, b""))[0] == 405
    assert json.loads((await a.handle_tunnel_local("GET", "/hermes-cloud/sessions/s9/runs", {}, b""))[2]) == {"runs": [], "timings": []}
    # Deleting the chat drops its outcomes.
    del a.gw["s1"]
    rep.after_api("DELETE", "/api/sessions/s1", 204)
    await rep.drain()
    assert json.loads((await a.handle_tunnel_local("GET", "/hermes-cloud/sessions/s1/runs", {}, b""))[2]) == {"runs": [], "timings": []}


async def test_failed_and_interrupted_outcomes(agent):
    a, _, _, home = agent
    rep = a.session_reporter
    t0 = time.time() - 60
    _events(home, "s1", [
        ("run.started", {"run_id": "rf", "user_message": {"role": "user", "content": [{"type": "text", "text": "go"}]}, "ts": t0}, t0),
        ("tool.started", {"run_id": "rf", "tool_call_id": "c1", "ts": t0 + 1}, t0 + 1),
        ("run.failed", {"run_id": "rf", "error": {"message": "Model unavailable"}, "ts": t0 + 2}, t0 + 2),
    ], run=("rf", "failed"))
    await rep.scan_async()   # the loop's path: sqlite in worker threads
    _events(home, "s1", [
        ("run.started", {"run_id": "ri", "user_message": {"role": "user", "content": "again"}, "ts": t0 + 10}, t0 + 10),
        ("tool.started", {"run_id": "ri", "tool_call_id": "c2", "ts": t0 + 11}, t0 + 11),
    ], run=("ri", "cancelled"))   # gateway restart: reset_stale_runs, no run.cancelled, no Stop
    time.sleep(0.01)
    rep.scan()
    runs = json.loads((await a.handle_tunnel_local("GET", "/hermes-cloud/sessions/s1/runs", {}, b""))[2])["runs"]
    assert [(r["runId"], r["state"], r["userText"], r["stoppedCalls"], r["error"]) for r in runs] == [
        ("rf", "failed", "go", [], "Model unavailable"),
        ("ri", "interrupted", "again", ["c2"], None),
    ]


async def test_runs_route_serves_server_times_for_completed_and_stopped_turns(agent):
    """QA r5 #33: "Worked for" read client clocks (4m 32s for a ~66 s turn; "3s" after Stop on an 18 s run) because a
    completed turn had no server start / end. Every run's times are now served in ``timings``; ``runs`` is unchanged."""
    a, _, _, home = agent
    rep = a.session_reporter
    t0 = 1_700_000_000.0
    _events(home, "s1", [
        ("run.started", {"run_id": "rc", "user_message": {"role": "user", "content": "hi"}, "ts": t0}, t0),
        ("run.completed", {"run_id": "rc", "ts": t0 + 66.25}, t0 + 66.25),
    ], run=("rc", "completed"))
    rep.scan()
    _events(home, "s1", [
        ("run.started", {"run_id": "rs", "user_message": {"role": "user", "content": "go"}, "ts": t0 + 100}, t0 + 100),
        ("tool.started", {"run_id": "rs", "tool_call_id": "c1", "ts": t0 + 101}, t0 + 101),
        ("run.cancelled", {"run_id": "rs", "ts": t0 + 118}, t0 + 118),
    ], run=("rs", "cancelled"))
    outcomes.note_stop(home, "rs", t0 + 117.5)
    time.sleep(0.01)
    rep.scan()
    body = json.loads((await a.handle_tunnel_local("GET", "/hermes-cloud/sessions/s1/runs", {}, b""))[2])
    assert body["timings"] == [
        {"runId": "rc", "state": "completed", "userText": "hi", "startedAt": int(t0 * 1000), "endedAt": int((t0 + 66.25) * 1000)},
        {"runId": "rs", "state": "cancelled", "userText": "go", "startedAt": int((t0 + 100) * 1000), "endedAt": int((t0 + 118) * 1000)},
    ]
    (run,) = body["runs"]   # the completed turn is not an outcome: clients would mark its calls stopped
    assert run["runId"] == "rs" and run["state"] == "cancelled" and run["stoppedCalls"] == ["c1"]


async def test_archived_chat_leaves_the_index_but_keeps_its_origin_and_outcomes(agent):
    a, _, posted, home = agent
    rep = a.session_reporter
    await a.handle_tunnel_local("PUT", "/hermes-cloud/sessions/s1/meta", {},
                                json.dumps({"origin": {"kind": "node", "deviceId": MAC, "name": "MacBook", "os": "macos"}}).encode())
    t0 = time.time() - 20
    _events(home, "s1", [
        ("run.started", {"run_id": "ra", "user_message": {"role": "user", "content": "go"}, "ts": t0}, t0),
        ("run.cancelled", {"run_id": "ra", "ts": t0 + 2}, t0 + 2),
    ], run=("ra", "cancelled"))
    rep.scan()
    await rep.flush()
    # Archive (a PATCH through the tunnel): out of control's index, still known here.
    a.gw["s1"]["archived"] = True
    rep.after_api("PATCH", "/api/sessions/s1", 200)
    await rep.flush()
    assert posted[-1] == {"deleted": ["s1"]}
    assert a.session_meta.get("s1")["deviceId"] == MAC
    runs = json.loads((await a.handle_tunnel_local("GET", "/hermes-cloud/sessions/s1/runs", {}, b""))[2])["runs"]
    assert [r["runId"] for r in runs] == ["ra"]
    # Un-archive: back in the index with its node origin.
    a.gw["s1"]["archived"] = False
    rep.after_api("PATCH", "/api/sessions/s1", 200)
    await rep.flush()
    (row,) = posted[-1]["sessions"]
    assert "deleted" not in posted[-1] and row["id"] == "s1" and row["origin"]["deviceId"] == MAC


async def test_tunnel_reports_answered_requests_to_the_hook():
    from hermes_cloud.tunnel import TunnelClient
    api = make_fake_api()

    async def deleted(req, w):
        await send_json(w, 204 if req.method == "DELETE" else 200, {})
    api.routes.insert(0, ("DELETE", "/api/sessions/", deleted))
    await api.start()
    seen: list = []
    sent: list = []
    t = TunnelClient(url="ws://unused", token=TOKEN, api_base=f"http://127.0.0.1:{api.port}", api_key_fn=lambda: API_KEY,
                     on_forwarded=lambda m, p, s: seen.append((m, p, s)))

    async def send(frame):
        sent.append(frame)
    t.send = send
    try:
        await t._forward("r1", "DELETE", "/api/sessions/s1", {}, b"")
        boom = TunnelClient(url="ws://unused", token=TOKEN, api_base=f"http://127.0.0.1:{api.port}", api_key_fn=lambda: API_KEY,
                            on_forwarded=lambda m, p, s: 1 / 0)
        boom.send = send
        await boom._forward("r2", "DELETE", "/api/sessions/s2", {}, b"")   # a broken hook never breaks the request
    finally:
        await api.stop()
    assert seen == [("DELETE", "/api/sessions/s1", 204)]
    assert [f["status"] for f in sent if f.get("t") == "res"] == [204, 204]


async def test_touch_title_recheck_names_a_cron_chat_after_its_first_turn(tmp_path):
    """A cron job's own session has no run row: touch(title_recheck=True) re-reads its title once the gateway names it."""
    from hermes_cloud.sessions import SessionMeta, SessionReporter

    titles = {"cron_ab_20261029": None}
    asked: list[str] = []
    posted: list[dict] = []

    async def info(sid):
        asked.append(sid)
        return {"gone": False, "unlisted": False, "title": titles[sid], "lastActive": time.time()}

    async def post(body):
        posted.append(body)
        return 200

    r = SessionReporter(tmp_path, SessionMeta(tmp_path), post, info)
    r.touch("cron_ab_20261029", title_recheck=True)          # fire time: no title yet
    assert r.kick.is_set()
    assert await r.flush()
    row = posted[-1]["sessions"][0]
    assert (row["id"], row["title"], row["runState"], row["origin"]) == ("cron_ab_20261029", None, "idle", None)

    r.scan()                                                  # recheck not due yet: nothing to report
    assert not r._dirty
    titles["cron_ab_20261029"] = "Drink water"
    r._rechecks["cron_ab_20261029"] = [0.0]                   # the first recheck is due
    r.scan()
    assert await r.flush()
    assert posted[-1]["sessions"][0]["title"] == "Drink water"
    assert not r._rechecks                                    # rechecks are spent


def test_stopped_steps_are_bounded_and_old_schema_rows_still_list(tmp_path):
    home = tmp_path
    # A table from before stopped_steps existed: opened once, the column is added and old rows list with [].
    db = sqlite3.connect(home / "vixi-session-meta.sqlite")
    db.execute("CREATE TABLE run_outcomes (run_id TEXT PRIMARY KEY, session TEXT, state TEXT, user_text TEXT, "
               "started REAL, ended REAL, stop_at REAL, stopped_calls TEXT, error TEXT)")
    db.execute("INSERT INTO run_outcomes VALUES ('old', 's1', 'cancelled', 'hi', 1, 2, NULL, '[\"c0\"]', NULL)")
    db.commit()
    db.close()
    (old,) = outcomes.list_for(home, "s1")
    assert old["stoppedCalls"] == ["c0"] and old["stoppedSteps"] == []
    # Huge args are dropped (the preview stays), previews are cut.
    step = outcomes._step("c9", {"tool_name": "terminal", "args": {"command": "x" * 5000}, "preview": "p" * 900}, 5.0)
    assert step["args"] is None and len(step["preview"]) == outcomes.STEP_PREVIEW_MAX and step["startedAt"] == 5000


async def test_steer_through_the_tunnel_is_announced_to_the_other_devices(tmp_path):
    """QA-168: a 2xx POST /v1/runs/:id/steer tells the user's other devices (session.steered {sessionId, runId, text})
    while the turn runs; a refused steer or another route says nothing; a broken hook never breaks the request."""
    from hermes_cloud.tunnel import TunnelClient
    api = make_fake_api()

    async def steer(req, w):
        await send_json(w, 409 if req.json().get("text") == "refused" else 200, {})
    api.routes.insert(0, ("POST", "/v1/runs/", steer))
    await api.start()
    seen: list = []
    t = TunnelClient(url="ws://unused", token=TOKEN, api_base=f"http://127.0.0.1:{api.port}", api_key_fn=lambda: API_KEY,
                     on_steered=lambda run, body: seen.append((run, json.loads(body))))

    async def send(frame):
        pass
    t.send = send
    try:
        await t._forward("r1", "POST", "/v1/runs/run_1/steer", {}, b'{"text":"also add tests"}')
        await t._forward("r2", "POST", "/v1/runs/run_1/steer", {}, b'{"text":"refused"}')
        await t._forward("r3", "POST", "/v1/runs/run_1/approval", {}, b'{"text":"x"}')
        boom = TunnelClient(url="ws://unused", token=TOKEN, api_base=f"http://127.0.0.1:{api.port}", api_key_fn=lambda: API_KEY,
                            on_steered=lambda run, body: 1 / 0)
        boom.send = send
        await boom._forward("r4", "POST", "/v1/runs/run_1/steer", {}, b'{"text":"ok"}')
    finally:
        await api.stop()
    assert seen == [("run_1", {"text": "also add tests"})]


async def test_agent_announces_a_steer_with_its_session(tmp_path):
    from hermes_cloud import events_journal
    a = Agent.__new__(Agent)
    emitted: list = []

    async def emit(kind, body):
        emitted.append((kind, body))
        return 1
    a._emit_event = emit
    a.s = type("S", (), {"hermes_home": tmp_path})()
    a._message_tasks = set()
    db = sqlite3.connect(events_journal.journal_path(tmp_path))
    db.execute("CREATE TABLE runs (session TEXT PRIMARY KEY, run_id TEXT, state TEXT, updated REAL)")
    db.execute("INSERT INTO runs VALUES ('s1', 'run_1', 'running', 1)")
    db.commit(); db.close()
    a.after_steered("run_1", b'{"text":"  more detail  "}')
    a.after_steered("run_1", b'{"text":"   "}')
    a.after_steered("run_1", b"not json")
    a.after_steered("run_x", b'{"text":"unknown run"}')
    await asyncio.gather(*list(a._message_tasks))
    assert emitted == [("session.steered", {"sessionId": "s1", "runId": "run_1", "text": "more detail"})]


async def test_reporter_loop_runs_and_reports_a_finished_run(tmp_path):
    """The loop itself (not just scan/flush): a crash on its first line (a missing import) left control's index empty
    on every instance, silently. One completed run in the journal reaches post() within a couple of seconds."""
    from hermes_cloud import events_journal
    from hermes_cloud.sessions import SessionMeta, SessionReporter
    db = sqlite3.connect(events_journal.journal_path(tmp_path))
    db.execute("CREATE TABLE runs (session TEXT PRIMARY KEY, run_id TEXT, state TEXT, updated REAL)")
    db.execute("CREATE TABLE events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, PRIMARY KEY(session, seq))")
    db.execute("INSERT INTO runs VALUES ('s1', 'run_1', 'completed', ?)", (time.time(),))
    db.commit(); db.close()
    posted: list[dict] = []

    async def post(body):
        posted.append(body)
        return 200

    async def info(sid):
        return {"gone": False, "unlisted": False, "title": "Hi", "lastActive": time.time()}

    r = SessionReporter(tmp_path, SessionMeta(tmp_path), post, info, poll_s=0.05)
    r.DEBOUNCE_S = 0.05
    task = asyncio.create_task(r.loop())
    try:
        for _ in range(40):
            if posted or task.done():
                break
            await asyncio.sleep(0.05)
        assert not task.done(), task.exception()
        assert [s["id"] for s in posted[0]["sessions"]] == ["s1"]
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def test_reconcile_reports_gateway_chats_control_has_never_seen(tmp_path):
    """Chats made while the reporter was down are in the gateway list but not in control's index: the reconcile
    reports them (not archived / helper chats, not ones already queued as deleted)."""
    from hermes_cloud.sessions import SessionMeta, SessionReporter

    async def post(body):
        return 200

    async def info(sid):
        return None

    async def index():
        return [{"id": "known", "title": "A", "lastActive": int(time.time() * 1000)}]

    async def gateway_list():
        return [{"id": "known", "title": "A"}, {"id": "old_chat", "title": "B"},
                {"id": "arch", "title": "C", "archived": True}, {"id": "kid", "source": "subagent"}, {"id": "gone"}]

    r = SessionReporter(tmp_path, SessionMeta(tmp_path), post, info, index=index, gateway_list=gateway_list)
    r._deleted.add("gone")
    await r.reconcile()
    assert r._dirty == {"old_chat"}

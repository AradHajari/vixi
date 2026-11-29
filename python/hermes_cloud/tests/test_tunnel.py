"""Tunnel protocol against a fake edge and a fake Hermes API server."""
from __future__ import annotations

import asyncio
import base64
import json

import pytest

from hermes_cloud.tunnel import TunnelClient, is_user_initiated
from fakes import API_KEY, TOKEN, FakeEdge, collect_response, make_fake_api, next_frame


@pytest.fixture
async def env():
    api = await make_fake_api().start()
    edge = await FakeEdge().start()
    events = {"user": 0, "streams": []}
    client = TunnelClient(
        url=edge.url.replace("http://", "ws://") + "/v1/tunnel", token=TOKEN, api_base=api.base,
        api_key_fn=lambda: API_KEY, ping_interval=0.3, backoff_min=0.05, backoff_max=0.2,
        on_user_activity=lambda: events.__setitem__("user", events["user"] + 1),
        on_stream_change=lambda rid, active: events["streams"].append((rid, active)),
        local_handler=_local,
    )
    task = asyncio.create_task(client.run_forever())
    yield api, edge, client, events
    await client.stop()
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    await edge.stop()
    await api.stop()


async def _local(method, path, headers, body):
    return 200, {"content-type": "application/json"}, json.dumps({"local": path, "method": method}).encode()


def req(rid, method, path, headers=None, body: bytes | None = None):
    f = {"t": "req", "id": rid, "method": method, "path": path, "headers": headers or {}}
    if body is not None:
        f["body"] = base64.b64encode(body).decode()
    return json.dumps(f)


async def test_dials_with_instance_auth_and_round_trip(env):
    api, edge, client, events = env
    conn = await edge.next_conn()
    assert edge.auth_headers[-1] == f"Instance {TOKEN}"
    await conn.ws.send(req("r1", "POST", "/echo?x=1", {"Authorization": "Bearer user-access-jwt", "Cookie": "c=1",
                                                       "X-Custom": "yes", "X-Vixi-Via": "auto",
                                                       "Content-Type": "application/json"}, b'{"a":1}'))
    res, body, _ = await collect_response(conn, "r1")
    assert res["t"] == "res" and res["status"] == 200
    assert res["headers"]["content-type"] == "application/json"
    echoed = json.loads(body)
    # The user's edge credential never reaches Hermes; the local API key replaces it.
    assert echoed["auth"] == f"Bearer {API_KEY}"
    assert echoed["cookie"] is None
    assert echoed["x-custom"] == "yes"
    assert echoed["x-vixi-via"] is None     # agent-only marker ("Allowed by Auto"): a client can't set it
    assert echoed["path"] == "/echo?x=1" and echoed["body"] == '{"a":1}'


async def test_streaming_sse_chunk_by_chunk(env):
    api, edge, client, events = env
    api.state.update(events=4, gap=0.2)
    conn = await edge.next_conn()
    await conn.ws.send(req("s1", "POST", "/api/sessions/s1/chat/stream", {"Content-Type": "application/json"}, b'{"message":"hi"}'))
    res, body, times = await collect_response(conn, "s1")
    assert res["status"] == 200 and res["headers"]["content-type"].startswith("text/event-stream")
    text = body.decode()
    assert text.count("event: assistant.delta") == 4 and text.endswith("event: run.completed\ndata: {}\n\n")
    # Chunks arrive as produced (not buffered until the end): spread over >= 3 gaps.
    assert len(times) >= 4 and times[-1] - times[0] >= 0.5
    # A chat turn is user activity and an in-flight stream while open.
    assert events["user"] == 1
    assert events["streams"] == [("s1", True), ("s1", False)]


async def test_cancel_stops_upstream(env):
    api, edge, client, events = env
    conn = await edge.next_conn()
    await conn.ws.send(req("c1", "GET", "/v1/runs/slow/events"))
    res = await next_frame(conn, "c1")
    assert res["t"] == "res" and res["status"] == 200
    await next_frame(conn, "c1", types=("data",))
    await conn.ws.send(json.dumps({"t": "cancel", "id": "c1"}))
    for _ in range(40):
        if api.disconnects:
            break
        await asyncio.sleep(0.05)
    assert api.disconnects == ["/v1/runs/slow/events"]
    assert "c1" not in client._tasks
    # No end frame follows a cancel; drain briefly to be sure.
    with pytest.raises(asyncio.TimeoutError):
        while True:
            f = await next_frame(conn, "c1", timeout=0.4)
            assert f["t"] == "data"
    assert events["user"] == 0  # GET event stream is not user activity


async def test_ping_pong_both_ways(env):
    api, edge, client, events = env
    conn = await edge.next_conn()
    await conn.ws.send(json.dumps({"t": "ping"}))
    f = await asyncio.wait_for(conn.inbox.get(), 2)
    while f.get("t") == "ping":  # the client's own pings may interleave
        f = await asyncio.wait_for(conn.inbox.get(), 2)
    assert f == {"t": "pong"}
    # The client pings on its own interval.
    while True:
        f = await asyncio.wait_for(conn.inbox.get(), 2)
        if f.get("t") == "ping":
            break
    await conn.ws.send(json.dumps({"t": "pong"}))


async def test_reconnect_after_edge_drop(env):
    api, edge, client, events = env
    conn = await edge.next_conn()
    await conn.ws.close()
    conn2 = await edge.next_conn(timeout=5)
    await asyncio.wait_for(client.connected.wait(), 2)
    for _ in range(40):
        if client.connects == 2:
            break
        await asyncio.sleep(0.025)
    assert client.connects == 2
    await conn2.ws.send(req("r2", "GET", "/health"))
    res, body, _ = await collect_response(conn2, "r2")
    assert res["status"] == 200 and json.loads(body)["status"] == "ok"


async def test_replaced_tunnel_stops_instead_of_redialing(env):
    """QA-089: edge closes the older tunnel with 4001 'replaced'; redialing would evict the newer container (ping-pong)."""
    api, edge, client, events = env
    stopped = []
    client.on_replaced = lambda: stopped.append(1)
    conn = await edge.next_conn()
    await conn.ws.close(code=4001, reason="replaced")
    for _ in range(100):
        if client.replaced:
            break
        await asyncio.sleep(0.02)
    assert client.replaced and stopped == [1]
    await asyncio.sleep(0.5)  # backoff is 0.05-0.2 s: a redial would have shown up by now
    assert client.connects == 1
    assert edge.conns.empty()


async def test_upstream_down_returns_err_frame(env):
    api, edge, client, events = env
    conn = await edge.next_conn()
    await api.stop()
    client.api_base = "http://127.0.0.1:9"  # nothing listens on the discard port
    client.connect_retry_s = 0.6
    await conn.ws.send(req("e1", "GET", "/health"))
    f = await next_frame(conn, "e1")
    assert f["t"] == "err" and f["message"]


async def test_hermes_cloud_paths_handled_locally(env):
    api, edge, client, events = env
    conn = await edge.next_conn()
    await conn.ws.send(req("l1", "GET", "/hermes-cloud/health"))
    res, body, _ = await collect_response(conn, "l1")
    assert res["status"] == 200 and json.loads(body) == {"local": "/hermes-cloud/health", "method": "GET"}
    assert not any(r.path.startswith("/hermes-cloud") for r in api.requests)


async def test_concurrent_requests_multiplexed(env):
    api, edge, client, events = env
    api.state.update(events=3, gap=0.1)
    conn = await edge.next_conn()
    await conn.ws.send(req("m1", "POST", "/api/sessions/s1/chat/stream", {}, b"{}"))
    await conn.ws.send(req("m2", "GET", "/health"))
    got: dict[str, list[str]] = {"m1": [], "m2": []}
    while not (got["m1"][-1:] == ["end"] and got["m2"][-1:] == ["end"]):
        f = await next_frame(conn)
        got[f["id"]].append(f["t"])
    # The quick request finished while the stream was still open.
    assert got["m2"][0] == "res"


async def test_bad_token_rejected():
    edge = await FakeEdge(token="right").start()
    client = TunnelClient(url=edge.url.replace("http://", "ws://") + "/v1/tunnel", token="wrong", api_base="http://127.0.0.1:9", ready=None,
                          api_key_fn=lambda: "", backoff_min=0.05, backoff_max=0.1)
    task = asyncio.create_task(client.run_forever())
    for _ in range(50):
        if edge.rejected >= 2:
            break
        await asyncio.sleep(0.05)
    assert edge.rejected >= 2 and not client.connected.is_set()
    await client.stop()
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    await edge.stop()


def test_user_initiated_classification():
    assert is_user_initiated("POST", "/api/sessions/abc/chat/stream")
    assert is_user_initiated("POST", "/v1/runs")
    assert is_user_initiated("POST", "/v1/runs/r1/approval")
    assert not is_user_initiated("GET", "/api/sessions")
    assert not is_user_initiated("GET", "/v1/runs/r1/events")
    assert not is_user_initiated("POST", "/hermes-cloud/flush")


async def test_retries_while_local_api_restarts(env):
    api, edge, client, events = env
    conn = await edge.next_conn()
    port = api.base.rsplit(":", 1)[1]
    await api.stop()
    await conn.ws.send(req("r1", "GET", "/health"))
    await asyncio.sleep(1.0)  # request is retrying, not failed
    api2 = await make_fake_api(port=int(port)).start()
    f = await next_frame(conn, "r1")
    assert f["t"] == "res" and f["status"] == 200
    await api2.stop()


async def test_waits_for_local_api_before_dialing():
    edge = await FakeEdge().start()
    import socket
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
    client = TunnelClient(url=edge.url.replace("http://", "ws://") + "/v1/tunnel", token=TOKEN,
                          api_base=f"http://127.0.0.1:{port}", api_key_fn=lambda: API_KEY, backoff_min=0.05)
    task = asyncio.create_task(client.run_forever())
    await asyncio.sleep(1.0)
    assert client.connects == 0  # local API not up: must not dial the edge yet
    api = await make_fake_api(port=port).start()
    await asyncio.wait_for(client.connected.wait(), 5)
    assert client.connects == 1
    await client.stop(); task.cancel(); await asyncio.gather(task, return_exceptions=True)
    await api.stop(); await edge.stop()


async def test_custom_ready_gate_only_before_the_first_dial():
    """The boot warm-up gate (hermes_cloud.warmup.BootWarmup) holds the first dial; reconnects only check /health."""
    api = await make_fake_api().start()
    edge = await FakeEdge().start()
    gate = asyncio.Event()
    calls: list[float] = []

    async def ready():
        calls.append(1)
        await gate.wait()

    client = TunnelClient(url=edge.url.replace("http://", "ws://") + "/v1/tunnel", token=TOKEN, api_base=api.base,
                          api_key_fn=lambda: API_KEY, backoff_min=0.05, backoff_max=0.1, ready=ready)
    task = asyncio.create_task(client.run_forever())
    try:
        await asyncio.sleep(0.3)
        assert calls == [1] and client.connects == 0  # held by the gate
        gate.set()
        conn = await edge.next_conn()
        await asyncio.wait_for(client.connected.wait(), 2)
        assert client.connects == 1
        gate.clear()  # a reconnect must not wait on the gate again
        await conn.ws.close()
        await edge.next_conn(timeout=5)
        await asyncio.wait_for(client.connected.wait(), 2)
        for _ in range(40):
            if client.connects == 2:
                break
            await asyncio.sleep(0.025)
        assert client.connects == 2 and calls == [1]
    finally:
        await client.stop()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        await edge.stop()
        await api.stop()


async def test_turn_timing_counts_forwarded_deltas(env, caplog):
    import logging

    from hermes_cloud.warmup import TurnTimers
    api, edge, client, events = env
    client.turn_timers = TurnTimers()
    caplog.set_level(logging.INFO, "hermes_cloud.warmup")
    api.state.update(events=3, gap=0.05)
    conn = await edge.next_conn()
    await conn.ws.send(req("s1", "POST", "/api/sessions/s1/chat/stream", {"Content-Type": "application/json"}, b'{"message":"hi"}'))
    await collect_response(conn, "s1")
    for _ in range(40):
        line = next((r.getMessage() for r in caplog.records if r.getMessage().startswith("turn timing: ")), None)
        if line:
            break
        await asyncio.sleep(0.025)
    out = json.loads(line.split(": ", 1)[1])
    assert out["session"] == "s1" and out["cold"] is True and out["deltas"] == 3 and out["status"] == 200
    assert out["headersMs"] <= out["firstDeltaMs"] <= out["totalMs"]


async def test_event_stream_goes_through_turn_timer(env, caplog):
    import logging
    caplog.set_level(logging.INFO, logger="hermes_plugins.hermes_cloud.turn")
    api, edge, client, events = env
    api.state.update(events=2, gap=0.0)
    conn = await edge.next_conn()
    await conn.ws.send(req("t1", "POST", "/api/sessions/s1/chat/stream", {"Content-Type": "application/json"}, b'{"message":"hi"}'))
    await collect_response(conn, "t1")
    await conn.ws.send(req("t2", "POST", "/echo", {"Content-Type": "application/json"}, b"{}"))
    await collect_response(conn, "t2")
    assert [r.getMessage() for r in caplog.records if r.getMessage().startswith("vixi-turn-edge session=s1")]
    assert len([r for r in caplog.records if r.getMessage().startswith("vixi-turn-edge")]) == 1


async def test_gateway_openai_style_refusals_get_the_vixi_error_shape(env):
    """Round 2b api-chaos: the gateway's over-concurrency 429 was {error:{message,type,param,code:"rate_limit_exceeded"}},
    unlike every other API error ({error:{code,message}}): clients switching on code saw rate_limit_exceeded."""
    from fakes import send_json
    api, edge, client, events = env

    async def busy(req, w):
        await send_json(w, 429, {"error": {"message": "Too many concurrent runs (max 10)", "type": "rate_limit_error",
                                           "param": None, "code": "rate_limit_exceeded"}})

    async def active(req, w):
        await send_json(w, 409, {"error": {"code": "run_active", "type": "invalid_request_error", "run_id": "run_1",
                                           "message": "This chat is already running."}})
    api.route("POST", "/api/sessions/busy/chat/stream", busy)
    api.route("POST", "/api/sessions/active/chat/stream", active)
    conn = await edge.next_conn()
    await conn.ws.send(req("r1", "POST", "/api/sessions/busy/chat/stream", {"Content-Type": "application/json"}, b"{}"))
    res, body, _ = await collect_response(conn, "r1")
    assert res["status"] == 429 and res["headers"]["retry-after"] == "2"
    assert json.loads(body) == {"error": {"code": "rate_limited", "message": "Too many concurrent runs (max 10)"}}
    await conn.ws.send(req("r2", "POST", "/api/sessions/active/chat/stream", {"Content-Type": "application/json"}, b"{}"))
    res, body, _ = await collect_response(conn, "r2")
    assert res["status"] == 409
    assert json.loads(body) == {"error": {"code": "run_active", "message": "This chat is already running.", "run_id": "run_1"}}


async def test_pong_timeout_reconnects_while_a_send_is_stuck(env):
    """Review: with the protocol ping gone, the JSON pinger is the only keepalive; a send stuck on a dead path (holding
    the send lock) must not keep it from noticing the missing pongs and dropping the connection."""
    api, edge, client, events = env
    await edge.next_conn()
    await asyncio.wait_for(client.connected.wait(), 2)
    await client._send_lock.acquire()          # every send now blocks, as on a dead TCP path with a full buffer
    try:
        for _ in range(100):                   # 3 * 0.3 + 5 s without a pong, then reconnect
            if client.connects >= 2:
                break
            await asyncio.sleep(0.1)
    finally:
        client._send_lock.release()
    assert client.connects >= 2


# ---------------------------------------------------------------- hibernate: pause / resume
async def _until(cond, timeout: float = 3.0) -> None:
    loop = asyncio.get_running_loop()
    end = loop.time() + timeout
    while not cond():
        assert loop.time() < end, "condition not met in time"
        await asyncio.sleep(0.01)


async def test_pause_closes_with_4002_and_dials_nothing_until_resume(env):
    api, edge, client, events = env
    await edge.next_conn()
    await asyncio.wait_for(client.connected.wait(), 2)
    assert await client.pause(timeout=5)
    await _until(lambda: edge.closes)
    assert edge.closes == [(4002, "hibernating")]
    assert client.paused and not client.connected.is_set() and not client.replaced
    await asyncio.sleep(0.5)  # backoff is 0.05-0.2 s: a redial would have shown up by now
    assert edge.conns.empty() and client.connects == 1
    assert await client.pause(timeout=1)  # again while held: at once
    # Restored with a rotated token: resume dials at once with it.
    edge.token = "rotated_Token-2"
    client.resume("rotated_Token-2")
    conn2 = await edge.next_conn(timeout=2)
    await asyncio.wait_for(client.connected.wait(), 2)
    assert client.connects == 2 and edge.auth_headers[-1] == "Instance rotated_Token-2"
    await conn2.ws.send(req("r1", "GET", "/health"))
    res, body, _ = await collect_response(conn2, "r1")
    assert res["status"] == 200
    # Both tokens stay out of the logs.
    assert client._redact(f"a {TOKEN} b rotated_Token-2 c") == "a *** b *** c"


async def test_resume_dials_at_once_out_of_a_long_backoff_after_a_401():
    """Restored without prepare: the loop sits in a long backoff after the edge refused the revoked token."""
    edge = await FakeEdge(token="new-token").start()
    client = TunnelClient(url=edge.url.replace("http://", "ws://") + "/v1/tunnel", token="revoked-token",
                          api_base="http://127.0.0.1:9", ready=None, api_key_fn=lambda: "", backoff_min=30.0, backoff_max=60.0)
    task = asyncio.create_task(client.run_forever())
    try:
        await _until(lambda: edge.rejected >= 1)
        await asyncio.sleep(0.2)  # into the 15-30 s backoff
        loop = asyncio.get_running_loop()
        t0 = loop.time()
        client.resume("new-token")
        await edge.next_conn(timeout=2)
        assert loop.time() - t0 < 1.5
        assert client.token == "new-token" and edge.rejected == 1
    finally:
        await client.stop()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        await edge.stop()


async def test_resume_with_a_rotated_token_redials_an_open_tunnel(env):
    api, edge, client, events = env
    await edge.next_conn()
    await asyncio.wait_for(client.connected.wait(), 2)
    edge.token = "rotated"
    client.resume("rotated")
    await edge.next_conn(timeout=3)
    await _until(lambda: edge.closes)
    assert edge.closes[0][0] == 1000 and not client.replaced and client.token == "rotated"
    await asyncio.wait_for(client.connected.wait(), 2)
    client.resume("rotated")  # same token: the open tunnel stays
    await asyncio.sleep(0.3)
    assert edge.conns.empty() and len(edge.closes) == 1


async def test_a_dial_that_raced_resume_with_the_old_token_is_redone():
    """resume(new token) lands while the handshake with the old one is in flight: that socket is closed at once."""
    edge = await FakeEdge(token=TOKEN).start()
    client = TunnelClient(url=edge.url.replace("http://", "ws://") + "/v1/tunnel", token=TOKEN, api_base="http://127.0.0.1:9",
                          ready=None, api_key_fn=lambda: "", backoff_min=30.0, backoff_max=60.0)
    task = asyncio.create_task(client.run_forever())
    try:
        await edge.next_conn()
        client.resume("rotated")  # possibly before the client saw its handshake finish
        edge.token = "rotated"
        await edge.next_conn(timeout=3)
        await asyncio.wait_for(client.connected.wait(), 2)
        assert edge.auth_headers == [f"Instance {TOKEN}", "Instance rotated"]
    finally:
        await client.stop()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        await edge.stop()


async def test_pause_before_the_first_dial_holds_the_ready_gate():
    edge = await FakeEdge().start()
    gate = asyncio.Event()

    async def ready():
        await gate.wait()

    client = TunnelClient(url=edge.url.replace("http://", "ws://") + "/v1/tunnel", token=TOKEN, api_base="http://127.0.0.1:9",
                          api_key_fn=lambda: "", backoff_min=0.05, backoff_max=0.1, ready=ready)
    task = asyncio.create_task(client.run_forever())
    try:
        await asyncio.sleep(0.05)
        assert await client.pause(timeout=2)
        gate.set()
        await asyncio.sleep(0.3)
        assert edge.conns.empty()
        client.resume()
        await edge.next_conn(timeout=2)
        assert client.token == TOKEN
    finally:
        await client.stop()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        await edge.stop()


# What control sends for an automation run (services/control automations/run.ts runAgent) and a workflow / teammate
# task (agents.ts deliver + nudge): never the person's activity (review-ui-idle-hibernate: each run held the instance
# for the whole idle window instead of the 10 min background grace).
_AUTO_META = {"source": "automation", "automationId": "a1", "runId": "r1"}
_MACHINE_SENDS = [
    ("POST", "/api/sessions", {"id": "vixiauto_r1", "title": "Digest · 2026-11-19 · r1", **_AUTO_META, "metadata": _AUTO_META}),
    ("POST", "/api/sessions/vixiauto_r1/chat/stream",
     {"message": "[Vixi automation: Digest · run r1] Trigger: schedule. Previous run: none.", "metadata": _AUTO_META}),
    ("POST", "/api/sessions/vixiauto_r1/chat/stream",
     {"message": "[Vixi automation retry 1] The previous attempt of this run stopped with an error.",
      "metadata": {**_AUTO_META, "retry": 1}}),
    ("POST", "/api/sessions", {"title": "Weekly report"}),   # a task's chat (its create carries no marker)
    ("POST", "/api/sessions/s9/chat/stream",
     {"message": "New task (via workflow): Weekly report\n\nTask id: t1. When you finish, call report_to_owner with "
                 "status \"done\" and a summary."}),
    ("POST", "/api/sessions/s9/chat/stream",
     {"message": "You haven't reported the result of task t1 yet. Call report_to_owner now: status \"done\"."}),
]
_PERSON_SENDS = [
    ("POST", "/api/sessions/vixiauto_r1/chat/stream", {"message": "yes, send it"}),   # the person answers the run
    ("POST", "/api/sessions/s1/chat/stream", {"message": "New task for you: tidy my inbox"}),
    ("POST", "/api/sessions/s1/fork", {}),
    ("DELETE", "/api/sessions/s1", None),
]


@pytest.mark.parametrize("method,path,body", _MACHINE_SENDS)
def test_control_started_turns_are_not_user_activity(method, path, body):
    assert not is_user_initiated(method, path, json.dumps(body).encode())


@pytest.mark.parametrize("method,path,body", _PERSON_SENDS)
def test_the_persons_sends_are_user_activity(method, path, body):
    assert is_user_initiated(method, path, json.dumps(body).encode() if body is not None else b"")


async def test_an_automation_turn_through_the_tunnel_is_not_user_activity(env):
    api, edge, client, events = env
    conn = await edge.next_conn()
    for i, (method, path, body) in enumerate(_MACHINE_SENDS[:3]):
        await conn.ws.send(req(f"a{i}", method, path, {"Content-Type": "application/json"}, json.dumps(body).encode()))
        await collect_response(conn, f"a{i}")
    assert events["user"] == 0
    await conn.ws.send(req("p1", "POST", "/api/sessions/vixiauto_r1/chat/stream", {"Content-Type": "application/json"},
                           b'{"message": "yes, send it"}'))
    await collect_response(conn, "p1")
    assert events["user"] == 1

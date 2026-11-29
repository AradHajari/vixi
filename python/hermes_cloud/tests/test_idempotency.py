"""Idempotent chat sends: Idempotency-Key -> 409 duplicate_message (offline queue contract)."""
from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

import pytest

from hermes_cloud.idempotency import IdempotencyStore
from hermes_cloud.tunnel import TunnelClient
from fakes import API_KEY, TOKEN, FakeEdge, collect_response, make_fake_api
from test_tunnel import req


def make_client(api, edge, store):
    return TunnelClient(
        url=edge.url.replace("http://", "ws://") + "/v1/tunnel", token=TOKEN, api_base=api.base, api_key_fn=lambda: API_KEY,
        ping_interval=0.3, backoff_min=0.05, backoff_max=0.2, dedupe=store.check,
    )


@pytest.fixture
async def env(tmp_path):
    api = await make_fake_api().start()
    api.state.update(events=1, gap=0.01)
    edge = await FakeEdge().start()
    store = IdempotencyStore(tmp_path / "keys.json")
    client = make_client(api, edge, store)
    task = asyncio.create_task(client.run_forever())
    yield api, edge, store
    await client.stop()
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    await edge.stop()
    await api.stop()


async def send(conn, rid, path, key=None, session_body=b'{"message":"hi"}'):
    headers = {"Content-Type": "application/json"}
    if key is not None:
        headers["Idempotency-Key"] = key
    await conn.ws.send(req(rid, "POST", path, headers, session_body))
    return await collect_response(conn, rid)


async def test_repeat_key_is_409_and_not_forwarded(env):
    api, edge, store = env
    conn = await edge.next_conn()
    res, body, _ = await send(conn, "a", "/api/sessions/s1/chat/stream", "msg-000001")
    assert res["status"] == 200 and b"run.completed" in body
    res, body, _ = await send(conn, "b", "/api/sessions/s1/chat/stream", "msg-000001")
    assert res["status"] == 409
    assert json.loads(body)["error"]["code"] == "duplicate_message"


async def test_key_is_per_session_and_optional(env):
    api, edge, store = env
    conn = await edge.next_conn()
    assert (await send(conn, "a", "/api/sessions/s1/chat/stream", "k1k1k1"))[0]["status"] == 200
    assert (await send(conn, "c", "/api/sessions/s1/chat/stream"))[0]["status"] == 200  # no key: never deduped
    assert (await send(conn, "d", "/api/sessions/s1/chat/stream"))[0]["status"] == 200


async def test_failed_send_releases_the_key(env):
    api, edge, store = env
    conn = await edge.next_conn()
    # Hermes answers 404 (no such route): the message was not taken, the retry must run.
    first = (await send(conn, "a", "/api/sessions/s1/chat", "retry-0001"))[0]["status"]
    assert first >= 400 and first != 409
    assert (await send(conn, "b", "/api/sessions/s1/chat", "retry-0001"))[0]["status"] == first


async def test_bad_key_is_400(env):
    api, edge, store = env
    conn = await edge.next_conn()
    res, body, _ = await send(conn, "a", "/api/sessions/s1/chat/stream", "has space")
    assert res["status"] == 400 and json.loads(body)["error"]["code"] == "invalid"


def test_keys_expire_and_persist(tmp_path: Path):
    now = [1000.0]
    path = tmp_path / "k.json"
    s = IdempotencyStore(path, now=lambda: now[0])
    assert s.claim("s", "k") and not s.claim("s", "k")
    assert s.claim("other-session", "k")  # keys are per chat
    assert not IdempotencyStore(path, now=lambda: now[0]).claim("s", "k")  # survives a restart
    now[0] += 24 * 3600 + 1
    assert IdempotencyStore(path, now=lambda: now[0]).claim("s", "k")  # forgotten after 24 h


async def test_turn_origin_claims_follow_the_dedupe_claim_and_json_filter(tmp_path):
    """Every claim of a request is accepted (2xx) or released (>= 400) together; a JSON filter rewrites 200 JSON bodies,
    and a broken filter passes the original bytes through."""
    from hermes_cloud.turn_origins import TurnOrigins

    api = await make_fake_api().start()
    api.state.update(events=1, gap=0.01)
    edge = await FakeEdge().start()
    store = IdempotencyStore(tmp_path / "keys.json")
    origins = TurnOrigins(tmp_path)
    calls = {"n": 0}

    def jf(method, path):
        if not path.startswith("/echo"):
            return None
        calls["n"] += 1
        if "broken" in path:
            return lambda raw: (_ for _ in ()).throw(ValueError("boom"))
        return lambda raw: json.dumps({**json.loads(raw), "filtered": True}).encode()

    client = TunnelClient(
        url=edge.url.replace("http://", "ws://") + "/v1/tunnel", token=TOKEN, api_base=api.base, api_key_fn=lambda: API_KEY,
        ping_interval=0.3, backoff_min=0.05, backoff_max=0.2, dedupe=store.check,
        turn_origin=origins.claim_for_request, json_filter=jf,
    )
    task = asyncio.create_task(client.run_forever())
    try:
        conn = await edge.next_conn()
        dev = "11111111-1111-4111-8111-111111111111"
        ok = {"Content-Type": "application/json", "Idempotency-Key": "turn-0001", "x-hermes-device": dev}
        await conn.ws.send(req("a", "POST", "/api/sessions/s1/chat/stream", ok, b'{"message":"hi"}'))
        assert (await collect_response(conn, "a"))[0]["status"] == 200
        assert [d for _, d in origins.for_session("s1")] == [dev]
        # 404 from the gateway: both the key and the turn row are released.
        bad = {"Content-Type": "application/json", "Idempotency-Key": "turn-0002", "x-hermes-device": dev}
        await conn.ws.send(req("b", "POST", "/api/sessions/s2/chat", bad, b'{"message":"hi"}'))
        assert (await collect_response(conn, "b"))[0]["status"] >= 400
        assert origins.for_session("s2") == [] and store.claim("s2", "turn-0002")
        await conn.ws.send(req("c", "GET", "/echo?x=1"))
        res, body, _ = await collect_response(conn, "c")
        assert res["status"] == 200 and json.loads(body)["filtered"] is True
        await conn.ws.send(req("d", "GET", "/echo?broken=1"))
        res, body, _ = await collect_response(conn, "d")
        assert res["status"] == 200 and "filtered" not in json.loads(body) and calls["n"] == 2
    finally:
        await client.stop()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        await edge.stop()
        await api.stop()

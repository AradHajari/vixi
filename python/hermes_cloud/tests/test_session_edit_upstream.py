"""Edit / branch from a message (patch p12, gateway/platforms/vixi_session_edit.py) and steering a running chat, against
the REAL upstream API server: its route table, SessionDB, fork handler, session chat stream and /v1/runs steer handler.

Needs the pinned upstream (with the Vixi patches applied) importable, e.g.
``PYTHONPATH=<up23p>:$PWD HERMES_HOME=$(mktemp -d) <up23p>/.venv/bin/python -m pytest tests/test_session_edit_upstream.py``;
skipped otherwise. Only the model is stubbed (an agent that waits for the steer, like a tool batch would)."""
from __future__ import annotations

import asyncio
import importlib.util
import json
import shutil
import threading
from pathlib import Path

import pytest

api_server = pytest.importorskip("gateway.platforms.api_server")
from aiohttp import web  # noqa: E402
from aiohttp.test_utils import TestClient, TestServer  # noqa: E402

PATCHES = Path(__file__).resolve().parents[3] / "images" / "hermes-user" / "patches"
KEY = "vixi-test-key-" + "x" * 32
H = {"Authorization": f"Bearer {KEY}"}


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


edit = _load("vixi_session_edit_under_test", PATCHES / "vixi_session_edit.py")


def test_p12_applies_to_the_pinned_api_server(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(PATCHES))
    root = tmp_path / "tree"
    (root / "gateway/platforms").mkdir(parents=True)
    shutil.copy(api_server.__file__, root / "gateway/platforms/api_server.py")
    p12 = _load("p12_session_edit", PATCHES / "p12_session_edit.py")
    for _ in range(2):  # a re-run is a no-op
        p12.apply(root)
        p12.verify(root)
    text = (root / "gateway/platforms/api_server.py").read_text()
    compile(text, "api_server.py", "exec")
    assert text.count("_vixi_session_edit.routes(self)") == 1


def _adapter():
    from gateway.config import PlatformConfig
    return api_server.APIServerAdapter(PlatformConfig(enabled=True, extra={"key": KEY}))


def _app(ad) -> web.Application:
    """What connect() registers once p12 is in: the native table plus vixi_session_edit.routes(self)."""
    app = web.Application()
    for method, path, handler in [*ad._http_route_table(), *edit.routes(ad)]:
        app.router.add_route(method, path, handler)
    return app


TURNS = [("user", "hi"), ("assistant", "hello"), ("user", "plan paris"), ("assistant", "paris plan"),
         ("user", "and rome"), ("assistant", "rome plan")]


async def _seed(c, ad, sid="s1", title="Trip plan"):
    r = await c.post("/api/sessions", json={"id": sid, "title": title}, headers=H)
    assert r.status == 201
    from gateway.platforms.vixi_events import adapter_db   # the patched tree's old-verb view of the adapter's store
    db = await adapter_db(ad)
    for role, text in TURNS:
        db.append_message(sid, role, text)
    return db


async def _messages(c, sid):
    r = await c.get(f"/api/sessions/{sid}/messages", headers=H)
    assert r.status == 200
    return [(m["id"], m["role"], m["content"]) for m in (await r.json())["data"]]


def _run(coro):
    return asyncio.run(coro)


def test_rewind_cuts_from_the_message_and_keeps_the_rows_recoverable(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))

    async def go():
        ad = _adapter()
        async with TestClient(TestServer(_app(ad))) as c:
            db = await _seed(c, ad)
            ids = {text: mid for mid, _r, text in await _messages(c, "s1")}
            r = await c.post("/api/sessions/s1/rewind", json={"message_id": ids["plan paris"]}, headers=H)
            body = await r.json()
            assert r.status == 200, body
            assert body["rewound_count"] == 4 and body["text"] == "plan paris" and body["target_timestamp"]
            assert [t for _i, _r, t in await _messages(c, "s1")] == ["hi", "hello"]
            # Soft-deleted, not gone (upstream's rewind: active=0, recoverable)
            assert len(db.get_messages("s1", include_inactive=True)) == 6
            # The next turn's history is the cut transcript (the gateway reads it from the DB every turn)
            assert [m["content"] for m in await ad._conversation_history_for_session("s1")] == ["hi", "hello"]
            # Not a user message / already cut / unknown chat
            bad = await c.post("/api/sessions/s1/rewind", json={"message_id": ids["hello"]}, headers=H)
            assert bad.status == 409 and (await bad.json())["error"]["code"] == "not_rewindable"
            gone = await c.post("/api/sessions/s1/rewind", json={"message_id": ids["and rome"]}, headers=H)
            assert gone.status == 409
            assert (await c.post("/api/sessions/nope/rewind", json={"message_id": 1}, headers=H)).status == 404
            assert (await c.post("/api/sessions/s1/rewind", json={"message_id": "1"}, headers=H)).status == 400
            assert (await c.post("/api/sessions/s1/rewind", json={"message_id": 1})).status == 401
    _run(go())


def test_rewind_is_refused_while_the_chat_runs(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))

    async def go():
        ad = _adapter()
        async with TestClient(TestServer(_app(ad))) as c:
            await _seed(c, ad)
            first = (await _messages(c, "s1"))[0][0]
            from gateway.platforms import vixi_events
            never = asyncio.get_running_loop().create_future()
            vixi_events.claim_session(ad, "s1", "run_x", never)
            r = await c.post("/api/sessions/s1/rewind", json={"message_id": first}, headers=H)
            assert r.status == 409 and (await r.json())["error"]["code"] == "run_active"
            assert len(await _messages(c, "s1")) == 6
            never.cancel()
    _run(go())


def test_branch_forks_up_to_the_message_and_leaves_the_original_as_it_was(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))

    async def go():
        ad = _adapter()
        async with TestClient(TestServer(_app(ad))) as c:
            await _seed(c, ad)
            before = await _messages(c, "s1")
            ids = {text: mid for mid, _r, text in before}
            r = await c.post("/api/sessions/s1/branch", json={"message_id": ids["and rome"]}, headers=H)
            body = await r.json()
            assert r.status == 201, body
            child = body["session"]["id"]
            assert body["text"] == "and rome" and body["source_session_id"] == "s1"
            assert body["session"]["parent_session_id"] == "s1" and body["session"]["title"] == "Trip plan #2"
            assert [t for _i, _r, t in await _messages(c, child)] == ["hi", "hello", "plan paris", "paris plan"]
            # The original: same rows, still open (the fork's 'branched' end is undone), both listed
            assert await _messages(c, "s1") == before
            src = (await (await c.get("/api/sessions/s1", headers=H)).json())["session"]
            assert src["ended_at"] is None and src["end_reason"] is None
            listed = {s["id"] for s in (await (await c.get("/api/sessions", headers=H)).json())["data"]}
            assert {"s1", child} <= listed
            # From the first message: an empty chat of its own
            r = await c.post("/api/sessions/s1/branch", json={"message_id": ids["hi"]}, headers=H)
            assert r.status == 201 and await _messages(c, (await r.json())["session"]["id"]) == []
            bad = await c.post("/api/sessions/s1/branch", json={"message_id": ids["paris plan"]}, headers=H)
            assert bad.status == 409
    _run(go())


def test_branch_through_keeps_the_answer_middle_and_last(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))

    async def go():
        ad = _adapter()
        async with TestClient(TestServer(_app(ad))) as c:
            await _seed(c, ad)
            ids = {text: mid for mid, _r, text in await _messages(c, "s1")}
            # through the first message: its answer is in, the later turns are not
            r = await c.post("/api/sessions/s1/branch", json={"message_id": ids["hi"], "through": True}, headers=H)
            body = await r.json()
            assert r.status == 201 and body["text"] == ""
            assert [t for _i, _r, t in await _messages(c, body["session"]["id"])] == ["hi", "hello"]
            # through the last turn: the whole conversation
            r = await c.post("/api/sessions/s1/branch", json={"message_id": ids["and rome"], "through": True}, headers=H)
            assert [t for _i, _r, t in await _messages(c, (await r.json())["session"]["id"])] == [t for _i, _r, t in await _messages(c, "s1")]
    _run(go())


class _Stub:
    """The model's side of a turn: waits (like a tool batch) until the user steers, then drains the steer the way the
    agent loop does at its next step. ``drain=False``: the turn ends before it reads the steer (pending_steer)."""

    def __init__(self, drain: bool, **kw):
        from agent.interrupt_control import InterruptControlMixin

        class Agent(InterruptControlMixin):
            pass
        self.agent, self.drain, self.cb = Agent(), drain, kw.get("stream_delta_callback")
        self.agent.session_id = kw.get("session_id")
        self.steered = threading.Event()
        real = self.agent.steer

        def steer(text, **k):
            ok = real(text, **k)
            self.steered.set()
            return ok
        self.agent.steer = steer
        self.agent.run_conversation = self.run_conversation

    def run_conversation(self, **_kw):
        assert self.steered.wait(10)
        if not self.drain:
            return {"final_response": "done", "completed": True, "messages": [],
                    "pending_steer": self.agent._drain_leftover_steer()}
        got = self.agent._drain_pending_steer()
        if self.cb:
            self.cb(f"read: {got}")
        return {"final_response": f"read: {got}", "completed": True, "messages": []}


async def _steer_run(c, text: str):
    r = await c.post("/api/sessions/s1/chat/stream", json={"message": "plan the trip"}, headers=H)
    assert r.status == 200
    events: list[tuple[str, dict]] = []
    run_id: list[str] = []

    async def read():
        name = ""
        async for raw in r.content:
            line = raw.decode().strip()
            if line.startswith("event:"):
                name = line[6:].strip()
            elif line.startswith("data:"):
                d = json.loads(line[5:])
                if d.get("run_id") and not run_id:
                    run_id.append(d["run_id"])
                events.append((name, d))
    reader = asyncio.create_task(read())
    while not run_id:
        await asyncio.sleep(0.01)
    for _ in range(200):   # the agent registers a moment after run.started
        s = await c.post(f"/v1/runs/{run_id[0]}/steer", json={"text": text}, headers=H)
        if s.status == 200:
            break
        await asyncio.sleep(0.02)
    await asyncio.wait_for(reader, 15)
    return s, events


@pytest.mark.parametrize("drain", [True, False])
def test_steer_reaches_the_running_session_turn(monkeypatch, tmp_path, drain):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))

    async def go():
        ad = _adapter()
        ad._create_agent = lambda **kw: _Stub(drain, **kw).agent
        async with TestClient(TestServer(_app(ad))) as c:
            assert (await c.post("/api/sessions", json={"id": "s1"}, headers=H)).status == 201
            s, events = await _steer_run(c, "also check rome")
            assert s.status == 200 and (await s.json())["accepted"] is True
            terminal = next(d for n, d in events if n in ("run.completed", "run.failed", "run.cancelled"))
            if drain:   # delivered mid-turn: the model read it in the same run
                assert terminal["completed"] is True and "pending_steer" not in terminal
                assert any(n == "assistant.delta" and d["delta"] == "read: also check rome" for n, d in events)
            else:       # the turn ended first: the text rides on the terminal event for the client to send next
                assert terminal["pending_steer"] == "also check rome"
            # A finished run refuses a steer (the app then queues the text as the next message)
            late = await c.post(f"/v1/runs/{terminal['run_id']}/steer", json={"text": "late"}, headers=H)
            assert late.status in (404, 409)
    _run(go())

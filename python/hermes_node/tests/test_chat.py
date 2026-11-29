"""`hermes-node chat` / `stop` against a fake edge (the /u/* session endpoints of docs/handoffs/cross-device-contract.md)."""

from __future__ import annotations

import argparse
import asyncio
import io
import json
import time
from typing import Any

import httpx
import pytest

from conftest import DEVICE_ID, make_jwt
from hermes_node import sessions as S
from hermes_node.cli import _sessions_cmd, build_parser
from hermes_node.control import TokenManager


def frame(seq: int, event: str, data: dict[str, Any]) -> bytes:
    return f"id: {seq}\nevent: {event}\ndata: {json.dumps(data)}\n\n".encode()


class FakeEdge:
    """Instance sessions behind the edge: create, meta (first write wins), messages (202/409), stream (SSE), stop."""

    def __init__(self, run_events: list[tuple[str, dict[str, Any]]], split_at: int | None = None, hang: bool = False):
        self.calls: list[tuple[str, str, Any, dict[str, str]]] = []
        self.origin: dict[str, Any] | None = None
        self.run_events = run_events
        self.split_at = split_at  # first stream connection drops after this many events
        self.hang = hang          # stream never ends (Ctrl-C tests)
        self.streams = 0
        self.active_run: str | None = None
        self.stopped: list[str] = []
        self.unauthorized_once = False
        self.last_seq = 1
        self.taken_titles: set[str] = set()

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handler)

    async def handler(self, req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content) if req.content else None
        self.calls.append((req.method, req.url.path, body, dict(req.headers)))
        if not req.headers.get("authorization", "").startswith("Bearer ey"):
            return httpx.Response(401, json={"error": {"code": "unauthorized", "message": "missing token"}})
        if self.unauthorized_once:
            self.unauthorized_once = False
            return httpx.Response(401, json={"error": {"code": "unauthorized", "message": "expired"}})
        p = req.url.path
        if req.method == "POST" and p == "/u/api/sessions":
            title = (body or {}).get("title")
            if title in self.taken_titles:
                return httpx.Response(400, json={"error": {"code": "invalid_title", "message": f"Title '{title}' is already in use"}})
            return httpx.Response(200, json={"session": {"id": "api_s1", "title": (body or {}).get("title")}})
        if req.method == "PUT" and p == "/u/hermes-cloud/sessions/api_s1/meta":
            self.origin = self.origin or body["origin"]
            return httpx.Response(200, json={"origin": self.origin})
        if req.method == "GET" and p == "/u/hermes-cloud/sessions/api_s1/state":
            return httpx.Response(200, json={"sessionId": "api_s1", "activeRunId": self.active_run, "runState": "running" if self.active_run else "idle",
                                             "pendingApprovals": [], "lastSeq": self.last_seq, "origin": self.origin})
        if req.method == "POST" and p == "/u/hermes-cloud/sessions/api_s1/messages":
            if self.active_run:
                return httpx.Response(409, json={"error": {"code": "run_active", "message": "busy", "run_id": self.active_run}})
            self.active_run = "run_1"
            return httpx.Response(202, json={"runId": "run_1"})
        if req.method == "GET" and p == "/u/hermes-cloud/sessions/api_s1/stream":
            self.streams += 1
            after = int(req.headers.get("last-event-id") or req.url.params.get("after") or 0)
            evs = [(i + 1, n, d) for i, (n, d) in enumerate(self.run_events) if i + 1 > after]
            if self.split_at and self.streams == 1:
                evs = evs[: self.split_at]

            async def body_iter():
                yield b": keepalive\n\n"
                for seq, n, d in evs:
                    yield frame(seq, n, d)
                if self.hang:
                    await asyncio.sleep(3600)

            return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body_iter())
        if req.method == "POST" and p.startswith("/u/v1/runs/") and p.endswith("/stop"):
            rid = p.split("/")[4]
            self.stopped.append(rid)
            return httpx.Response(200, json={"ok": True})
        return httpx.Response(404, json={"error": {"code": "not_found", "message": p}})


RUN = [
    ("run.started", {"run_id": "run_1", "seq": 1}),
    ("assistant.delta", {"delta": "Hel", "run_id": "run_1"}),
    ("tool.started", {"tool_name": "node_run", "run_id": "run_1"}),
    ("assistant.delta", {"delta": "lo!", "run_id": "run_1"}),
    ("run.completed", {"run_id": "run_1"}),
]


@pytest.fixture
def tokens(home, fake_control, paired) -> TokenManager:
    return paired


async def no_sleep(_s: float) -> None:
    return None


async def test_chat_creates_node_origin_session_sends_and_follows_to_completion(tokens):
    edge = FakeEdge(RUN)
    api = S.EdgeSessions("http://edge", tokens, transport=edge.transport())
    out, err = io.StringIO(), io.StringIO()
    origin = S.node_origin(DEVICE_ID, "Alex's PC", "windows")
    code = await S.chat(api, message="say hello", session_id=None, origin=origin, title=None, stop_on_interrupt=False,
                        printer=S.Printer(out, err))
    await api.aclose()
    assert code == 0
    assert out.getvalue() == "Hello!\n"
    assert "[tool] node_run" in err.getvalue() and "api_s1" in err.getvalue()
    order = [(m, p) for m, p, _, _ in edge.calls]
    assert order[:4] == [("POST", "/u/api/sessions"), ("PUT", "/u/hermes-cloud/sessions/api_s1/meta"),
                         ("POST", "/u/hermes-cloud/sessions/api_s1/messages"), ("GET", "/u/hermes-cloud/sessions/api_s1/stream")]
    assert edge.origin == {"kind": "node", "deviceId": DEVICE_ID, "name": "Alex's PC", "os": "windows"}
    assert edge.calls[0][2] == {"title": "say hello"} and edge.calls[2][2] == {"message": "say hello"}
    assert all(h["authorization"] == f"Bearer {tokens.tokens.access_token}" for _, _, _, h in edge.calls)


async def test_stream_reconnects_from_last_seq(tokens, monkeypatch):
    monkeypatch.setattr(S, "RECONNECT_S", 0)
    edge = FakeEdge(RUN, split_at=2)
    api = S.EdgeSessions("http://edge", tokens, transport=edge.transport())
    out = io.StringIO()
    code = await S.follow_run(api, "api_s1", "run_1", 0, S.Printer(out, io.StringIO()))
    await api.aclose()
    assert code == 0 and out.getvalue() == "Hello!\n"  # nothing lost, nothing printed twice
    streams = [h for m, p, _, h in edge.calls if p.endswith("/stream")]
    assert len(streams) == 2 and streams[1]["last-event-id"] == "2"


async def test_failed_and_other_runs(tokens):
    events = [("run.completed", {"run_id": "run_0"}), ("run.started", {"run_id": "run_1"}), ("run.failed", {"run_id": "run_1", "error": "boom"})]
    edge = FakeEdge(events)
    api = S.EdgeSessions("http://edge", tokens, transport=edge.transport())
    err = io.StringIO()
    assert await S.follow_run(api, "api_s1", "run_1", 0, S.Printer(io.StringIO(), err)) == 1  # run_0's end is not ours
    assert "[failed] boom" in err.getvalue()
    await api.aclose()


async def test_restart_cut_run_follows_the_automatic_resume(tokens):
    events = [("run.started", {"run_id": "run_1"}), ("run.cancelled", {"run_id": "run_1", "interrupted": True, "restarted": True}),
              ("run.started", {"run_id": "run_2"}), ("assistant.delta", {"run_id": "run_2", "delta": "Done."}), ("run.completed", {"run_id": "run_2"})]
    edge = FakeEdge(events)
    api = S.EdgeSessions("http://edge", tokens, transport=edge.transport())
    out, err = io.StringIO(), io.StringIO()
    assert await S.follow_run(api, "api_s1", "run_1", 0, S.Printer(out, err)) == 0
    assert "[restarted]" in err.getvalue() and "[stopped]" not in err.getvalue() and out.getvalue().startswith("Done.")
    await api.aclose()


async def test_restart_cut_run_without_a_resume_ends_with_a_hint(tokens):
    events = [("run.started", {"run_id": "run_1"}), ("run.cancelled", {"run_id": "run_1", "restarted": True})]
    edge = FakeEdge(events)
    api = S.EdgeSessions("http://edge", tokens, transport=edge.transport())
    err = io.StringIO()
    assert await asyncio.wait_for(S.follow_run(api, "api_s1", "run_1", 0, S.Printer(io.StringIO(), err), resume_wait_s=0.05), 5) == 1
    assert "send your message again" in err.getvalue()
    await api.aclose()


async def test_existing_session_busy_follows_the_active_run(tokens):
    edge = FakeEdge(RUN)
    edge.active_run = "run_1"
    api = S.EdgeSessions("http://edge", tokens, transport=edge.transport())
    err = io.StringIO()
    code = await S.chat(api, message="again", session_id="api_s1", origin={}, title=None, stop_on_interrupt=False,
                        printer=S.Printer(io.StringIO(), err))
    await api.aclose()
    assert code == 0 and "[busy]" in err.getvalue()
    stream_call = [c for c in edge.calls if c[1].endswith("/stream")][0]
    assert stream_call[3]["last-event-id"] == "1"  # from state.lastSeq: no replay of older turns
    assert not any(c[1].endswith("/meta") for c in edge.calls)  # origin is set only by the creator


@pytest.mark.parametrize("stop_flag", [False, True])
async def test_ctrl_c_detaches_or_stops(tokens, stop_flag):
    edge = FakeEdge(RUN[:2], hang=True)
    api = S.EdgeSessions("http://edge", tokens, transport=edge.transport())
    err = io.StringIO()
    task = asyncio.ensure_future(S.chat(api, message="long job", session_id=None, origin={"name": "pc"}, title=None,
                                        stop_on_interrupt=stop_flag, printer=S.Printer(io.StringIO(), err)))
    for _ in range(200):
        if edge.streams:
            break
        await asyncio.sleep(0.01)
    await asyncio.sleep(0.05)
    task.cancel()  # what asyncio.run does on Ctrl-C
    assert await task == 130
    await api.aclose()
    if stop_flag:
        assert edge.stopped == ["run_1"] and "[stopped] run run_1" in err.getvalue()
    else:
        assert edge.stopped == [] and "[detached]" in err.getvalue()


async def test_stop_command_looks_up_the_active_run(tokens):
    edge = FakeEdge(RUN)
    edge.active_run = "run_9"
    api = S.EdgeSessions("http://edge", tokens, transport=edge.transport())
    err = io.StringIO()
    assert await S.stop(api, "api_s1", S.Printer(io.StringIO(), err)) == 0
    assert await S.stop(api, "run_5", S.Printer(io.StringIO(), err)) == 0
    await api.aclose()
    assert edge.stopped == ["run_9", "run_5"]


async def test_401_refreshes_once_with_the_device_key(tokens, fake_control):
    edge = FakeEdge(RUN)
    edge.unauthorized_once = True
    api = S.EdgeSessions("http://edge", tokens, transport=edge.transport())
    assert await api.create_session("t") == "api_s1"
    await api.aclose()
    assert len(fake_control.refresh_calls) == 1


async def test_cli_glue_uses_node_identity(cfg, fake_control, monkeypatch, capsys):
    from hermes_node.keys import DeviceKey
    import hermes_node.cli as cli

    TokenManager.save_new(cfg.home, DEVICE_ID, make_jwt(time.time() + 900), fake_control.refresh_token)
    monkeypatch.setattr(cli, "load_or_create", lambda home, use_keychain=False: DeviceKey(bytes(range(32))))
    monkeypatch.setattr("hermes_node.config.os_name", lambda: "linux")
    edge = FakeEdge(RUN)
    args = build_parser().parse_args(["chat", "hi", "there"])
    code = await _sessions_cmd(cfg, args, transport=fake_control.transport(), edge_transport=edge.transport())
    assert code == 0
    assert edge.origin == {"kind": "node", "deviceId": DEVICE_ID, "name": "test-node", "os": "linux"}
    assert "Hello!" in capsys.readouterr().out
    args = build_parser().parse_args(["stop", "run_3"])
    assert await _sessions_cmd(cfg, args, transport=fake_control.transport(), edge_transport=edge.transport()) == 0
    assert edge.stopped == ["run_3"]
    assert isinstance(args, argparse.Namespace)


async def test_follow_run_ends_failed_when_the_run_is_gone_without_a_terminal_event(tokens):
    """The stream stays up and quiet, the instance says nothing is running: exit 1, never a hang."""
    edge = FakeEdge([("run.started", {"run_id": "run_1"}), ("assistant.delta", {"delta": "Hi", "run_id": "run_1"})], hang=True)
    edge.active_run = None  # state() says idle
    api = S.EdgeSessions("http://edge", tokens, transport=edge.transport())
    out, err = io.StringIO(), io.StringIO()
    code = await asyncio.wait_for(
        S.follow_run(api, "api_s1", "run_1", 0, S.Printer(out, err), idle_s=0.05, grace_s=0.05), 5)
    await api.aclose()
    assert code == 1 and out.getvalue() == "Hi"
    assert "[failed] Vixi lost track of this run. Try again." in err.getvalue()


async def test_follow_run_keeps_waiting_while_the_run_is_active(tokens):
    edge = FakeEdge([("run.started", {"run_id": "run_1"})], hang=True)
    edge.active_run = "run_1"
    api = S.EdgeSessions("http://edge", tokens, transport=edge.transport())
    with pytest.raises(asyncio.TimeoutError):
        await asyncio.wait_for(S.follow_run(api, "api_s1", "run_1", 0, S.Printer(io.StringIO(), io.StringIO()),
                                            idle_s=0.05, grace_s=0.05), 0.5)
    await api.aclose()


async def test_create_session_retries_untitled_when_the_title_is_taken(tokens):
    edge = FakeEdge(RUN)
    edge.taken_titles = {"Summarise my inbox"}
    api = S.EdgeSessions("http://edge", tokens, transport=edge.transport())
    assert await api.create_session("Summarise my inbox") == "api_s1"
    creates = [c[2] for c in edge.calls if c[0] == "POST" and c[1] == "/u/api/sessions"]
    assert creates == [{"title": "Summarise my inbox"}, {}]
    await api.aclose()

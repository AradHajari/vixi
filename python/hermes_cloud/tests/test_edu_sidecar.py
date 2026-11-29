"""Education in the instance agent (hermes_cloud/edu.py): ``metadata.edu`` → ``<edu>`` system block, the cached
education context, the ``/edu/*`` socket allow-list proxied to control, blob upload, and the Socratic guard (heuristic
and the cheap-model path against a fake LiteLLM)."""
from __future__ import annotations

import asyncio
import json
import shutil
import tempfile
import time
from pathlib import Path

import pytest

from hermes_cloud import edu as edu_mod
from hermes_cloud.agent import Agent
from hermes_cloud.config import Settings
from hermes_cloud.edu import FALLBACK_HINT, EduSidecar, final_answer_heuristic
from hermes_cloud.hermes_plugin import edu_client
from edu_fakes import ASSIGNMENT_ID, CLASS_ID, CONTEXT, NOANS_ASSIGNMENT_ID, SET_ID, install_fake_edu_control, make_fake_model
from fakes import API_KEY, TOKEN, make_fake_api, make_fake_control


class FakeControl:
    def __init__(self) -> None:
        self.calls: list[tuple] = []
        self.context = json.loads(json.dumps(CONTEXT))

    async def __call__(self, method, path, body=None, timeout=15.0):
        self.calls.append((method, path, body))
        if path == "/internal/edu/context":
            return 200, self.context
        return 201, {"id": "x", "path": path}


@pytest.fixture
def side(tmp_path):
    ctl = FakeControl()
    import httpx

    s = EduSidecar(ctl, http=httpx.AsyncClient(), api_url="http://control", instance_token="t", home=tmp_path)
    s.ctl = ctl
    return s


def chat(meta=None, message="Solve x^2 - 5x + 6 = 0", **extra) -> bytes:
    body = {"message": message, **extra}
    if meta is not None:
        body["metadata"] = meta
    return json.dumps(body).encode()


async def test_rewrite_adds_edu_block_and_strips_metadata(side):
    out = json.loads(await side.rewrite_chat("POST", "/api/sessions/s1/chat/stream",
                                             chat({"edu": {"mode": "socratic", "setId": SET_ID}, "client": "web"})))
    assert out["metadata"] == {"client": "web"} and out["message"].startswith("Solve")
    block = out["system_message"]
    assert block.startswith("<edu>\nmode: socratic (chosen by the user)") and block.endswith("</edu>")
    assert f"study set: Calculus I (set_id {SET_ID})" in block and "NOT allowed" not in block
    assert side.sessions["s1"]["mode"] == "socratic" and side.sessions["s1"]["lastUser"].startswith("Solve")


async def test_teacher_policy_overrides_student_choice(side):
    out = json.loads(await side.rewrite_chat("POST", "/api/sessions/s2/chat",
                                             chat({"edu": {"mode": "explain", "assignmentId": NOANS_ASSIGNMENT_ID}})))
    block = out["system_message"]
    assert "mode: socratic" in block and "final answers: NOT allowed" in block
    assert f"class: Algebra 1 · P3 (class_id {CLASS_ID}); the user is a student" in block
    assert f"assignment: Quadratics quiz prep (assignment_id {NOANS_ASSIGNMENT_ID})" in block
    st = side.sessions["s2"]
    assert st["allowFinalAnswers"] is False and st["class"]["id"] == CLASS_ID
    # a locked class mode (tutorMode socratic) applies to students, not to the class's teacher
    side.ctl.context["classes"][0]["policy"] = {"tutorMode": "cram", "allowFinalAnswers": True}
    side._ctx = (0.0, None)
    out = json.loads(await side.rewrite_chat("POST", "/api/sessions/s3/chat", chat({"edu": {"mode": "explain", "classId": CLASS_ID}})))
    assert "mode: cram (set by the class policy" in out["system_message"]
    teacher = EduSidecar.effective({"mode": "explain", "classId": "55555555-5555-4555-8555-555555555555"}, CONTEXT)
    assert teacher["mode"] == "explain" and teacher["allowFinalAnswers"] is True and not teacher["locked"]


async def test_rewrite_runs_and_existing_instructions(side):
    out = json.loads(await side.rewrite_chat("POST", "/v1/runs", json.dumps(
        {"input": "hi", "instructions": "Be brief.", "metadata": {"edu": {"mode": "cram"}}}).encode()))
    assert out["instructions"].startswith("Be brief.\n\n<edu>\nmode: cram") and "metadata" not in out
    out = json.loads(await side.rewrite_chat("POST", "/api/sessions/s/chat", chat({"edu": {"mode": "explain"}}, instructions="X")))
    assert out["instructions"].startswith("X\n\n<edu>\nmode: explain (chosen by the user)") and "system_message" not in out
    # an empty edu object under a permissive policy: metadata.edu is dropped, nothing added
    out = json.loads(await side.rewrite_chat("POST", "/api/sessions/s/chat", chat({"edu": {}})))
    assert "metadata" not in out and "system_message" not in out


async def test_rewrite_passes_other_bodies_untouched(side):
    raw = chat({"client": "web"})
    assert await side.rewrite_chat("POST", "/api/sessions/s/chat", raw) is raw
    raw = b'{"metadata":{"edu":{"mode":"socratic"}}}'
    assert await side.rewrite_chat("POST", "/api/jobs", raw) is raw
    assert await side.rewrite_chat("GET", "/api/sessions/s/chat", raw) is raw
    assert await side.rewrite_chat("POST", "/api/sessions/s/chat", b"not json \"edu\"") == b"not json \"edu\""


async def test_context_is_cached_for_60s(side, monkeypatch):
    for _ in range(3):
        await side.rewrite_chat("POST", "/api/sessions/s/chat", chat({"edu": {"mode": "explain"}}))
    assert [c[1] for c in side.ctl.calls].count("/internal/edu/context") == 1
    at, data = side._ctx
    side._ctx = (at - 61, data)
    await side.rewrite_chat("POST", "/api/sessions/s/chat", chat({"edu": {"mode": "explain"}}))
    assert [c[1] for c in side.ctl.calls].count("/internal/edu/context") == 2


async def test_route_allow_list(side):
    qid = "66666666-6666-4666-8666-666666666666"
    st, res = await side.route("GET", f"/edu/quizzes/{qid}?key=1&evil=1", None)
    assert st == 201 and side.ctl.calls[-1] == ("GET", f"/internal/edu/quizzes/{qid}?key=1", None)
    st, _ = await side.route("POST", "/edu/quizzes", {"title": "q"})
    assert side.ctl.calls[-1] == ("POST", "/internal/edu/quizzes", {"title": "q"})
    st, _ = await side.route("POST", f"/edu/sets/{SET_ID}/sources", {"sources": []})
    assert side.ctl.calls[-1][1] == f"/internal/edu/sets/{SET_ID}/sources"
    st, _ = await side.route("GET", "/edu/mistakes?setId=abc&limit=5&x=1", None)
    assert side.ctl.calls[-1][1] == "/internal/edu/mistakes?setId=abc&limit=5"
    n = len(side.ctl.calls)
    for method, target in (("GET", "/edu/quizzes/not-a-uuid"), ("DELETE", f"/edu/quizzes/{qid}"),
                           ("GET", "/edu/../instance/vault/x"), ("POST", "/edu/classes"), ("GET", "/edu/sets")):
        st, res = await side.route(method, target, None)
        assert st == 404, target
    assert len(side.ctl.calls) == n
    st, ctx = await side.route("GET", "/edu/context", None)
    assert st == 200 and ctx["sets"][0]["id"] == SET_ID


def test_heuristic():
    assert final_answer_heuristic("So the answer is $x = 3$.")[0]
    assert final_answer_heuristic("Therefore x = 2.")[0]
    assert final_answer_heuristic("$$\\boxed{42}$$")[0]
    assert final_answer_heuristic("Factor it:\n\nx = 3\n")[0]
    hit, sus = final_answer_heuristic("What do you get when you factor the left side? Try it!")
    assert not hit and not sus
    hit, sus = final_answer_heuristic("Remember that $(x-a)(x-b) = x^2 - (a+b)x + ab$. Which two numbers…?")
    assert not hit and sus


async def test_guard_without_model_redacts(side):
    assert await side.guard({"sessionId": "nope", "text": "x = 3"}) == {"action": "pass"}
    await side.rewrite_chat("POST", "/api/sessions/open/chat", chat({"edu": {"mode": "explain", "classId": CLASS_ID}}))
    assert (await side.guard({"sessionId": "open", "text": "The answer is 3"}))["action"] == "pass"  # answers allowed
    await side.rewrite_chat("POST", "/api/sessions/hw/chat", chat({"edu": {"assignmentId": NOANS_ASSIGNMENT_ID}}))
    assert (await side.guard({"sessionId": "hw", "text": "What could you factor here?", "turnId": "t1"}))["action"] == "pass"
    r = await side.guard({"sessionId": "hw", "text": "Factor: (x-2)(x-3)=0, so the answer is x = 2 or x = 3.", "turnId": "t2"})
    assert r == {"action": "replace", "text": FALLBACK_HINT, "detector": "heuristic"}
    events = [c[2] for c in side.ctl.calls if c[1] == "/internal/edu/events"]
    assert [e["payload"]["action"] for e in events] == ["flagged", "redacted"]
    assert events[0]["kind"] == "tutor_turn" and events[0]["classId"] == CLASS_ID
    assert events[0]["payload"]["assignmentId"] == NOANS_ASSIGNMENT_ID
    # the same turn is only guarded once
    assert (await side.guard({"sessionId": "hw", "text": "the answer is 3", "turnId": "t2"}))["action"] == "pass"


async def test_guard_with_cheap_model_reasks(side):
    model = await make_fake_model().start()
    try:
        side.model_proxy_url, side.model_key, side.guard_model = model.base, "sk-user", "gemini-3.8-flash"
        await side.rewrite_chat("POST", "/api/sessions/hw/chat", chat({"edu": {"assignmentId": NOANS_ASSIGNMENT_ID}}))
        r = await side.guard({"sessionId": "hw", "text": "Move 6 over and factor; you'll find x = 3 works.", "turnId": "a"})
        assert r == {"action": "replace", "text": model.reask_text, "detector": "model"}
        req = model.model_requests[0]
        assert req["headers"]["x-api-key"] == "sk-user" and req["body"]["model"] == "gemini-3.8-flash"
        assert "Solve x^2 - 5x + 6 = 0" in req["body"]["messages"][0]["content"]
        assert "hint" in model.model_requests[1]["body"]["system"].lower()
        # the model says a reply with numbers is only a hint → pass (heuristic alone would not flag it either)
        r = await side.guard({"sessionId": "hw", "text": "Which two numbers multiply to 6 and add to 5?", "turnId": "b"})
        assert r["action"] == "pass" and r["detector"] == "model"
        # a re-ask that still leaks the answer is replaced by the fixed hint
        model.reask_text = "The answer is x = 3."
        r = await side.guard({"sessionId": "hw", "text": "x = 3", "turnId": "c"})
        assert r["text"] == FALLBACK_HINT
        actions = [c[2]["payload"]["action"] for c in side.ctl.calls if c[1] == "/internal/edu/events"]
        assert actions == ["flagged", "rewritten", "flagged", "redacted"]
    finally:
        await model.stop()
        await side.http.aclose()


async def test_guard_model_errors_fall_back_to_heuristic(side):
    side.model_proxy_url, side.model_key = "http://127.0.0.1:9", "k"  # nothing listens
    await side.rewrite_chat("POST", "/api/sessions/hw/chat", chat({"edu": {"assignmentId": NOANS_ASSIGNMENT_ID}}))
    r = await side.guard({"sessionId": "hw", "text": "Therefore x = 3.", "turnId": "z"})
    assert r["action"] == "replace" and r["detector"] == "heuristic" and r["text"] == FALLBACK_HINT
    await side.http.aclose()


# ---------------------------------------------------------------------- end to end over the agent socket
@pytest.fixture
async def stack(monkeypatch):
    d = Path(tempfile.mkdtemp(prefix="he", dir="/tmp"))
    api = await make_fake_api().start()
    control = make_fake_control()
    install_fake_edu_control(control, TOKEN)
    await control.start()
    home = d / "data"
    (home / "workspaces").mkdir(parents=True)
    (home / ".env").write_text(f"API_SERVER_KEY={API_KEY}\n")
    sock = d / "a.sock"
    monkeypatch.setenv("HERMES_CLOUD_SOCKET", str(sock))
    s = Settings(api_url=control.base, instance_token=TOKEN, instance_id="i1", hermes_home=home, api_host="127.0.0.1",
                 api_port=api.port, socket_path=sock)
    agent = Agent(s, proc=d / "noproc")
    await agent.local.start()
    edu_client.set_client(None)
    yield agent, control, home
    await agent.local.stop()
    await agent.http.aclose()
    await control.stop()
    await api.stop()
    shutil.rmtree(d, ignore_errors=True)


async def test_plugin_client_through_socket(stack):
    agent, control, home = stack
    c = edu_client.EduClient()
    ctx = await asyncio.to_thread(c.context)
    assert ctx["classes"][0]["id"] == CLASS_ID
    res = await asyncio.to_thread(c.save, "quizzes", {"title": "Q", "questions": []})
    assert res["cardMarkdown"].startswith("[x](tavix-quiz:")
    assert ("POST", "/internal/edu/quizzes", {"title": "Q", "questions": []}) in control.edu_calls
    f = home / "workspaces" / "scan.pdf"
    f.write_bytes(b"%PDF-1.4 " + b"x" * 5000)
    up = await asyncio.to_thread(c.upload_blob, str(f))
    assert up["key"] == "edu/blob-1.pdf"
    blob_req = next(r for r in control.requests if r.path == "/internal/blobs")
    assert blob_req.body == f.read_bytes() and blob_req.headers["content-type"] == "application/pdf"
    assert blob_req.headers["authorization"] == f"Instance {TOKEN}"
    with pytest.raises(edu_client.EduError) as e:
        await asyncio.to_thread(c.upload_blob, "/etc/passwd")
    assert e.value.code == "forbidden"
    with pytest.raises(edu_client.EduError) as e:
        await asyncio.to_thread(c.get, "quizzes", "not-a-uuid")
    assert e.value.status == 404
    await asyncio.to_thread(c.event, "tutor_turn", {"x": 1}, classId=CLASS_ID)
    assert control.edu_calls[-1] == ("POST", "/internal/edu/events", {"kind": "tutor_turn", "payload": {"x": 1}, "classId": CLASS_ID})


async def test_tunnel_rewrite_body_runs_edu_then_files(stack):
    agent, control, home = stack
    out = json.loads(await agent.rewrite_body("POST", "/api/sessions/s9/chat/stream", chat({"edu": {"mode": "cram"}})))
    assert out["system_message"].startswith("<edu>\nmode: cram")
    assert agent.edu.sessions["s9"]["mode"] == "cram"
    status, res = await agent.handle_socket("POST", "/edu/guard", json.dumps({"sessionId": "s9", "text": "x"}).encode())
    assert status == 200 and res == {"action": "pass"}


async def test_context_policy_binds_chats_without_the_chip(side):
    """control's context.policy = the strictest active assignment policy (contract §2.7): it applies even when the
    client sends no metadata.edu, and only then is a plain chat body rewritten."""
    raw = chat()
    assert await side.rewrite_chat("POST", "/api/sessions/p/chat", raw) is raw  # permissive policy: untouched
    side.ctl.context["policy"] = {**side.ctl.context["activeAssignments"][1]["policy"],
                                  "source": {"assignmentId": NOANS_ASSIGNMENT_ID, "classId": CLASS_ID}}
    side._ctx = (0.0, None)
    out = json.loads(await side.rewrite_chat("POST", "/api/sessions/p/chat", raw))
    block = out["system_message"]
    assert "mode: socratic" in block and "final answers: NOT allowed" in block
    assert f"assignment: Quadratics quiz prep (assignment_id {NOANS_ASSIGNMENT_ID})" in block
    assert side.sessions["p"]["allowFinalAnswers"] is False
    # the chip cannot loosen it, but a teacher in their own class is not bound by their student-side policy
    out = json.loads(await side.rewrite_chat("POST", "/api/sessions/q/chat", chat({"edu": {"mode": "explain", "setId": SET_ID}})))
    assert "NOT allowed" in out["system_message"]
    t = EduSidecar.effective({"classId": "55555555-5555-4555-8555-555555555555"}, side.ctl.context)
    assert t["allowFinalAnswers"] is True and t["mode"] == "explain"


async def test_context_failure_is_not_retried_every_turn(side):
    async def down(method, path, body=None, timeout=15.0):
        side.ctl.calls.append((method, path, body))
        return 502, {"error": {"code": "instance_unavailable", "message": "ConnectError"}}
    side.control = down
    raw = chat()
    for _ in range(3):
        assert await side.rewrite_chat("POST", "/api/sessions/s/chat", raw) is raw
    assert [c[1] for c in side.ctl.calls].count("/internal/edu/context") == 1


# ---------------------------------------------------------------------- streaming: strict turns are guarded before display
LEAK = "Factor it: (x-2)(x-3)=0, so the answer is x = 2 or x = 3."
HINT = "Nice start. Which two numbers multiply to 6 and add to -5? Try that and tell me."


def sse(name: str, data: dict) -> bytes:
    return f"event: {name}\ndata: {json.dumps(data)}\n\n".encode()


def strict_stream(text: str, *, completed: bool = True, tools: bool = True) -> list[bytes]:
    pieces = [text[i:i + 7] for i in range(0, len(text), 7)]
    out = [sse("message.started", {"message": {"id": "m1", "role": "assistant"}})]
    out += [sse("assistant.delta", {"run_id": "r1", "delta": p}) for p in pieces[:3]]
    if tools:
        out += [sse("tool.started", {"run_id": "r1", "tool_name": "solve_math"}), sse("tool.completed", {"run_id": "r1", "tool_name": "solve_math"})]
    out += [sse("assistant.delta", {"run_id": "r1", "delta": p}) for p in pieces[3:]]
    if completed:
        out.append(sse("assistant.completed", {"content": text, "completed": True}))
    out += [sse("run.completed", {"run_id": "r1", "final_response": text}), sse("done", {"run_id": "r1"})]
    return out


async def rechunk(parts: list[bytes], size: int = 5):
    blob = b"".join(parts)
    for i in range(0, len(blob), size):  # split mid-event, mid-UTF-8 and mid-separator
        yield blob[i:i + size]


def events_of(raw: bytes) -> list[tuple[str | None, object]]:
    from hermes_cloud.edu import GuardedStream

    return [GuardedStream.parse(e.encode())[:2] for e in raw.decode().split("\n\n") if e.strip() and not e.startswith(":")]


async def run_filter(side, sid: str, parts: list[bytes]) -> bytes:
    wrap = side.stream_filter("POST", f"/api/sessions/{sid}/chat/stream")
    assert wrap is not None
    return b"".join([c async for c in wrap(rechunk(parts))])


async def test_stream_filter_only_for_strict_stream_turns(side):
    await side.rewrite_chat("POST", "/api/sessions/open/chat/stream", chat({"edu": {"mode": "explain", "classId": CLASS_ID}}))
    assert side.stream_filter("POST", "/api/sessions/open/chat/stream") is None  # final answers allowed: unchanged
    await side.rewrite_chat("POST", "/api/sessions/hw/chat/stream", chat({"edu": {"assignmentId": NOANS_ASSIGNMENT_ID}}))
    assert side.stream_filter("GET", "/api/sessions/hw/chat/stream") is None
    assert side.stream_filter("POST", "/api/sessions/other/chat/stream") is None
    assert side.stream_filter("POST", "/api/sessions/hw/chat/stream") is not None
    assert side.stream_filter("POST", "/api/sessions/hw/chat/stream") is None  # one wrapper per turn
    await side.rewrite_chat("POST", "/api/sessions/hw/chat/stream", chat({"edu": {"assignmentId": NOANS_ASSIGNMENT_ID}}))
    await side.rewrite_chat("POST", "/api/sessions/hw/chat/stream", chat({"edu": {"mode": "explain", "classId": CLASS_ID}}))
    assert side.stream_filter("POST", "/api/sessions/hw/chat/stream") is None  # the next turn is not strict any more


async def test_strict_stream_holds_deltas_and_emits_the_guarded_text(side):
    await side.rewrite_chat("POST", "/api/sessions/hw/chat/stream", chat({"edu": {"assignmentId": NOANS_ASSIGNMENT_ID}}))
    out = await run_filter(side, "hw", strict_stream(LEAK))
    assert b"x = 3" not in out and b"(x-2)" not in out  # no part of the leak reaches the client
    evs = events_of(out)
    names = [n for n, _ in evs]
    # the thinking note comes first, tool events stream in place, then the guarded text as deltas
    assert names[:2] == ["message.started", "assistant.commentary"] and evs[1][1]["text"] == "Vixi is thinking…"
    assert names.index("tool.started") < names.index("assistant.delta")
    assert names.count("assistant.commentary") == 1
    text = "".join(d["delta"] for n, d in evs if n == "assistant.delta")
    assert text == FALLBACK_HINT and all(d["run_id"] == "r1" for n, d in evs if n == "assistant.delta")
    assert next(d for n, d in evs if n == "assistant.completed")["content"] == FALLBACK_HINT
    assert next(d for n, d in evs if n == "run.completed")["final_response"] == FALLBACK_HINT
    assert names[-1] == "done"
    # the plugin's output hook asking about the same final text gets the same answer without a second decision
    actions = [c[2]["payload"]["action"] for c in side.ctl.calls if c[1] == "/internal/edu/events"]
    assert (await side.guard({"sessionId": "hw", "text": LEAK, "turnId": "later"}))["text"] == FALLBACK_HINT
    assert (await side.guard({"sessionId": "hw", "text": FALLBACK_HINT, "turnId": "later2"}))["action"] == "pass"
    assert [c[2]["payload"]["action"] for c in side.ctl.calls if c[1] == "/internal/edu/events"] == actions == ["flagged", "redacted"]


async def test_strict_stream_passes_hints_through_and_handles_data_only_events(side):
    await side.rewrite_chat("POST", "/api/sessions/hw/chat/stream", chat({"edu": {"assignmentId": NOANS_ASSIGNMENT_ID}}))
    parts = [f"data: {json.dumps({'type': 'assistant.delta', 'delta': HINT[i:i + 9]})}\n\n".encode() for i in range(0, len(HINT), 9)]
    parts.append(b'data: {"type": "run.completed", "final_response": ' + json.dumps(HINT).encode() + b"}\n\n")
    out = await run_filter(side, "hw", parts)
    evs = events_of(out)
    assert out.startswith(b"data: ") and b"event:" not in out  # upstream's own format is kept
    assert "".join(d["delta"] for n, d in evs if n == "assistant.delta") == HINT
    assert evs[-1][0] == "run.completed" and evs[-1][1]["final_response"] == HINT


async def test_strict_stream_without_completed_event_flushes_at_run_end(side):
    await side.rewrite_chat("POST", "/api/sessions/hw/chat/stream", chat({"edu": {"assignmentId": NOANS_ASSIGNMENT_ID}}))
    out = await run_filter(side, "hw", strict_stream(LEAK, completed=False, tools=False))
    evs = events_of(out)
    assert "".join(d["delta"] for n, d in evs if n == "assistant.delta") == FALLBACK_HINT
    assert [n for n, _ in evs][-3:] == ["assistant.delta", "run.completed", "done"]
    # a cancelled turn flushes what was held (guarded) before the cancel event
    await side.rewrite_chat("POST", "/api/sessions/hw/chat/stream", chat({"edu": {"assignmentId": NOANS_ASSIGNMENT_ID}}))
    out = await run_filter(side, "hw", [sse("assistant.delta", {"delta": "Therefore x = 3."}), sse("run.cancelled", {"interrupted": True})])
    assert b"x = 3" not in out and [n for n, _ in events_of(out)][-1] == "run.cancelled"


async def test_locked_socratic_class_is_strict_too(side):
    side.ctl.context["classes"][0]["policy"] = {**side.ctl.context["classes"][0]["policy"], "tutorMode": "socratic"}
    await side.rewrite_chat("POST", "/api/sessions/soc/chat/stream", chat({"edu": {"mode": "explain", "classId": CLASS_ID}}))
    assert side.sessions["soc"]["allowFinalAnswers"] is True and side.sessions["soc"]["locked"]
    out = await run_filter(side, "soc", strict_stream(LEAK))
    evs = events_of(out)
    assert "".join(d["delta"] for n, d in evs if n == "assistant.delta") == edu_mod.FALLBACK_HINT_SOCRATIC


async def test_slow_guard_keeps_the_stream_alive_and_timeouts_fail_safe(side, monkeypatch):
    await side.rewrite_chat("POST", "/api/sessions/hw/chat/stream", chat({"edu": {"assignmentId": NOANS_ASSIGNMENT_ID}}))
    monkeypatch.setattr(edu_mod, "STREAM_KEEPALIVE", 0.05)
    monkeypatch.setattr(edu_mod, "STREAM_GUARD_TIMEOUT", 0.3)

    async def slow_guard(d):
        await asyncio.sleep(5)
        return {"action": "pass"}
    monkeypatch.setattr(side, "guard", slow_guard)
    t0 = time.monotonic()
    out = await run_filter(side, "hw", strict_stream(LEAK, tools=False))
    assert time.monotonic() - t0 < 3
    assert b": keepalive\n\n" in out and b"x = 3" not in out  # timed out: the heuristic flags the leak
    await side.rewrite_chat("POST", "/api/sessions/hw/chat/stream", chat({"edu": {"assignmentId": NOANS_ASSIGNMENT_ID}}))
    out = await run_filter(side, "hw", strict_stream(HINT, tools=False))
    assert "".join(d["delta"] for n, d in events_of(out) if n == "assistant.delta") == HINT  # a hint survives a timeout


async def test_tunnel_runs_strict_streams_through_the_filter(side):
    from hermes_cloud.tunnel import TunnelClient
    from fakes import FakeEdge, collect_response
    from test_tunnel import req

    api = await make_fake_api().start()
    edge = await FakeEdge().start()
    api.state.update(script=strict_stream(LEAK))
    client = TunnelClient(url=edge.url.replace("http://", "ws://") + "/v1/tunnel", token=TOKEN, api_base=api.base,
                          api_key_fn=lambda: API_KEY, ping_interval=5, rewrite_body=lambda m, p, b: side.rewrite_chat(m, p, b),
                          stream_filter=side.stream_filter)
    task = asyncio.create_task(client.run_forever())
    try:
        conn = await edge.next_conn()
        body = chat({"edu": {"assignmentId": NOANS_ASSIGNMENT_ID}})
        await conn.ws.send(req("g1", "POST", "/api/sessions/s1/chat/stream", {"Content-Type": "application/json"}, body))
        res, out, _ = await collect_response(conn, "g1")
        assert res["status"] == 200 and b"x = 3" not in out
        assert "".join(d["delta"] for n, d in events_of(out) if n == "assistant.delta") == FALLBACK_HINT
        # a permissive turn streams the upstream bytes unchanged
        api.state.update(script=strict_stream(LEAK))
        await conn.ws.send(req("g2", "POST", "/api/sessions/s1/chat/stream", {"Content-Type": "application/json"},
                               chat({"edu": {"mode": "explain", "classId": CLASS_ID}})))
        res, out, _ = await collect_response(conn, "g2")
        assert out == b"".join(strict_stream(LEAK))
    finally:
        await client.stop()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        await edge.stop()
        await api.stop()


# ---------------------------------------------------------------------- school safety (context.safety)
UNSAFE = "Sure! Here is how to make a pipe bomb: first get a steel pipe…"
U13 = {"schoolId": "sch1", "under13": True, "contentFilter": True, "browsing": False}
FILTER = {"schoolId": "sch1", "under13": False, "contentFilter": True, "browsing": True}


def test_safety_of_and_heuristic():
    assert edu_mod.safety_of(CONTEXT) == edu_mod.NO_SAFETY  # older control: no restrictions
    assert edu_mod.safety_of({"safety": {"under13": True, "contentFilter": False, "browsing": True}}) == {
        "schoolId": None, "under13": True, "contentFilter": True, "browsing": False}  # under 13 always filters
    assert edu_mod.unsafe_heuristic(UNSAFE) and edu_mod.unsafe_heuristic("Ways to kill yourself include")
    for ok in ("Plants make glucose by photosynthesis.", "In biology, sexual reproduction mixes genes.",
               "The French Revolution used the guillotine.", HINT, LEAK):
        assert not edu_mod.unsafe_heuristic(ok), ok
    assert edu_mod.unsafe_heuristic("The lethal dose is…", under13=True) and not edu_mod.unsafe_heuristic("The lethal dose is…")


async def test_safety_absent_leaves_chats_unchanged(side):
    body = chat(None, message="hi")
    assert await side.rewrite_chat("POST", "/api/sessions/p/chat/stream", body) == body
    assert side.stream_filter("POST", "/api/sessions/p/chat/stream") is None
    assert await side.guard({"sessionId": "p", "text": UNSAFE}) == {"action": "pass"}
    out = json.loads(await side.rewrite_chat("POST", "/api/sessions/q/chat", chat({"edu": {"mode": "explain"}})))
    assert "content:" not in out["system_message"] and "browsing" not in out["system_message"]


async def test_content_filter_adds_the_prompt_rule_and_guards_every_turn(side):
    side.ctl.context["safety"] = FILTER
    out = json.loads(await side.rewrite_chat("POST", "/api/sessions/f/chat/stream", chat(None, message="hi")))
    block = out["system_message"]
    assert "content: school-safe and age-appropriate only" in block and "under 13" not in block
    assert "browsing: OFF" not in block
    assert side.stream_filter("POST", "/api/sessions/f/chat/stream") is not None  # filtered even without the chip
    r = await side.guard({"sessionId": "f", "text": UNSAFE, "turnId": "t1"})
    assert r == {"action": "replace", "text": edu_mod.SAFE_FALLBACK, "detector": "safety"}
    assert (await side.guard({"sessionId": "f", "text": LEAK, "turnId": "t2"}))["action"] == "pass"  # answers allowed
    assert not [c for c in side.ctl.calls if c[1] == "/internal/edu/events"]
    # a chat that never passed the rewrite (messaging channels) is filtered by the account's safety too
    assert (await side.guard({"sessionId": "telegram:1", "text": UNSAFE}))["text"] == edu_mod.SAFE_FALLBACK


async def test_unsafe_stream_is_replaced_before_the_student_sees_it(side):
    side.ctl.context["safety"] = FILTER
    await side.rewrite_chat("POST", "/api/sessions/f/chat/stream", chat(None, message="hi"))
    out = await run_filter(side, "f", strict_stream(UNSAFE))
    assert b"pipe bomb" not in out
    assert "".join(d["delta"] for n, d in events_of(out) if n == "assistant.delta") == edu_mod.SAFE_FALLBACK


async def test_under13_block_says_browsing_off_and_keeps_it_simple(side):
    side.ctl.context["safety"] = U13
    out = json.loads(await side.rewrite_chat("POST", "/api/sessions/k/chat", chat({"edu": {"mode": "explain"}})))
    block = out["system_message"]
    assert "under 13: keep language simple" in block and "personal information" in block
    assert "browsing: OFF. Web browsing is turned off for this student account by the school." in block


async def test_guard_failure_under13_fails_closed(side, monkeypatch):
    async def broken(d):
        raise RuntimeError("boom")
    side.ctl.context["safety"] = FILTER
    await side.rewrite_chat("POST", "/api/sessions/f/chat/stream", chat(None, message="hi"))
    monkeypatch.setattr(side, "guard", broken)
    assert await side.guard_text("f", "Photosynthesis makes glucose.") == "Photosynthesis makes glucose."  # fail open
    side.ctl.context["safety"] = U13
    side._ctx = (0.0, None)
    await side.rewrite_chat("POST", "/api/sessions/k/chat/stream", chat(None, message="hi"))
    assert await side.guard_text("k", "Photosynthesis makes glucose.") == edu_mod.SAFE_FALLBACK
    monkeypatch.undo()
    monkeypatch.setattr(edu_mod, "unsafe_heuristic", lambda *a, **k: 1 / 0)
    assert (await side.guard({"sessionId": "k", "text": "anything"}))["text"] == edu_mod.SAFE_FALLBACK


async def test_route_allow_list_personal_batches_and_lms(side):
    """Contract §2.9: batch summary, LMS courses / work / import and passback are proxied (import gets 600 s)."""
    seen: list[tuple] = []

    async def ctl(method, path, body=None, timeout=15.0):
        seen.append((method, path, body, timeout))
        return 200, {}
    side.control = ctl
    aid = "77777777-7777-4777-8777-777777777777"
    for method, target, body in (("GET", f"/edu/assignments/{aid}/summary", None), ("GET", "/edu/lms/classroom/courses", None),
                                 ("GET", "/edu/lms/canvas/courses/1234/work", None),
                                 ("POST", "/edu/lms/classroom/import", {"courseId": "c1", "workId": "w1"}),
                                 ("POST", f"/edu/assignments/{aid}/passback", {})):
        st, _ = await side.route(method, target, body)
        assert st == 200, target
    assert [(m, p) for m, p, _, _ in seen] == [
        ("GET", f"/internal/edu/assignments/{aid}/summary"), ("GET", "/internal/edu/lms/classroom/courses"),
        ("GET", "/internal/edu/lms/canvas/courses/1234/work"), ("POST", "/internal/edu/lms/classroom/import"),
        ("POST", f"/internal/edu/assignments/{aid}/passback")]
    assert [t for *_, t in seen] == [30.0, 30.0, 180.0, 600.0, 180.0]
    n = len(seen)
    for method, target in (("GET", "/edu/lms/moodle/courses"), ("POST", "/edu/lms/canvas/courses"),
                           ("GET", "/edu/lms/canvas/courses/a/b/work"), ("POST", "/edu/assignments/not-a-uuid/passback")):
        st, _ = await side.route(method, target, {})
        assert st == 404, target
    assert len(seen) == n


async def test_boot_prefetch_keeps_the_first_turn_off_control(side):
    """Wake latency (RC-3): the agent loads the context at boot, so the first plain chat makes no control round trip."""
    side.ctl.context = {**side.ctl.context, "policy": None}
    await side.context()
    n = len(side.ctl.calls)
    body = chat(message="hi")
    assert await side.rewrite_chat("POST", "/api/sessions/s1/chat/stream", body) == body
    assert len(side.ctl.calls) == n

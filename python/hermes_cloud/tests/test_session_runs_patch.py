"""Patch p04 against the pinned upstream api_server.py: a dropped chat SSE keeps the run going, a second sender on the
same session gets 409 run_active, and run status lands in the journal's runs table (cross-device contract, Gateway).

The upstream file is not vendored; point HERMES_UPSTREAM_API_SERVER at gateway/platforms/api_server.py of the pinned
HERMES_SHA (the test is skipped otherwise). The patched handler is executed with stubbed adapter collaborators."""
import asyncio
import importlib.util
import json
import os
import re
import shutil
import sqlite3
import sys
import textwrap
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Optional

import pytest

PATCHES = Path(__file__).resolve().parents[3] / "images" / "hermes-user" / "patches"
UPSTREAM = os.environ.get("HERMES_UPSTREAM_API_SERVER", "")
pytestmark = pytest.mark.skipif(not UPSTREAM or not Path(UPSTREAM).is_file(),
                                reason="set HERMES_UPSTREAM_API_SERVER to the pinned upstream api_server.py")


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture()
def patched(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    monkeypatch.syspath_prepend(str(PATCHES))
    root = tmp_path / "tree"
    (root / "gateway/platforms").mkdir(parents=True)
    shutil.copy(UPSTREAM, root / "gateway/platforms/api_server.py")
    p04 = _load("p04_session_journal", PATCHES / "p04_session_journal.py")
    p04.apply(root)
    p04.verify(root)
    p04.apply(root)  # re-run is a no-op
    p04.verify(root)
    text = (root / "gateway/platforms/api_server.py").read_text()
    compile(text, "api_server.py", "exec")
    vixi = _load("vixi_events_under_test", PATCHES / "vixi_events.py")
    return text, vixi


def _method(text: str, start: str, end: str) -> str:
    i = text.index(start)
    return textwrap.dedent(text[i:text.index(end, i)])


class _Resp:
    def __init__(self, body: Any, status: int):
        self.body, self.status = body, status


class _Web:
    @staticmethod
    def json_response(body, status=200):
        return _Resp(body, status)


class _Req:
    def __init__(self, sid=None, run_id=None, body=None, headers=None):
        self.match_info = {"session_id": sid, "run_id": run_id}
        self._body = body or {}
        self.headers = headers or {}

    async def json(self):
        return self._body


def _adapter(text: str, vixi):
    statuses: dict[str, dict] = {}

    class Runs:
        @staticmethod
        def _set_run_status(self, run_id, status, **fields):
            cur = statuses.setdefault(run_id, {})
            cur.update(fields, status=status, run_id=run_id)
            return cur

        @staticmethod
        def terminal_run_status(result):
            # upstream (api_server_runs.py): an unfinished turn is failed; the fields carry no error text
            if result.get("failed") or result.get("completed") is False:
                return "failed", {"completed": False, "partial": False, "interrupted": False}
            return "completed", {}

    ns: dict[str, Any] = {
        "asyncio": asyncio, "uuid": uuid, "time": time, "threading": threading, "Optional": Optional, "Any": Any,
        "web": _Web, "_vixi_events": vixi, "_api_runs": Runs, "logger": __import__("logging").getLogger("t"),
        "CHAT_COMPLETIONS_SSE_KEEPALIVE_SECONDS": 15, "_resolve_media_to_data_urls": lambda x: x,
        "_redact_api_error_text": str, "_sse_frame": lambda payload, event, ensure_ascii=False: b"x",
        "suppress": __import__("contextlib").suppress,
        "_approval_request_event": lambda run_id, data, **f: {**data, "event": "approval.request", "run_id": run_id, **f},
    }
    exec(re.search(r"^class _SessionEventQueue:.*?(?=^\S)", text, re.S | re.M).group(0), ns)
    exec(_method(text, "    async def _handle_session_chat_stream(", "    def _register_session_stream_approval("), ns)
    exec(_method(text, "    def _register_session_stream_approval(", "    async def _drain_session_stream_task_on_disconnect("), ns)
    exec(_method(text, "    def _set_run_status(", "    def _make_run_event_callback("), ns)
    exec(_method(text, "    async def _handle_run_approval(", "        return response\n") + "    return response\n", ns)

    gate = asyncio.Event()

    class Adapter:
        _handle_session_chat_stream = ns["_handle_session_chat_stream"]
        _register_session_stream_approval = ns["_register_session_stream_approval"]
        _set_run_status = ns["_set_run_status"]
        _handle_run_approval = ns["_handle_run_approval"]

        def __init__(self):
            self._run_owners, self._active_run_agents, self._run_approval_sessions = {}, {}, {}
            self._run_statuses = statuses
            self.bg: list = []
            self.interrupted = False
            self._model_name = "m"
            self.boom: Exception | None = None   # _run_agent raises this
            self.result: dict | None = None      # _run_agent returns this at once
            self.asks: list = []          # approval_data the fake agent raises (from its executor thread)
            self.authority = False

        async def _vixi_handle_run_approval(self, request):
            """Stand-in for upstream api_server_runs._handle_run_approval: the plain branch marks the run running
            (_mark_run_event); the session-authority branch (respond_run) answers without touching the status."""
            run_id = request.match_info["run_id"]
            if self.authority:
                return _Resp({"run_id": run_id, "status": "resolved", "prompt_id": (await request.json()).get("request_id")}, 200)
            self._set_run_status(run_id, "running", last_event="approval.responded")
            return _Resp({"object": "hermes.run.approval_response", "run_id": run_id}, 200)

        def _concurrency_limited_response(self):
            return None

        async def _prepare_session_chat(self, request):
            sid = request.match_info["session_id"]
            return {"gateway_session_key": None, "session_id": sid, "user_message": "hi", "runtime_request": {},
                    "lock_active": False, "body": {}, "run_kwargs": {}}, None

        async def _stream_through_live_bot_chat(self, request, ctx):
            return None

        def _sanitize_runtime_metadata(self, **kw):
            return {}

        def _run_idempotency_scope(self, request):
            return "scope"

        async def _conversation_history_for_session(self, sid):
            return []

        async def _run_agent(self, **kw):
            for data in self.asks:
                await asyncio.to_thread(kw["approval_notify_callback"], data)
            if self.boom is not None:
                raise self.boom
            if self.result is not None:
                return self.result, {}
            await gate.wait()
            return {"final_response": "done"}, {}

        def _release_run_owner_if_forgotten(self, run_id):
            pass

        def _track_background_task(self, task):
            self.bg.append(task)

        def _turn_transcript_messages(self, *a):
            return []

        def _effective_turn_runtime(self, *a):
            return {}

        async def _prepare_sse_response(self, request, sid, key):
            class Dropped:
                async def write(self, b):
                    raise ConnectionResetError("client went away")
            return Dropped()

        async def _drain_session_stream_task_on_disconnect(self, *a, **k):
            self.interrupted = True

    return Adapter(), gate, statuses


def _runs(home: Path):
    db = sqlite3.connect(home / "vixi-events.sqlite")
    try:
        return db.execute("SELECT session, run_id, state FROM runs").fetchall()
    finally:
        db.close()


def test_disconnect_keeps_run_and_second_sender_gets_409(patched, tmp_path):
    text, vixi = patched

    async def scenario():
        ad, gate, statuses = _adapter(text, vixi)
        await ad._handle_session_chat_stream(_Req("s1"))      # the sender's socket drops at the first frame
        assert not ad.interrupted
        (task,) = ad.bg
        await asyncio.sleep(0.05)
        assert not task.done()                                  # the turn keeps running
        run_id = next(iter(statuses))
        assert _runs(tmp_path / "home") == [("s1", run_id, "running")]

        busy = await ad._handle_session_chat_stream(_Req("s1"))
        assert busy.status == 409
        assert busy.body["error"]["code"] == "run_active" and busy.body["error"]["run_id"] == run_id
        assert len(ad.bg) == 1
        other = await ad._handle_session_chat_stream(_Req("s2"))  # other sessions are not blocked
        assert not isinstance(other, _Resp)

        gate.set()
        await asyncio.gather(*ad.bg)
        assert ("s1", run_id, "completed") in _runs(tmp_path / "home")
        again = await ad._handle_session_chat_stream(_Req("s1"))   # finished: the session takes a new turn
        assert not isinstance(again, _Resp)
        await asyncio.gather(*ad.bg)
        db = sqlite3.connect(tmp_path / "home" / "vixi-events.sqlite")
        names = [r[0] for r in db.execute("SELECT name FROM events WHERE session='s1' ORDER BY seq")]
        db.close()
        assert names[:2] == ["run.started", "message.started"] and names.count("done") == 2

    asyncio.run(scenario())


def test_reset_stale_runs_and_status_mapping(patched, tmp_path):
    _, vixi = patched
    vixi.record_run("s1", "run_a", "queued")
    vixi.record_run("s2", "run_b", "interrupted")
    vixi.record_run("s3", "run_c", "waiting_for_approval")
    vixi.record_run(None, "run_d", "running")                 # no session: not recorded
    vixi.record_run("s4", "run_e", "weird")                   # unknown status: not recorded
    assert sorted(_runs(tmp_path / "home")) == [("s1", "run_a", "running"), ("s2", "run_b", "cancelled"),
                                                 ("s3", "run_c", "waiting_for_approval")]
    vixi.reset_stale_runs()
    # runs of an earlier process end failed(instance_restarted) with a journaled event; ended runs stay as they were
    assert sorted(_runs(tmp_path / "home")) == [("s1", "run_a", "failed"), ("s2", "run_b", "cancelled"),
                                                 ("s3", "run_c", "failed")]
    assert [(s_, json.loads(p)["code"], json.loads(p)["run_id"]) for s_, p in _terminals(tmp_path / "home")] == [
        ("s1", "instance_restarted", "run_a"), ("s3", "instance_restarted", "run_c")]
    vixi.reset_stale_runs()                                    # idempotent
    assert len(_terminals(tmp_path / "home")) == 2
    vixi.record_run("s1", "run_a", "cancelled")               # a late cancel never overwrites a failed verdict
    assert ("s1", "run_a", "failed") in _runs(tmp_path / "home")


def _terminals(home: Path):
    db = sqlite3.connect(home / "vixi-events.sqlite")
    try:
        return db.execute("SELECT session, payload FROM events WHERE name IN ('run.completed', 'run.failed', "
                          "'run.cancelled') ORDER BY session, seq").fetchall()
    finally:
        db.close()


def _names(home: Path, session: str):
    db = sqlite3.connect(home / "vixi-events.sqlite")
    try:
        return [(r[0], json.loads(r[1])) for r in
                db.execute("SELECT name, payload FROM events WHERE session=? ORDER BY seq", (session,))]
    finally:
        db.close()


def test_exception_journals_run_failed_agent_error(patched, tmp_path):
    text, vixi = patched

    async def scenario():
        ad, gate, statuses = _adapter(text, vixi)
        ad.boom = RuntimeError("model exploded")
        await ad._handle_session_chat_stream(_Req("s1"))
        await asyncio.gather(*ad.bg)
        run_id = next(iter(statuses))
        events = _names(tmp_path / "home", "s1")
        failed = [d for n, d in events if n == "run.failed"]
        assert len(failed) == 1 and failed[0]["code"] == "agent_error" and "model exploded" in failed[0]["error"]
        assert [n for n, _ in events][-2:] == ["run.failed", "done"]
        assert ("s1", run_id, "failed") in _runs(tmp_path / "home")
        assert len(_terminals(tmp_path / "home")) == 1

    asyncio.run(scenario())


def test_task_cancel_journals_run_failed_interrupted(patched, tmp_path):
    text, vixi = patched

    async def scenario():
        ad, gate, statuses = _adapter(text, vixi)
        await ad._handle_session_chat_stream(_Req("s1"))
        (task,) = ad.bg
        await asyncio.sleep(0.05)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        run_id = next(iter(statuses))
        failed = [d for n, d in _names(tmp_path / "home", "s1") if n == "run.failed"]
        assert len(failed) == 1 and failed[0]["code"] == "interrupted" and failed[0]["run_id"] == run_id
        assert ("s1", run_id, "failed") in _runs(tmp_path / "home")

    asyncio.run(scenario())


def test_supervisor_flag_wins_over_cancel(patched, tmp_path):
    """The sidecar stops a run whose computer is gone and flags why; the run ends failed(node_offline)."""
    text, vixi = patched

    async def scenario():
        ad, gate, statuses = _adapter(text, vixi)
        await ad._handle_session_chat_stream(_Req("s1"))
        await asyncio.sleep(0.05)
        run_id = next(iter(statuses))
        vixi.set_flag("s1", run_id, "node_offline", "Your computer went offline.")
        gate.set()
        await asyncio.gather(*ad.bg)
        failed = [d for n, d in _names(tmp_path / "home", "s1") if n == "run.failed"]
        assert [(d["code"], d["error"]) for d in failed] == [("node_offline", "Your computer went offline.")]
        assert len(_terminals(tmp_path / "home")) == 1
        assert ("s1", run_id, "failed") in _runs(tmp_path / "home")
        assert vixi.peek_flag("s1", run_id) is None            # consumed

    asyncio.run(scenario())


def test_reset_stale_runs_records_killed_runs(patched, tmp_path):
    """A run still going when the process died (SIGKILL/OOM: no settlement) is recorded for the resumer."""
    _, vixi = patched
    vixi.record_run("s1", "run_a", "running")
    vixi.record_run("s2", "run_b", "completed")
    vixi.record_run("s3", "run_c", "waiting_for_approval")
    vixi.note_interrupted("s3", "shutdown")                     # recorded at settlement, then killed while draining
    db = sqlite3.connect(tmp_path / "home" / "vixi-events.sqlite")
    db.execute("UPDATE interrupted SET attempts=1 WHERE session='s3'")
    db.execute("INSERT INTO events VALUES ('s1', 7, 'tool.started', '{}', 1000.0)")   # s1 was last seen alive at 1000
    db.commit()
    vixi.reset_stale_runs()
    rows = db.execute("SELECT session, run_id, reason, attempts, at FROM interrupted ORDER BY session").fetchall()
    started = db.execute("SELECT value FROM vixi_meta WHERE key='gateway_started'").fetchone()
    db.close()
    assert [r[:4] for r in rows] == [("s1", "run_a", "killed", 0), ("s3", "run_c", "killed", 1)]  # attempts survive a re-record
    assert started and started[0] > 0
    # A killed run dates from its last journaled event (before this container started), else from its last state change.
    assert rows[0][4] == 1000.0 and 0 < rows[1][4] <= started[0]


def test_approval_answer_is_journaled_and_resets_run_state(patched, tmp_path):
    """Both /v1/runs/:id/approval branches: the answer lands in the journal as approval.responded, the sidecar's
    /state drops exactly that request, and the runs table leaves waiting_for_approval once nothing is open."""
    import json

    from hermes_cloud import sessions
    text, vixi = patched
    home = tmp_path / "home"

    async def scenario():
        ad, gate, statuses = _adapter(text, vixi)
        ad.asks = [{"request_id": "a1", "command": "rm -rf build"}, {"request_id": "a2", "command": "git push"}]
        await ad._handle_session_chat_stream(_Req("s1"))
        run_id = next(iter(statuses))
        for _ in range(200):
            await asyncio.sleep(0.01)
            if len(ad.__dict__.get("_vixi_pending", {}).get(run_id, {})) == 2:
                break
        await asyncio.sleep(0.05)
        meta = sessions.SessionMeta(home)
        st = sessions.state(home, meta, "s1")
        assert st["runState"] == "waiting_for_approval"
        assert [a["request_id"] for a in st["pendingApprovals"]] == ["a1", "a2"]

        ad.authority = True   # session-authority branch: upstream journals nothing and leaves the status alone
        await ad._handle_run_approval(_Req(run_id=run_id, body={"request_id": "a1", "choice": "once", "execution_generation": 1}))
        await asyncio.sleep(0.02)
        st = sessions.state(home, meta, "s1")
        assert st["runState"] == "waiting_for_approval" and [a["request_id"] for a in st["pendingApprovals"]] == ["a2"]

        ad.authority = False  # plain branch, FIFO answer (no request_id) resolves the oldest open one
        await ad._handle_run_approval(_Req(run_id=run_id, body={"choice": "deny"}))
        await asyncio.sleep(0.02)
        st = sessions.state(home, meta, "s1")
        assert st["runState"] == "running" and st["pendingApprovals"] == [] and st["activeRunId"] == run_id
        assert _runs(home) == [("s1", run_id, "running")]

        db = sqlite3.connect(home / "vixi-events.sqlite")
        answers = [json.loads(r[0]) for r in db.execute("SELECT payload FROM events WHERE name='approval.responded' ORDER BY seq")]
        db.close()
        assert [(a["request_id"], a["choice"], a["run_id"]) for a in answers] == [("a1", "once", run_id), ("a2", "deny", run_id)]

        other = await ad._handle_run_approval(_Req(run_id="run_unknown", body={"choice": "once"}))
        assert other.status == 200            # not a live session run of this process: passed through untouched
        gate.set()
        await asyncio.gather(*ad.bg)
        assert run_id not in ad.__dict__.get("_vixi_run_events", {})

    asyncio.run(scenario())


def test_approval_answer_via_auto_header_is_journaled(patched, tmp_path):
    """The agent settles cards of a chat switched to Auto with ``X-Vixi-Via: auto``: the journaled answer carries
    ``via: "auto"`` (the card reads "Allowed by Auto"); a device's answer has no ``via``."""
    import json

    text, vixi = patched
    home = tmp_path / "home"

    async def scenario():
        ad, gate, statuses = _adapter(text, vixi)
        ad.asks = [{"request_id": "a1", "command": "git reset --hard"}, {"request_id": "a2", "command": "chmod 777 f"}]
        await ad._handle_session_chat_stream(_Req("s1"))
        run_id = next(iter(statuses))
        for _ in range(200):
            await asyncio.sleep(0.01)
            if len(ad.__dict__.get("_vixi_pending", {}).get(run_id, {})) == 2:
                break
        await ad._handle_run_approval(_Req(run_id=run_id, body={"request_id": "a1", "choice": "once"},
                                           headers={"X-Vixi-Via": "auto"}))
        await ad._handle_run_approval(_Req(run_id=run_id, body={"request_id": "a2", "choice": "once"}))
        await asyncio.sleep(0.02)
        db = sqlite3.connect(home / "vixi-events.sqlite")
        answers = [json.loads(r[0]) for r in db.execute("SELECT payload FROM events WHERE name='approval.responded' ORDER BY seq")]
        db.close()
        assert answers[0]["request_id"] == "a1" and answers[0]["via"] == "auto"
        assert answers[1]["request_id"] == "a2" and "via" not in answers[1]
        gate.set()
        await asyncio.gather(*ad.bg)

    asyncio.run(scenario())


def test_a_turn_the_proxy_refused_over_budget_ends_plan_limit(patched, tmp_path):
    """Round 2b api-chaos: the proxy's 422 "Budget has been exceeded" came back as a failed turn RESULT (not an
    exception); terminal_run_status has no error field, so the run ended with the generic "not processed" copy."""
    text, vixi = patched

    async def scenario():
        ad, gate, statuses = _adapter(text, vixi)
        raw = ("custom rejected this request as malformed, so the model didn't answer.\n\nProvider said: HTTP 422: "
               "Budget has been exceeded! Key=9b5b Current cost: 0.679, Max budget: 0.5")
        ad.result = {"final_response": raw, "error": raw, "failed": True, "completed": False}
        await ad._handle_session_chat_stream(_Req("s1"))
        await asyncio.gather(*ad.bg)
        events = _names(tmp_path / "home", "s1")
        (failed,) = [d for n, d in events if n == "run.failed"]
        assert failed["code"] == "plan_limit" and "allowance" in failed["error"] and failed["retryable"] is False
        (reply,) = [d for n, d in events if n == "assistant.completed"]
        assert "422" not in reply["content"] and "allowance" in reply["content"]

        ad2, _, _ = _adapter(text, vixi)
        ad2.result = {"final_response": "Provider said: HTTP 500", "error": "HTTP 500", "failed": True}
        await ad2._handle_session_chat_stream(_Req("s2"))
        await asyncio.gather(*ad2.bg)
        (other,) = [d for n, d in _names(tmp_path / "home", "s2") if n == "run.failed"]
        assert other.get("code") != "plan_limit"

    asyncio.run(scenario())


def test_a_raw_provider_error_passed_on_as_the_answer_is_replaced(patched, tmp_path):
    """sf-guard: a helper's provider failure the model forwarded as its final answer (not a failed turn) never shows CLI hints."""
    text, vixi = patched

    async def scenario():
        ad, gate, statuses = _adapter(text, vixi)
        raw = ("custom rejected this request as malformed, so the model didn't answer. Start a clean session with /new or switch "
               "models with /model; if it keeps happening, run `hermes doctor`. Provider said: HTTP 400: bad")
        ad.result = {"final_response": raw, "completed": True}
        await ad._handle_session_chat_stream(_Req("s9"))
        await asyncio.gather(*ad.bg)
        events = _names(tmp_path / "home", "s9")
        (reply,) = [d for n, d in events if n == "assistant.completed"]
        for bad in ("hermes", "doctor", "/new", "/model", "HTTP", "Provider said"):
            assert bad not in reply["content"], reply["content"]

    asyncio.run(scenario())

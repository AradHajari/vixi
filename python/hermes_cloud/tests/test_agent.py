"""Agent: activity reporting to control, credential requests over the socket, flush, SIGTERM."""
from __future__ import annotations

import asyncio
import base64
import json
import os
import shutil
import signal
import sqlite3
import sys
import tempfile
import time
from pathlib import Path

import pytest

from hermes_cloud import localapi

from hermes_cloud.agent import Agent
from hermes_cloud.config import Settings, read_dotenv_value
from hermes_cloud.flush import checkpoint_all, snapshot_dbs
from hermes_cloud.hermes_plugin import client as plugin_client
from hermes_cloud.hermes_plugin import swarm as swarm_tools
from hermes_cloud.hermes_plugin import time_common
from hermes_cloud.hermes_plugin import workspaces
from fakes import API_KEY, TOKEN, FakeEdge, collect_response, make_fake_api, make_fake_control
from test_activity import validate_snapshot


@pytest.fixture
def short_dir():
    # AF_UNIX paths are limited to ~104 bytes on macOS; pytest's tmp_path is too long.
    d = Path(tempfile.mkdtemp(prefix="hc", dir="/tmp"))
    yield d
    shutil.rmtree(d, ignore_errors=True)


@pytest.fixture
async def stack(short_dir, monkeypatch):
    api = await make_fake_api().start()
    control = await make_fake_control().start()
    home = short_dir / "data"
    home.mkdir()
    (home / ".env").write_text(f"OTHER=1\nAPI_SERVER_KEY={API_KEY}\n")
    sock = short_dir / "a.sock"
    monkeypatch.setenv("HERMES_CLOUD_SOCKET", str(sock))
    s = Settings(api_url=control.base, instance_token=TOKEN, instance_id="inst_1", hermes_home=home,
                 api_host="127.0.0.1", api_port=api.port, socket_path=sock, report_interval=60, poll_interval=0.2)
    agent = Agent(s, proc=short_dir / "noproc")
    await agent.local.start()
    yield agent, api, control, home
    await agent.local.stop()
    await agent.http.aclose()
    await control.stop()
    await api.stop()


def test_reads_api_key_from_hermes_dotenv(tmp_path):
    (tmp_path / ".env").write_text("# c\nAPI_SERVER_KEY=\nexport API_SERVER_KEY=\"abc123\"\n")
    assert read_dotenv_value(tmp_path / ".env", "API_SERVER_KEY") == "abc123"
    assert Settings(hermes_home=tmp_path).local_api_key() == "abc123"


async def test_reports_on_change_and_interval(stack):
    agent, api, control, home = stack
    assert await agent.report_once() is True
    assert await agent.report_once() is False  # nothing changed, interval not due
    api.state["runs"] = 1
    assert await agent.report_once() is True
    agent.s.report_interval = 0
    assert await agent.report_once() is True  # interval due
    assert len(control.activity) == 3
    for snap in control.activity:
        validate_snapshot(snap)
    assert control.activity[1]["activeRuns"] == 1
    assert all(r.headers["authorization"] == f"Instance {TOKEN}" for r in control.requests)


async def test_reporter_loop_reacts_to_user_activity(stack):
    agent, api, control, home = stack
    agent.s.poll_interval = 5
    task = asyncio.create_task(agent.reporter_loop())
    try:
        for _ in range(50):
            if control.activity:
                break
            await asyncio.sleep(0.05)
        assert control.activity and control.activity[0]["lastUserActivityAt"] is None
        agent.on_user_activity()
        for _ in range(50):
            if len(control.activity) >= 2:
                break
            await asyncio.sleep(0.05)
        assert control.activity[-1]["lastUserActivityAt"] is not None
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def test_request_credential_returns_ref_never_values(stack):
    agent, api, control, home = stack
    # (a service that is not a web address: a website login would be a site_login, see below)
    res = await asyncio.to_thread(plugin_client.request_credential, "Uber account",
                                  [{"name": "username", "label": "Email", "secret": False}, "password"],
                                  "book a ride", "rides", timeout=5, poll_interval=0.05)
    assert res == {"status": "fulfilled", "request_id": "cr_1", "secret_ref": "vref_cr_1"}
    sent = control.creds["cr_1"]["req"]
    assert sent == {"service": "Uber account", "reason": "book a ride", "scope": "rides",
                    "fields": [{"name": "username", "label": "Email", "secret": False},
                               {"name": "password", "label": "Password", "secret": True}]}
    assert "hunter2" not in json.dumps(res)
    declined = await asyncio.to_thread(plugin_client.request_credential, "decline.me", ["k"], "r", "", timeout=5,
                                       poll_interval=0.05)
    assert declined["status"] == "declined" and "secret_ref" not in declined
    # "Continue with Google" on a website login (QA-160): terminal, carries the provider, never a secret_ref.
    social = await asyncio.to_thread(plugin_client.request_credential, "social.me", None, "r", "", site="https://social.me",
                                     timeout=5, poll_interval=0.05)
    assert social == {"status": "social", "request_id": social["request_id"], "site": "social.me", "provider": "google"}
    # vault_get resolves inside the instance (tool code only).
    vals = await asyncio.to_thread(plugin_client.vault_get, "vref_cr_1")
    assert vals == {"password": "hunter2"}
    with pytest.raises(PermissionError):
        await asyncio.to_thread(plugin_client.vault_get, "nope")
    # refs with ':' (connection:<id>) must reach control decoded exactly once
    assert await asyncio.to_thread(plugin_client.vault_get, "connection:github") == {"access_token": "gho_x"}


async def test_plugin_registers_tools_and_handles_errors(stack, monkeypatch):
    from hermes_cloud import hermes_plugin
    from hermes_cloud.hermes_plugin import prompt, shopify

    class Ctx:
        def __init__(self):
            self.tools = {}

        def register_tool(self, name, toolset, schema, handler, **kw):
            self.tools[name] = (toolset, schema, handler)

        def register_system_prompt_section(self, id, content, *, position="after_memory", max_chars=4000):
            self.sections = getattr(self, "sections", {})
            self.sections[id] = (content, position, max_chars)

    ctx = Ctx()
    hermes_plugin.register(ctx)
    assert set(ctx.tools) == {"request_credential", "browser_handoff", "hermes_cloud_hold_awake", "connected_api", "nodes_list", "node_run", "node_process",
                              "node_read_file", "node_write_file", "node_put_file", "node_list_files", "computer_use", "telegram_bot_pair",
                              "whatsapp_chats", "whatsapp_read", "whatsapp_find_contact", "whatsapp_send",
                              "telegram_chats", "telegram_read", "telegram_find_contact", "telegram_send",
                              "request_payment", "payment_status", "complete_payment", "cancel_payment", "file_inspect", "file_convert", "skill_edit", "skill_tool",
                              "media_search", "media_get", "media_status", "media_cancel", "media_list",
                              "document_create", "spreadsheet_create", "office_edit", "archive", "file_changes", "github_git", "code_outline", "code_delegate", "code_run", "repo_map", "file_digest", "pin_fact", "speech_create", "share_file", "file_links", "chart_create",
                              "study_set_create", "study_search", "make_notes", "make_flashcards", "make_quiz",
                              "study_plan", "graph", "plot", "solve_math", "export_pdf", "class_list", "class_insights",
                              "assignment_create", "grade_submissions", "lms_grade", "teacher_doc", "audio_recap", "skill_find", "connectors", "ui_show", "ui_update",
                              "maps", "weather", "shop_rank", "deals", "shop_check", "marketplace_search", "wake_me"} | {f"user_browser_{t}" for t in (
                                  "tabs", "open", "close", "activate", "navigate", "snapshot", "text", "click", "type",
                                  "press", "select", "scroll", "screenshot", "evaluate", "wait", "hover", "dom", "find", "storage",
                                  "console", "errors", "network", "dialog", "drag", "upload", "emulate", "pdf", "downloads",
                                  "window", "tab_action", "form_input", "batch", "record")} | set(shopify.SCHEMAS) | set(swarm_tools.TOOL_NAMES) \
        | set(time_common.all_names()) | set(workspaces.NAMES)
    assert ctx.tools["node_run"][0] == "hermes_cloud_nodes"
    assert ctx.tools["user_browser_click"][0] == "hermes_cloud_browser"
    assert {n for n, t in ctx.tools.items() if t[0] == "hermes_cloud_edu"} == {
        "study_set_create", "study_search", "make_notes", "make_flashcards", "make_quiz", "study_plan", "graph", "plot",
        "solve_math", "export_pdf", "class_list", "class_insights", "assignment_create", "grade_submissions", "lms_grade",
        "teacher_doc", "audio_recap"}
    assert "hermes-cloud.zz-edu" in ctx.sections
    assert ctx.tools["shopify_graphql_mutation"][0] == "hermes_cloud_shopify"
    assert ctx.tools["whatsapp_send"][0] == "hermes_cloud_whatsapp" and ctx.tools["telegram_send"][0] == "hermes_cloud_telegram"
    for name, (_, schema, _) in ctx.tools.items():
        assert schema["name"] == name and schema["parameters"]["type"] == "object"
    # The connections section renders live from control through the agent socket.
    content, position, max_chars = ctx.sections[prompt.SECTION_ID]
    assert position == "after_memory" and max_chars == prompt.MAX_CHARS + 100
    text = await asyncio.to_thread(content, {"session_id": "s"})
    assert len(text) <= prompt.MAX_CHARS and "connectors(action=" in text
    assert "Spotify (alex@example.com)" in text and "leaf accounts/music" in text
    assert "Google" not in text  # only connected accounts are listed
    # cached for a short while: a second render does not hit control again
    calls = stack[2].connection_list_calls
    await asyncio.to_thread(content, {})
    assert stack[2].connection_list_calls == calls
    assert "vault_get" not in ctx.tools  # never exposed to the model
    assert sys.modules["hermes_cloud_vault"].vault_get is plugin_client.vault_get
    out = await asyncio.to_thread(ctx.tools["hermes_cloud_hold_awake"][2], {"minutes": 30, "reason": "ride"})
    assert json.loads(out)["ok"] is True
    snap = await agent_snapshot(stack[0])
    assert snap["pinnedAwakeUntil"] is not None
    monkeypatch.setenv("HERMES_CLOUD_SOCKET", "/tmp/definitely-missing.sock")
    out = await asyncio.to_thread(ctx.tools["request_credential"][2], {"service": "x", "fields": ["a"], "reason": "r"})
    assert json.loads(out)["status"] == "error"


async def agent_snapshot(agent):
    return await agent.snapshot()


async def test_flush_checkpoints_wal_and_reports(stack):
    agent, api, control, home = stack
    db = sqlite3.connect(home / "state.db")
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA wal_autocheckpoint=0")
    db.execute("CREATE TABLE t (x)")
    db.executemany("INSERT INTO t VALUES (?)", [(i,) for i in range(2000)])
    db.commit()
    wal = home / "state.db-wal"
    assert wal.stat().st_size > 0
    status, out = await agent.handle_socket("POST", "/flush", b'{"backup": false}')
    assert status == 200 and out["checkpoint"]["state.db"] == "ok" and out["reported"] is True
    assert wal.stat().st_size == 0
    db.close()


def test_snapshot_dbs_consistent_copy(tmp_path):
    home = tmp_path / "data"
    (home / "profiles" / "p").mkdir(parents=True)
    (home / "workspaces" / "repo").mkdir(parents=True)
    (home / "cron").mkdir()
    (home / "notadb.db").write_text("plain text, not sqlite")
    for p in (home / "state.db", home / "profiles" / "p" / "state.db", home / "cron" / "executions.db",
              home / "workspaces" / "repo" / "app.db"):
        c = sqlite3.connect(p)
        c.execute("PRAGMA journal_mode=WAL")
        c.execute("CREATE TABLE t (x)")
        c.execute("INSERT INTO t VALUES (42)")
        c.commit()
        c.close()
    res = snapshot_dbs(home, tmp_path / "snap")
    # Hermes DBs anywhere (incl. cron/), never user workspaces or non-SQLite files.
    assert res == {"state.db": "ok", "profiles/p/state.db": "ok", "cron/executions.db": "ok"}
    c = sqlite3.connect(tmp_path / "snap" / "state.db")
    assert c.execute("SELECT x FROM t").fetchone() == (42,)
    assert c.execute("PRAGMA journal_mode").fetchone()[0] == "delete"
    c.close()
    assert set(checkpoint_all(home)) == {"state.db", "profiles/p/state.db", "cron/executions.db"}


async def test_tunnel_hermes_cloud_endpoints_through_real_agent(stack):
    agent, api, control, home = stack
    edge = await FakeEdge().start()
    agent.s.edge_url = edge.url
    from hermes_cloud.tunnel import TunnelClient
    agent.tunnel = TunnelClient(url=agent.s.tunnel_url, token=TOKEN, api_base=agent.s.api_base,
                                api_key_fn=agent.s.local_api_key, local_handler=agent.handle_tunnel_local,
                                on_user_activity=agent.on_user_activity, on_stream_change=agent.on_stream_change)
    task = asyncio.create_task(agent.tunnel.run_forever())
    try:
        conn = await edge.next_conn()
        await conn.ws.send(json.dumps({"t": "req", "id": "h", "method": "GET", "path": "/hermes-cloud/health", "headers": {}}))
        res, body, _ = await collect_response(conn, "h")
        h = json.loads(body)
        assert res["status"] == 200 and h["apiServer"] is True and h["tunnel"] is True
        await conn.ws.send(json.dumps({"t": "req", "id": "a", "method": "GET", "path": "/hermes-cloud/activity", "headers": {}}))
        res, body, _ = await collect_response(conn, "a")
        validate_snapshot(json.loads(body))
        await conn.ws.send(json.dumps({"t": "req", "id": "b", "method": "GET", "path": "/hermes-cloud/background", "headers": {}}))
        res, body, _ = await collect_response(conn, "b")
        assert res["status"] == 200 and json.loads(body) == {"processes": [], "finished": []}
        await conn.ws.send(json.dumps({"t": "req", "id": "f", "method": "POST", "path": "/hermes-cloud/flush", "headers": {}}))
        res, body, _ = await collect_response(conn, "f")
        assert json.loads(body)["backup"]["status"] == "skipped"
        # A chat turn through the tunnel bumps lastUserActivityAt.
        await conn.ws.send(json.dumps({"t": "req", "id": "c", "method": "POST", "path": "/api/sessions/s1/chat/stream",
                                       "headers": {}, "body": base64.b64encode(b"{}").decode()}))
        await collect_response(conn, "c")
        assert (await agent.snapshot())["lastUserActivityAt"] is not None
    finally:
        await agent.tunnel.stop()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        await edge.stop()


async def test_sigterm_flushes_reports_and_exits_cleanly(short_dir):
    api = await make_fake_api().start()
    control = await make_fake_control().start()
    edge = await FakeEdge().start()
    home = short_dir / "data"
    home.mkdir()
    (home / ".env").write_text(f"API_SERVER_KEY={API_KEY}\n")
    db = sqlite3.connect(home / "state.db")
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA wal_autocheckpoint=0")
    db.execute("CREATE TABLE t (x)")
    db.executemany("INSERT INTO t VALUES (?)", [(i,) for i in range(500)])
    db.commit()
    env = dict(os.environ, HERMES_EDGE_URL=edge.url, HERMES_API_URL=control.base, HERMES_INSTANCE_TOKEN=TOKEN,
               HERMES_INSTANCE_ID="inst_sig", HERMES_HOME=str(home), API_SERVER_PORT=str(api.port),
               HERMES_CLOUD_SOCKET=str(short_dir / "s.sock"), HERMES_CLOUD_POLL_INTERVAL="0.2")
    env.pop("RESTIC_REPOSITORY", None)
    proc = await asyncio.create_subprocess_exec(sys.executable, "-m", "hermes_cloud.agent", "run", env=env,
                                                stderr=asyncio.subprocess.PIPE)
    try:
        await edge.next_conn(timeout=10)
        for _ in range(100):
            if control.activity:
                break
            await asyncio.sleep(0.05)
        before = len(control.activity)
        assert before >= 1
        assert (home / "state.db-wal").stat().st_size > 0
        t0 = time.monotonic()
        proc.send_signal(signal.SIGTERM)
        rc = await asyncio.wait_for(proc.wait(), 15)
        took = time.monotonic() - t0
        err = (await proc.stderr.read()).decode()
        assert rc == 0, err
        assert took < 10
        assert len(control.activity) > before  # final report
        assert control.activity[-1]["instanceId"] == "inst_sig"
        assert (home / "state.db-wal").stat().st_size == 0  # checkpointed
        assert "shutdown: done" in err
        assert TOKEN not in err  # never log the instance token
        assert not (short_dir / "s.sock").exists()
    finally:
        if proc.returncode is None:
            proc.kill()
            await proc.wait()
        db.close()
        await edge.stop()
        await control.stop()
        await api.stop()


async def test_agent_refuses_untrusted_peer(stack):
    agent = stack[0]
    st, out = await agent.handle_socket("GET", "/vault/vref_cr_1", b"", peer=localapi.Peer(5, 10000, "untrusted"))
    assert st == 403 and out["error"]["code"] == "forbidden"
    st, _ = await agent.handle_socket("POST", "/nodes/run", b'{"command":"id"}', peer=localapi.Peer(5, 10000, "untrusted"))
    assert st == 403
    st, _ = await agent.handle_socket("GET", "/health", b"", peer=localapi.Peer(5, 10000, "untrusted"))
    assert st == 200


async def test_agent_approval_routes(stack):
    agent = stack[0]
    st, body = await _tunnel(agent, "GET", "/hermes-cloud/approvals?session=ses_1")
    assert st == 200 and body["sessionMode"] is None and body["floors"]
    emitted = []
    async def fake_emit(kind, body):
        emitted.append((kind, body))
        return 1
    agent._emit_event = fake_emit
    st, body = await _tunnel(agent, "PUT", "/hermes-cloud/sessions/ses_1/approval-mode", b'{"mode":"auto"}')
    assert st == 200 and body["effective"] == "auto"
    await asyncio.sleep(0)   # the nudge to the other devices is spawned
    assert emitted == [("session.approval_mode", {"sessionId": "ses_1"})]
    st, body = await _tunnel(agent, "PUT", "/hermes-cloud/sessions/ses_1/approval-mode", b'{"mode":"bad"}')
    assert st == 400
    st, payload = await agent.handle_socket("GET", "/approval-override?session=ses_1", b"")
    assert st == 200 and payload["sessionMode"] == "auto"


async def test_put_approval_mode_answers_once_the_gateway_read_the_new_mode(stack):
    """A switch to Manual is in effect when PUT approval-mode answers (multi-device e2e 2026-11-19: `rm -rf` ran unasked
    for up to 5 s): the sidecar asks the gateway over the swarm control channel (kind ``approval_mode``) and the gateway's
    approvals plugin reads the chat's state through this agent's socket before the answer. Same code on a computer
    primary (the runtime pack ships this package)."""
    import threading
    from hermes_cloud.hermes_plugin import approvals
    agent = stack[0]
    agent._emit_event = lambda kind, body: asyncio.sleep(0)
    store = agent.swarm.store
    store.conn()   # the gateway's channel thread made swarm.db
    approvals._cache.clear()
    st, body = await _tunnel(agent, "PUT", "/hermes-cloud/sessions/ses_g/approval-mode", b'{"mode":"auto"}')
    assert st == 200 and body["effective"] == "auto" and body["applied"] is False   # no gateway yet: withdrawn
    assert store.conn().execute("SELECT COUNT(*) FROM control WHERE taken_at IS NULL").fetchone()[0] == 0
    assert (await asyncio.to_thread(approvals._state, "ses_g"))["effective"] == "auto"   # the gateway cached Auto

    stop = threading.Event()

    def gateway():   # hermes_plugin/swarm.py's channel loop, in the "gateway"
        while not stop.is_set():
            swarm_tools.control_step(store)
            time.sleep(0.02)
    th = threading.Thread(target=gateway, daemon=True)
    th.start()
    try:
        t0 = time.monotonic()
        st, body = await _tunnel(agent, "PUT", "/hermes-cloud/sessions/ses_g/approval-mode", b'{"mode":"manual"}')
        took = time.monotonic() - t0
        assert st == 200 and body["effective"] == "manual" and body["applied"] is True and took < 2.0
        # no read after the answer: the gateway already holds Manual for this chat
        assert approvals._cache["ses_g"][1]["effective"] == "manual"
    finally:
        stop.set()
        th.join(2)
        approvals._cache.clear()


async def test_agent_answer_timer_routes(stack):
    """``/hermes-cloud/answer-timer`` (default) and ``/hermes-cloud/sessions/:id/answer-timer`` (state, hold, setting)."""
    agent = stack[0]
    st, body = await _tunnel(agent, "GET", "/hermes-cloud/answer-timer")
    assert st == 200 and body["enabled"] is True and body["seconds"] == 20
    st, body = await _tunnel(agent, "PUT", "/hermes-cloud/answer-timer", b'{"seconds":30}')
    assert st == 200 and body["seconds"] == 30
    st, body = await _tunnel(agent, "PUT", "/hermes-cloud/sessions/ses_1/answer-timer", b'{"enabled":false}')
    assert st == 200 and body["enabled"] is False and body["cards"] == [] and body["holdMs"] == 5000
    st, body = await _tunnel(agent, "POST", "/hermes-cloud/sessions/ses_1/answer-timer", b'{"hold":true}')
    assert st == 200 and body["seconds"] == 30
    st, _ = await _tunnel(agent, "PUT", "/hermes-cloud/sessions/ses_1/answer-timer", b'{"seconds":1}')
    assert st == 400
    # review-instance #1: only `mode: "seen"` runs a helper approval's clock; a legacy hold pauses it
    from hermes_cloud import answer_timer as at
    t = agent.answer_timers
    t.items["h:h1"] = at._Item("helper_approval", "ses_2", at.SeenCountdown(20, t.now()), {"request_id": "h1"})
    st, body = await _tunnel(agent, "POST", "/hermes-cloud/sessions/ses_2/answer-timer", b'{"hold":true,"ids":["h1"],"mode":"seen"}')
    assert st == 200 and body["cards"][0]["counting"] is True and body["cards"][0]["paused"] is False
    st, body = await _tunnel(agent, "POST", "/hermes-cloud/sessions/ses_2/answer-timer", b'{"hold":true,"ids":["h1"]}')
    assert st == 200 and body["cards"][0]["counting"] is False and body["cards"][0]["paused"] is True


async def test_agent_rewind_and_branch_routes_reach_the_gateway(stack):
    """``/hermes-cloud/sessions/:id/{rewind,branch}`` (session_edit.py) call the gateway's p10 routes with the API key."""
    from fakes import send_json
    agent, api, _control, _home = stack
    seen: list[tuple[str, object, str]] = []

    async def rewind(req, w):
        seen.append((req.path, req.json(), req.headers.get("authorization", "")))
        await send_json(w, 200, {"rewound_count": 2, "text": "hi", "target_timestamp": None})

    async def branch(req, w):
        seen.append((req.path, req.json(), req.headers.get("authorization", "")))
        await send_json(w, 201, {"session": {"id": "api_9"}, "text": "hi"})
    api.route("POST", "/api/sessions/ses_1/rewind", rewind)
    api.route("POST", "/api/sessions/ses_1/branch", branch)
    st, body = await _tunnel(agent, "POST", "/hermes-cloud/sessions/ses_1/rewind", b'{"message_id": 4}')
    assert st == 200 and body["rewound_count"] == 2
    st, body = await _tunnel(agent, "POST", "/hermes-cloud/sessions/ses_1/branch", b'{"message_id": 4}')
    assert st == 201 and body["session"]["id"] == "api_9"
    assert [(p, b) for p, b, _a in seen] == [("/api/sessions/ses_1/rewind", {"message_id": 4}),
                                            ("/api/sessions/ses_1/branch", {"message_id": 4})]
    assert all(a == f"Bearer {API_KEY}" for _p, _b, a in seen)
    assert (await _tunnel(agent, "GET", "/hermes-cloud/sessions/ses_1/rewind"))[0] == 405


async def _tunnel(agent, method, path, body=b""):
    import json
    r = await agent.handle_tunnel_local(method, path, {}, body)
    status = r[0] if isinstance(r, tuple) else r["status"]
    raw = r[2] if isinstance(r, tuple) else r["body"]
    return status, json.loads(raw)


async def test_site_login_request_syncs_saved_logins_before_returning(stack, monkeypatch):
    """BUG-PERM-3: a website login saved in the sheet joins Saved site logins; the agent applies it to browser_vault
    (connections.sync) before the plugin sees "fulfilled". BUG-PERM-6: no empty scope is ever sent."""
    agent, api, control, home = stack
    order: list[str] = []

    async def sync():
        order.append("sync")
        return {}
    monkeypatch.setattr(agent.connections, "sync", sync)
    res = await asyncio.to_thread(plugin_client.request_credential, "the-internet.herokuapp.com",
                                  [{"name": "username", "label": "User", "secret": False}, "password"], "log in", "",
                                  timeout=5, poll_interval=0.05)
    order.append("returned")
    assert res == {"status": "fulfilled", "request_id": "cr_1", "site": "the-internet.herokuapp.com",
                   "next": "browser_vault fill"}
    sent = control.creds["cr_1"]["req"]
    assert sent == {"service": "the-internet.herokuapp.com", "reason": "log in", "kind": "site_login",
                    "origin": "the-internet.herokuapp.com"}   # no fields (control decides), no scope
    assert order == ["sync", "returned"]
    # an explicit site: the login page's address; the host is the service
    res = await asyncio.to_thread(plugin_client.request_credential, "GitHub", None, "Save your login", "",
                                  site="https://github.com/login", timeout=5, poll_interval=0.05)
    assert res["status"] == "fulfilled" and res["site"] == "github.com" and "secret_ref" not in res
    assert control.creds["cr_2"]["req"]["origin"] == "https://github.com/login"
    assert order.count("sync") == 2
    # an API key is a plain secret: fields sent, no sync, a secret_ref back
    res = await asyncio.to_thread(plugin_client.request_credential, "OpenAI API", ["api_key"], "r", "",
                                  timeout=5, poll_interval=0.05)
    assert res["secret_ref"] == "vref_cr_3" and order.count("sync") == 2
    assert "scope" not in control.creds["cr_3"]["req"] and control.creds["cr_3"]["kind"] == "secret"


async def test_request_credential_cancels_on_timeout_and_interrupt(stack):
    """A request never outlives the run that asked: timeout or Stop cancels it (no ghost sheet later)."""
    agent, api, control, home = stack
    res = await asyncio.to_thread(plugin_client.request_credential, "never.answers", ["api_key"], "r",
                                  timeout=0.2, poll_interval=0.05)
    assert res == {"status": "timeout", "request_id": "cr_1"}
    assert control.cancels == ["cr_1"] and control.creds["cr_1"]["status"] == "cancelled"
    stop = {"now": False}

    def should_stop():
        if control.creds.get("cr_2", {}).get("polls"):
            stop["now"] = True
        return stop["now"]
    res = await asyncio.to_thread(plugin_client.request_credential, "never.answers", ["api_key"], "r",
                                  should_stop=should_stop, timeout=5, poll_interval=0.05)
    assert res == {"status": "cancelled", "request_id": "cr_2"}
    assert control.cancels == ["cr_1", "cr_2"] and control.creds["cr_2"]["status"] == "cancelled"
    # an answered request is not cancelled
    await asyncio.to_thread(plugin_client.request_credential, "decline.me", ["k"], "r", timeout=5, poll_interval=0.05)
    assert control.cancels == ["cr_1", "cr_2"]


async def test_device_names_come_from_control_and_a_failure_is_none(stack, monkeypatch):
    """Devices > Rename reaches hands through control; a failed fetch is None (keep the names), never {} (clear them)."""
    agent, api, control, home = stack
    answers = iter([
        (200, {"devices": [{"id": "d1", "name": "Lab Mac", "platform": "node"}, {"id": 3, "name": "bad"}, "junk"]}),
        (503, {"error": {"code": "unavailable"}}),
        (200, {"devices": "nope"}),
        (200, {"devices": []}),
    ])
    seen = []

    async def proxy(method, path, body=None, timeout=10.0):
        seen.append((method, path))
        return next(answers)
    monkeypatch.setattr(agent, "control_proxy", proxy)
    assert await agent._device_names() == {"d1": "Lab Mac"}
    assert seen[0] == ("GET", "/internal/instance/devices")
    assert await agent._device_names() is None
    assert await agent._device_names() is None
    assert await agent._device_names() == {}  # control says: no named devices


async def test_a_computer_step_stores_the_picture_the_model_saw(stack, monkeypatch):
    """DEVMSG-5: node_tool keeps the step's window picture as a hidden file and passes its id in result.screenshot_file.
    Only the first MAX_IMAGES pictures reach the model, so the stored one is the last of those."""
    import base64 as b64
    from hermes_cloud.hands import Node
    from hermes_cloud.hermes_plugin.screen import MAX_IMAGES
    agent, api, control, home = stack
    agent.hands.nodes["d1"] = Node(device_id="d1", name="alexs-mbp", caps=["computer_use"], last_seen=agent.hands.clock())
    pics = [b"\x89PNG\r\n\x1a\n" + bytes([i]) * 32 for i in range(MAX_IMAGES + 2)]
    got = {}

    async def invoke(node, tool, args, **kw):
        got.update(node=node, tool=tool, args=args)
        return {"ok": True, "result": {"ok": True, "images": [{"mime": "image/png", "data": b64.b64encode(p).decode(),
                                                               "width": 1440, "height": 900} for p in pics]}}
    monkeypatch.setattr(agent.hands, "invoke", invoke)
    st, res = await agent.node_tool("computer", {"action": "click", "args": {"x": 1}, "session_id": "s1"})
    assert st == 200 and got["tool"] == "computer.click"
    ref = res["result"]["screenshot_file"]
    assert ref.startswith("hermes-file:f_")
    info = agent.files.info(ref.split(":", 1)[1])
    assert info["direction"] == "shot" and info["sessionId"] == "s1" and info["width"] == 1440
    assert Path(info["path"]).read_bytes() == pics[MAX_IMAGES - 1]
    # no picture, or a failed step: the result is unchanged
    async def bare(node, tool, args, **kw):
        return {"ok": True, "result": {"ok": True}}
    monkeypatch.setattr(agent.hands, "invoke", bare)
    st, res = await agent.node_tool("computer", {"action": "type", "args": {"text": "hi"}, "session_id": "s1"})
    assert "screenshot_file" not in res["result"]
    await agent.files.drain()


async def test_deleting_a_chat_takes_its_screenshots_with_it(stack, monkeypatch):
    import hermes_cloud.agent as agent_mod
    agent, api, control, home = stack
    png = b"\x89PNG\r\n\x1a\n" + b"p" * 32
    for sid in ("s1", "s1", "s2", "s3"):
        await agent.files.store_screenshot(png, "image/png", session_id=sid)
    gone = {"s1": False, "s2": True, "s3": None}  # deleted, still there, upstream can't say

    async def exists(sid):
        return gone[sid]
    monkeypatch.setattr(agent, "_session_exists", exists)
    monkeypatch.setattr(agent_mod, "SHOT_FORGET_DELAY", 0.0)
    out = await agent.rewrite_body("DELETE", "/api/sessions/s1", b"")
    assert out == b""
    await asyncio.gather(*list(agent._message_tasks))
    assert agent.files.shot_sessions() == {"s2", "s3"}
    # a chat delete that upstream did not do (still exists) keeps them; the sweep only removes confirmed-gone chats
    await agent.rewrite_body("DELETE", "/api/sessions/s2", b"")
    await asyncio.gather(*list(agent._message_tasks))
    gone["s3"] = False
    assert await agent.sweep_chat_shots() == 1
    assert agent.files.shot_sessions() == {"s2"}
    await agent.files.drain()



async def test_socket_file_links_routes(stack):
    """The agent-socket routes behind the file_links tool: list, stop every link of a file, stop one; all recorded as `agent`."""
    agent, _api, _control, _home = stack
    fid = "f_" + "a" * 20
    lid = "0b3f4d2e-1c1a-4c55-9d7e-3a1f2b3c4d5e"
    lid2 = "1c4f4d2e-1c1a-4c55-9d7e-3a1f2b3c4d5f"
    calls: list[tuple[str, str]] = []

    async def relay(method, path, body):
        calls.append((method, path))
        if method == "GET":
            return 200, {"links": [{"id": lid, "url": "https://www.test/s/" + "A" * 43}, {"id": lid2, "url": "https://www.test/s/" + "B" * 43}]}
        return 200, {"ok": True}

    agent.files.links = relay
    # list: with and without a file filter
    st, out = await agent.handle_socket("GET", "/files/links", b"")
    assert st == 200 and [x["id"] for x in out["links"]] == [lid, lid2] and calls[-1] == ("GET", "")
    st, out = await agent.handle_socket("GET", f"/files/links?fileId={fid}", b"")
    assert st == 200 and calls[-1] == ("GET", f"?fileId={fid}")
    # stop every link of a file: lists that file's links, then revokes each one as the agent
    calls.clear()
    st, out = await agent.handle_socket("DELETE", f"/files/links?fileId={fid}", b"")
    assert st == 200 and out == {"revoked": 2}
    assert calls == [("GET", f"?fileId={fid}"), ("DELETE", f"/{lid}?by=agent"), ("DELETE", f"/{lid2}?by=agent")]
    # stop one link by id
    calls.clear()
    st, out = await agent.handle_socket("DELETE", f"/files/links/{lid}", b"")
    assert st == 200 and out == {"ok": True} and calls == [("DELETE", f"/{lid}?by=agent")]
    # bad input never reaches control: a malformed file id or link id is a 404, a bare DELETE and other methods fall through
    calls.clear()
    st, out = await agent.handle_socket("DELETE", "/files/links/not-a-uuid", b"")
    assert st == 404 and out["error"]["code"] == "not_found"
    st, out = await agent.handle_socket("GET", "/files/links?fileId=nope", b"")
    assert st == 404
    st, out = await agent.handle_socket("DELETE", "/files/links", b"")
    assert st == 404
    st, out = await agent.handle_socket("POST", "/files/links", b"{}")
    assert st == 404
    assert calls == []


async def test_shutdown_checkpoints_after_the_gateway_exits_and_stays_inside_the_stop_budget(short_dir, monkeypatch):
    """the stop checkpoint was packed while the gateway was still finishing a turn, and checkpoint
    30 s + report 8 s + backup 45 s could outlast s6's 70 s grace (the backup was SIGKILLed partway)."""
    proc = short_dir / "proc"
    gw = proc / "4242"
    gw.mkdir(parents=True)
    (gw / "stat").write_text("4242 (hermes) S 1 4242 4242 0 -1")
    (gw / "statm").write_text("100 10 0 0 0 0 0")
    (gw / "cmdline").write_bytes(b"/opt/hermes/.venv/bin/python\0/opt/hermes/bin/hermes\0gateway\0run\0")
    home = short_dir / "data"
    home.mkdir()
    agent = Agent(Settings(hermes_home=home, socket_path=short_dir / "s.sock", report_interval=60), proc=proc)
    seen: list = []

    class _Ck:
        device = False

        async def upload(self, why):
            seen.append(("checkpoint", why, gw.exists()))
            return True
    agent.checkpointer = _Ck()
    agent.s.backup_on_stop = True
    monkeypatch.setattr(agent, "backup_configured", lambda: True)

    async def backup(reason, timeout):
        seen.append(("backup", reason))
        return {"ok": True}
    monkeypatch.setattr(agent, "run_backup", backup)
    monkeypatch.setenv("HERMES_STOP_BUDGET_S", "32")       # 20 s reserve after the gateway wait, the backup needs >= 10

    async def gateway_exits():
        await asyncio.sleep(0.6)
        shutil.rmtree(gw)
    exiting = asyncio.create_task(gateway_exits())
    t0 = time.monotonic()
    await agent.shutdown()
    await exiting
    assert seen[0] == ("checkpoint", "shutdown", False)    # packed only once the gateway was gone
    assert ("backup", "stop") in seen and time.monotonic() - t0 < 5

    # A stop with too little budget left skips the backup instead of being killed in the middle of it.
    seen.clear()
    agent2 = Agent(Settings(hermes_home=home, socket_path=short_dir / "s2.sock", report_interval=60), proc=proc)
    agent2.checkpointer, agent2.s.backup_on_stop = _Ck(), True
    monkeypatch.setattr(agent2, "backup_configured", lambda: True)
    monkeypatch.setattr(agent2, "run_backup", backup)
    monkeypatch.setenv("HERMES_STOP_BUDGET_S", "8")
    await agent2.shutdown()
    assert [s[0] for s in seen] == ["checkpoint"]


async def test_activity_posts_back_off_while_control_fails(stack, monkeypatch):
    """with control answering 5xx every reporter tick POSTed again (12/min per instance)."""
    agent, api, control, home = stack
    monkeypatch.setattr("hermes_cloud.agent.random.uniform", lambda a, b: 1.0)
    posts, answer = [], [False]

    async def post(snap):
        posts.append(snap)
        return answer[0]
    monkeypatch.setattr(agent, "post_activity", post)
    delays = []
    for _ in range(6):
        t = time.monotonic()
        assert await agent.report_once() is False
        delays.append(round(agent._post_retry_at - t))
        for _ in range(3):                                  # reporter ticks inside the back-off: no POST, even with
            api.state["runs"] = api.state.get("runs", 0) + 1  # a material change
            assert await agent.report_once() is False
        agent._post_retry_at = 0.0                          # the back-off has passed
    assert len(posts) == 6 and delays == [5, 10, 20, 40, 60, 60]
    answer[0] = True
    assert await agent.report_once() is True and agent._post_failures == 0
    api.state["runs"] += 1
    assert await agent.report_once() is True and len(posts) == 8   # healthy again: changes post at once


async def test_shutdown_on_a_computer_does_not_wait_for_a_gateway(short_dir, monkeypatch):
    """Review: on a computer the node stops the gateway first and gives this sidecar 40 s; a `hermes gateway run` the
    person runs themselves (same /proc) must not hold the stop checkpoint for 40 s."""
    proc = short_dir / "proc"
    gw = proc / "4243"
    gw.mkdir(parents=True)
    (gw / "stat").write_text("4243 (hermes) S 1 4243 4243 0 -1")
    (gw / "statm").write_text("100 10 0 0 0 0 0")
    (gw / "cmdline").write_bytes(b"/usr/bin/python\0/home/me/.local/bin/hermes\0gateway\0run\0")
    home = short_dir / "data"
    home.mkdir()
    monkeypatch.setenv("HERMES_RUNNER_GEN", "7")
    agent = Agent(Settings(hermes_home=home, socket_path=short_dir / "s.sock", report_interval=60), proc=proc)
    seen: list = []

    class _Ck:
        device = True

        async def upload(self, why):
            seen.append(why)
            return True
    agent.checkpointer = _Ck()
    t0 = time.monotonic()
    await agent.shutdown()
    assert seen == ["shutdown"] and time.monotonic() - t0 < 5


async def test_event_forced_reports_wait_out_the_activity_backoff(stack, monkeypatch):
    """Review: user activity / stream events force a report; during a control outage each one POSTed again."""
    agent, api, control, home = stack
    monkeypatch.setattr("hermes_cloud.agent.random.uniform", lambda a, b: 1.0)
    posts = []

    async def post(snap):
        posts.append(snap)
        return False
    monkeypatch.setattr(agent, "post_activity", post)
    assert await agent.report_once() is False and len(posts) == 1
    for _ in range(3):
        assert await agent.report_once(force=True, through_backoff=False) is False
    assert len(posts) == 1
    assert await agent.report_once(force=True) is False and len(posts) == 2   # flush / shutdown still go out


async def test_vixi_started_turns_are_not_user_activity(stack, monkeypatch):
    """Review #7/#21: a [VIXI WAKE] turn (and its 409 retry), a background notice and an automatic resume are Vixi's
    own turns: they never bump lastUserActivityAt (that would hold the instance for the whole idle window instead of
    the scheduler wake's short grace). Only the person's own send does."""
    from hermes_cloud.hermes_plugin import swarm_wake
    agent, api, control, home = stack
    answers: list[tuple[int, dict]] = []

    async def drive(path, raw, started, timer=None):
        started.set_result(answers.pop(0) if answers else (202, {"runId": "r_auto"}))
    monkeypatch.setattr(agent, "_drive_chat", drive)
    store = agent.swarm.store
    store.heartbeat([])                                             # the gateway is up
    assert swarm_wake.call({"after_s": 5, "note": "check the deploy"}, store=store, session_id="s1")["ok"]
    wakes = agent.swarm.watcher.wakes
    now = [time.time() + 10]
    wakes.clock = lambda: now[0]
    agent.state.last_tunnel_user_activity = None
    agent._report_now.clear()
    answers.append((409, {"error": {"code": "run_active"}}))
    assert await wakes.step() == 0                                  # the chat got busy: retried in 2 s
    now[0] += 3
    assert await wakes.step() == 1                                  # the retry starts the wake turn
    assert swarm_wake.pending(store) == []
    status, _ = await agent.background_notice({"session": "s1", "text": "[VIXI BACKGROUND] npm test finished"})
    assert status == 202
    assert (await agent.resumer._start("s1"))[0] == 202            # the automatic resume after a restart
    assert agent.state.last_tunnel_user_activity is None and not agent._report_now.is_set()
    assert (await agent.start_message("s1", json.dumps({"message": "hi"}).encode()))[0] == 202
    assert agent.state.last_tunnel_user_activity is not None and agent._report_now.is_set()   # the person's send


async def test_deleting_a_chat_cancels_its_wakes(stack, monkeypatch):
    """Review #8/#22: a chat deleted with a pending wake_me must not leave the wake behind (it would fire into a chat
    that is gone). Cancelled once upstream confirms the delete; another chat's wakes and a delete that did not land
    keep theirs."""
    import hermes_cloud.agent as agent_mod
    from hermes_cloud.hermes_plugin import swarm_wake
    agent, api, control, home = stack
    monkeypatch.setattr(agent_mod, "SHOT_FORGET_DELAY", 0.0)
    store = agent.swarm.store
    for sid in ("gone", "kept", "other"):
        assert swarm_wake.call({"after_s": 600, "note": f"check {sid}"}, store=store, session_id=sid)["ok"]
    exists = {"gone": False, "kept": True}
    monkeypatch.setattr(agent, "_session_exists", lambda sid: _async(exists.get(sid)))
    for sid in ("gone", "kept"):
        await agent.rewrite_body("DELETE", f"/api/sessions/{sid}", b"")
    await asyncio.gather(*list(agent._message_tasks))
    left = {w["session_id"] for w in swarm_wake.pending(store)}
    assert left == {"kept", "other"}
    row = store.conn().execute("SELECT status, reason FROM wakes WHERE session_id='gone'").fetchone()
    assert tuple(row) == ("cancelled", "the chat was deleted")


async def _async(v):
    return v


async def test_the_chats_stop_cancels_its_wakes_but_send_now_does_not(stack):
    """Review #20 / #18 of the third review: Stop on a chat's turn (POST /v1/runs/:id/stop answered 2xx) cancels the
    wake-ups tied to what it stopped: no turn follows in which the root could cancel them. That is every wake set since
    the stopped turn began and every one waiting on the chat's helpers, board, mail or a background process. A time-only
    wake from an earlier turn is the person's reminder ("check the deploy at 5pm") and stays. Send now (/interrupt) is
    the person's new message: it keeps them all (the root sees them in that turn and cancels what it makes pointless,
    §14.5)."""
    from hermes_cloud.hermes_plugin import swarm_wake
    agent, api, control, home = stack
    began = time.time() - 50
    db = sqlite3.connect(home / "vixi-events.sqlite")
    db.execute("CREATE TABLE IF NOT EXISTS runs (session TEXT PRIMARY KEY, run_id TEXT, state TEXT, updated REAL)")
    db.execute("CREATE TABLE IF NOT EXISTS events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, "
               "PRIMARY KEY(session, seq))")
    db.executemany("INSERT INTO runs VALUES (?,?,?,?)", [("s1", "run_s1", "running", time.time()),
                                                        ("s2", "run_s2", "running", time.time())])
    db.execute("INSERT INTO events (session, seq, name, payload, at) VALUES (?,?,?,?,?)",
               ("s1", 1, "run.started", json.dumps({"run_id": "run_s1"}), began))
    db.commit()
    db.close()
    store = agent.swarm.store
    store.ensure_run("s1")
    for sid in ("s1", "s2", "s3"):
        assert swarm_wake.call({"after_s": 600, "note": f"check {sid}"}, store=store, session_id=sid)["ok"]
    assert swarm_wake.call({"on": {"mail": {}}, "note": "read the helper's mail"}, store=store, session_id="s1")["ok"]
    with store.tx() as c:   # both set in an earlier turn
        c.execute("UPDATE wakes SET created_at=? WHERE session_id='s1'", (began - 100,))
    assert swarm_wake.call({"after_s": 60, "note": "set in the stopped turn"}, store=store, session_id="s1")["ok"]
    agent.after_forwarded("POST", "/v1/runs/run_s2/interrupt", 200)
    agent.after_forwarded("POST", "/v1/runs/run_s1/stop", 200)
    for _ in range(100):
        if len(swarm_wake.pending(store)) < 5:
            break
        await asyncio.sleep(0.02)
    await asyncio.sleep(0.05)
    assert sorted(w["note"] for w in swarm_wake.pending(store)) == ["check s1", "check s2", "check s3"]
    rows = dict(store.conn().execute("SELECT note, reason FROM wakes WHERE status='cancelled'").fetchall())
    assert rows == {"read the helper's mail": "stopped by the person", "set in the stopped turn": "stopped by the person"}

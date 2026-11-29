"""Background delegate_task results re-enter as a bare user message; the agent starts the turn that answers them
(TST-AGNT-004)."""
from __future__ import annotations

import asyncio
import sqlite3
import time

import httpx

from hermes_cloud.delegation import BANNER, DelegationWatcher


def _db(path):
    c = sqlite3.connect(path)
    c.execute("CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, parent_session_id TEXT)")
    c.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, timestamp REAL)")
    c.commit()
    return c


def _add(c, session, role, content):
    c.execute("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?,?,?,0)", (session, role, content))
    c.commit()


class Api:
    def __init__(self):
        self.calls = []

    def transport(self):
        async def handler(req: httpx.Request) -> httpx.Response:
            self.calls.append((req.url.path, req.headers.get("authorization"), req.content.decode()))
            return httpx.Response(200, content=b"event: run.completed\ndata: {}\n\n")
        return httpx.MockTransport(handler)


async def test_finished_delegation_without_an_answer_starts_a_continuation_run(tmp_path):
    db = tmp_path / "state.db"
    c = _db(db)
    _add(c, "old", "user", BANNER + " earlier")  # before the watcher started: left alone
    api = Api()
    async with httpx.AsyncClient(transport=api.transport()) as http:
        w = DelegationWatcher(db, "http://api", lambda: "k", http, grace_s=0.0)
        await w.scan()
        assert api.calls == []
        _add(c, "s1", "assistant", "I'll merge them when they report back.")
        _add(c, "s1", "user", BANNER + " 3 tasks done ...")
        _add(c, "s2", "user", BANNER + " 1 task done ...")
        _add(c, "s2", "assistant", "Here is the merged table.")   # upstream answered this one itself
        await w.scan()
        assert [p for p, _, _ in api.calls] == ["/api/sessions/s1/chat/stream"]
        assert api.calls[0][1] == "Bearer k" and "subagents" in api.calls[0][2]
        await w.scan()
        assert len(api.calls) == 1  # once per completion


async def test_waits_out_the_grace_period_and_skips_a_session_the_user_moved_on_in(tmp_path):
    db = tmp_path / "state.db"
    c = _db(db)
    api = Api()
    async with httpx.AsyncClient(transport=api.transport()) as http:
        w = DelegationWatcher(db, "http://api", lambda: "k", http, grace_s=0.2)
        await w.scan()
        _add(c, "s1", "user", BANNER + " done")
        _add(c, "s3", "user", BANNER + " done")
        await w.scan()
        assert api.calls == []  # upstream may still answer
        _add(c, "s3", "user", "meanwhile, a different question")
        await asyncio.sleep(0.25)
        await w.scan()
        assert [p for p, _, _ in api.calls] == ["/api/sessions/s1/chat/stream"]


async def test_a_helpers_own_banner_never_starts_a_chat_turn_in_the_helper(tmp_path):
    """QA-OTHER-2: a lead subagent that delegated in the background gets the banner in ITS session (source=subagent).
    That session is no chat: posting a turn there was refused (permission_denied), journaled a failed run, and the
    helper then showed up in the chat list as a failed "Subagent: RUN CONTEXT ..." chat."""
    db = tmp_path / "state.db"
    c = _db(db)
    c.execute("INSERT INTO sessions VALUES ('api_1', 'api_server', NULL), ('helper', 'subagent', 'api_1')")
    c.commit()
    api = Api()
    async with httpx.AsyncClient(transport=api.transport()) as http:
        w = DelegationWatcher(db, "http://api", lambda: "k", http, grace_s=0.0)
        await w.scan()
        _add(c, "helper", "user", BANNER + " 4 tasks done ...")
        _add(c, "api_1", "user", BANNER + " 3 tasks done ...")
        await w.scan()
        await w.scan()
        assert [p for p, _, _ in api.calls] == ["/api/sessions/api_1/chat/stream"]


def _cron_db(path):
    c = sqlite3.connect(path)
    c.execute("CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, started_at REAL, ended_at REAL)")
    c.execute("CREATE INDEX idx_sessions_started ON sessions(started_at)")
    c.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, timestamp REAL)")
    c.commit()
    return c


def _session(c, sid, source="cron", started=None):
    c.execute("INSERT INTO sessions VALUES (?,?,?,NULL)", (sid, source, time.time() if started is None else started))
    c.commit()


async def test_cron_session_with_a_reply_notifies_once(tmp_path):
    from hermes_cloud.delegation import CronWatcher
    db = tmp_path / "state.db"
    c = _cron_db(db)
    _session(c, "old", started=time.time() - 3600)
    _add(c, "old", "assistant", "earlier")
    sent = []
    async def emit(kind, body): sent.append((kind, body))
    w = CronWatcher(db, emit)
    await w.scan()                       # first scan only learns what already exists
    _session(c, "new")
    _session(c, "chat", source="api_server")
    _add(c, "new", "user", "[IMPORTANT: cron]")
    await w.scan()
    assert sent == []                    # no reply yet
    _add(c, "new", "assistant", "Time to stretch!")
    _add(c, "chat", "assistant", "hi")
    await w.scan(); await w.scan()
    assert sent == [("reminder_done", {"sessionId": "new", "summary": "Time to stretch!"})]


async def test_cron_session_reports_at_fire_time_then_on_reply(tmp_path):
    from hermes_cloud.delegation import CronWatcher
    db = tmp_path / "state.db"
    c = _cron_db(db)
    sent, reported = [], []
    async def emit(kind, body): sent.append((kind, body))
    w = CronWatcher(db, emit, on_session=reported.append)
    await w.scan()
    _session(c, "cron_ab_1")
    _add(c, "cron_ab_1", "user", "Remind the user: drink water")
    await w.scan()
    assert reported == ["cron_ab_1"] and sent == []          # sidebar row at fire time, before the reply
    await w.scan()
    assert reported == ["cron_ab_1"]                         # not again until something changes
    _add(c, "cron_ab_1", "assistant", "Time to drink water.")
    await w.scan(); await w.scan()
    assert reported == ["cron_ab_1", "cron_ab_1"]            # again at reply (title by then)
    assert sent == [("reminder_done", {"sessionId": "cron_ab_1", "summary": "Time to drink water."})]


async def test_cron_watcher_boot_grace(tmp_path):
    from hermes_cloud.delegation import CronWatcher
    db = tmp_path / "state.db"
    c = _cron_db(db)
    _session(c, "during_boot", started=time.time() - 30)     # fired while the sidecar was restarting
    _add(c, "during_boot", "assistant", "Stand up!")
    _session(c, "long_ago", started=time.time() - 1800)
    _add(c, "long_ago", "assistant", "old news")
    sent, reported = [], []
    async def emit(kind, body): sent.append((kind, body))
    w = CronWatcher(db, emit, on_session=reported.append)
    await w.scan()
    assert sent == [("reminder_done", {"sessionId": "during_boot", "summary": "Stand up!"})]
    assert reported == ["during_boot", "during_boot"]


async def test_cron_watcher_restart_does_not_announce_twice(tmp_path):
    from hermes_cloud.delegation import CronWatcher
    db, state = tmp_path / "state.db", tmp_path / ".hermes-cloud" / "cron-announced.json"
    c = _cron_db(db)
    sent = []
    async def emit(kind, body): sent.append((kind, body))
    w = CronWatcher(db, emit, state_file=state)
    await w.scan()
    _session(c, "fired_before_deploy")
    _add(c, "fired_before_deploy", "assistant", "Stand up!")
    await w.scan()
    assert len(sent) == 1 and state.exists()
    w2 = CronWatcher(db, emit, state_file=state)            # sidecar restarted within the boot grace
    await w2.scan()
    _session(c, "after_restart")
    _add(c, "after_restart", "assistant", "Drink water.")
    await w2.scan()
    assert [b["sessionId"] for _, b in sent] == ["fired_before_deploy", "after_restart"]
    state.write_text("not json")                             # a broken file never stops reminders
    w3 = CronWatcher(db, emit, state_file=state)
    assert w3._announced == {}


async def test_cron_watcher_watermark_query(tmp_path, monkeypatch):
    import hermes_cloud.delegation as d
    db = tmp_path / "state.db"
    c = _cron_db(db)
    now = time.time()
    c.executemany("INSERT INTO sessions VALUES (?,?,?,NULL)",
                  [(f"old{i}", "cron", now - 3600 - i) for i in range(500)])
    c.commit()
    fetched = []
    real = d._ro_connect

    class Counting:
        def __init__(self, conn): self.conn = conn
        def execute(self, sql, params=()):
            rows = self.conn.execute(sql, params).fetchall()
            fetched.append(len(rows))
            return iter(rows) if "messages" in sql else _Rows(rows)
        def close(self): self.conn.close()

    class _Rows(list):
        def fetchall(self): return list(self)

    monkeypatch.setattr(d, "_ro_connect", lambda p: Counting(real(p)))
    async def emit(kind, body): pass
    w = d.CronWatcher(db, emit)
    await w.scan()
    assert sum(fetched) == 500                 # first scan reads the last day once
    assert w._since == now - 3600 and len(w._known) <= 6    # watermark at the newest; memory bounded by SLACK_S
    fetched.clear()
    for _ in range(3):
        await w.scan()
    assert max(fetched) <= 6                   # later polls only re-read the few rows inside the slack window


async def test_an_app_chat_is_continued_after_the_short_grace_and_others_wait_the_long_one(tmp_path):
    """api_server chats get no upstream wake turn: the continuation starts ~2 s after the banner, not 8 s. Other
    sources (Telegram, ...) keep the long grace; a pending completion is checked every tick, not every POLL_S."""
    from hermes_cloud import delegation
    db = tmp_path / "state.db"
    c = _db(db)
    c.execute("INSERT INTO sessions VALUES ('app', 'api_server', NULL), ('tg', 'telegram', NULL)")
    c.commit()
    api = Api()
    async with httpx.AsyncClient(transport=api.transport()) as http:
        w = DelegationWatcher(db, "http://api", lambda: "k", http, grace_s=0.4, api_grace_s=0.1)
        await w.scan()
        _add(c, "app", "user", BANNER + " done")
        _add(c, "tg", "user", BANNER + " done")
        await w.scan()
        assert w.due(w._seen_tick, time.monotonic() + 0.01)          # pending: due on the next tick
        await asyncio.sleep(0.15)
        await w.scan()
        assert [p for p, _, _ in api.calls] == ["/api/sessions/app/chat/stream"]
        await asyncio.sleep(0.3)
        await w.scan()
        assert [p for p, _, _ in api.calls] == ["/api/sessions/app/chat/stream", "/api/sessions/tg/chat/stream"]
    assert delegation.API_GRACE_S <= 2.0

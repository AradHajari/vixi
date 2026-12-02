"""p37 cases: a background helper's result reaches a busy chat at the turn's next safe point, exactly once.

Run through ``test_async_result_delivery.py`` (its own interpreter: the shadow tree replaces upstream modules in
sys.modules, as other patch tests do at import), or directly:

    HERMES_AGENT_REPO=<pinned hermes-agent tree> <python with its core deps> -m pytest images/hermes-user/patches/cases_async_result_delivery.py

The pinned tree is mirrored into a temp dir (symlinks) with the files p37 edits patched in as real copies, plus
``agent/vixi_async_delivery.py``; everything else (the store, the turn lease, the async-delegation ledger, the turn's
own flush, the notification formatter) is the pinned upstream, on a real state.db per test.
"""
from __future__ import annotations

import asyncio
import importlib.util
import json
import os
import shutil
import sys
import tempfile
import threading
import time
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import install  # noqa: E402,F401  (p37 imports it)

REPO = Path(os.environ.get("HERMES_AGENT_REPO") or Path.home() / "dev/hermes-agent-prs")
FILES = ("gateway/run_notifications.py", "persistence/sqlite/conversation/_store/detached_results.py",
         "persistence/sqlite/conversation/messages.py", "agent/turn_facade.py", "agent/turn_iteration_prep.py")
if not all((REPO / rel).is_file() for rel in (*FILES, "hermes_state.py", "agent/subagents/background.py")):
    pytest.skip("hermes-agent tree not available (HERMES_AGENT_REPO)", allow_module_level=True)



_SKIP = {".git", "node_modules", "tests", "tests-js", "website", "web", "apps", "ui-tui", "docs", "optional-skills",
         "plugin-catalog", "evals", "skills", ".venv"}


def _shadow_tree() -> Path:
    root = Path(tempfile.mkdtemp(prefix="vixi-p37-"))
    for dirpath, dirnames, filenames in os.walk(REPO):
        dirnames[:] = [d for d in dirnames if d not in _SKIP and d != "__pycache__"]
        rel = Path(dirpath).relative_to(REPO)
        (root / rel).mkdir(parents=True, exist_ok=True)
        for name in filenames:
            (root / rel / name).symlink_to(Path(dirpath) / name)
    for rel in FILES:
        (root / rel).unlink()
        shutil.copy(REPO / rel, root / rel)
    shutil.copy(HERE / "vixi_async_delivery.py", root / "agent/vixi_async_delivery.py")
    spec = importlib.util.spec_from_file_location("p37", HERE / "p37_async_result_delivery.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    mod.apply(root)
    mod.apply(root)   # re-run is a no-op
    mod.verify(root)
    return root


SHADOW = _shadow_tree()
sys.path[:0] = [str(SHADOW)]
(SHADOW / "home").mkdir()
os.environ["HERMES_HOME"] = str(SHADOW / "home")
import hermes_state  # noqa: E402
from agent import vixi_async_delivery as vad  # noqa: E402
from agent.context_compressor import _DB_PERSISTED_MARKER  # noqa: E402
from agent.session_persistence import SessionPersistenceMixin  # noqa: E402
from agent.subagents import background as ad  # noqa: E402
from persistence.conversation.messages import DelegationDelivery  # noqa: E402
from persistence.core.errors import TurnLeaseLost  # noqa: E402
from persistence.sqlite._state.errors import SessionTurnLeaseLostError  # noqa: E402
from persistence.sqlite.conversation._store import detached_results  # noqa: E402
from persistence_assembly import open_persistence, profile_scope  # noqa: E402

LEASE_LOST = (TurnLeaseLost, SessionTurnLeaseLostError)
assert detached_results.__file__.startswith(str(SHADOW))
assert vad.__file__.startswith(str(SHADOW))

CHAT = "api_1794990000_b4nn3r00"
GOALS = ["Nordics dossier", "Iberia dossier"]
FINDINGS = ["Nordics: vendor VX-9101-F, contract ends 2027-06-10, risk: single depot",
            "Iberia: vendor VX-8408-K, contract ends 2027-01-12, risk: FX exposure"]


# ------------------------------------------------------------------------------------------------ fixtures
@pytest.fixture()
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.delenv("VIXI_ASYNC_DELIVERY", raising=False)
    ad._reset_for_tests()
    yield tmp_path
    ad._reset_for_tests()


class DB:
    """The legacy ``SessionDB`` facade for setup and reads, plus the storage-interface handle the agent holds."""

    def __init__(self, home: Path) -> None:
        self.legacy = hermes_state.SessionDB(db_path=home / "state.db")
        self.store = open_persistence(profile_scope())

    def __getattr__(self, name):
        return getattr(self.legacy, name)

    def resolve_resume_session_id(self, sid: str) -> str:
        return str(self.store.lineage.resolve_resume_target(sid) or sid)

    def close(self) -> None:
        self.store.close()
        self.legacy.close()


@pytest.fixture()
def db(home):
    d = DB(home)
    d.create_session(CHAT, "api_server")
    d.append_message(CHAT, "user", "Have two helpers read the dossiers in the background.")
    d.append_message(CHAT, "assistant", "Started two helpers; carry on.", finish_reason="stop")
    yield d
    d.close()


def _finish(delegation_id: str = "deleg_b4nn3r01", chat: str = CHAT, completed_ago: float = 0.0) -> dict:
    """A background delegate_task batch dispatched from ``chat`` that has finished (ledger: pending delivery)."""
    now = time.time() - completed_ago
    ad._persist_dispatch({"delegation_id": delegation_id, "session_key": chat, "origin_ui_session_id": "",
                          "origin_session_id": chat, "parent_session_id": chat, "dispatched_at": now - 12,
                          "goal": GOALS[0], "goals": GOALS, "is_batch": True})
    evt = {"type": "async_delegation", "delegation_id": delegation_id, "status": "completed", "is_batch": True,
           "goals": GOALS, "session_key": chat, "origin_session_id": chat, "parent_session_id": chat,
           "dispatched_at": now - 12, "completed_at": now, "total_duration_seconds": 12.0,
           "results": [{"task_index": i, "status": "completed", "summary": FINDINGS[i], "api_calls": 3,
                        "duration_seconds": 11.0} for i in range(len(GOALS))]}
    ad._persist_completion(evt, {"results": evt["results"]})
    return evt


def _sql(path: Path):
    import sqlite3
    return sqlite3.connect(path, timeout=10)


def _ledger(delegation_id: str = "deleg_b4nn3r01") -> dict:
    with _sql(Path(os.environ["HERMES_HOME"]) / "state.db") as conn:
        row = conn.execute("SELECT delivery_state, delivery_attempts, delivery_claim FROM async_delegations "
                           "WHERE delegation_id=?", (delegation_id,)).fetchone()
    return {"state": row[0], "attempts": row[1], "claim": row[2]}


def _banners(db, sid: str = CHAT) -> list[dict]:
    """The delivery rows ``GET /api/sessions/{id}/messages`` returns (every device reads this)."""
    rows = db.get_messages(db.resolve_resume_session_id(sid), limit=500, latest=True, include_ancestors=True)
    return [r for r in rows if r.get("display_kind") == "async_delegation_complete"]


class Turn:
    """One chat turn holding the session turn lease, as ``admit_durable_turn_lease`` leaves the agent."""

    def __init__(self, db, device: str, sid: str = CHAT) -> None:
        self.holder = f"pid={os.getpid()}:turn={sid}:{device}:platform=api_server"
        assert db.store.coordination.try_acquire_turn_lease(session_id=sid, holder=self.holder, ttl_seconds=300)
        self.db = db
        a = object.__new__(SessionPersistenceMixin)   # the turn's real flush (object.__new__ stubs are supported)
        a.platform, a.session_id, a._session_db, a._persist_disabled = "api_server", sid, db.store, False
        a.persistence = db.store
        a._session_db_created = True
        a._active_session_turn_lease_holder, a._active_session_turn_lease_ttl_seconds = self.holder, 300.0
        a._flushed_db_message_ids, a._last_flushed_db_idx, a._db_flush_scan_prefix = set(), 0, None
        a._session_row_replay_pending = None
        self.agent = a

    def release(self) -> None:
        self.db.store.coordination.release_turn_lease(session_id=self.agent.session_id, holder=self.holder)
        self.agent._active_session_turn_lease_holder = None


def _gateway_persist(db, evt: dict) -> None:
    """The gateway's own api_server delivery (``gateway.wake.persist_delegation_delivery``)."""
    from agent.completion_notices.rendering import format_process_notification
    from gateway.wake import persist_delegation_delivery

    asyncio.run(persist_delegation_delivery(Adapter(db), text=format_process_notification(evt), session_id=CHAT, evt=evt))


class Adapter:
    """The api_server adapter surface ``persist_delegation_delivery`` reads (``_ensure_store`` / ``_store_beside``)."""

    def __init__(self, db) -> None:
        self.db = db

    def _ensure_store(self):
        return self.db.store if self.db is not None else None

    def _store_beside(self, store):
        return store


# ------------------------------------------------------------------------------------------------ gateway side
def test_a_refusal_by_the_busy_turn_is_refunded_never_spent(db):
    """Before: each lease refusal spent an attempt; after 8 the row was terminally dropped (results lost)."""
    from gateway.run_notifications import GatewayNotificationsMixin
    from gateway.wake import PERMANENT_REFUSAL_REASONS, WakeNotAccepted
    evt = _finish()
    turn = Turn(db, "laptop")
    with pytest.raises(LEASE_LOST):
        _gateway_persist(db, evt)

    with pytest.raises(WakeNotAccepted) as refused:
        asyncio.run(GatewayNotificationsMixin._self_post_api_server(object(), Adapter(db), "text", CHAT, evt))
    assert refused.value.permanent is False and refused.value.reason not in PERMANENT_REFUSAL_REASONS
    # The gateway settles such a refusal with ``defer``: 20 refused retries leave the row pending, attempts unspent.
    for i in range(20):
        claim = f"gateway:{i}"
        assert ad.claim_completion_delivery(evt["delegation_id"], claim)
        assert ad.defer_completion_delivery(evt["delegation_id"], claim)
    assert _ledger() == {"state": "pending", "attempts": 0, "claim": None}
    assert not _banners(db)
    turn.release()


def test_other_failures_keep_upstreams_handling(db):
    from gateway.run_notifications import GatewayNotificationsMixin
    evt = _finish()

    # store unavailable: a plain retryable failure, as upstream
    assert asyncio.run(GatewayNotificationsMixin._self_post_api_server(object(), Adapter(None), "t", CHAT, evt)) is False
    assert vad.held_for_turn({"type": "completion"}, CHAT, SessionTurnLeaseLostError("x")) is False
    assert vad.held_for_turn(evt, CHAT, SessionTurnLeaseLostError("x")) is True
    assert vad.held_for_turn(evt, CHAT, RuntimeError("x")) is False


# ------------------------------------------------------------------------------------------------ during the active turn
def test_turn_end_delivers_under_the_turns_lease_exactly_once(db):
    turn = Turn(db, "laptop")
    db.append_message(CHAT, "user", "Here are my notes for the venue.", )
    evt = _finish()                                   # finishes while the turn runs
    db.append_message(CHAT, "assistant", "Noted the venue details.", finish_reason="stop")
    vad.at_turn_end(turn.agent, turn)
    vad.at_turn_end(turn.agent, turn)                 # a second pass finds nothing pending
    turn.release()
    rows = _banners(db)
    assert len(rows) == 1 and rows[0]["role"] == "user"
    text = rows[0]["content"]
    assert text.startswith(f"[ASYNC DELEGATION BATCH COMPLETE — {evt['delegation_id']}]")
    assert all(f in text for f in FINDINGS)
    meta = rows[0]["display_metadata"]
    meta = json.loads(meta) if isinstance(meta, str) else meta
    assert meta["delegation_id"] == evt["delegation_id"] and meta["task_count"] == 2
    assert _ledger()["state"] == "delivered"
    # Appended after the turn's answer: earlier history untouched (prompt cache).
    convo = db.get_messages_as_conversation(CHAT)
    assert [m["role"] for m in convo][-2:] == ["assistant", "user"] and convo[-2]["content"] == "Noted the venue details."
    # The gateway's later retry is a no-op: the row is claimed by nobody and already in the chat.
    assert not ad.claim_completion_delivery(evt["delegation_id"], "gateway:late")
    _gateway_persist(db, evt)
    assert len(_banners(db)) == 1


def test_mid_turn_appends_after_the_tool_result_and_flushes_it(db):
    turn = Turn(db, "laptop")
    messages = db.get_messages_as_conversation(CHAT)
    messages.append({"role": "user", "content": "Check the venue's calendar."})
    messages.append({"role": "assistant", "content": "", "tool_calls": [
        {"id": "call_1", "type": "function", "function": {"name": "terminal", "arguments": "{\"command\": \"cal\"}"}}]})
    turn.agent._flush_messages_to_session_db(messages)
    vad.mid_turn(turn.agent, messages)                # last row is the assistant's call: not a safe point
    _finish()
    vad.mid_turn(turn.agent, messages)
    assert not _banners(db)
    messages.append({"role": "tool", "content": "November 2026 ...", "tool_call_id": "call_1", "tool_name": "terminal"})
    turn.agent._flush_messages_to_session_db(messages)
    vad.mid_turn(turn.agent, messages)                # right after the tool result: delivered at the tail
    assert messages[-1]["role"] == "user" and messages[-1]["display_kind"] == "async_delegation_complete"
    assert messages[-1].get(_DB_PERSISTED_MARKER) and all(f in messages[-1]["content"] for f in FINDINGS)
    convo = db.get_messages_as_conversation(CHAT)
    assert [m["role"] for m in convo][-3:] == ["assistant", "tool", "user"]
    vad.mid_turn(turn.agent, messages)                # nothing left
    vad.at_turn_end(turn.agent, turn)
    turn.release()
    assert len(_banners(db)) == 1 and _ledger()["state"] == "delivered"


def test_a_mid_turn_row_the_store_refuses_is_taken_back_and_stays_pending(db):
    turn = Turn(db, "laptop")
    messages = [{"role": "tool", "content": "ok", "tool_call_id": "c"}]
    _finish()
    turn.agent._flush_messages_to_session_db = lambda msgs: False   # e.g. the lease was lost
    vad.mid_turn(turn.agent, messages)
    assert messages == [{"role": "tool", "content": "ok", "tool_call_id": "c"}]
    assert _ledger() == {"state": "pending", "attempts": 0, "claim": None}
    turn.release()


def test_turn_start_puts_a_result_that_finished_between_turns_before_the_persons_message(db):
    evt = _finish()                                   # finished while the chat was idle; the gateway is backing off
    turn = Turn(db, "phone")
    history = db.get_messages_as_conversation(CHAT)
    before = [dict(m) for m in history]
    out = vad.at_turn_start(turn.agent, turn, history)
    assert out[:len(before)] == history and [m["content"] for m in out[:len(before)]] == [m["content"] for m in before]
    assert len(out) == len(before) + 1 and out[-1]["display_kind"] == "async_delegation_complete"
    assert out[-1].get(_DB_PERSISTED_MARKER)          # born durable: the turn's flush never writes it again
    out.append({"role": "user", "content": "Did they find anything?"})
    turn.agent._flush_messages_to_session_db(out)
    turn.release()
    convo = db.get_messages_as_conversation(CHAT)
    assert [m["content"][:31] for m in convo[-2:]] == [f"[ASYNC DELEGATION BATCH COMPLETE"[:31], "Did they find anything?"]
    assert len(_banners(db)) == 1 and _ledger(evt["delegation_id"])["state"] == "delivered"


def test_not_a_busy_api_chat_turn_means_no_change(db):
    _finish()
    turn = Turn(db, "laptop")
    history = db.get_messages_as_conversation(CHAT)
    turn.agent.platform = "telegram"                  # push platforms keep upstream's own notice turn
    assert vad.at_turn_start(turn.agent, turn, history) is history
    turn.agent.platform = "api_server"
    os.environ["VIXI_ASYNC_DELIVERY"] = "0"
    try:
        vad.at_turn_end(turn.agent, turn)
    finally:
        del os.environ["VIXI_ASYNC_DELIVERY"]
    other = Turn.__new__(Turn)
    other.holder = "someone-else"
    vad.at_turn_end(turn.agent, other)                # not this turn's lease
    assert not _banners(db) and _ledger()["state"] == "pending"
    turn.release()


def test_only_this_chats_results(db):
    db.create_session("api_other_chat", "api_server")
    _finish("deleg_other", chat="api_other_chat")
    _finish("deleg_stale", completed_ago=49 * 3600)   # past the replay age: the gateway's to drop
    turn = Turn(db, "laptop")
    vad.at_turn_end(turn.agent, turn)
    turn.release()
    assert not _banners(db) and _ledger("deleg_other")["state"] == "pending"


def test_after_compaction_rotation_the_tip_gets_it(db):
    """A chat compacted into a child session: the result dispatched from the parent lands on the live tip."""
    evt = _finish()
    child = CHAT + "_c1"
    db.create_session(child, "api_server", parent_session_id=CHAT)
    db.end_session(CHAT, "compression")
    turn = Turn(db, "laptop", sid=child)
    vad.at_turn_end(turn.agent, turn)
    turn.release()
    rows = [r for r in db.get_messages(child, limit=50) if r.get("display_kind") == "async_delegation_complete"]
    assert len(rows) == 1 and _ledger(evt["delegation_id"])["state"] == "delivered"


# ------------------------------------------------------------------------------------------------ restart, exactly once, devices
def test_after_a_restart_the_written_but_unacknowledged_row_is_not_written_twice(db):
    evt = _finish()
    turn = Turn(db, "laptop")
    db.store.messages.append_delegation_delivery(
        CHAT, DelegationDelivery("[ASYNC DELEGATION BATCH COMPLETE — deleg_b4nn3r01] ...",
                                 {"delegation_id": evt["delegation_id"], "task_count": 2}),
        turn_lease_holder=turn.holder)
    # the process died between the write and the acknowledgement: its claim is left behind, then expires
    with _sql(Path(os.environ["HERMES_HOME"]) / "state.db") as conn:
        conn.execute("UPDATE async_delegations SET delivery_claim='vixi-turn:dead', delivery_claimed_at=? "
                     "WHERE delegation_id=?", (time.time() - 400, evt["delegation_id"]))
    turn.release()
    ad._reset_for_tests()                               # a new gateway process
    restored = __import__("queue").Queue()
    assert ad.restore_undelivered_completions(restored) == 1
    turn2 = Turn(db, "laptop")
    vad.at_turn_end(turn2.agent, turn2)
    turn2.release()
    assert len(_banners(db)) == 1 and _ledger()["state"] == "delivered"


def test_after_a_restart_a_pending_result_reaches_the_next_turn(db):
    evt = _finish()
    ad._reset_for_tests()                               # gateway restarted before any delivery
    turn = Turn(db, "phone")
    out = vad.at_turn_start(turn.agent, turn, db.get_messages_as_conversation(CHAT))
    turn.release()
    assert out[-1]["display_kind"] == "async_delegation_complete" and len(_banners(db)) == 1
    assert _ledger(evt["delegation_id"])["state"] == "delivered"


def test_two_devices_and_the_gateway_race_exactly_one_row(db):
    """The laptop's turn ends while the gateway retries; then the phone sends the next message. One row, once."""
    evt = _finish()
    laptop = Turn(db, "laptop")
    go = threading.Barrier(3)
    errors: list[BaseException] = []

    def gateway_retry():
        go.wait()
        for _ in range(30):
            try:
                _gateway_persist(db, evt)
                return
            except LEASE_LOST:
                time.sleep(0.005)
            except BaseException as exc:  # noqa: BLE001
                errors.append(exc)
                return

    def laptop_end():
        go.wait()
        vad.at_turn_end(laptop.agent, laptop)
        laptop.release()

    threads = [threading.Thread(target=gateway_retry), threading.Thread(target=laptop_end)]
    for t in threads:
        t.start()
    go.wait()
    for t in threads:
        t.join()
    assert not errors
    phone = Turn(db, "phone")
    history = db.get_messages_as_conversation(CHAT)
    out = vad.at_turn_start(phone.agent, phone, history)
    phone.release()
    assert out is history or len(out) == len(history)
    assert len(_banners(db)) == 1
    assert sum(1 for m in out if m.get("display_kind") == "async_delegation_complete") == 1

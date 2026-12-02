"""p33 + vixi_detach (context DESIGN CON-1): a background turn's end is written into the chat's own history, in place, on
upstream's real ``SessionDB``; a turn a restart killed is closed at gateway start.

    python -m pytest images/hermes-user/patches/test_bg_turn_rows.py   (needs ~/dev/hermes-agent-prs, or HERMES_AGENT_REPO)

The SessionDB tests import ``hermes_state`` from that tree, so they need a Python with hermes-agent's dependencies (the
runtime venv: ``<venv>/bin/python -m pytest``, pytest on ``PYTHONPATH``); elsewhere they skip and the seam test still runs.
"""
from __future__ import annotations

import ast
import importlib.util
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import time
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
REPO = Path(os.environ.get("HERMES_AGENT_REPO") or Path.home() / "dev/hermes-agent-prs")
if not (REPO / "gateway/platforms/api_server.py").is_file():
    pytest.skip("hermes-agent tree not available (HERMES_AGENT_REPO)", allow_module_level=True)

import install  # noqa: E402

CHAT = "20261119_101500_con1aa"


def _patched_tree() -> Path:
    """install.py's own run (every patch, in order) on a scratch copy of the files the patches touch."""
    work = Path(tempfile.mkdtemp(prefix="vixi-p33-"))
    for rel in install.PATCHED:
        (work / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(REPO / rel, work / rel)
    for name, rel in install.MODULES.items():
        (work / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(HERE / name, work / rel)
    for mod_path in sorted(HERE.glob("p[0-9][0-9]_*.py")):
        spec = importlib.util.spec_from_file_location(mod_path.stem, mod_path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)  # type: ignore[union-attr]
        mod.apply(work)
        mod.verify(work)
    return work


def test_gateway_start_closes_dead_background_turns_right_after_the_stale_runs():
    src = (_patched_tree() / "gateway/platforms/api_server.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    for block in (n for n in ast.walk(tree) if hasattr(n, "body") and isinstance(n.body, list)):
        for i, st in enumerate(block.body):
            if isinstance(st, ast.Expr) and "reset_stale_runs" in ast.get_source_segment(src, st):
                imp, start = block.body[i + 1], block.body[i + 2]
                assert isinstance(imp, ast.Import) and imp.names[0].name == "contextvars"
                code = ast.get_source_segment(src, start)
                assert code.startswith("threading.Thread(target=_vixi_cv.copy_context().run")
                assert "args=(_vixi_detach.reconcile_dead, self._ensure_store)" in code and code.endswith(".start()")
                assert "daemon=True" in code
                return
    raise AssertionError("reset_stale_runs seam not found")


# ------------------------------------------------------------------------------------------- upstream's real SessionDB
def _import_state():
    """``hermes_state`` from the tree, and how to forget it again: the other patch tests import their own patched copies
    of the same modules (and ``tools``), so nothing of the tree may stay in ``sys.modules`` / ``sys.path`` after a test."""
    before, path = set(sys.modules), list(sys.path)
    sys.path.insert(0, str(REPO))

    def forget():
        for name in set(sys.modules) - before:
            sys.modules.pop(name, None)
        sys.path[:] = path
    try:
        import hermes_state  # type: ignore
    except Exception:
        forget()
        raise
    return hermes_state, forget


try:
    _, _forget = _import_state()
    _forget()
    WHY = ""
except Exception as exc:  # noqa: BLE001
    WHY = f"hermes_state not importable here ({type(exc).__name__}: {exc})"
real = pytest.mark.skipif(bool(WHY), reason=WHY or "hermes_state")


@pytest.fixture()
def vd(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    spec = importlib.util.spec_from_file_location("vixi_detach_real", HERE / "vixi_detach.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture()
def db(tmp_path):
    hs, forget = _import_state()
    facade = hs.SessionDB(tmp_path / "state.db")
    spec = importlib.util.spec_from_file_location("vixi_events_real", HERE / "vixi_events.py")
    ve = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ve)
    d = ve.legacy_db(facade._store)   # what vixi_detach gets in the gateway: the store with its old verbs
    d.db_path = tmp_path / "state.db"
    d.create_session(CHAT, "api_server")
    try:
        yield d
    finally:
        facade.close()
        forget()


def _seed(db, vd, bt):
    """What a turn moved by Send now left in state.db: the request, the step's call, the placeholder result."""
    db.append_message(CHAT, "user", "build and deploy the site")
    calls = [{"id": "call_1", "type": "function", "function": {"name": "terminal", "arguments": '{"command": "make"}'}}]
    db.append_message(CHAT, "assistant", "", tool_calls=calls)
    ph = {"role": "tool", "tool_call_id": "call_1", "content": vd.TOOL_NOTE.format(bt=bt)}
    db.append_message(CHAT, "tool", ph["content"], tool_call_id="call_1", tool_name="terminal")
    db.append_message(CHAT, "user", "meanwhile, what is 2+2?")
    db.append_message(CHAT, "assistant", "4")
    return ph


def _all_rows(db):
    conn = sqlite3.connect(db.db_path)
    try:
        return conn.execute("SELECT role, content, active FROM messages WHERE session_id=? ORDER BY id", (CHAT,)).fetchall()
    finally:
        conn.close()


@real
def test_the_placeholder_is_rewritten_in_place_on_the_real_store(db, vd):
    ph = _seed(db, vd, "bt_aaaa1111")
    rows = [{"role": "tool", "tool_call_id": "call_1", "content": "make: 42 files built"},
            {"role": "assistant", "content": "", "tool_calls": [{"id": "call_2", "function": {"name": "deploy"}}]},
            {"role": "tool", "tool_call_id": "call_2", "content": "deployed to staging"},
            {"role": "assistant", "content": "Built and deployed."}]
    pairs = vd.result_pairs("bt_aaaa1111", CHAT, "done", [ph], rows, "Built and deployed.", ended_at=time.time())
    assert vd.write_history(db, CHAT, pairs) is True
    conv = db.get_messages_as_conversation(CHAT)
    assert [m["role"] for m in conv] == ["user", "assistant", "tool", "user", "assistant"]   # same rows, same order
    body = conv[2]["content"]
    assert conv[2]["tool_call_id"] == "call_1" and body.startswith("make: 42 files built")
    assert "bt_aaaa1111" in body and "finished" in body and "deploy -> deployed to staging" in body
    assert "Built and deployed." in body and "still running" not in body
    archived = [r for r in _all_rows(db) if r[2] == 0]
    assert len(archived) == 1 and "still running" in archived[0][1]                          # the twin keeps it


@real
def test_a_row_another_writer_changed_is_never_overwritten(db, vd):
    ph = _seed(db, vd, "bt_bbbb2222")
    first = vd.result_pairs("bt_bbbb2222", CHAT, "stopped", [ph], [], "", ended_at=time.time())
    assert vd.write_history(db, CHAT, first) is True
    again = vd.result_pairs("bt_bbbb2222", CHAT, "done", [ph], [], "late answer", ended_at=time.time())
    assert vd.write_history(db, CHAT, again) is False                                        # stale: refused
    assert "late answer" not in db.get_messages_as_conversation(CHAT)[2]["content"]


@real
def test_restart_reconcile_on_the_real_store(db, vd):
    bt = "bt_cccc3333"
    ph = _seed(db, vd, bt)
    vd.running_dir().mkdir(parents=True)
    (vd.running_dir() / f"{bt}.json").write_text(json.dumps({
        "id": bt, "chat": CHAT, "dbSession": CHAT, "runId": "run_9", "messageId": "msg_9", "pid": 1,
        "startedAt": time.time() - 60, "userText": "build and deploy the site", "placeholders": [ph],
        "messages": [{"role": "tool", "tool_call_id": "call_1", "content": "make: 42 files built"},
                     {"role": "assistant", "content": "", "tool_calls": [{"id": "call_2", "function": {"name": "deploy"}}]}],
        "lastTool": "deploy", "tail": "", "at": time.time()}))
    assert vd.reconcile_dead(lambda: db) == [bt]
    body = db.get_messages_as_conversation(CHAT)[2]["content"]
    assert body.startswith("make: 42 files built") and "stopped by a restart" in body and "last step was deploy" in body
    assert json.loads((vd.store_dir() / f"{CHAT}.json").read_text())[bt]["inHistory"] is True

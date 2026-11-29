"""Context DESIGN CON-1 / rewind in the background plugin: undelivered notices survive a gateway restart (a Send-now
turn's notice whose result is already in the chat's history is not repeated after one), a turn a restart stopped is
told honestly, and an edit of an earlier message supersedes what the cut turns started."""
from __future__ import annotations

import json
import sys
import threading
import time
import types

import pytest

from hermes_cloud.hermes_plugin import background as bg

CHAT = "20261119_101500_con1bb"


@pytest.fixture()
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setattr(bg, "_claims", {})
    monkeypatch.setattr(bg, "_pending", {})
    monkeypatch.setattr(bg, "_loaded", False)
    monkeypatch.setattr(bg, "_notices_loaded", False)
    monkeypatch.setattr(bg, "_ensure_thread", lambda: None)
    return tmp_path


def _restart(monkeypatch):
    """A new gateway process: nothing in memory, the same disk."""
    monkeypatch.setattr(bg, "_claims", {})
    monkeypatch.setattr(bg, "_pending", {})
    monkeypatch.setattr(bg, "_loaded", False)
    monkeypatch.setattr(bg, "_notices_loaded", False)


def _detach(monkeypatch, superseded: list):
    mod = types.ModuleType("gateway.platforms.vixi_detach")
    mod.supersede = lambda chat, since: superseded.append((chat, since)) or ["bt_cut"]
    mod.stop = lambda bt, by="user": True
    gw, plat = types.ModuleType("gateway"), types.ModuleType("gateway.platforms")
    plat.vixi_detach = mod
    gw.platforms = plat
    for name, m in (("gateway", gw), ("gateway.platforms", plat), ("gateway.platforms.vixi_detach", mod)):
        monkeypatch.setitem(sys.modules, name, m)


def _registry(monkeypatch, killed: list):
    reg = types.ModuleType("tools.process_registry")
    reg.process_registry = types.SimpleNamespace(
        _lock=threading.Lock(), _running={}, get=lambda p: None, is_completion_consumed=lambda p: False,
        kill_process=lambda p, **k: killed.append(p) or {"status": "killed"})
    monkeypatch.setitem(sys.modules, "tools", sys.modules.get("tools") or types.ModuleType("tools"))
    monkeypatch.setitem(sys.modules, "tools.process_registry", reg)


def _turn(**kw):
    return {"id": "bt_1", "chat": CHAT, "status": "done", "userText": "build it", "final": "Built.", "tools": ["terminal"],
            "startedAt": time.time() - 30, "endedAt": time.time(), **kw}


def test_an_undelivered_notice_survives_a_restart(home, monkeypatch):
    """Before: ``_pending`` was memory only; a restart (or sleep) between a turn's end and the next turn lost it."""
    bg.turn_finished(_turn())
    assert bg.pending_for(CHAT) == 1
    body = bg._pending[CHAT][0].body
    _restart(monkeypatch)
    assert bg.pending_for(CHAT) == 1
    n = bg._pending[CHAT][0]
    assert n.body == body and n.passive and n.kind == "turn"
    assert time.monotonic() - n.at < 5                                      # its age carried over
    assert bg._pop(CHAT) and json.loads(bg.notices_file().read_text()) == {}  # delivered: gone from disk too


def test_a_notice_already_in_the_history_is_not_repeated_after_a_restart(home, monkeypatch):
    bg.turn_finished(_turn(inHistory=True))
    n = bg._pending[CHAT][0]
    assert n.in_history and "recorded in its own place in this chat's history" in n.body
    _restart(monkeypatch)
    assert bg.pending_for(CHAT) == 0                                        # the new process's turns read the history


def test_a_turn_a_restart_stopped_is_told_honestly(home):
    bg.turn_finished(_turn(status="stopped", stoppedBy="restart", final="", lastTool="deploy"))
    body = bg._pending[CHAT][0].body
    assert "stopped by a restart of Vixi" in body and "result is unknown" in body
    assert "Its last step was deploy" in body and "do not start it again on your own" in body
    row = [r for r in json.loads(bg.finished_file().read_text()) if r["id"] == "bt_1"][0]
    assert row["stoppedBy"] == "vixi" and row["exitCode"] is None           # the clients' "stopped by Vixi"


def test_an_edit_supersedes_what_the_cut_turns_started(home, monkeypatch):
    """session_edit drops ``bg-rewind/<chat>``: background turns and cloud processes started at/after the edited
    message stop and are never reported; their waiting notices go; earlier work and laptop jobs are untouched."""
    superseded: list = []
    killed: list = []
    _detach(monkeypatch, superseded)
    _registry(monkeypatch, killed)
    since = time.time() - 100
    bg._claims.update({
        "proc_old": {"chat": CHAT, "command": "tail -f log", "startedAt": since - 500},
        "proc_cut": {"chat": CHAT, "command": "make deploy", "startedAt": since + 10},
        "proc_mac": {"chat": CHAT, "command": "npm test", "startedAt": since + 20, "where": "computer"},
        "proc_other": {"chat": "other", "command": "x", "startedAt": since + 30}})
    bg._loaded = True
    bg._notices_loaded = True
    bg._pending[CHAT] = [bg.Notice(proc="proc_old", kind="watch_match", body="old", started=since - 500),
                         bg.Notice(proc="bt_cut", kind="turn", body="cut", started=since + 5)]
    req = bg.rewind_dir()
    req.mkdir(parents=True)
    (req / CHAT).write_text(json.dumps({"since": since}))
    bg._check_stops()
    assert superseded == [(CHAT, since)]
    assert killed == ["proc_cut"]
    assert bg._claims["proc_cut"]["superseded"] and bg._claims["proc_mac"]["superseded"]
    assert not bg._claims["proc_old"].get("superseded") and not bg._claims["proc_other"].get("superseded")
    assert [n.proc for n in bg._pending[CHAT]] == ["proc_old"]
    assert not (req / CHAT).exists()
    # The cut process's completion reaches the finished list but never the agent.
    assert bg.take({"session_id": "proc_cut", "type": "completion", "exit_code": -9, "output": ""})
    assert [n.proc for n in bg._pending[CHAT]] == ["proc_old"]

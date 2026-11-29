"""QA-019 in the hermes-cloud plugin: a turn Send now moved to the background (image p19 ``vixi_detach``) reaches the
agent as context while it runs and as a passive notice when it ends; Stop reaches it (one turn, or the whole chat)."""
from __future__ import annotations

import json
import sys
import threading
import types

import pytest

from hermes_cloud.hermes_plugin import background as bg

CHAT = "20261109_120000_qa0190"


@pytest.fixture()
def detach(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    calls: list = []
    mod = types.ModuleType("gateway.platforms.vixi_detach")
    mod.context_for = lambda chat: f"Earlier turns of this chat are still running: bt_0123456789ab ({chat})" if chat == CHAT else None
    mod.stop = lambda bt, by="user": calls.append(("stop", bt, by)) or bt == "bt_0123456789ab"
    mod.stop_chat = lambda chat: calls.append(("stop_chat", chat)) or ["bt_0123456789ab"]
    gw = types.ModuleType("gateway")
    plat = types.ModuleType("gateway.platforms")
    plat.vixi_detach = mod
    gw.platforms = plat
    reg = types.ModuleType("tools.process_registry")
    reg.process_registry = types.SimpleNamespace(_lock=threading.Lock(), _running={})
    for name, m in (("gateway", gw), ("gateway.platforms", plat), ("gateway.platforms.vixi_detach", mod),
                    ("tools.process_registry", reg)):
        monkeypatch.setitem(sys.modules, name, m)
    monkeypatch.setattr(bg, "_ensure_thread", lambda: None)
    monkeypatch.setattr(bg, "_pending", {})
    return calls


def test_a_new_turn_hears_the_earlier_turn_still_runs(detach):
    ctx = bg.pre_llm_call(session_id=CHAT, user_message="what time is it")
    assert ctx and "bt_0123456789ab" in ctx["context"]
    assert bg.pre_llm_call(session_id="other", user_message="hi") is None


def test_its_end_is_a_passive_notice_and_listed_finished(detach, tmp_path):
    bg.turn_finished({"id": "bt_0123456789ab", "chat": CHAT, "status": "done", "userText": "pip install pandas",
                      "final": "Installed pandas 2.2.3.", "tools": ["terminal", "terminal"], "startedAt": 1.0})
    n = bg._pending[CHAT][0]
    assert n.passive and n.kind == "turn"      # no turn of its own: the answer is already in place in the chat
    assert "Installed pandas 2.2.3." in n.body and "pip install pandas" in n.body and "do not repeat it" in n.body
    assert bg.deliver_due(now=__import__("time").monotonic() + 5, post=lambda *a: pytest.fail("must not start a notice turn")) == 0
    # The next turn (or the next tool result of a running one) carries it.
    ctx = bg.pre_llm_call(session_id=CHAT, user_message="and now?")
    assert "Installed pandas 2.2.3." in ctx["context"] and "bt_0123456789ab" in ctx["context"]
    rows = json.loads((tmp_path / ".hermes-cloud" / "bg-finished.json").read_text())
    assert rows[-1]["id"] == "bt_0123456789ab" and rows[-1]["kind"] == "turn" and rows[-1]["exitCode"] == 0


def test_stop_reaches_background_turns(detach):
    assert bg.stop("bt_0123456789ab")["status"] == "stopping"
    assert bg.stop("bt_ffffffffffff")["status"] == "not_found"
    assert bg.stop_chat(CHAT) == []            # no processes; its background turn was stopped
    assert ("stop_chat", CHAT) in detach and ("stop", "bt_0123456789ab", "user") in detach

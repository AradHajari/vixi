"""BUG-BFM-7: the cloud browser outlives the turn (hermes_plugin/browser_linger.py), against fake upstream modules."""
from __future__ import annotations

import contextlib
import sys
import threading
import time
import types

import pytest

from hermes_cloud.hermes_plugin import browser_linger as bl, client, site_logins


class Timer:
    """threading.Timer stand-in: the test fires it by hand."""
    made: list["Timer"] = []

    def __init__(self, interval, fn, args=()):
        self.interval, self.fn, self.args, self.cancelled, self.daemon = interval, fn, args, False, False
        Timer.made.append(self)

    def start(self):
        pass

    def cancel(self):
        self.cancelled = True

    def fire(self):
        assert not self.cancelled
        self.fn(*self.args)


@pytest.fixture
def up(monkeypatch):
    """Fake run_agent + tools.browser_session + tools.browser_session_lifecycle (upstream v0.23.0); the plugin installed
    over them."""
    real_calls: list[str] = []
    run_agent = types.ModuleType("run_agent")
    run_agent.cleanup_browser = lambda task_id=None: real_calls.append(task_id)
    tools = types.ModuleType("tools")
    bs = types.ModuleType("tools.browser_session")
    bs._active_sessions, bs._session_last_activity, bs._cleanup_lock = {}, {}, threading.Lock()

    def owner_task_id(key):   # upstream's rule: strip the ::local sidecar suffix and the @<home> served-profile tag
        key = key[: -len("::local")] if key.endswith("::local") else key
        return key.rsplit("@", 1)[0] if "@" in key else key
    bs.owner_task_id = owner_task_id
    lc = types.ModuleType("tools.browser_session_lifecycle")
    lc.update_session_activity = lambda key: bs._session_last_activity.__setitem__(key, time.time())
    scopes: list[str] = []

    @contextlib.contextmanager
    def owner_scope(key):
        scopes.append(key)
        yield
    lc._session_owner_scope = owner_scope
    tools.browser_session, tools.browser_session_lifecycle = bs, lc
    for name, mod in (("run_agent", run_agent), ("tools", tools), ("tools.browser_session", bs),
                      ("tools.browser_session_lifecycle", lc)):
        monkeypatch.setitem(sys.modules, name, mod)
    monkeypatch.setattr(bl.threading, "Timer", Timer)
    monkeypatch.setattr(bl, "_real", [None])
    monkeypatch.setattr(bl, "_lingering", {})
    Timer.made = []
    state = {"tabs": 1, "handoff": False, "userInputAt": 0}
    per_port: dict[int, dict] = {}      # one chat's browser, by its Chromium port; else the instance-wide state
    ports: dict[str, int] = {}
    asked: list = []

    def linger_state(port=None, timeout=5.0):
        asked.append(port)
        return dict(per_port.get(port, state))
    monkeypatch.setattr(client, "browser_linger_state", linger_state)
    monkeypatch.setattr(site_logins, "chat_cdp_port", lambda tid: ports.get(tid))
    assert bl.install() is True
    assert run_agent.cleanup_browser is bl.deferred
    return types.SimpleNamespace(run_agent=run_agent, bs=bs, real=real_calls, scopes=scopes, state=state,
                                 per_port=per_port, ports=ports, asked=asked)


def _browse(up, tid, key=None):
    key = key or tid
    up.bs._active_sessions[key] = {"session_name": key, "owner_task_id": tid}
    up.bs._session_last_activity[key] = time.time() - 5


def test_install_pins_the_upstream_names(up):
    # A second install is a no-op; an upstream without the name keeps today's behaviour.
    assert bl.install() is True
    del sys.modules["run_agent"].cleanup_browser
    assert bl.install() is False


def test_turn_end_defers_then_reaps_once_when_nobody_needs_it(up):
    _browse(up, "chat1")
    up.run_agent.cleanup_browser("chat1")          # what upstream's turn finaliser calls
    assert up.real == [] and len(Timer.made) == 1 and Timer.made[0].interval == bl.LINGER_S
    assert up.bs._session_last_activity["chat1"] >= time.time() - 1   # the 30-minute reaper counts from here
    Timer.made[0].fire()
    assert up.real == ["chat1"] and up.scopes == ["chat1"] and "chat1" not in bl._lingering


def test_no_session_cleans_at_once(up):
    up.run_agent.cleanup_browser("nobrowser")
    assert up.real == ["nobrowser"] and Timer.made == []


def test_handoff_or_recent_input_keeps_it_until_the_cap(up, monkeypatch):
    _browse(up, "chat1")
    up.run_agent.cleanup_browser("chat1")
    up.state["handoff"] = True
    Timer.made[0].fire()
    assert up.real == [] and len(Timer.made) == 2          # re-armed
    up.state.update(handoff=False, userInputAt=int(time.time() * 1000))
    Timer.made[1].fire()
    assert up.real == [] and len(Timer.made) == 3          # the user is clicking around
    ended = bl._lingering["chat1"]["ended_at"]
    monkeypatch.setattr(bl.time, "time", lambda: ended + bl.HANDOFF_MAX_S + 1)
    up.state["handoff"] = True
    Timer.made[2].fire()
    assert up.real == ["chat1"]                            # 30 minutes: reaped anyway


def test_newer_activity_is_a_no_op(up):
    _browse(up, "chat1")
    up.run_agent.cleanup_browser("chat1")
    up.bs._session_last_activity["chat1"] = time.time() + 10   # a new turn is using it
    Timer.made[0].fire()
    assert up.real == [] and len(Timer.made) == 1
    # that turn's end defers again: the old timer is cancelled
    up.run_agent.cleanup_browser("chat1")
    assert Timer.made[0].cancelled and len(Timer.made) == 2


def test_agent_unreachable_reaps(up, monkeypatch):
    _browse(up, "chat1")
    up.run_agent.cleanup_browser("chat1")
    monkeypatch.setattr(client, "browser_linger_state", lambda port=None, timeout=5.0: None)
    Timer.made[0].fire()
    assert up.real == ["chat1"]


def _three_chats(up):
    for i, tid in enumerate(("c1", "c2", "c3")):
        _browse(up, tid)
        up.ports[tid] = 9001 + i
        up.per_port[9001 + i] = {"tabs": 1, "handoff": False, "userInputAt": 0}


def test_max_lingering_evicts_the_oldest_browser_nobody_holds(up):
    _three_chats(up)
    up.run_agent.cleanup_browser("c1")
    up.run_agent.cleanup_browser("c2")
    up.run_agent.cleanup_browser("c3")
    assert up.real == ["c1"] and set(bl._lingering) == {"c2", "c3"}
    assert 9001 in up.asked                              # c1's own browser was asked, not the instance


def test_eviction_keeps_a_fresh_handoff_asked_per_browser(up):
    """Chat c1 handed its login tab to the user moments ago (its 10-minute check has not run): two other chats end
    their turns. c1 is held (its own browser says so), so the next oldest goes; another chat's handoff never
    shields c2."""
    _three_chats(up)
    up.run_agent.cleanup_browser("c1")
    up.per_port[9001]["handoff"] = True                   # browser_handoff in c1, right after its turn
    up.run_agent.cleanup_browser("c2")
    up.run_agent.cleanup_browser("c3")
    assert up.real == ["c2"] and set(bl._lingering) == {"c1", "c3"}


def test_eviction_keeps_a_browser_the_user_is_typing_in(up):
    _three_chats(up)
    up.run_agent.cleanup_browser("c1")
    up.per_port[9001]["userInputAt"] = int(time.time() * 1000)
    up.run_agent.cleanup_browser("c2")
    up.run_agent.cleanup_browser("c3")
    assert up.real == ["c2"]


def test_eviction_never_closes_a_browser_a_new_turn_is_using(up):
    """c1's chat started a new turn (pre_llm_call) or drove its browser since: it is not lingering, never reaped."""
    _three_chats(up)
    up.run_agent.cleanup_browser("c1")
    up.run_agent.cleanup_browser("c2")
    bl.turn_started(task_id="c1", session_id="c1")       # c1's next turn begins
    assert "c1" not in bl._lingering and Timer.made[0].cancelled
    up.run_agent.cleanup_browser("c3")
    assert up.real == [] and set(bl._lingering) == {"c2", "c3"}
    # the same without the hook: the turn shows only as newer browser activity
    up.run_agent.cleanup_browser("c1")
    up.bs._session_last_activity["c1"] = time.time() + 10
    _browse(up, "c4")
    up.ports["c4"] = 9004
    up.run_agent.cleanup_browser("c4")                    # c1 is in a turn: dropped, not reaped; c2 is the oldest
    assert "c1" not in up.real and up.real == ["c2"] and set(bl._lingering) == {"c3", "c4"}


def test_turn_start_hook_is_harmless_without_a_browser(up):
    assert bl.turn_started(task_id="nobody") is None and bl.turn_started() is None


def test_served_profile_and_sidecar_keys_belong_to_their_chat(up):
    """browser_exec keys a chat's browser ``<task>@<home>`` under a served profile and ``…::local`` for the hybrid
    sidecar (tools/browser_use_cli.py _backend_cache_key); upstream's cleanup_browser(task) closes them all."""
    _browse(up, "chat1", "chat1@home1")
    _browse(up, "chat1", "chat1@home1::local")
    up.run_agent.cleanup_browser("chat1")
    assert up.real == [] and "chat1" in bl._lingering
    assert all(up.bs._session_last_activity[k] >= time.time() - 1 for k in ("chat1@home1", "chat1@home1::local"))
    up.bs._session_last_activity["chat1@home1::local"] = time.time() + 10    # the sidecar drove a page since
    Timer.made[0].fire()
    assert up.real == [] and "chat1" not in bl._lingering
    up.run_agent.cleanup_browser("chat1")
    Timer.made[-1].fire()
    assert up.real == ["chat1"] and up.scopes == ["chat1@home1"]          # reaped under the owner's profile scope
    _browse(up, "chat10")
    assert bl._keys("chat1") == ["chat1@home1", "chat1@home1::local"]    # chat10 is not chat1's

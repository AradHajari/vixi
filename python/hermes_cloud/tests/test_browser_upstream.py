"""The cloud browser hooks against the REAL upstream v0.23.0 modules (browser_linger.py, vault_page.py).

Runs only with upstream importable (PYTHONPATH=<hermes-agent checkout>:<this package>); skipped otherwise. No network,
no Chromium: session records are planted in upstream's own ``tools.browser_session._active_sessions`` and the CDP
supervisor's socket is stubbed, but every lookup, cleanup and turn-end call goes through upstream's functions.
"""
from __future__ import annotations

import importlib.util
import os
import tempfile
import types

import pytest

def _importable(name: str) -> bool:
    try:   # find_spec on a dotted name raises (not None) when the parent package itself is missing
        return importlib.util.find_spec(name) is not None
    except ImportError:
        return False


if not _importable("tools.browser_session_lifecycle"):
    pytest.skip("upstream hermes-agent v0.23.0 is not importable", allow_module_level=True)
_HOME_BEFORE = os.environ.get("HERMES_HOME")
if _HOME_BEFORE is None:   # upstream reads config at import: never the developer's ~/.hermes
    os.environ["HERMES_HOME"] = tempfile.mkdtemp(prefix="vixi-up23-")

from tools import browser_session_lifecycle as lifecycle  # noqa: E402

import run_agent  # noqa: E402
from agent import chat_completion_helpers as helpers  # noqa: E402
from agent.client_lifecycle import ClientLifecycleMixin  # noqa: E402
from tools import browser_session, browser_supervisor, browser_vault_tool  # noqa: E402
from tools.browser_session_cdp import get_dialog_policy_config  # noqa: E402

from hermes_cloud.hermes_plugin import browser_linger as bl, client, site_logins, vault_page  # noqa: E402

WS = "ws://127.0.0.1:{port}/devtools/browser/abc"


@pytest.fixture(scope="module", autouse=True)
def _restore_home():
    yield
    if _HOME_BEFORE is None:
        os.environ.pop("HERMES_HOME", None)


class Timer:
    made: list["Timer"] = []

    def __init__(self, interval, fn, args=()):
        self.fn, self.args, self.daemon = fn, args, False
        Timer.made.append(self)

    def start(self):
        pass

    def cancel(self):
        pass

    def fire(self):
        self.fn(*self.args)


def _plant(monkeypatch, key: str, port: int) -> dict:
    """A launcher-less local session record, as browser_session._publish stores it (nothing to stop on release)."""
    record = {"session_name": f"h_{port}", "bb_session_id": None, "cdp_url": WS.format(port=port),
              "features": {"local": True}, "session_key": key, "owner_task_id": browser_session.owner_task_id(key)}
    monkeypatch.setitem(browser_session._active_sessions, key, record)
    return record


@pytest.fixture
def linger(monkeypatch):
    # Start from upstream's own function even when an earlier test (test_agent registers the plugin) already
    # installed the hook; monkeypatch restores whatever was there after the test.
    monkeypatch.setattr(run_agent, "cleanup_browser", lifecycle.cleanup_browser)
    monkeypatch.setattr(run_agent, "cleanup_vm", lambda task_id=None: None)
    monkeypatch.setattr(bl, "_real", [None])
    monkeypatch.setattr(bl, "_lingering", {})
    monkeypatch.setattr(bl.threading, "Timer", Timer)
    monkeypatch.setattr(client, "browser_linger_state", lambda port=None, timeout=5.0: {"handoff": False, "userInputAt": 0})
    Timer.made = []
    assert bl.install() is True
    yield


def test_linger_hooks_the_cleanup_upstream_calls_at_turn_end(linger, monkeypatch):
    assert run_agent.cleanup_browser is bl.deferred and bl._real[0] is lifecycle.cleanup_browser
    _plant(monkeypatch, "chat1", 40101)
    _plant(monkeypatch, "chat1::local", 40102)   # the hybrid sidecar belongs to the chat too
    helpers.cleanup_task_resources(types.SimpleNamespace(verbose_logging=False), "chat1")   # the per-turn finaliser
    assert {"chat1", "chat1::local"} <= set(browser_session._active_sessions) and "chat1" in bl._lingering
    assert browser_session._session_last_activity["chat1"] > 0                     # the janitor counts from the turn end
    agent = types.SimpleNamespace(_process_owner_task_ids=("chat1",))
    ClientLifecycleMixin._close_task_resources(agent, "chat1")                   # agent close: deferred as well
    assert "chat1" in browser_session._active_sessions and len(Timer.made) == 2
    assert site_logins.chat_cdp_port("chat1") == 40101                           # linger_state asks this chat's Chromium
    Timer.made[-1].fire()                                                        # LINGER_S later, nobody holds it
    assert "chat1" not in browser_session._active_sessions and "chat1::local" not in browser_session._active_sessions
    assert "chat1" not in bl._lingering


def test_linger_leaves_a_chat_without_a_browser_to_upstream(linger):
    helpers.cleanup_task_resources(types.SimpleNamespace(verbose_logging=False), "nobrowser")
    assert Timer.made == [] and bl._lingering == {}


def test_vault_page_finds_the_chat_browser_through_the_session_layer(monkeypatch):
    _plant(monkeypatch, "chat2@home-a", 40123)     # a served profile's browser_exec key (_backend_cache_key)
    _plant(monkeypatch, "chat3::local", 40124)     # only the hybrid sidecar
    assert vault_page.chat_browser("chat2") == ("session", 40123)
    assert vault_page.chat_browser("chat3") == ("session", 40124)
    assert vault_page.chat_browser("nobody") is None
    _plant(monkeypatch, "remote", 0)["cdp_url"] = "wss://connect.provider.example/s/1"
    assert vault_page.chat_browser("remote") is None


@pytest.fixture
def no_socket(monkeypatch):
    """The real registry and CDPSupervisor, without the WebSocket: start/stop do nothing, focus_page answers a tab."""
    focused: list = []
    monkeypatch.setattr(browser_supervisor.CDPSupervisor, "start", lambda self, timeout=15.0: None)
    monkeypatch.setattr(browser_supervisor.CDPSupervisor, "stop", lambda self: None)
    monkeypatch.setattr(browser_supervisor.CDPSupervisor, "focus_page", lambda self, origin, *, accept=None, timeout=10.0: (
        focused.append((self.cdp_url, origin, accept)) or {"ok": True, "url": "https://example.com/login"}))
    monkeypatch.setattr(vault_page, "real_pages", lambda port: [{"type": "page", "url": "https://example.com/login"}])
    yield focused
    browser_supervisor.SUPERVISOR_REGISTRY.stop_all()


def test_vault_page_binds_the_real_supervisor_to_the_session_endpoint(monkeypatch, no_socket):
    _plant(monkeypatch, "chat4", 40125)
    prep = vault_page.prepare("chat4", ["https://example.com"])
    assert prep.ok and prep.origin == "https://example.com" and prep.hosts == ["example.com"]
    sup = browser_supervisor.SUPERVISOR_REGISTRY.get("chat4")
    assert sup is not None and sup.cdp_url == WS.format(port=40125)
    policy, timeout_s = get_dialog_policy_config()
    assert (sup.dialog_policy, sup.dialog_timeout_s) == (policy, timeout_s)
    assert no_socket[0] == (WS.format(port=40125), "https://example.com", browser_vault_tool._TAB_PROBES["login"])
    assert browser_vault_tool._ensure_supervisor("chat4") is sup     # upstream's fill uses the supervisor we bound


def test_vault_page_moves_a_stale_supervisor_to_the_session_browser(monkeypatch, no_socket):
    _plant(monkeypatch, "chat5", 40126)
    stale = browser_supervisor.SUPERVISOR_REGISTRY.get_or_start(task_id="chat5", cdp_url=WS.format(port=40999))
    def focus(self, origin, *, accept=None, timeout=10.0):   # the stale browser has no login tab, the session's has
        ok = self.cdp_url == WS.format(port=40126)
        return {"ok": ok, "url": "https://example.com/login"} if ok else {"ok": False, "error": "no matching page"}
    monkeypatch.setattr(browser_supervisor.CDPSupervisor, "focus_page", focus)
    monkeypatch.setattr(vault_page, "WAIT_S", 0.0)
    assert vault_page.prepare("chat5", ["https://example.com"]).ok
    sup = browser_supervisor.SUPERVISOR_REGISTRY.get("chat5")
    assert sup is not stale and sup.cdp_url == WS.format(port=40126)

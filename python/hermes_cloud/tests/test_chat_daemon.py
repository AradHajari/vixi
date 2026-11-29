"""One browser-harness daemon per chat (hermes_plugin/chat_daemon.py): browser_exec drives the chat's own Chromium."""
from __future__ import annotations

import sys
import types

from hermes_cloud.hermes_plugin import chat_daemon as cd


def fake_upstream(monkeypatch):
    mod = types.ModuleType("tools.browser_use_cli")
    mod._base_subprocess_env = lambda: {"PATH": "/usr/bin"}
    tools = types.ModuleType("tools")
    tools.browser_use_cli = mod
    monkeypatch.setitem(sys.modules, "tools", tools)
    monkeypatch.setitem(sys.modules, "tools.browser_use_cli", mod)
    return mod


def test_each_chat_gets_its_own_daemon_name(monkeypatch):
    mod = fake_upstream(monkeypatch)
    assert cd.install() and cd.install()                   # idempotent: wrapped once
    seen = {}

    def run(task):
        return cd.middleware(tool_name="browser_exec", args={"code": "x"}, task_id=task,
                             next_call=lambda a: seen.setdefault(task, mod._base_subprocess_env()))
    a, b = run("api_1_aaaa"), run("api_2_bbbb")
    assert a["BU_NAME"] == cd.daemon_name("api_1_aaaa") != b["BU_NAME"] == cd.daemon_name("api_2_bbbb")
    assert a["PATH"] == "/usr/bin" and len(a["BU_NAME"]) == 12 and a["BU_NAME"].isalnum()
    assert "BU_NAME" not in mod._base_subprocess_env()      # outside a browser_exec call: upstream's shared default


def test_other_tools_and_unknown_chats_are_untouched(monkeypatch):
    mod = fake_upstream(monkeypatch)
    cd.install()
    assert cd.middleware(tool_name="terminal", task_id="c", next_call=lambda a: mod._base_subprocess_env()) == {"PATH": "/usr/bin"}
    assert cd.middleware(tool_name="browser_exec", task_id="", next_call=lambda a: mod._base_subprocess_env()) == {"PATH": "/usr/bin"}


def test_a_name_set_by_upstream_wins(monkeypatch):
    mod = fake_upstream(monkeypatch)
    orig = mod._base_subprocess_env
    mod._base_subprocess_env = lambda: {**orig(), "BU_NAME": "mine"}
    cd.install()
    assert cd.middleware(tool_name="browser_exec", task_id="c", next_call=lambda a: mod._base_subprocess_env())["BU_NAME"] == "mine"


def test_missing_upstream_name_leaves_the_shared_daemon(monkeypatch):
    mod = fake_upstream(monkeypatch)
    del mod._base_subprocess_env
    assert cd.install() is False
    monkeypatch.setitem(sys.modules, "tools.browser_use_cli", None)   # not importable at all
    assert cd.install() is False


def test_the_context_is_reset_after_the_call_even_on_error(monkeypatch):
    mod = fake_upstream(monkeypatch)
    cd.install()

    def boom(a):
        raise RuntimeError("x")
    try:
        cd.middleware(tool_name="browser_exec", task_id="c", next_call=boom)
    except RuntimeError:
        pass
    assert "BU_NAME" not in mod._base_subprocess_env()


def fake_registry(monkeypatch):
    calls = {}
    entry = types.SimpleNamespace(check_fn=lambda: True)
    reg = types.SimpleNamespace(get_entry=lambda n: entry if n == "browser_exec" else None)
    mod = types.ModuleType("tools.registry")
    mod.registry = reg
    monkeypatch.setitem(sys.modules, "tools.registry", mod)
    cli = types.ModuleType("tools.browser_use_cli")
    monkeypatch.setitem(sys.modules, "tools.browser_use_cli", cli)
    return entry, calls


def test_browser_exec_is_not_offered_on_a_computer(monkeypatch):
    entry, _ = fake_registry(monkeypatch)
    monkeypatch.delenv("HERMES_DESKTOP_RUNNER", raising=False)
    assert cd.hide_on_desktop() is False and entry.check_fn() is True      # the cloud instance keeps it
    monkeypatch.setenv("HERMES_DESKTOP_RUNNER", "1")
    assert cd.hide_on_desktop() is True and entry.check_fn() is False
    assert cd.hide_on_desktop() is True                                      # idempotent


def test_browser_exec_call_on_a_computer_is_one_clear_final_error(monkeypatch):
    import json
    monkeypatch.setenv("HERMES_DESKTOP_RUNNER", "1")
    out = json.loads(cd.middleware(tool_name="browser_exec", task_id="c", args={"code": "x"}, next_call=lambda a: "ran"))
    assert out["success"] is False and out["error_type"] == "cloud_browser_unavailable"
    assert "Do not retry" in out["error"] and "user_browser_" in out["error"]
    assert cd.middleware(tool_name="terminal", task_id="c", next_call=lambda a: "ran") == "ran"
    monkeypatch.delenv("HERMES_DESKTOP_RUNNER")
    assert cd.middleware(tool_name="browser_exec", task_id="", next_call=lambda a: "ran") == "ran"


def test_web_fallback_names_no_cloud_browser_on_a_computer(monkeypatch):
    from hermes_cloud.hermes_plugin import web_fallback as wf
    monkeypatch.setenv("HERMES_DESKTOP_RUNNER", "1")
    assert "browser_exec" not in wf._fallback() and "user_browser_open" in wf._fallback()
    monkeypatch.delenv("HERMES_DESKTOP_RUNNER")
    assert "browser_exec" in wf._fallback()


def test_browser_exec_function_itself_answers_on_a_computer(monkeypatch):
    """The registry handler calls tools.browser_use_cli.browser_exec by module global: it is replaced on a computer, so a
    call that bypasses the middleware still gets the one clear final error (owner's Mac, 2026-11-23)."""
    import json, sys, types
    entry, _ = fake_registry(monkeypatch)
    mod = types.ModuleType("tools.browser_use_cli")
    mod.browser_exec = lambda *a, **k: "ran the cloud daemon"
    monkeypatch.setitem(sys.modules, "tools.browser_use_cli", mod)
    monkeypatch.setenv("HERMES_DESKTOP_RUNNER", "1")
    assert cd.hide_on_desktop() is True
    out = json.loads(mod.browser_exec(code="x"))
    assert out["error_type"] == "cloud_browser_unavailable"

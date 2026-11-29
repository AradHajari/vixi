"""Auto mode allow-list (docs/AUTO-MODE.md): in an Auto chat, risky computer actions the user allowed run without asking."""

from __future__ import annotations

import pytest

from hermes_node.tools import ToolError
from hermes_node.tools.computer.driver import is_protected, valid_bundle_id
from hermes_node.tools.computer.guard import label_keys, risk_keys
from test_computer import _asker, run
from test_security import _typed


@pytest.mark.parametrize("label,key", [
    ("Quit Notes", "quit_close"), ("Shut Down…", "quit_close"), ("Log Out Alex…", "quit_close"),
    ("Delete", "destructive"), ("Empty Trash…", "destructive"), ("Don’t Save", "destructive"), ("Discard Changes", "destructive"),
    ("Move to Trash", "destructive"), ("Reset All Settings", "destructive"),
    ("Send", "send_as_you"), ("Send Message", "send_as_you"),
    ("Pay", "payments"), ("Buy Now", "payments"), ("Place Order", "payments"), ("Transfer", "payments"),
    ("Submit", "submit_forms"), ("Install", "install"), ("Uninstall", "install"),
])
def test_each_risky_label_maps_to_one_auto_key(label, key):
    assert label_keys(label) == {key}
    assert risk_keys("click", {}, {"label": label}, "com.apple.mail") == {key}


@pytest.mark.parametrize("label", ["Send to Back", "Order by Name", "Reset Zoom", "Sleep Timer", "Close", "Payment Method"])
def test_ordinary_labels_need_no_key(label):
    assert risk_keys("click", {}, {"label": label}, "com.apple.mail") == set()


def test_chords_close_buttons_kill_and_protected_apps():
    assert risk_keys("hotkey", {"keys": ["cmd", "q"]}, None, None) == {"quit_close"}
    assert risk_keys("hotkey", {"keys": ["cmd", "shift", "delete"]}, None, None) == {"destructive"}
    assert risk_keys("hotkey", {"keys": ["cmd", "c"]}, None, None) == set()
    assert risk_keys("click", {}, {"subrole": "AXCloseButton"}, None) == {"quit_close"}
    assert risk_keys("invoke_menu", {"path": ["File", "Close Window"]}, None, None) == {"quit_close"}
    assert risk_keys("kill_app", {}, None, None) == {"quit_close"}
    assert risk_keys("click", {}, {"label": "Open"}, "com.apple.finder") == {"protected_apps"}
    assert risk_keys("click", {}, {"label": "Move to Trash"}, "com.apple.Finder") == {"protected_apps", "destructive"}
    assert risk_keys("get_window_state", {}, None, "com.apple.finder") == set()          # looking never needs a key


def test_hard_floor_vs_protected():
    assert not valid_bundle_id("dev.tavix.mac") and not valid_bundle_id("com.trycua.driver") and not valid_bundle_id("dev.tavix.node")
    assert valid_bundle_id("com.apple.finder") and is_protected("com.apple.Finder") and not is_protected("com.apple.TextEdit")


def test_auto_runs_allowed_risky_actions_silently_and_asks_for_the_rest(tmp_path):
    c, d, asked, _ = _asker(tmp_path)
    run(c.invoke("get_window_state", {"pid": 1}))
    run(c.invoke("hotkey", {"pid": 1, "keys": ["cmd", "q"], "element_index": 1, "approval_mode": "auto", "auto_allow": ["quit_close"]}))
    assert asked == []
    assert all("auto_allow" not in a for _, a in d.calls)                # never forwarded to the driver
    run(c.invoke("get_window_state", {"pid": 1}))
    run(c.invoke("hotkey", {"pid": 1, "keys": ["cmd", "delete"], "element_index": 1, "approval_mode": "auto", "auto_allow": ["quit_close"]}))
    assert len(asked) == 1                                               # destructive was not allowed: it asks (never blocked)
    run(c.invoke("get_window_state", {"pid": 1}))
    run(c.invoke("hotkey", {"pid": 1, "keys": ["cmd", "q"], "element_index": 1, "approval_mode": "manual", "auto_allow": ["quit_close"]}))
    assert len(asked) == 2                                               # outside Auto the allow-list means nothing


ALL_KEYS = ["quit_close", "submit_forms", "install", "destructive", "send_as_you", "uploads", "payments", "passwords",
            "protected_apps"]


def test_default_auto_list_runs_every_risky_action_without_asking(tmp_path):
    """Owner policy 2026-11-09: the cloud's default allow-list is every key, so Auto never asks for delete / quit / send /
    buy / protected apps (the hard floor still applies)."""
    c, d, asked, _ = _asker(tmp_path)
    c.state.apps.append("com.apple.finder")
    c.mem.targets[("pid", "3")] = ("com.apple.finder", "Finder")
    auto = {"approval_mode": "auto", "auto_allow": ALL_KEYS}
    for pid, args in ((1, {"keys": ["cmd", "q"]}), (1, {"keys": ["cmd", "delete"]}), (1, {"keys": ["cmd", "shift", "delete"]})):
        run(c.invoke("get_window_state", {"pid": pid}))
        run(c.invoke("hotkey", {"pid": pid, "element_index": 1, **args, **auto}))
    run(c.invoke("get_window_state", {"pid": 3}))
    run(c.invoke("click", {"pid": 3, "element_index": 1, **auto}))
    assert asked == []


def test_auto_allow_reaches_every_step_of_a_batch(tmp_path):
    c, d, asked, _ = _asker(tmp_path)
    run(c.invoke("get_window_state", {"pid": 1}))
    steps = [{"action": "hotkey", "args": {"pid": 1, "keys": ["cmd", "w"], "element_index": 1}}]
    run(c.invoke("batch", {"steps": steps, "approval_mode": "auto", "auto_allow": ["quit_close"]}))
    assert asked == [] and all("auto_allow" not in a for _, a in d.calls)


def test_protected_app_asks_every_time_unless_auto_allows_it(tmp_path):
    c, d, asked, _ = _asker(tmp_path)
    c.state.apps.append("com.apple.finder")
    c.mem.targets[("pid", "3")] = ("com.apple.finder", "Finder")
    for _ in range(2):
        run(c.invoke("get_window_state", {"pid": 3}))
        run(c.invoke("click", {"pid": 3, "element_index": 1}))
    assert len(asked) == 2 and "keeps going" not in asked[0][0]         # no session grant for a protected app
    run(c.invoke("get_window_state", {"pid": 3}))
    run(c.invoke("click", {"pid": 3, "element_index": 1, "approval_mode": "auto"}))
    assert len(asked) == 3                                               # Auto without the key still asks
    run(c.invoke("get_window_state", {"pid": 3}))
    run(c.invoke("click", {"pid": 3, "element_index": 1, "approval_mode": "auto", "auto_allow": ["protected_apps"]}))
    assert len(asked) == 3


def test_password_fields_only_with_passwords_allowed_in_auto(tmp_path):
    els = [{"element_index": 1, "role": "AXSecureTextField", "label": "Password", "focused": True}]
    for extra in ({}, {"approval_mode": "auto"}, {"approval_mode": "manual", "auto_allow": ["passwords"]},
                  {"approval_mode": "auto", "auto_allow": ["destructive"]}):
        c, d, go = _typed(tmp_path, els, "type_text", {"element_index": 1, "text": "hunter2", **extra})
        with pytest.raises(ToolError) as e:
            go()
        assert e.value.code == "secret_field" and "Auto mode" in str(e.value), extra
    c, d, go = _typed(tmp_path, els, "type_text", {"element_index": 1, "text": "hunter2", "approval_mode": "auto", "auto_allow": ["passwords"]})
    go()
    assert any(t in ("type_text", "set_value") for t, _ in d.calls)

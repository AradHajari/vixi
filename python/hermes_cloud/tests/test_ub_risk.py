"""Approvals for the user's own browser (ub_risk.py): Ask every time cards, Auto floor (BUG-RC-24 for user_browser_*)."""
from __future__ import annotations

import json

import pytest

from hermes_cloud.hermes_plugin import approvals, ub_risk


def _page(controls):
    """A fake agent: dom(attributes) by ref and evaluate return the control the ref names."""
    def call(tool, body):
        c = controls.get(body.get("ref")) or controls.get("*")
        if c is None:
            return None
        if tool == "dom":
            return {"ok": True, "selector_hint": "#x", "attributes": {}, "properties": {"name": c.get("label", "")}}
        if tool == "evaluate":
            return {"ok": True, "value": c}
        return {"ok": True, "message": c.get("dialog", "")}
    return call


BUY = {"label": "Buy now $49", "id": "buy", "url": "http://127.0.0.1/x"}
SEND = {"label": "Send message", "id": "c-send", "submit": True, "form": True}
NEXT = {"label": "Next page", "id": "next"}
SAVE_FORM = {"label": "Update", "submit": True}
HANDLER = {"label": "Go", "extra": "fetch('/api/delete',{method:'POST'})"}


@pytest.mark.parametrize("c,keys", [
    (BUY, {"payments"}), (SEND, {"send_as_you", "submit_forms"}), (NEXT, set()), (SAVE_FORM, {"submit_forms"}),
    (HANDLER, {"destructive"}), ({"label": "Delete account"}, {"destructive"}), ({"label": "Order history"}, set()),
])
def test_click_keys(c, keys):
    out = ub_risk.auto_keys("user_browser_click", {"ref": "e1"}, "t", _page({"*": c}))
    assert set(out) == keys
    assert all("your browser" in v and "cloud" not in v for v in out.values())


def test_click_by_snapshot_label_when_page_unreadable():
    ub_risk.note_result("t1", "user_browser_snapshot", {"tab": "1"}, json.dumps({"tab": "1", "snapshot": '- button "Buy now $49" [ref=e5]\n- button "Next" [ref=e6]'}))
    assert set(ub_risk.auto_keys("user_browser_click", {"ref": "e5", "tab": "1"}, "t1", lambda *a: None)) == {"payments"}
    assert ub_risk.auto_keys("user_browser_click", {"ref": "e6", "tab": "1"}, "t1", lambda *a: None) == {}
    assert set(ub_risk.auto_keys("user_browser_click", {"ref": "e99"}, "t1", lambda *a: None)) == set(ub_risk.browser_risk.FALLBACK)
    assert set(ub_risk.auto_keys("user_browser_click", {"x": 5, "y": 5}, "t1", lambda *a: None)) == set(ub_risk.browser_risk.FALLBACK)


def test_enter_and_typing():
    form = {"label": "Email", "submitBtn": {"label": "Send message", "id": "c-send"}}
    assert set(ub_risk.auto_keys("user_browser_press", {"key": "Enter"}, "t", _page({"*": form}))) == {"submit_forms", "send_as_you"}
    assert ub_risk.auto_keys("user_browser_press", {"key": "Tab"}, "t", _page({"*": form})) == {}
    assert ub_risk.auto_keys("user_browser_type", {"text": "hi", "ref": "e1"}, "t", _page({"*": form})) == {}
    assert "send_as_you" in ub_risk.auto_keys("user_browser_type", {"text": "hi", "ref": "e1", "submit": True}, "t", _page({"*": form}))


def test_other_tools():
    assert set(ub_risk.auto_keys("user_browser_upload", {"files": []})) == {"uploads"}
    assert set(ub_risk.auto_keys("user_browser_evaluate", {"expression": "document.getElementById('buy').click()"})) == {"payments"}
    assert ub_risk.auto_keys("user_browser_evaluate", {"expression": "document.title"}) == {}
    assert set(ub_risk.auto_keys("user_browser_navigate", {"url": "http://x.test/api/delete?id=3"})) == {"destructive"}
    assert ub_risk.auto_keys("user_browser_navigate", {"url": "http://x.test/checkout"}) == {}
    assert ub_risk.auto_keys("user_browser_dialog", {"action": "dismiss"}) == {}
    assert set(ub_risk.auto_keys("user_browser_dialog", {"action": "accept"}, "t", _page({"*": {"dialog": "Delete this order?"}}))) == {"destructive"}
    assert ub_risk.auto_keys("user_browser_snapshot", {}) == {}


@pytest.mark.parametrize("tool,args,asks", [
    ("user_browser_click", {"ref": "e1"}, True), ("user_browser_type", {"text": "a"}, True), ("user_browser_press", {"key": "Enter"}, True),
    ("user_browser_press", {"key": "Tab"}, False), ("user_browser_select", {"value": "a"}, True), ("user_browser_upload", {"files": []}, True),
    ("user_browser_drag", {"from": {}}, True), ("user_browser_evaluate", {"expression": "1"}, True), ("user_browser_close", {"tab": "1"}, True),
    ("user_browser_dialog", {"action": "accept"}, True), ("user_browser_dialog", {"action": "dismiss"}, False),
    ("user_browser_window", {"action": "close"}, True), ("user_browser_window", {"action": "focus"}, False),
    ("user_browser_navigate", {"url": "http://x.test/api/send"}, True), ("user_browser_navigate", {"url": "http://x.test/"}, False),
    ("user_browser_open", {"url": "http://x.test/"}, False),
    *[(t, {}, False) for t in ("user_browser_tabs", "user_browser_snapshot", "user_browser_text", "user_browser_screenshot", "user_browser_hover",
                               "user_browser_scroll", "user_browser_dom", "user_browser_find", "user_browser_console", "user_browser_network",
                               "user_browser_wait", "user_browser_downloads")],
])
def test_manual_gate(monkeypatch, tool, args, asks):
    monkeypatch.setattr(approvals, "_state", lambda sid: {"sessionMode": "manual", "mode": "manual", "effective": "manual"})
    monkeypatch.setattr(approvals, "install_force_ask", lambda: True)
    monkeypatch.setattr(approvals, "_sync_session", lambda *a: None)
    out = approvals.pre_tool_call(tool_name=tool, session_id="s", args=args)
    assert (out is not None and out["action"] == "approve") == asks
    if asks:
        assert out["rule_key"].startswith("vixi_ask:manual_chat:" + tool)


def _auto(monkeypatch, allow, controls):
    monkeypatch.setattr(approvals, "_state", lambda sid: {"sessionMode": "auto", "mode": "auto", "effective": "auto", "autoAllow": allow})
    monkeypatch.setattr(approvals, "install_force_ask", lambda: True)
    monkeypatch.setattr(approvals, "_sync_session", lambda *a: None)
    monkeypatch.setattr(ub_risk, "_live_call", _page(controls))


def test_auto_gate_asks_for_buy_and_send_unless_allowed(monkeypatch):
    # the purchase guard (purchase_guard.py) refuses a buy click before any card; this test is about the card keys
    from hermes_cloud.hermes_plugin import purchase_guard
    _auto(monkeypatch, ["submit_forms", "payments"], {"*": BUY})
    out = approvals.pre_tool_call(tool_name="user_browser_click", session_id="s", args={"ref": "e1"}, task_id="t")
    assert out["action"] == "block" and "payment_approval_required" in out["message"]   # even with `payments` listed
    monkeypatch.setattr(purchase_guard, "pre_tool_call", lambda **kw: None)
    _auto(monkeypatch, ["submit_forms"], {"*": BUY})
    out = approvals.pre_tool_call(tool_name="user_browser_click", session_id="s", args={"ref": "e1"}, task_id="t")
    assert out["action"] == "approve" and out["rule_key"] == "vixi_ask:payments:user_browser_click"
    assert "Not allowed in Auto yet" in out["message"] and "Buy now" in out["message"]
    _auto(monkeypatch, ["submit_forms"], {"*": SEND})
    out = approvals.pre_tool_call(tool_name="user_browser_click", session_id="s", args={"ref": "e1"}, task_id="t")
    assert out["rule_key"] == "vixi_ask:send_as_you:user_browser_click"
    _auto(monkeypatch, ["submit_forms", "payments", "send_as_you"], {"*": BUY})
    assert approvals.pre_tool_call(tool_name="user_browser_click", session_id="s", args={"ref": "e1"}, task_id="t") is None
    _auto(monkeypatch, [], {"*": NEXT})
    assert approvals.pre_tool_call(tool_name="user_browser_click", session_id="s", args={"ref": "e1"}, task_id="t") is None


def test_smart_asks_only_for_risky(monkeypatch):
    from hermes_cloud.hermes_plugin import purchase_guard
    monkeypatch.setattr(purchase_guard, "pre_tool_call", lambda **kw: None)
    _auto(monkeypatch, [], {"*": BUY})
    monkeypatch.setattr(approvals, "_state", lambda sid: {"sessionMode": "smart", "mode": "smart", "effective": "smart"})
    assert approvals.pre_tool_call(tool_name="user_browser_click", session_id="s", args={"ref": "e1"})["action"] == "approve"
    monkeypatch.setattr(ub_risk, "_live_call", _page({"*": NEXT}))
    assert approvals.pre_tool_call(tool_name="user_browser_click", session_id="s", args={"ref": "e1"}) is None

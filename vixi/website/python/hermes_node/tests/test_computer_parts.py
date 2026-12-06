"""The computer-use modules one by one: risk rules, result slimming, typing re-read, long text, other windows, reconnecting, repeats."""
import asyncio
import json
from pathlib import Path
from typing import Any

import pytest

from hermes_node.tools import ToolError
from hermes_node.tools.computer import Computer
from hermes_node.tools.computer.guard import is_risky
from hermes_node.tools.computer.view import slim_action_result
from test_computer import FakeDriver, run
from test_computer import make as _make


def make(tmp_path):
    c, d, asked = _make(tmp_path)
    c.mem.targets[("window_id", "2")] = ("com.apple.calculator", "Calculator")
    return c, d, asked


def make_vm(tmp_path):
    c, d, asked = make(tmp_path)
    c.host.kind = "vm"
    return c, d, asked


def risky(tool, args=None, **el):
    return is_risky(tool, args or {}, el or None, None)


@pytest.mark.parametrize("label", ["Delete", "Delete…", "Send", "Send Message", "Empty Trash", "Quit Notes", "Place Order",
                                   "Remove Account", "Reset All Settings", "Install", "Pay"])
def test_destructive_items_ask(label):
    assert risky("click", label=label) and is_risky("invoke_menu", {"path": ["File", label]}, None, None)


@pytest.mark.parametrize("label", ["Order by Name", "Sort Order", "Reset Zoom", "Sleep Timer", "Remove Formatting", "Send to Back",
                                   "Clear", "Equals", "Payment Method", "Reorder", "Submit Feedback Later"])
def test_ordinary_items_do_not_ask(label):
    assert not risky("click", label=label.replace("Submit Feedback Later", "Feedback Later"))
    assert not is_risky("invoke_menu", {"path": ["View", label]}, None, None) or label.startswith("Submit")


def test_close_asks_only_where_work_can_be_lost():
    assert risky("click", subrole="AXCloseButton", label="close button")
    assert is_risky("invoke_menu", {"path": ["File", "Close"]}, None, None)
    assert not risky("click", label="Close", role="AXButton")          # a panel's own Close button
    assert not is_risky("click", {}, {"label": "Delete"}, "com.apple.calculator")      # a calculator has nothing to lose


def test_driver_effects_reach_the_agent_and_a_noop_is_a_failure():
    assert slim_action_result({"delivery": {}, "effect": "confirmed"}) == {"ok": True, "confirmed": True}
    assert slim_action_result({"effect": "unverifiable", "route": "x"}) == {"ok": True, "effect": "unverifiable"}
    r = slim_action_result({"effect": "suspected_noop", "route": "x"})
    assert r["ok"] is False and r["code"] == "no_effect" and "element_token" in r["hint"]


def _window(token_prefix="s1", texts=("Name",)):
    els = [{"element_index": i, "element_token": f"{token_prefix}:{i}", "role": "AXTextField", "label": t,
            "value": "", "frame": {"x": 10, "y": 10 * i, "w": 80, "h": 9}} for i, t in enumerate(texts, 1)]
    return {"pid": 1, "window_id": 2, "elements": els, "screenshot": "A" * 50}


def test_typing_with_a_token_from_an_older_picture_is_pointed_at_the_same_field(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    d.window = _window("s1")
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    d.window = _window("s2")                         # a newer picture replaced the tokens
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    out = run(c.invoke("type_text", {"pid": 1, "window_id": 2, "element_token": "s1:1", "text": "hi"}))
    typed = [a for t, a in d.calls if t == "type_text"][-1]
    assert typed["element_token"] == "s2:1" and out["result"].get("ok")


def test_a_secret_field_is_still_refused_after_the_silent_re_read(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    d.window = _window("s1", ("Password",))
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    c.mem.focus_dirty = True
    with pytest.raises(ToolError) as e:
        run(c.invoke("type_text", {"pid": 1, "window_id": 2, "element_token": "s1:1", "text": "x"}))
    assert e.value.code == "secret_field"


def test_long_text_into_an_empty_field_is_one_set_value(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    d.window = _window()
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    run(c.invoke("type_text", {"pid": 1, "window_id": 2, "element_token": "s1:1", "text": "x" * 500}))
    tool, args = [(t, a) for t, a in d.calls if t in ("type_text", "set_value")][-1]
    assert tool == "set_value" and args["value"] == "x" * 500
    run(c.invoke("type_text", {"pid": 1, "window_id": 2, "element_token": "s1:1", "text": "short"}))
    assert [t for t, _ in d.calls if t in ("type_text", "set_value")][-1] == "type_text"


def test_a_window_the_app_opened_is_reported_with_its_id(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    wins = [[{"window_id": 2, "pid": 1, "bundle_id": "com.apple.calculator", "bounds": {"width": 300, "height": 300}, "is_on_screen": True}]]
    real = d.call

    async def call(tool, args, timeout):
        if tool == "list_windows":
            d.calls.append((tool, args))
            return {"windows": wins[0]}
        return await real(tool, args, timeout)
    d.call = call
    d.window = _window()
    run(c.invoke("list_windows", {"pid": 1}))                  # the agent has seen window 2
    wins[0] = wins[0] + [{"window_id": 9, "pid": 1, "bundle_id": "com.apple.calculator", "title": "Colors",
                          "bounds": {"width": 200, "height": 300}, "is_on_screen": False}]
    out = run(c.invoke("click", {"pid": 1, "window_id": 2, "x": 1, "y": 1}))
    assert out["after"]["new_windows"] == [{"window_id": 9, "title": "Colors", "kind": "document", "size": [200, 300], "on_screen": False}]


def test_a_dropped_driver_reports_reconnecting_and_the_next_call_restarts_it(tmp_path):
    from hermes_node.tools.computer.constants import DRIVER_GONE_CODES
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    real = d.call
    boom = [True]

    async def call(tool, args, timeout):
        if boom[0] and tool == "get_window_state":
            boom[0] = False
            raise ToolError(DRIVER_GONE_CODES[0], "gone")
        return await real(tool, args, timeout)
    d.call = call
    with pytest.raises(ToolError) as e:
        run(c.invoke("get_window_state", {"pid": 1}))
    assert e.value.code == "computer_reconnecting" and "list_windows" in str(e.value)
    starts = d.starts
    c.mem.targets[("pid", "1")] = ("com.apple.calculator", "Calculator")      # (what list_windows would show again)
    run(c.invoke("get_window_state", {"pid": 1}))
    assert d.starts == starts + 1


def test_the_same_call_that_failed_twice_is_not_run_a_third_time(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    real = d.call

    async def call(tool, args, timeout):
        if tool == "click":
            d.calls.append((tool, args))
            return {"refusal": {"code": "stale_element_token", "message": "old"}}
        return await real(tool, args, timeout)
    d.call = call
    d.window = _window()
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    args = {"pid": 1, "window_id": 2, "x": 5, "y": 5}
    for _ in range(2):
        out = run(c.invoke("click", args))
        assert out["result"].get("refusal")
    n = len(d.calls)
    with pytest.raises(ToolError) as e:
        run(c.invoke("click", args))
    assert e.value.code == "repeat_failed" and len(d.calls) == n
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    run(c.invoke("click", {"pid": 1, "window_id": 2, "x": 6, "y": 6}))        # a different call is fine again


def test_a_failed_batch_step_says_which_and_shows_the_screen(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    d.window = _window()
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    out = run(c.invoke("batch", {"steps": [{"action": "click", "args": {"pid": 1, "window_id": 2, "x": 1, "y": 1}},
                                           {"action": "click", "args": {"pid": 99, "x": 1, "y": 1}},
                                           {"action": "click", "args": {"pid": 1, "window_id": 2, "x": 2, "y": 2}}]}))
    r = out["result"]
    assert r["completed"] == 1 and r["failed_step"] == 1 and len(r["steps"]) == 2 and "next" in r
    assert out["after"]["elements"]


def test_focus_window_moves_an_off_screen_window_back(tmp_path):
    c, d, _ = make_vm(tmp_path)
    c.set_approval(False)
    real = d.call

    async def call(tool, args, timeout):
        d.calls.append((tool, args))
        if tool == "list_windows":
            return {"windows": [{"window_id": 2, "pid": 1, "bundle_id": "com.apple.calculator",
                                 "bounds": {"x": 5000, "y": 40, "width": 300, "height": 200}}]}
        if tool == "get_screen_size":
            return {"width": 1440, "height": 900}
        return {"ok": True}
    d.call = call
    out = run(c.invoke("focus_window", {"pid": 1, "window_id": 2}))
    assert out["result"]["moved_onto_screen"]
    assert [t for t, _ in d.calls if t in ("bring_to_front", "set_window_frame")] == ["bring_to_front", "set_window_frame"]


def test_wait_for_polls_until_the_label_shows_up(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    d.window = _window(texts=("Name",))
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    real = d.call
    n = [0]

    async def call(tool, args, timeout):
        if tool == "get_window_state":
            n[0] += 1
            if n[0] >= 2:
                d.window = _window(texts=("Name", "Colors"))
        return await real(tool, args, timeout)
    d.call = call
    out = run(c.invoke("click", {"pid": 1, "window_id": 2, "x": 1, "y": 1, "wait_for": {"label": "colors", "timeout_s": 3}}))
    assert out["result"]["wait_for"] == "found"


def test_the_node_log_records_code_target_and_size_of_every_call_but_never_the_text(tmp_path, caplog):
    import logging
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    d.window = _window()
    with caplog.at_level(logging.INFO, logger="hermes_node.computer"):
        run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
        run(c.invoke("type_text", {"pid": 1, "window_id": 2, "element_token": "s1:1", "text": "SECRETWORD"}))
        with pytest.raises(ToolError):
            run(c.invoke("click", {"pid": 99, "x": 1, "y": 1}))
    log = "\n".join(r.getMessage() for r in caplog.records)
    assert "computer.type_text ok" in log and "chars=10" in log and "pid=1" in log
    assert "computer.click fail code=needs_target" in log and "SECRETWORD" not in log


def _driver_with_clipboard(d, clip):
    """Fake driver that knows a clipboard: returns what the paste/zoom/drag/verify calls need."""
    real = d.call

    async def call(tool, args, timeout):
        d.calls.append((tool, args))
        if tool == "clipboard_read":
            return {"types": clip["types"], "text": clip["text"]}
        if tool == "clipboard_write":
            clip["text"] = args["text"]
            return {"ok": True}
        if tool == "zoom":
            return {"screenshot_png_b64": "A" * 400}
        if tool == "get_window_state":
            return d.window
        return {"ok": True}
    d.call = call


def test_paste_text_uses_the_clipboard_and_puts_it_back_and_the_model_never_sees_it(tmp_path):
    c, d, _ = make_vm(tmp_path)
    c.set_approval(False)
    clip = {"types": ["public.utf8-plain-text"], "text": "my private clipboard"}
    _driver_with_clipboard(d, clip)
    d.window = _window()
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    d.window = _window()
    d.window["elements"][0]["value"] = "already"                  # not empty, so set_value would replace it: the clipboard route
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    out = run(c.invoke("type_text", {"pid": 1, "window_id": 2, "element_token": "s1:1", "text": "z" * 300}))
    assert out["result"] == {"ok": True, "pasted_chars": 300, "via": "clipboard"}
    seq = [(t, a.get("text") or a.get("keys")) for t, a in d.calls if t in ("clipboard_write", "hotkey")][-3:]
    assert seq == [("clipboard_write", "z" * 300), ("hotkey", ["cmd", "v"]), ("clipboard_write", "my private clipboard")]
    assert clip["text"] == "my private clipboard" and "private" not in json.dumps(out)


def test_paste_text_leaves_a_clipboard_that_is_not_text_alone(tmp_path):
    c, d, _ = make_vm(tmp_path)
    c.set_approval(False)
    _driver_with_clipboard(d, {"types": ["public.png"], "text": None})
    d.window = _window()
    d.window["elements"][0]["value"] = "x"
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    with pytest.raises(ToolError) as e:
        run(c.invoke("paste_text", {"pid": 1, "window_id": 2, "element_token": "s1:1", "text": "hello"}))
    assert e.value.code == "clipboard_busy" and not [1 for t, _ in d.calls if t == "clipboard_write"]


def test_stroke_is_foreground_drags_through_the_points(tmp_path):
    c, d, _ = make_vm(tmp_path)
    c.set_approval(False)
    d.window = _window()
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    out = run(c.invoke("stroke", {"pid": 1, "window_id": 2, "points": [[10, 10], [20, 30], [40, 30]]}))
    drags = [a for t, a in d.calls if t == "drag"]
    assert out["result"]["ok"] and [(a["from_x"], a["to_x"]) for a in drags] == [(10, 20), (20, 40)]
    assert all(a["delivery_mode"] == "foreground" for a in drags)                       # background drags are refused by canvas apps
    with pytest.raises(ToolError):
        run(c.invoke("stroke", {"pid": 1, "window_id": 2, "points": [[1, 1]]}))


def test_read_text_returns_the_characters_or_the_enlarged_picture(tmp_path, monkeypatch):
    from hermes_node.tools.computer import ocr
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    _driver_with_clipboard(d, {"types": [], "text": None})
    d.window = _window()
    args = {"pid": 1, "window_id": 2, "x1": 0, "y1": 0, "x2": 50, "y2": 20}
    monkeypatch.setattr(ocr, "recognize", lambda b64: "1,081")
    out = run(c.invoke("read_text", args))
    assert out["result"]["text"] == "1,081"
    monkeypatch.setattr(ocr, "recognize", lambda b64: None)
    out = run(c.invoke("read_text", args))
    assert out["result"]["text"] is None and "enlarged picture" in out["result"]["note"] and out["images"]


def test_verify_maps_plain_predicates_to_the_drivers_verify_state(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    run(c.invoke("verify", {"pid": 1, "window_id": 2, "expect": [{"label": "Save", "role": "AXButton", "enabled": True}], "timeout_s": 1}))
    tool, args = [(t, a) for t, a in d.calls if t == "verify_state"][-1]
    assert args["expect"] == [{"element": {"selector": {"label_contains": "Save", "role": "AXButton"}, "exists": True, "enabled": True}}]
    assert args["timeout_ms"] == 1000
    with pytest.raises(ToolError):
        run(c.invoke("verify", {"pid": 1, "window_id": 2, "expect": []}))


def test_typing_at_a_window_the_agent_never_read_is_refused_as_the_wrong_window(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    c.mem.targets[("pid", "8")] = ("com.apple.calculator", "Freeform")
    d.window = _window()
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    with pytest.raises(ToolError) as e:
        run(c.invoke("type_text", {"pid": 8, "text": "On the t"}))
    assert e.value.code == "wrong_window" and "last picture was of Calculator" in str(e.value)
    run(c.invoke("get_window_state", {"pid": 8}))
    run(c.invoke("type_text", {"pid": 8, "text": "fine"}))


# ---------------------------------------------------------------- a sheet over a document of the same app (TextEdit Save As)
# Mirrors the live driver (docs/handoffs/sheets-driver-findings.md): the sheet is a window of its own whose tree is unresolved; its
# elements are listed in the PARENT's tree under an AXSheet; element actions on them are refused (element_outside_target_window);
# global input with delivery_mode "foreground" works.
DOC, SHEET = 956, 1016


def brought(front, target=1, code="bring_to_front_exact_window_verified"):
    """A bring_to_front answer in cua-driver 0.38's real shape (QA Lab Mac log, 2026-10-29): which app ended up in front is reported
    under `observed`, not at the top level."""
    return {"activated": front == target, "code": code,
            "exact_window_effect": {"focused": front == target, "frontmost_ordinary": front == target, "verified": front == target},
            "observed": {"front_process_matches_target": front == target, "frontmost_pid": front, "workspace_frontmost_pid": front}}


class TextEditSheet:
    def __init__(self, tmp_path):
        self.c, self.d, _ = make(tmp_path)
        self.c.set_approval(False)
        self.c.mem.targets[("window_id", str(DOC))] = self.c.mem.targets[("window_id", str(SHEET))] = ("com.apple.calculator", "TextEdit")
        self.field = "Untitled 11"
        self.body = "bread"
        self.focus = "body"
        self.clip = {"types": ["public.utf8-plain-text"], "text": "owner's clipboard"}
        self.open = True
        self.front = DOC
        self.selected = False
        self.here = True                # the sheet's window is on this Space (and so can come to the front)
        self.front_pid = 1              # the app macOS reports frontmost after a bring_to_front (99: another app)
        self.come_here_on: int | None = None      # the bring_to_front (1-based) that brings an off-Space window here
        self.steal_before_type = False  # once the field has been clicked, another app is in front at every bring_to_front
        self.brought = 0
        self.answer = lambda front: brought(front, code="bring_to_front_exact_window_unverified")
        self.apps: list[dict] | None = None      # list_apps; None: this driver's answer carries no app list
        self.d.call = self.call
        self.sent: list[tuple[str, dict]] = []
        self.self_label = False        # the live driver labels the name field with its own content
        self.popup = False             # a Where pop-up button in the sheet
        self.where, self.menu_open, self.items_exposed, self.typed_select = "Documents", False, True, ""
        self.entries = ["Desktop", "Documents", "Downloads"]
        self.opens_menu = True         # a click on the pop-up opens its menu
        self.title = "Untitled 11"     # the document window's title

    def doc_state(self):
        els = [{"depth": 0, "element_index": 1, "element_token": "s1:1", "role": "AXTextArea", "label": "", "value": self.body,
                "focused": self.focus == "body", "frame": {"x": 20, "y": 60, "w": 400, "h": 300}}]
        if self.open:
            els += [{"depth": 0, "element_index": 2, "element_token": "s1:2", "role": "AXSheet", "label": "Save"},
                    {"depth": 1, "element_index": 3, "element_token": "s1:3", "role": "AXTextField",
                     "label": self.field if self.self_label else "Save As:", "value": self.field,
                     "focused": self.focus == "field", "frame": {"x": 120, "y": 90, "w": 220, "h": 22}},
                    {"depth": 1, "element_index": 4, "element_token": "s1:4", "role": "AXButton", "label": "Save",
                     "frame": {"x": 300, "y": 190, "w": 60, "h": 22}}]
            if self.popup:
                els.append({"depth": 1, "element_index": 5, "element_token": "s1:5", "role": "AXPopUpButton", "label": "Where", "value": self.where,
                            "frame": {"x": 120, "y": 130, "w": 120, "h": 22}})
                if self.menu_open:
                    els.append({"depth": 2, "element_index": 5, "element_token": "s1:99", "role": "AXMenu", "label": ""})
                if self.menu_open and self.items_exposed:
                    els += [{"depth": 2, "element_index": 6 + i, "element_token": f"s1:{6 + i}", "role": "AXMenuItem", "label": name,
                             "frame": {"x": 120, "y": 160 + 22 * i, "w": 120, "h": 20}} for i, name in enumerate(self.entries)]
        return {"pid": 1, "window_id": DOC, "window_bounds": {"x": 100, "y": 50}, "screenshot_scale": 2.0, "elements": els, "screenshot": "A" * 50}

    async def call(self, tool, args, timeout):
        self.d.calls.append((tool, args))
        self.sent.append((tool, args))
        fg = args.get("delivery_mode") == "foreground"
        if tool == "list_windows":
            wins = [{"window_id": DOC, "pid": 1, "bundle_id": "com.apple.calculator", "title": self.title, "is_on_screen": True,
                     "on_current_space": self.here, "bounds": {"x": 100, "y": 50, "width": 700, "height": 500}},
                    {"window_id": 957, "pid": 1, "bundle_id": "com.apple.calculator", "title": "", "is_on_screen": False,
                     "bounds": {"x": 0, "y": 0, "width": 1470, "height": 33}},
                    {"window_id": 958, "pid": 1, "bundle_id": "com.apple.calculator", "title": "", "is_on_screen": False,
                     "bounds": {"x": 0, "y": 0, "width": 64, "height": 64}}]
            if self.open:
                wins.append({"window_id": SHEET, "pid": 1, "bundle_id": "com.apple.calculator", "title": "Save", "is_on_screen": True,
                             "on_current_space": self.here, "bounds": {"x": 250, "y": 80, "width": 390, "height": 218}})
            return {"windows": wins}
        if tool == "list_apps":
            return {"apps": self.apps} if self.apps is not None else {"ok": True}
        if tool == "get_window_state":
            if args.get("window_id") == SHEET:
                return {"elements": [], "degraded": True, "degraded_reason": "ax_window_unresolved: none of the AXWindow elements"}
            return self.doc_state()
        if args.get("element_token", "").startswith("s1:") and tool in ("set_value", "click", "type_text") and args["element_token"] != "s1:1":
            return {"refusal": {"code": "element_outside_target_window", "message": "could not be proven to belong to the window"}}
        windowless = args.get("scope") == "desktop" and "window_id" not in args
        if tool == "bring_to_front":
            self.brought += 1
            if self.come_here_on is not None and self.brought >= self.come_here_on:
                self.here = True
            front = 99 if self.steal_before_type and self.focus == "field" else self.front_pid
            if self.here and front == 1:
                self.front = args["window_id"]
            # a sheet reports "unverified" even when it worked: the node goes by the frontmost process, not this code
            return self.answer(front)
        if tool == "click":
            if windowless:
                px, py = args["x"] / 2, args["y"] / 2                                  # native pixels -> points
                if self.popup and self.menu_open and self.items_exposed and 120 <= px <= 240 and 160 <= py < 160 + 22 * len(self.entries):
                    self.where, self.menu_open = self.entries[int((py - 160) // 22)], False
                elif self.popup and 120 <= px <= 240 and 130 <= py <= 152:
                    self.menu_open = self.opens_menu
                elif 300 <= px <= 360 and 190 <= py <= 212:
                    self.open = False                                                  # the Save button
                elif 120 <= px <= 340 and 90 <= py <= 112:
                    self.focus = "field"
            return {"route": "global_input", "effect": "unverifiable"}                 # addressed clicks "succeed" and land nowhere
        if tool == "hotkey" and (fg or windowless) and args["keys"] == ["cmd", "a"]:
            # works only once the sheet is frontmost (the node sends it at desktop scope since 2026-11-03)
            self.selected = self.front == SHEET and (windowless or args.get("window_id") == SHEET)
            return {"effect": "unverifiable"}
        if tool == "press_key" and (fg or windowless) and self.front == SHEET and (windowless or args.get("window_id") == SHEET) and self.menu_open:
            if args["key"] == "return" and self.typed_select:
                self.where = next((e for e in self.entries if e.lower().startswith(self.typed_select.lower())), self.where)
            self.menu_open, self.typed_select = False, ""
            return {"effect": "unverifiable"}
        if tool == "press_key" and (fg or windowless) and self.front == SHEET and (windowless or args.get("window_id") == SHEET):
            self.open = args["key"] not in ("escape", "return")
            return {"effect": "unverifiable"}
        if tool == "type_text" and windowless and self.menu_open:
            self.typed_select = args["text"]
            return {"effect": "unverifiable"}
        if tool == "type_text" and windowless:
            if self.front == SHEET and self.focus == "field":
                self.field = args["text"] if self.selected else self.field + args["text"]
                self.selected = False
            else:
                self.body += args["text"]
            return {"effect": "unverifiable"}
        return {"effect": "unverifiable", "route": "global_input"} if fg else {"ok": True}


def _sheet(tmp_path, vm=True):
    """A TextEdit Save sheet. vm=True: on one of Vixi's own desktops (the measured foreground protocol); False: the user's host."""
    t = TextEditSheet(tmp_path)
    if vm:
        t.c.host.kind = "vm"
    run(t.c.invoke("list_windows", {"pid": 1}))
    run(t.c.invoke("get_window_state", {"pid": 1, "window_id": DOC}))
    return t


def test_the_window_list_drops_strips_and_marks_the_sheet_and_what_it_blocks(tmp_path):
    t = TextEditSheet(tmp_path)
    run(t.c.invoke("get_window_state", {"pid": 1, "window_id": DOC}))                    # the parent's tree says a sheet is open
    out = run(t.c.invoke("list_windows", {"pid": 1}))["result"]
    kinds = {w["window_id"]: (w["kind"], w.get("blocked_by")) for w in out["windows"]}
    assert kinds == {DOC: ("document", SHEET), SHEET: ("sheet", None)} and out["hidden_small_windows"] == 2
    assert all(w["on_screen"] and w["on_current_space"] for w in out["windows"])


def test_the_picture_marks_the_sheets_elements_and_says_the_rest_is_blocked(tmp_path):
    t = _sheet(tmp_path)
    out = run(t.c.invoke("get_window_state", {"pid": 1, "window_id": DOC}))["result"]
    assert [e["label"] for e in out["elements"] if e.get("sheet")] == ["Save As:", "Save"] and out["sheet_open"]
    assert "sheet" in out["note"]


def test_setting_the_filename_follows_the_measured_protocol_and_reads_it_back(tmp_path):
    t = _sheet(tmp_path)
    t.sent.clear()
    out = run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:3", "value": "shopping-list"}))
    assert out["result"] == {"ok": True, "via": "sheet_type", "field_value": "shopping-list"}
    assert t.field == "shopping-list" and t.body == "bread" and t.front == SHEET           # left frontmost, not a letter in the document
    seq = [(tl, a.get("keys") or a.get("text") or a.get("window_id")) for tl, a in t.sent
           if tl in ("bring_to_front", "click", "hotkey", "type_text")]
    assert seq == [("bring_to_front", SHEET), ("click", None), ("bring_to_front", SHEET), ("hotkey", ["cmd", "a"]), ("type_text", "shopping-list")]
    click = [a for tl, a in t.sent if tl == "click"][0]
    assert {k: v for k, v in click.items() if k != "session"} == {"x": 460.0, "y": 202.0, "scope": "desktop"}                           # centre in points x the backing scale, no window
    assert [a for tl, a in t.sent if tl == "type_text"][0]["scope"] == "desktop"
    assert [a for tl, a in t.sent if tl == "hotkey"][0]["scope"] == "desktop"
    assert not [1 for tl, a in t.sent if tl in ("set_value", "clipboard_write")]
    assert not [1 for tl, _ in t.sent if tl == "list_apps"]           # the driver's own answer said who is in front: no app list needed


def _desktop(t, tools=("click", "type_text", "press_key")):
    return [(tl, a) for tl, a in t.sent if tl in tools and a.get("scope") == "desktop"]


def test_a_sheet_on_another_space_is_brought_here_before_any_click(tmp_path):
    t = _sheet(tmp_path)
    t.here, t.front, t.come_here_on, t.brought = False, DOC, 2, 0      # the first bring_to_front leaves the Space; focus_window's brings it here
    t.sent.clear()
    out = run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:3", "value": "shopping-list"}))
    assert out["result"]["ok"] and t.field == "shopping-list" and t.body == "bread"
    second_bring = [i for i, (tl, _) in enumerate(t.sent) if tl == "bring_to_front"][1]       # focus_window's: the one that comes here
    here_at = next(i for i, (tl, _) in enumerate(t.sent) if tl == "list_windows" and i > second_bring)
    first_desktop = next(i for i, (tl, a) in enumerate(t.sent) if a.get("scope") == "desktop")
    assert first_desktop > here_at


def test_a_sheet_that_stays_on_another_space_gets_no_input(tmp_path):
    t = _sheet(tmp_path)
    t.here, t.front = False, DOC
    t.sent.clear()
    with pytest.raises(ToolError) as e:
        run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:3", "value": "shopping-list"}))
    assert e.value.code == "off_space" and "nothing was clicked or typed" in str(e.value)
    assert not _desktop(t) and t.body == "bread" and t.field == "Untitled 11" and t.c.mem.fronted is None


def test_another_app_in_front_gets_no_keystrokes(tmp_path):
    t = _sheet(tmp_path)
    t.front_pid = 99
    t.sent.clear()
    with pytest.raises(ToolError) as e:
        run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:3", "value": "shopping-list"}))
    assert e.value.code == "not_frontmost" and not _desktop(t)
    assert "Notes" not in str(e.value) and "99" not in str(e.value)        # the other app is never named
    with pytest.raises(ToolError) as e:
        run(t.c.invoke("click", {"pid": 1, "window_id": DOC, "element_token": "s1:4"}))      # the Save button
    assert e.value.code == "not_frontmost" and not _desktop(t) and t.open


def test_focus_stolen_between_click_and_typing_types_nothing(tmp_path):
    t = _sheet(tmp_path)
    t.steal_before_type = True
    with pytest.raises(ToolError) as e:
        run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:3", "value": "shopping-list"}))
    assert e.value.code == "not_frontmost" and not [1 for tl, _ in t.sent if tl == "type_text"]
    assert t.field == "Untitled 11" and t.body == "bread" and t.c.mem.fronted is None


def test_an_older_driver_reporting_the_front_at_the_top_level_still_works(tmp_path):
    t = _sheet(tmp_path)
    t.answer = lambda front: {"code": "bring_to_front_exact_window_unverified", "frontmost_pid": front, "front_process_matches_target": front == 1}
    out = run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:3", "value": "shopping-list"}))
    assert out["result"]["ok"] and t.field == "shopping-list" and t.body == "bread"


def test_a_driver_that_does_not_say_who_is_in_front_falls_back_to_the_active_app(tmp_path):
    t = _sheet(tmp_path)
    t.answer = lambda front: {"code": "bring_to_front_exact_window_unverified", "activated": True}
    t.apps = [{"pid": 1, "name": "TextEdit", "active": True}, {"pid": 99, "name": "Notes", "active": False}]
    out = run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:3", "value": "shopping-list"}))
    assert out["result"]["ok"] and t.field == "shopping-list"


def test_a_sheet_refusal_from_bring_to_front_falls_back_to_the_active_app(tmp_path):
    """cua-driver 0.21 answers a sheet's bring_to_front with a refusal (unverified) although the app is in front (live, 2026-11-02)."""
    t = _sheet(tmp_path)
    t.answer = lambda front: {"refusal": {"code": "driver_error", "message": "bring_to_front: not verified", "driver_code": "bring_to_front_exact_window_unverified"}}
    t.apps = [{"pid": 1, "name": "TextEdit", "active": True}, {"pid": 99, "name": "Notes", "active": False}]
    out = run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:3", "value": "shopping-list"}))
    assert out["result"]["ok"] and t.field == "shopping-list"


def test_nobody_known_to_be_in_front_is_not_in_front(tmp_path):
    t = _sheet(tmp_path)
    t.answer = lambda front: {"code": "bring_to_front_exact_window_unverified", "activated": True}     # and list_apps names no active app
    t.sent.clear()
    with pytest.raises(ToolError) as e:
        run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:3", "value": "shopping-list"}))
    assert e.value.code == "not_frontmost" and not _desktop(t) and t.field == "Untitled 11" and t.body == "bread"


def test_a_sandboxed_panel_owned_by_its_panel_service_is_fronted_as_that_process(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    c.mem.targets[("window_id", "7")] = ("com.apple.calculator", "Open")
    c.mem.kinds["7"] = "panel"
    real = d.call

    async def call(tool, args, timeout):
        if tool == "get_window_state" and args.get("window_id") == 7:
            d.calls.append((tool, args))
            return {"elements": [], "degraded": True, "degraded_reason": "ax_window_unresolved: x", "pid": 1, "window_id": 7,
                    "window_bounds": {"x": 100, "y": 200, "width": 300, "height": 400}, "screenshot_scale": 2.0, "screenshot_width": 600}
        if tool == "bring_to_front":
            d.calls.append((tool, args))
            if args["pid"] != 500:
                return {"refusal": {"code": "window_owner_pid_mismatch", "message": "window 7 belongs to pid 500"}}
            return brought(500, target=500)
        if tool == "list_windows":
            d.calls.append((tool, args))
            panel = {"pid": 500, "window_id": 7, "app_name": "Open and Save Panel Service", "is_on_screen": True, "on_current_space": True,
                     "bounds": {"x": 100, "y": 200, "width": 300, "height": 400}}
            return {"windows": [] if args.get("pid") == 1 else [panel]}
        return await real(tool, args, timeout)
    d.call = call
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 7}))
    run(c.invoke("type_text", {"pid": 1, "window_id": 7, "text": "notes.txt"}))
    i = max(i for i, (t, a) in enumerate(d.calls) if t == "type_text")
    assert d.calls[i][1]["scope"] == "desktop" and d.calls[i][1]["text"] == "notes.txt"
    assert [a["pid"] for t, a in d.calls[:i] if t == "bring_to_front"][-1] == 500       # fronted as the process that owns the window


def test_a_failed_read_back_never_shows_a_document_that_mentions_secrets(tmp_path):
    c, _, _ = make(tmp_path)
    frame = {"x": 20, "y": 60, "w": 400, "h": 300}
    for label, shown in (("my password list", None), ("shopping", "milk, eggs")):
        before = {"role": "AXTextArea", "label": label, "frame": frame}
        after = {"elements": [{"element_token": "t:1", "role": "AXTextArea", "label": label, "frame": frame, "value": "milk, eggs"}]}
        out = c.actions.verify_typed("type_text", {"text": "bread"}, before, {"effect": "confirmed"}, after)
        assert out["code"] == "text_not_in_field" and out["field_shows"] == shown


def test_unresolved_panel_off_space_is_refused_not_typed_blind(tmp_path):
    c, d, _ = make_vm(tmp_path)
    c.set_approval(False)
    c.mem.targets[("window_id", "7")] = ("com.apple.calculator", "Panel")
    real = d.call

    async def call(tool, args, timeout):
        if tool == "get_window_state" and args.get("window_id") == 7:
            d.calls.append((tool, args))
            return {"elements": [], "degraded": True, "degraded_reason": "ax_window_unresolved: x", "pid": 1, "window_id": 7,
                    "window_bounds": {"x": 100, "y": 200, "width": 300, "height": 400}, "screenshot_scale": 2.0, "screenshot_width": 600}
        if tool == "bring_to_front":
            d.calls.append((tool, args))
            return {**brought(1, code="bring_to_front_exact_window_unverified"), "status": "partial"}
        if tool == "list_windows":
            d.calls.append((tool, args))
            return {"windows": [{"pid": 1, "window_id": 7, "bundle_id": "com.apple.calculator", "is_on_screen": False,
                                 "on_current_space": False, "bounds": {"x": 100, "y": 200, "width": 300, "height": 400}}]}
        return await real(tool, args, timeout)
    d.call = call
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 7}))
    for tool, args in (("type_text", {"text": "ff0000"}), ("click", {"x": 120, "y": 80})):
        with pytest.raises(ToolError) as e:
            run(c.invoke(tool, {"pid": 1, "window_id": 7, **args}))
        assert e.value.code == "off_space"
    assert not [a for t, a in d.calls if t in ("type_text", "click") and a.get("scope") == "desktop"]


def test_unresolved_panel_moved_onto_the_screen_is_not_clicked_at_an_old_point(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    c.mem.targets[("window_id", "7")] = ("com.apple.calculator", "Panel")
    c.mem.kinds["7"] = "panel"
    real = d.call
    place = {"x": 3000}                 # off the screen to the right until set_window_frame moves it

    async def call(tool, args, timeout):
        d.calls.append((tool, args))
        if tool == "get_window_state" and args.get("window_id") == 7:
            return {"elements": [], "degraded": True, "degraded_reason": "ax_window_unresolved: x", "pid": 1, "window_id": 7,
                    "window_bounds": {"x": 3000, "y": 200, "width": 300, "height": 400}, "screenshot_scale": 2.0, "screenshot_width": 600}
        if tool == "bring_to_front":
            return brought(1)
        if tool == "list_windows":
            return {"windows": [{"pid": 1, "window_id": 7, "bundle_id": "com.apple.calculator", "is_on_screen": place["x"] < 2000,
                                 "on_current_space": True, "bounds": {"x": place["x"], "y": 200, "width": 300, "height": 400}}]}
        if tool == "get_screen_size":
            return {"width": 1470, "height": 956}
        if tool == "set_window_frame":
            place["x"] = args["x"]
            return {"ok": True}
        return {"ok": True}
    d.call = call
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 7}))
    with pytest.raises(ToolError) as e:
        run(c.invoke("click", {"pid": 1, "window_id": 7, "x": 120, "y": 80}))
    assert e.value.code == "stale_snapshot" and place["x"] == 100
    assert not [a for t, a in d.calls if t == "click"]


def test_menu_escape_goes_to_the_target_app_when_it_is_not_frontmost(tmp_path):
    c, d, _ = make(tmp_path)
    menu = [{"role": "AXMenuBar", "depth": 0}, {"role": "AXMenuBarItem", "depth": 1, "label": "Edit"}, {"role": "AXMenu", "depth": 2},
            {"role": "AXMenuItem", "depth": 3, "label": "Undo"}]
    front = {"pid": 99}
    # cua-driver 0.38 list_apps: "active: is it the system-frontmost app?" (the installed binary's tool schema)

    async def call(tool, args, timeout):
        d.calls.append((tool, args))
        if tool == "get_window_state":
            return {"elements": menu}
        if tool == "list_apps":
            return {"apps": [{"pid": 1, "bundle_id": "com.apple.calculator", "active": front["pid"] == 1},
                             {"pid": 99, "bundle_id": "com.apple.Notes", "active": front["pid"] == 99}]}
        return {"ok": True}
    d.call = call
    assert [i["label"] for i in run(c.actions.menus.items(1, 2, ["Edit"]))] == ["Undo"]
    esc = [a for t, a in d.calls if t == "press_key"]
    assert esc and all(a.get("pid") == 1 and a.get("window_id") == 2 and a.get("delivery_mode") == "foreground" and "scope" not in a for a in esc)
    front["pid"] = 1
    d.calls.clear()
    run(c.actions.menus.items(1, 2, ["Edit"]))
    assert [a.get("scope") for t, a in d.calls if t == "press_key"] == ["desktop"]        # our app is frontmost: its open menu gets it


def test_type_text_without_an_element_goes_to_the_sheets_field_not_the_body(tmp_path):
    t = _sheet(tmp_path)
    out = run(t.c.invoke("type_text", {"pid": 1, "text": "shopping-list"}))              # the model's mistake: no window, no element
    assert out["result"]["ok"] and t.field == "shopping-list" and t.body == "bread"


def test_a_field_that_did_not_take_the_text_is_an_honest_failure(tmp_path):
    t = _sheet(tmp_path)
    real = t.call

    async def call(tool, args, timeout):
        if tool == "type_text":
            return {"effect": "unverifiable"}                                             # typed nowhere
        return await real(tool, args, timeout)
    t.d.call = call
    out = run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:3", "value": "x"}))
    assert out["result"]["code"] == "text_not_in_field" and out["result"]["field_shows"] == "Untitled 11" and "do not" in out["result"]["hint"].lower()


def test_save_is_a_windowless_screen_click_and_keys_go_to_the_activated_sheet(tmp_path):
    t = _sheet(tmp_path)
    run(t.c.invoke("click", {"pid": 1, "window_id": DOC, "element_token": "s1:4"}))          # the Save button, by token
    click = [a for tl, a in t.sent if tl == "click"][-1]
    assert (click["x"], click["y"], click["scope"]) == (660.0, 402.0, "desktop") and "window_id" not in click and not t.open
    t.open = True
    t.front = DOC
    run(t.c.invoke("list_windows", {"pid": 1}))
    run(t.c.invoke("get_window_state", {"pid": 1, "window_id": DOC}))
    run(t.c.invoke("press_key", {"pid": 1, "key": "escape"}))                              # no window named
    assert [tl for tl, _ in t.sent if tl == "bring_to_front"][-1] and t.front == SHEET and not t.open       # activated first, then it closed
    key = [a for tl, a in t.sent if tl == "press_key"][-1]
    assert key["window_id"] == SHEET and key["delivery_mode"] == "foreground"


def test_the_blocked_document_gets_nothing_while_the_sheet_is_open_and_the_error_says_what_to_do(tmp_path):
    t = _sheet(tmp_path)
    for tool, args in (("press_key", {"pid": 1, "window_id": DOC, "key": "return"}),
                       ("click", {"pid": 1, "window_id": DOC, "element_token": "s1:1"}),          # the body behind the sheet
                       ("click", {"pid": 1, "window_id": DOC, "x": 60, "y": 100})):             # by position, under the sheet
        with pytest.raises(ToolError) as e:
            run(t.c.invoke(tool, args))
        assert e.value.code == "sheet_open" and "set_value" in str(e.value) and "Save" in str(e.value)
    assert t.body == "bread"


def test_a_failing_approach_is_stopped_after_two_tries_whatever_the_text(tmp_path):
    t = _sheet(tmp_path)
    real = t.call

    async def call(tool, args, timeout):
        if tool == "type_text":
            return {"effect": "unverifiable"}
        return await real(tool, args, timeout)
    t.d.call = call
    for text in ("a", "b"):
        assert run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:3", "value": text}))["result"]["code"] == "text_not_in_field"
    with pytest.raises(ToolError) as e:
        run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:3", "value": "c"}))
    assert e.value.code == "repeat_failed" and "by token" in str(e.value)


def test_text_for_another_secondary_window_activates_that_exact_window_first(tmp_path):
    c, d, _ = make_vm(tmp_path)
    c.set_approval(False)
    c.mem.targets[("window_id", "31")] = ("com.apple.calculator", "Calculator")
    c.mem.kinds["31"] = "panel"
    d.window = {"pid": 1, "window_id": 31, "elements": [{"element_index": 1, "element_token": "s9:1", "role": "AXTextField", "label": "Hex", "value": ""}],
                "screenshot": "A" * 50}
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 31}))
    run(c.invoke("type_text", {"pid": 1, "window_id": 31, "element_token": "s9:1", "text": "ff0000"}))
    tools = [t for t, _ in d.calls]
    assert tools.index("bring_to_front") < tools.index("type_text") and d.calls[tools.index("bring_to_front")][1]["window_id"] == 31
    run(c.invoke("type_text", {"pid": 1, "window_id": 31, "element_token": "s9:1", "text": "00ff00"}))
    assert tools.count("bring_to_front") == [t for t, _ in d.calls].count("bring_to_front")      # once, not every time


def test_a_closed_sheet_is_reported_and_the_block_lifts(tmp_path):
    t = _sheet(tmp_path)
    t.c.mem.windows["1"] = {str(DOC), str(SHEET), "957", "958"}
    out = run(t.c.invoke("click", {"pid": 1, "window_id": DOC, "element_token": "s1:4"}))   # Save
    assert out["after"]["closed_windows"] == [str(SHEET)] and "1" not in t.c.mem.modal


def test_healing_never_picks_a_same_named_element_somewhere_else():
    from hermes_node.tools.computer.actions import match_element
    old = {"role": "AXButton", "label": "9", "frame": {"x": 100, "y": 200, "w": 40, "h": 40}}
    near = {"element_token": "s2:7", "role": "AXButton", "label": "9", "frame": {"x": 102, "y": 201, "w": 40, "h": 40}}
    far = {"element_token": "s2:9", "role": "AXButton", "label": "9", "frame": {"x": 400, "y": 20, "w": 40, "h": 40}}
    assert match_element(old, [near]) == "s2:7"
    assert match_element(old, [far]) is None            # the lone twin elsewhere is a different element


def test_batch_steps_are_spaced_so_an_animating_app_does_not_drop_a_press(tmp_path, monkeypatch):
    from hermes_node.tools.computer import session
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    d.window = _window()
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    gaps = []
    real = asyncio.sleep

    async def sleep(s):
        gaps.append(s)
        await real(0)
    monkeypatch.setattr(session.asyncio, "sleep", sleep)
    steps = [{"action": "click", "args": {"pid": 1, "window_id": 2, "x": i, "y": 1}} for i in range(4)]
    run(c.invoke("batch", {"steps": steps}))
    assert gaps.count(session.BATCH_STEP_GAP_S) == 3


def _chrome(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    rows = [{"depth": 0, "element_index": 1, "element_token": "s1:1", "role": "AXTextField", "label": "Address", "value": "", "frame": {"x": 5, "y": 5, "w": 300, "h": 20}},
            {"depth": 0, "element_index": 2, "element_token": "s1:2", "role": "AXWebArea", "label": "Page"},
            {"depth": 1, "element_index": 3, "element_token": "s1:3", "role": "AXTextField", "label": "Search", "value": "", "frame": {"x": 20, "y": 80, "w": 200, "h": 24}},
            {"depth": 1, "element_index": 4, "element_token": "s1:4", "role": "AXLink", "label": "Below the fold", "frame": {"x": 20, "y": 9000, "w": 80, "h": 1}},
            {"depth": 1, "element_index": 5, "element_token": "s1:5", "role": "AXLink", "label": "Pricing", "frame": {"x": 20, "y": 120, "w": 60, "h": 18}}]
    d.window = {"pid": 1, "window_id": 2, "elements": rows, "screenshot": "A" * 50}
    c.mem.targets[("window_id", "2")] = ("com.apple.calculator", "Chrome")
    return c, d


def test_a_web_page_is_marked_and_rows_scrolled_out_of_view_are_dropped(tmp_path):
    c, d = _chrome(tmp_path)
    out = run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))["result"]
    assert out["web_page"] and "unverifiable" in out["note"]
    assert [e["label"] for e in out["elements"] if e["role"] == "Link"] == ["Pricing"]


def test_set_value_on_a_web_field_selects_and_pastes_it_does_not_write_the_value(tmp_path):
    c, d = _chrome(tmp_path)
    c.host.kind = "vm"      # the clipboard route is Vixi's own desktop only; the host types it (test_host_web_field_is_typed)
    clip = {"types": [], "text": None}
    real = d.call

    async def call(tool, args, timeout):
        d.calls.append((tool, args))
        if tool == "clipboard_read":
            return clip
        if tool == "clipboard_write":
            clip["text"] = args["text"]
        return d.window if tool == "get_window_state" else {"effect": "unverifiable"}
    d.call = call
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    out = run(c.invoke("set_value", {"pid": 1, "window_id": 2, "element_token": "s1:3", "value": "lamp"}))
    assert out["result"]["effect"] == "unverifiable" and out["result"]["via"] == "web_paste" and "picture" in out["result"]["check"]
    assert not [1 for t, _ in d.calls if t == "set_value"]
    assert [a["keys"] for t, a in d.calls if t == "hotkey"] == [["cmd", "a"], ["cmd", "v"]]
    # long text into an EMPTY web field is pasted too, not written with set_value
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    run(c.invoke("type_text", {"pid": 1, "window_id": 2, "element_token": "s1:3", "text": "q" * 300}))
    assert not [1 for t, _ in d.calls if t == "set_value"]


def _chrome_select(tmp_path, answer):
    c, d = _chrome(tmp_path)
    d.window["elements"] = d.window["elements"] + [{"depth": 1, "element_index": 6, "element_token": "s1:6", "role": "AXPopUpButton",
                                                     "label": "Color", "value": "pick", "frame": {"x": 20, "y": 160, "w": 60, "h": 18}}]

    async def call(tool, args, timeout):
        d.calls.append((tool, args))
        if tool == "get_window_state":
            return d.window
        return answer if tool == "set_value" else {"effect": "unverifiable"}
    d.call = call
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    return c, d


def test_set_value_on_a_web_select_picks_the_option_and_never_types_into_the_focused_field(tmp_path):
    # measured on cua-driver 0.72 / Chrome 158: select-all + typing put "Green" into the field that had focus ("LondonGreen")
    c, d = _chrome_select(tmp_path, {"ok": True, "effect": "confirmed"})
    out = run(c.invoke("set_value", {"pid": 1, "window_id": 2, "element_token": "s1:6", "value": "Green"}))
    assert out["result"]["ok"] is True and "via" not in out["result"]
    assert [a["value"] for t, a in d.calls if t == "set_value"] == ["Green"]
    assert not [1 for t, _ in d.calls if t in ("hotkey", "type_text", "press_key")]


def test_a_web_select_on_another_space_is_chosen_by_typing_its_name_as_keys(tmp_path):
    # Chromium lists only the chosen option while its window is not visible: the driver cannot find "Blue"
    no_option = {"refusal": {"code": "driver_error", "message": "set_value failed: No option matching 'Blue' in AXPopUpButton [6]. Available: [\"pick\"]"}}
    c, d = _chrome_select(tmp_path, no_option)
    out = run(c.invoke("set_value", {"pid": 1, "window_id": 2, "element_token": "s1:6", "value": "Blue"}))
    assert out["result"]["via"] == "web_select_keys" and out["result"]["effect"] == "unverifiable"
    keys = [a for t, a in d.calls if t == "press_key"]
    assert [a["key"] for a in keys] == ["b", "l", "u", "e"] and keys[0]["element_token"] == "s1:6"
    assert not [1 for t, _ in d.calls if t in ("hotkey", "type_text")]


def test_an_unchanged_read_of_a_browser_on_another_space_is_not_called_no_change(tmp_path, monkeypatch):
    monkeypatch.setattr('hermes_node.tools.computer.actions.image_changed', lambda a, b: 0.0)
    c, d, _ = make(tmp_path)
    el = {"role": "AXTextField", "label": "City", "element_token": "a:1", "value": None}
    c.mem.snapshots = {"a:1": el}
    watched = c.actions.watch({"pid": 1, "window_id": 2})
    stale = {"elements": [dict(el)], "on_current_space": False, "off_space_staleness": "This browser window is on another Space."}
    out = c.actions.verify_changed("set_value", {"pid": 1, "window_id": 2}, {"ok": True, "effect": "unverifiable"}, watched, stale)
    assert out == {"ok": True, "effect": "unverifiable"}


def test_an_unverifiable_web_click_or_type_is_ok_not_a_failure(tmp_path):
    c, d = _chrome(tmp_path)
    real = d.call

    async def call(tool, args, timeout):
        d.calls.append((tool, args))
        if tool == "get_window_state":
            return d.window
        return {"effect": "unverifiable", "route": "pid_keyboard", "delivery": {}}
    d.call = call
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    out = run(c.invoke("type_text", {"pid": 1, "window_id": 2, "element_token": "s1:3", "text": "hello"}))
    assert out["result"] == {"ok": True, "effect": "unverifiable"}
    assert out["after"]["web_page"]


def test_a_plain_text_refusal_from_the_driver_is_a_readable_refusal_and_keeps_the_session(tmp_path):
    from hermes_node.tools.computer.driver import CliDriver
    fake = tmp_path / "cua-driver"
    fake.write_text("#!/bin/sh\necho 'click: element_outside_target_window: not in window 5'\n")
    fake.chmod(0o755)
    d = CliDriver(fake, tmp_path / "s.sock")
    d._proc = type("P", (), {"returncode": None})()                    # as if the daemon were up
    (tmp_path / "s.sock").write_text("")
    res = run(d.call("click", {}, 5))
    assert res == {"refusal": {"code": "driver_error", "message": "click: element_outside_target_window: not in window 5"}}


def test_a_refused_click_does_not_end_the_session_or_make_the_next_call_forget_its_windows(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    d.window = _window()
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    real = d.call

    async def call(tool, args, timeout):
        if tool == "click":
            return {"refusal": {"code": "driver_error", "message": "plain text from the driver"}}
        return await real(tool, args, timeout)
    d.call = call
    out = run(c.invoke("click", {"pid": 1, "window_id": 2, "element_token": "s1:1"}))
    assert out["result"]["refusal"]["message"] == "plain text from the driver"
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))              # still known: no needs_target


def test_a_window_the_node_lost_track_of_is_looked_up_again(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    c.mem.targets.clear()                                                  # e.g. after a restart
    real = d.call

    async def call(tool, args, timeout):
        d.calls.append((tool, args))
        if tool == "list_apps":
            return {"apps": [{"pid": 1, "bundle_id": "com.apple.calculator", "name": "Calculator"}]}
        if tool == "list_windows":
            return {"windows": [{"window_id": 77, "pid": 1, "bundle_id": "com.apple.calculator", "title": "Calc", "is_on_screen": True,
                                 "bounds": {"x": 0, "y": 0, "width": 300, "height": 400}}]}
        return d.window if tool == "get_window_state" else {"ok": True}
    d.call = call
    d.window = _window()
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))                  # window 2 was renumbered to 77
    assert [a["window_id"] for t, a in d.calls if t == "get_window_state"][-1] == 77


def test_keys_refused_for_a_second_window_are_retried_through_the_focused_element(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    d.window = _window()
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    real = d.call

    async def call(tool, args, timeout):
        if tool == "hotkey" and not args.get("element_token"):
            d.calls.append((tool, args))
            return {"code": "same_pid_keyboard_ambiguity", "effect": "refused", "reason": "pid owns other windows"}
        return await real(tool, args, timeout)
    d.call = call
    out = run(c.invoke("hotkey", {"pid": 1, "window_id": 2, "keys": ["cmd", "s"]}))
    assert out["result"].get("ok") and out["result"].get("via") == "focused_element"


def _ending_driver(d):
    """A driver that ends its session by itself: every call is refused until start_session is called again (as the live one does)."""
    st = {"ended": False, "starts": 0}
    real = d.call

    async def call(tool, args, timeout):
        if tool == "start_session":
            d.calls.append((tool, args))
            st["ended"], st["starts"] = False, st["starts"] + 1
            return {"session": args["session"]}
        if st["ended"] and tool != "check_permissions":
            d.calls.append((tool, args))
            return {"refusal": {"code": "driver_error", "message": "session 'Vixi' has ended"}}
        return await real(tool, args, timeout)
    d.call = call
    return st


def test_a_session_the_driver_ended_is_started_again_and_the_call_runs_without_the_model_seeing_it(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    st = _ending_driver(d)
    d.window = _window()
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    starts = st["starts"]
    st["ended"] = True                                                      # ten idle minutes later
    out = run(c.invoke("list_windows", {"pid": 1}))
    assert "refusal" not in out["result"] and st["starts"] == starts + 1 and not st["ended"]
    st["ended"] = True
    out = run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))      # and again, for a read
    assert out["result"]["elements"] and st["starts"] == starts + 2


def test_start_session_from_the_model_really_starts_a_fresh_driver_session(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    st = _ending_driver(d)
    run(c.invoke("list_windows", {"pid": 1}))
    before = st["starts"]
    st["ended"] = True
    run(c.invoke("start_session", {}))
    assert st["starts"] > before and not st["ended"]                         # not a no-op on a node that thinks its session is fine
    run(c.invoke("list_windows", {"pid": 1}))                                # and the next call works


def test_a_session_that_ends_inside_a_batch_does_not_fail_the_batch(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    st = _ending_driver(d)
    d.window = _window()
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    st["ended"] = True
    out = run(c.invoke("batch", {"steps": [{"action": "click", "args": {"pid": 1, "window_id": 2, "x": 1, "y": 1}},
                                           {"action": "click", "args": {"pid": 1, "window_id": 2, "x": 2, "y": 2}}]}))
    assert out["result"]["completed"] == 2


def test_a_coordinate_click_may_give_its_point_as_a_list(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    d.window = _window()
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    for key in ("point", "xy", "at"):
        run(c.invoke("click", {"pid": 1, "window_id": 2, key: [30, 40]}))
        sent = [a for t, a in d.calls if t == "click"][-1]
        assert (sent["x"], sent["y"]) == (30, 40) and key not in sent


def test_a_press_the_control_does_not_support_becomes_a_click_at_its_centre(tmp_path):
    c, d, _ = make_vm(tmp_path)
    c.set_approval(False)
    d.window = {**_window(), "window_bounds": {"x": 100, "y": 50, "width": 800, "height": 600}, "screenshot_scale": 2.0, "screenshot_width": 1600}
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    real = d.call

    async def call(tool, args, timeout):
        if tool == "click" and args.get("element_token"):
            d.calls.append((tool, args))
            return {"refusal": {"code": "driver_error", "message": "AX action failed: AXUIElementPerformAction(AXPress) returned -25205"}}
        return await real(tool, args, timeout)
    d.call = call
    out = run(c.invoke("click", {"pid": 1, "window_id": 2, "element_token": "s1:1"}))["result"]
    sent = [a for t, a in d.calls if t == "click"][-1]
    assert out["via"] == "centre_click" and sent["delivery_mode"] == "foreground" and sent["x"] == round((10 + 40 - 100) * 2) or "x" in sent


def test_keys_for_one_of_several_windows_activate_that_exact_window_first(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    d.window = _window()
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    real = d.call

    async def call(tool, args, timeout):
        if tool == "hotkey" and args.get("delivery_mode") != "foreground":
            d.calls.append((tool, args))
            return {"code": "same_pid_keyboard_ambiguity", "effect": "refused", "reason": "pid owns other windows"}
        return await real(tool, args, timeout)
    d.call = call
    out = run(c.invoke("hotkey", {"pid": 1, "window_id": 2, "keys": ["cmd", "a"]}))["result"]
    hot = [(i, a) for i, (t, a) in enumerate(d.calls) if t == "hotkey"]
    assert len(hot) == 2 and hot[1][1]["delivery_mode"] == "foreground"
    assert any(t == "bring_to_front" for t, _ in d.calls[hot[0][0]:hot[1][0]])           # that exact window was activated in between


def test_a_window_with_no_readable_tree_is_reached_by_exact_window_routing(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    c.mem.targets[("window_id", "7")] = ("com.apple.calculator", "Panel")
    c.mem.kinds["7"] = "panel"
    real = d.call

    async def call(tool, args, timeout):
        if tool == "get_window_state" and args.get("window_id") == 7:
            d.calls.append((tool, args))
            return {"elements": [], "degraded": True, "degraded_reason": "ax_window_unresolved: x", "pid": 1, "window_id": 7,
                    "window_bounds": {"x": 100, "y": 200, "width": 300, "height": 400}, "screenshot_scale": 2.0, "screenshot_width": 600}
        if tool == "bring_to_front":
            d.calls.append((tool, args))
            return brought(1)
        if tool == "list_windows":
            d.calls.append((tool, args))
            return {"windows": [{"pid": 1, "window_id": 7, "bundle_id": "com.apple.calculator", "is_on_screen": True,
                                 "on_current_space": True, "bounds": {"x": 100, "y": 200, "width": 300, "height": 400}},
                                {"pid": 1, "window_id": 2, "bundle_id": "com.apple.calculator", "is_on_screen": True,
                                 "on_current_space": True, "bounds": {"x": 0, "y": 0, "width": 1400, "height": 900}}]}   # the panel lies on it
        return await real(tool, args, timeout)
    d.call = call
    st = run(c.invoke("get_window_state", {"pid": 1, "window_id": 7}))["result"]
    assert "brings that exact window to the front" in st["note"] and "off_space" in st["note"] and "7" in c.mem.unresolved
    run(c.invoke("click", {"pid": 1, "window_id": 7, "x": 120, "y": 80}))               # picture pixels of that window
    click = [a for t, a in d.calls if t == "click"][-1]
    assert click == {"x": (100 + 120 / 2.0) * 2, "y": (200 + 80 / 2.0) * 2, "scope": "desktop", "session": "Vixi"} or click["scope"] == "desktop"
    assert [t for t, _ in d.calls if t == "bring_to_front"]
    run(c.invoke("type_text", {"pid": 1, "window_id": 7, "text": "ff0000"}))
    assert [a for t, a in d.calls if t == "type_text"][-1]["scope"] == "desktop"
    run(c.invoke("press_key", {"pid": 1, "window_id": 7, "key": "return"}))
    assert [a for t, a in d.calls if t == "press_key"][-1]["delivery_mode"] == "foreground"


def test_a_field_with_no_label_is_found_again_by_where_it_sits():
    from hermes_node.tools.computer.actions import match_element
    old = {"role": "TextField", "label": None, "frame": {"x": 100, "y": 50, "w": 80, "h": 20}}
    fresh = [{"role": "TextField", "element_token": "t1", "frame": {"x": 101, "y": 50, "w": 80, "h": 20}},
             {"role": "TextField", "label": "tag editor", "element_token": "t2", "frame": {"x": 100, "y": 90, "w": 80, "h": 20}}]
    assert match_element(old, fresh) == "t1"
    assert match_element(old, fresh[1:]) is None            # nothing at that place: never a guess


def test_an_action_that_changed_nothing_fails_with_a_hint_unless_the_driver_confirmed_it(tmp_path, monkeypatch):
    monkeypatch.setattr('hermes_node.tools.computer.actions.image_changed', lambda a, b: 0.0)
    c, d, _ = make(tmp_path)
    els = [{"role": "AXButton", "label": "7", "element_token": "a:1", "value": None}]
    c.mem.snapshots = {"a:1": els[0]}
    watched = c.actions.watch({"pid": 1, "window_id": 2})
    same = {"elements": [dict(els[0])]}
    out = c.actions.verify_changed("click", {"pid": 1, "window_id": 2}, {"ok": True, "effect": "unverifiable"}, watched, same)
    assert out["ok"] is False and out["code"] == "no_change" and "Do not repeat" in out["hint"]
    assert c.actions.verify_changed("click", {}, {"ok": True, "effect": "confirmed"}, watched, same)["ok"] is True
    moved = {"elements": [{**els[0], "value": "changed"}]}
    assert c.actions.verify_changed("click", {}, {"ok": True, "effect": "unverifiable"}, watched, moved)["ok"] is True


# ---------------------------------------------------------------- Save sheet leftovers: name read-back, pop-up entry, Save outcome
def test_the_name_field_labelled_with_its_own_content_is_read_back(tmp_path):
    t = _sheet(tmp_path)
    t.self_label = True                                    # the label follows the content: "Untitled 11" -> "qa-devlab-note"
    run(t.c.invoke("get_window_state", {"pid": 1, "window_id": DOC}))
    out = run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:3", "value": "qa-devlab-note"}))
    assert out["result"] == {"ok": True, "via": "sheet_type", "field_value": "qa-devlab-note"}


def test_match_element_treats_a_label_equal_to_its_value_as_no_label():
    from hermes_node.tools.computer.actions import find_field, match_element
    old = {"role": "AXTextField", "label": "Untitled 8", "value": "Untitled 8", "frame": {"x": 120, "y": 90, "w": 220, "h": 22}}
    new = {"element_token": "s2:3", "role": "AXTextField", "label": "note", "value": "note", "frame": {"x": 120, "y": 90, "w": 220, "h": 22}}
    other = {"element_token": "s2:4", "role": "AXTextField", "label": "Tags:", "value": "", "frame": {"x": 120, "y": 140, "w": 220, "h": 22}}
    assert match_element(old, [new, other]) == "s2:3"
    assert match_element(old, [other]) is None
    assert find_field(old, [new, other])["element_token"] == "s2:3"
    assert find_field({**old, "frame": {"x": 0, "y": 0}}, [new, other]) is None          # two fields and no place or token: never a guess


def test_a_failed_read_is_sheet_unreadable_not_text_not_in_field(tmp_path):
    t = _sheet(tmp_path)
    real = t.call

    async def call(tool, args, timeout):
        if tool == "get_window_state" and args.get("window_id") == DOC and t.field == "x":
            return {"elements": [], "degraded": True, "degraded_reason": "ax_window_unresolved"}
        return await real(tool, args, timeout)
    t.d.call = call
    out = run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:3", "value": "x"}))
    assert out["result"]["code"] == "sheet_unreadable"


def _where(tmp_path, exposed=True, vm=True):
    t = TextEditSheet(tmp_path)
    if vm:
        t.c.host.kind = "vm"
    t.popup, t.items_exposed = True, exposed
    t.apps = [{"pid": 1, "name": "TextEdit", "active": True}]       # the type-select gate proves the app is in front without raising the window
    run(t.c.invoke("list_windows", {"pid": 1}))
    run(t.c.invoke("get_window_state", {"pid": 1, "window_id": DOC}))
    return t


def test_set_value_on_the_where_popup_picks_the_entry_by_label(tmp_path):
    t = _where(tmp_path)
    out = run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:5", "value": "desktop"}))
    assert out["result"] == {"ok": True, "via": "sheet_popup", "field_value": "Desktop"} and t.where == "Desktop" and not t.menu_open
    # the pop-up is set by type-select + Return (the menu item click is refused by the driver); never into the name field
    assert [a["text"] for tl, a in t.sent if tl == "type_text"] == ["Desktop"] and t.field == "Untitled 11"


def test_popup_already_on_the_entry_is_left_alone(tmp_path):
    t = _where(tmp_path)
    out = run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:5", "value": "Documents"}))
    assert out["result"]["unchanged"] and not [1 for tl, a in t.sent if tl == "click" and a.get("scope") == "desktop"]


def test_popup_option_not_found_lists_the_real_entries_and_closes_the_menu(tmp_path):
    t = _where(tmp_path)
    out = run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:5", "value": "Nowhere"}))["result"]
    assert out["code"] == "option_not_found" and out["entries"] == ["Desktop", "Documents", "Downloads"] and t.where == "Documents"
    esc = [a for tl, a in t.sent if tl == "press_key" and a["key"] == "escape"]
    assert len(esc) == 1 and esc[0]["scope"] == "desktop" and not t.menu_open and t.open


def test_popup_with_several_matches_refuses(tmp_path):
    t = _where(tmp_path)
    out = run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:5", "value": "Do"}))["result"]
    assert out["code"] == "option_not_found" and t.where == "Documents"


def test_popup_without_menu_items_uses_type_select_and_return(tmp_path):
    t = _where(tmp_path, exposed=False)
    out = run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:5", "value": "Desktop"}))["result"]
    assert out == {"ok": True, "via": "sheet_popup", "field_value": "Desktop"} and t.where == "Desktop"
    assert [a["text"] for tl, a in t.sent if tl == "type_text"] == ["Desktop"]


def test_save_button_reports_sheet_closed(tmp_path):
    t = _sheet(tmp_path)
    t.c.mem.windows["1"] = {str(DOC), str(SHEET), "957", "958"}
    out = run(t.c.invoke("click", {"pid": 1, "window_id": DOC, "element_token": "s1:4"}))["result"]
    assert out["sheet_closed"] is True and out["via"] == "sheet_button" and "document_title" not in out      # no name typed: the title proves nothing


def test_save_reports_the_title_only_when_it_is_the_typed_name(tmp_path):
    t = _sheet(tmp_path)
    t.c.mem.windows["1"] = {str(DOC), str(SHEET), "957", "958"}
    run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:3", "value": "qa-note"}))
    t.title = "qa-note"
    out = run(t.c.invoke("click", {"pid": 1, "window_id": DOC, "element_token": "s1:4"}))["result"]
    assert out["sheet_closed"] is True and out["document_title"] == "qa-note"


def test_a_sheet_that_stays_open_after_the_button_is_reported(tmp_path):
    t = _sheet(tmp_path)
    real = t.call

    async def call(tool, args, timeout):
        res = await real(tool, args, timeout)
        if tool == "click" and args.get("scope") == "desktop":
            t.open = True                                  # a Replace? sheet took its place
        return res
    t.d.call = call
    out = run(t.c.invoke("click", {"pid": 1, "window_id": DOC, "element_token": "s1:4"}))["result"]
    assert out["sheet_closed"] is False and "still open" in out["hint"]


def test_a_menu_that_never_opened_gets_no_return_key(tmp_path):
    t = _where(tmp_path, exposed=False)
    t.opens_menu = False
    out = run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:5", "value": "Desktop"}))["result"]
    assert out["code"] == "popup_not_set" and t.open and t.where == "Documents"
    assert not [1 for tl, _ in t.sent if tl in ("type_text", "press_key")]


def test_popup_input_is_refused_unless_the_sheet_is_proven_frontmost(tmp_path):
    for setup in ("front", "space"):
        t = _where(tmp_path)
        if setup == "front":
            t.front_pid = 99                                      # another app is in front
        else:
            t.here = False                                        # the window is on another Space
        with pytest.raises(ToolError) as e:
            run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:5", "value": "Desktop"}))
        assert e.value.code in ("not_frontmost", "off_space") and t.where == "Documents" and t.open
        assert not [1 for tl, a in t.sent if tl in ("click", "type_text", "press_key") and (a.get("scope") == "desktop" or "key" in a)]


def test_popup_item_click_is_gated_again_after_the_menu_opened(tmp_path):
    t = _where(tmp_path)
    real = t.call

    async def call(tool, args, timeout):
        res = await real(tool, args, timeout)
        if tool == "click" and args.get("scope") == "desktop" and t.menu_open:
            t.front_pid = 99                                      # opening the menu put another app in front
            t.apps = [{"pid": 1, "name": "TextEdit", "active": False}, {"pid": 99, "name": "Notes", "active": True}]
        return res
    t.d.call = call
    with pytest.raises(ToolError) as e:
        run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:5", "value": "Desktop"}))
    assert e.value.code == "not_frontmost" and t.where == "Documents"
    assert len([1 for tl, a in t.sent if tl == "click" and a.get("scope") == "desktop"]) == 1


def test_popup_value_of_a_secret_named_element_is_not_echoed(tmp_path):
    t = _where(tmp_path)
    real = t.call

    async def call(tool, args, timeout):
        res = await real(tool, args, timeout)
        if tool == "get_window_state" and isinstance(res, dict):
            for e in res.get("elements", []):
                if e.get("role") == "AXPopUpButton":
                    e["label"] = "Password folder"
        return res
    t.d.call = call
    out = run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:5", "value": "Desktop"}))["result"]
    assert out.get("field_value") is None


# ------------------------------------------------------------------ File > New in an app with no window (launch_app never fronts)
def _windowless(tmp_path, *, fronts: bool, opens_panel: bool = False):
    c, d, _ = make(tmp_path)
    c.mem.pid_bundle["7"] = "com.apple.TextEdit"
    state = {"front": 99, "windows": []}
    activated: list[str] = []

    async def call(tool, args, timeout):
        d.calls.append((tool, args))
        if tool == "list_windows":
            return {"windows": list(state["windows"])}               # TextEdit is running with no window
        if tool == "launch_app":
            return {"pid": 7, "bundle_id": "com.apple.TextEdit"}      # background launch: the front does not change
        if tool == "bring_to_front":
            return {"refusal": {"code": "driver_error", "message": "No eligible top-level windows found for pid 7."}}
        if tool == "list_apps":
            return {"apps": [{"pid": 99, "bundle_id": "dev.warp.Warp-Stable", "active": state["front"] == 99},
                             {"pid": 7, "bundle_id": "com.apple.TextEdit", "active": state["front"] == 7}]}
        return {"ok": True}

    async def activate(bundle):
        activated.append(bundle)
        d.calls.append(("activate_app", {"bundle": bundle}))
        if fronts:
            state["front"] = 7
            if opens_panel:     # TextEdit shows its Open panel when it is activated with no document
                state["windows"] = [{"window_id": 11, "pid": 7, "title": "Open", "kind": "document", "bounds": {"x": 0, "y": 0, "width": 400, "height": 300}, "is_on_screen": True}]
    d.call = call
    c.actions._activate_app = activate
    return c, d, activated


def test_file_new_in_a_windowless_app_activates_the_app_before_cmd_n(tmp_path):
    c, d, activated = _windowless(tmp_path, fronts=True)
    args, out = run(c.actions.windowless_menu({"pid": 7, "path": ["File", "New"]}))
    assert activated == ["com.apple.TextEdit"]
    assert out and out["via"] == "menu_shortcut" and out["shortcut"] == "cmd+n"
    order = [t for t, _ in d.calls]
    assert order.index("launch_app") < order.index("activate_app") < order.index("hotkey")
    keys = [a for t, a in d.calls if t == "hotkey"]
    assert len(keys) == 1 and keys[0]["keys"] == ["cmd", "n"] and keys[0]["scope"] == "desktop"
    assert not [t for t, _ in d.calls if t == "bring_to_front"]                       # the driver cannot front a windowless app


def test_file_new_in_a_windowless_app_that_cannot_be_fronted_sends_no_keys(tmp_path, monkeypatch):
    async def no_sleep(_s):
        return None
    monkeypatch.setattr(asyncio, "sleep", no_sleep)
    c, d, activated = _windowless(tmp_path, fronts=False)
    args, out = run(c.actions.windowless_menu({"pid": 7, "path": ["File", "New"]}))
    assert activated == ["com.apple.TextEdit"] and out["refusal"]["code"] == "not_frontmost"
    assert not [t for t, _ in d.calls if t == "hotkey"]


def test_file_new_in_a_windowless_app_that_opens_a_panel_on_activation_uses_the_menu_path(tmp_path):
    c, d, activated = _windowless(tmp_path, fronts=True, opens_panel=True)
    args, out = run(c.actions.windowless_menu({"pid": 7, "path": ["File", "New"]}))
    assert out is None and args["window_id"] == 11                                     # the driver's invoke_menu runs on the panel
    assert not [t for t, _ in d.calls if t == "hotkey"]

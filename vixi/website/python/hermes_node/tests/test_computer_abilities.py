"""The computer-use abilities added for parity (docs/COMPUTER-PARITY.md): friendly names, keys with repeat, held keys, the two-step mouse button,
window and app control, open, clipboard, record, screenshot region and scale. All against a fake driver: nothing touches a real screen."""
import base64
import os
import json
import struct
import zlib

import pytest

from hermes_node.tools import ToolError
from hermes_node.tools.computer import abilities, manifest_text
from hermes_node.tools.computer.abilities import alias, parse_keys
from test_computer import FakeDriver, run
from test_computer import make as _make


def png(w=8, h=4) -> str:
    raw = b"".join(b"\x00" + os.urandom(3 * w) for _ in range(h))
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    data = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")
    return base64.b64encode(data).decode()


class Driver(FakeDriver):
    def __init__(self):
        super().__init__()
        self.reply: dict[str, object] = {}

    async def call(self, tool, args, timeout):
        self.calls.append((tool, args))
        if tool in self.reply:
            r = self.reply[tool]
            return r(args) if callable(r) else r
        if tool == "list_windows":
            return {"windows": [{"window_id": 2, "pid": 1, "app_name": "TextEdit", "bounds": {"x": 10, "y": 20, "width": 300, "height": 400},
                                 "is_on_screen": True}]}
        if tool == "get_window_state":
            return {"elements": [{"element_index": 1, "element_token": "s1:1", "role": "AXButton", "subrole": "AXCloseButton", "label": "close button"},
                                 {"element_index": 2, "element_token": "s1:2", "role": "AXButton", "subrole": "AXMinimizeButton", "label": "minimize button"},
                                 {"element_index": 3, "element_token": "s1:3", "role": "AXButton", "subrole": "AXZoomButton", "label": "zoom button"},
                                 {"element_index": 4, "element_token": "s1:4", "role": "AXTextField", "label": "Name", "focused": True},
                                 {"element_index": 5, "element_token": "s1:5", "role": "AXSecureTextField", "label": "Password"}],
                    "screenshot": "A" * 3000}
        return {"ok": True}


def make(tmp_path, approve=False):
    c, d, asked = _make(tmp_path, driver=Driver(), apps=("com.apple.textedit",))
    c.mem.targets[("pid", "1")] = ("com.apple.textedit", "TextEdit")
    c.mem.targets[("window_id", "2")] = ("com.apple.textedit", "TextEdit")
    c.mem.pid_bundle["1"] = "com.apple.textedit"
    c.set_approval(approve)
    return c, d, asked


def sent(d, *tools):
    return [(t, a) for t, a in d.calls if t in tools]


def read(c):
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))


# ---------------------------------------------------------------- names and keys
def test_aliases_rename_calls_and_arguments_to_the_drivers():
    assert alias("left_click", {"coordinate": [5, 6], "modifiers": "cmd+shift"}, xp=False) == ("click", {"x": 5.0, "y": 6.0, "modifier": ["cmd", "shift"]})
    assert alias("triple_click", {"x": 1, "y": 2}, xp=False) == ("click", {"x": 1, "y": 2, "count": 3})
    assert alias("middle_click", {"x": 1, "y": 2}, xp=False)[1]["button"] == "middle"
    assert alias("left_click_drag", {"start_coordinate": [1, 2], "coordinate": [3, 4], "duration": 2}, xp=False) == \
        ("drag", {"from_x": 1.0, "from_y": 2.0, "to_x": 3.0, "to_y": 4.0, "duration_ms": 2000})
    act, a = alias("drag", {"path": [[1, 2], [3, 4], [5, 6]]}, xp=False)
    assert act == "stroke" and a["points"] == [[1, 2], [3, 4], [5, 6]] and a["units"] == "px"
    assert alias("scroll", {"coordinate": [9, 9], "scroll_direction": "down", "scroll_amount": 5}, xp=False)[1] == {"x": 9.0, "y": 9.0, "direction": "down", "amount": 5}
    assert alias("secondary_action", {"element_token": "s1:1", "name": "show_menu"}, xp=False) == ("click", {"element_token": "s1:1", "action": "show_menu"})
    assert alias("undo", {"steps": 3}, xp=False) == ("key", {"keys": "cmd+z", "repeat": 3})
    assert alias("type", {"text": "x"}, xp=False)[0] == "type_text"
    assert alias("click", {"modifiers": ["alt", "control"]}, xp=False)[1]["modifier"] == ["option", "ctrl"]
    assert alias("click", {"modifier": ["super"]}, xp=True)[1]["modifier"] == ["win"]


def test_parse_keys_understands_combos_sequences_and_xdotool_names():
    assert parse_keys("cmd+shift+s", xp=False) == [["cmd", "shift", "s"]]
    assert parse_keys("Return", xp=False) == [["return"]]
    assert parse_keys("ctrl+a BackSpace Page_Down", xp=False) == [["ctrl", "a"], ["delete"], ["pagedown"]]
    assert parse_keys(["cmd", "c"], xp=False) == [["cmd", "c"]]
    assert parse_keys("super+l", xp=True) == [["win", "l"]] and parse_keys("super+l", xp=False) == [["cmd", "l"]]
    assert parse_keys("cmd++", xp=False) == [["cmd", "+"]]
    for bad in ("", "cmd+shift", "a+b"):
        with pytest.raises(ToolError) as e:
            parse_keys(bad)
        assert e.value.code == "invalid_args"


def test_key_sends_the_combo_repeated_through_the_normal_checks(tmp_path, monkeypatch):
    monkeypatch.setattr(abilities, "KEY_GAP_S", 0)
    c, d, asked = make(tmp_path)
    read(c)
    out = run(c.invoke("key", {"pid": 1, "window_id": 2, "element_index": 4, "keys": "cmd+shift+z", "repeat": 3}))
    assert [a["keys"] for _, a in sent(d, "hotkey")] == [["cmd", "shift", "z"]] * 3 and out["result"]["sent"] == 3
    run(c.invoke("key", {"pid": 1, "window_id": 2, "element_index": 4, "keys": "return"}))
    assert sent(d, "press_key")[-1][1]["key"] == "return"
    run(c.invoke("key", {"pid": 1, "window_id": 2, "element_index": 4, "keys": "cmd+a delete"}))
    assert [t for t, _ in sent(d, "hotkey", "press_key")[-2:]] == ["hotkey", "press_key"]
    with pytest.raises(ToolError) as e:
        run(c.invoke("key", {"pid": 1, "keys": "a", "repeat": 100}))
    assert e.value.code == "invalid_args"


def test_a_risky_key_still_asks_every_time_even_with_repeat(tmp_path, monkeypatch):
    monkeypatch.setattr(abilities, "KEY_GAP_S", 0)
    c, d, asked = make(tmp_path, approve=True)
    read(c)
    run(c.invoke("key", {"pid": 1, "window_id": 2, "element_index": 4, "keys": "cmd+q", "repeat": 2}))
    assert len(asked) == 2


def test_key_refuses_a_password_field_like_typing(tmp_path):
    c, d, _ = make(tmp_path)
    read(c)
    with pytest.raises(ToolError) as e:
        run(c.invoke("key", {"pid": 1, "window_id": 2, "element_token": "s1:5", "keys": "a"}))
    assert e.value.code == "secret_field"


def test_hold_key_repeats_for_the_duration_and_says_how(tmp_path, monkeypatch):
    monkeypatch.setattr(abilities, "HOLD_GAP_S", 0)
    c, d, _ = make(tmp_path)
    read(c)
    out = run(c.invoke("hold_key", {"pid": 1, "window_id": 2, "element_index": 4, "key": "down", "seconds": 0.5}))
    assert len(sent(d, "press_key")) == 5 and out["result"]["held_seconds"] == 0.5 and "repeat" in out["result"]["note"]


# ---------------------------------------------------------------- the mouse
def test_mouse_down_move_up_is_one_drag_and_nothing_is_held_between_calls(tmp_path):
    c, d, _ = make(tmp_path)
    read(c)
    n = len(d.calls)
    down = run(c.invoke("mouse_down", {"pid": 1, "window_id": 2, "x": 10, "y": 20}))
    assert down["result"]["pressed"] is False and len(d.calls) == n       # nothing reached the driver
    run(c.invoke("mouse_up", {"x": 80, "y": 90}))
    drags = sent(d, "drag")
    assert len(drags) == 1 and drags[0][1]["from_x"] == 10 and drags[0][1]["to_y"] == 90
    with pytest.raises(ToolError) as e:
        run(c.invoke("mouse_up", {}))
    assert e.value.code == "no_mouse_down"


def test_mouse_waypoints_become_a_stroke_and_a_still_press_a_click(tmp_path):
    c, d, _ = make(tmp_path)
    read(c)
    run(c.invoke("mouse_down", {"pid": 1, "window_id": 2, "x": 1, "y": 1}))
    run(c.invoke("mouse_move", {"x": 30, "y": 5}))
    run(c.invoke("mouse_up", {"x": 50, "y": 50}))
    assert len(sent(d, "drag")) == 2                                      # stroke = one drag per segment
    run(c.invoke("mouse_down", {"pid": 1, "window_id": 2, "x": 7, "y": 8, "button": "right"}))
    run(c.invoke("mouse_up", {}))
    assert sent(d, "click")[-1][1]["button"] == "right" and sent(d, "click")[-1][1]["x"] == 7


def test_mouse_move_alone_moves_only_the_agent_cursor(tmp_path):
    c, d, _ = make(tmp_path)
    read(c)
    run(c.invoke("mouse_move", {"pid": 1, "window_id": 2, "x": 12, "y": 13}))
    mv = sent(d, "move_cursor")[-1][1]
    assert mv["target"] == {"kind": "window", "pid": 1, "window_id": 2} and mv["x"] == 12 and "delivery_mode" not in mv
    assert not sent(d, "click")


def test_mouse_move_real_is_a_hand_off_and_refused_when_hand_offs_are_off(tmp_path):
    c, d, _ = make(tmp_path)
    read(c)
    c.host.mode = "never"
    with pytest.raises(ToolError) as e:
        run(c.invoke("mouse_move", {"pid": 1, "window_id": 2, "x": 12, "y": 13, "real": True}))
    assert e.value.code == "needs_own_desktop" and not [a for t, a in d.calls if t == "move_cursor" and a.get("delivery_mode")]


def test_click_with_modifiers_goes_in_front_through_the_hand_off(tmp_path):
    c, d, _ = make(tmp_path)
    read(c)
    out = run(c.invoke("click", {"pid": 1, "window_id": 2, "x": 5, "y": 6, "modifiers": "cmd+shift", "look": False}))
    call = sent(d, "click")[-1][1]
    assert call["modifier"] == ["cmd", "shift"] and call["delivery_mode"] == "foreground" and call["x"] == 5
    assert out["result"]["handoff"]["reason"].startswith("click")
    c.host.mode = "never"
    with pytest.raises(ToolError) as e:
        run(c.invoke("click", {"pid": 1, "window_id": 2, "x": 5, "y": 6, "modifiers": "cmd"}))
    assert e.value.code == "needs_own_desktop"


def test_triple_click_on_an_element_clicks_its_centre_three_times_in_the_background(tmp_path):
    c, d, _ = make(tmp_path)
    c.mem.geom = {"pid": 1, "window_id": 2, "x": 10, "y": 20, "w": 300, "h": 400, "scale": 2.0}
    c.mem.frames["s1:4"] = (1, 2, {"x": 110, "y": 120, "w": 40, "h": 20})
    c.mem.snapshots["s1:4"] = {"role": "AXTextField", "element_token": "s1:4"}
    run(c.invoke("triple_click", {"element_token": "s1:4", "look": False}))
    call = sent(d, "click")[-1][1]
    assert call["count"] == 3 and (call["x"], call["y"]) == ((130 - 10) * 2, (130 - 20) * 2) and "delivery_mode" not in call


def test_secondary_action_is_a_click_with_the_ax_action(tmp_path):
    c, d, _ = make(tmp_path)
    read(c)
    run(c.invoke("secondary_action", {"element_token": "s1:1", "name": "show_menu", "look": False}))
    assert sent(d, "click")[-1][1]["action"] == "show_menu"


def test_look_false_returns_no_picture_request(tmp_path):
    c, d, _ = make(tmp_path)
    read(c)
    n = len(sent(d, "get_window_state"))
    run(c.invoke("click", {"pid": 1, "window_id": 2, "element_token": "s1:4", "look": False}))
    assert len(sent(d, "get_window_state")) == n


# ---------------------------------------------------------------- apps, windows, open
def test_quit_app_uses_the_quit_menu_item_always_asks_and_reports_whether_it_quit(tmp_path):
    c, d, asked = make(tmp_path, approve=True)
    d.reply["list_apps"] = {"apps": [{"pid": 1, "bundle_id": "com.apple.textedit", "running": True}]}
    out = run(c.invoke("quit_app", {"pid": 1}))
    menu = sent(d, "invoke_menu")[-1][1]
    assert menu["path"] == ["TextEdit", "Quit TextEdit"] and len(asked) == 1
    assert out["result"]["quit"] is False and "save" in out["result"]["hint"]
    d.reply["list_apps"] = {"apps": []}
    assert run(c.invoke("quit_app", {"bundle_id": "com.apple.textedit"}))["result"]["quit"] is True
    run(c.invoke("quit_app", {"pid": 1, "force": True}))
    assert sent(d, "kill_app")[-1][1]["pid"] == 1
    with pytest.raises(ToolError) as e:
        run(c.invoke("quit_app", {"bundle_id": "no.such.app"}))
    assert e.value.code == "unknown_app"


def test_hide_app_is_the_hide_menu_item(tmp_path):
    c, d, _ = make(tmp_path)
    run(c.invoke("hide_app", {"pid": 1}))
    assert sent(d, "invoke_menu")[-1][1]["path"] == ["TextEdit", "Hide TextEdit"]


def test_window_buttons_move_and_resize(tmp_path):
    c, d, asked = make(tmp_path, approve=True)
    run(c.invoke("window", {"pid": 1, "window_id": 2, "op": "minimize"}))
    assert sent(d, "click")[-1][1]["element_token"] == "s1:2"
    run(c.invoke("window", {"pid": 1, "window_id": 2, "op": "zoom"}))
    assert sent(d, "click")[-1][1]["element_token"] == "s1:3"
    n = len(asked)
    run(c.invoke("window", {"pid": 1, "window_id": 2, "op": "close"}))
    assert sent(d, "click")[-1][1]["element_token"] == "s1:1" and len(asked) == n + 1 and "keeps going" not in asked[-1]
    run(c.invoke("window", {"pid": 1, "window_id": 2, "x": 50, "width": 500}))
    frame = sent(d, "set_window_frame")[-1][1]
    assert (frame["x"], frame["y"], frame["width"], frame["height"]) == (50, 20, 500, 400)       # y and height kept
    with pytest.raises(ToolError) as e:
        run(c.invoke("window", {"pid": 1, "window_id": 2}))
    assert e.value.code == "invalid_args"
    d.reply["get_window_state"] = {"elements": [{"element_index": 1, "element_token": "s2:1", "role": "AXButton", "label": "Go"}], "screenshot": "A" * 3000}
    with pytest.raises(ToolError) as e:
        run(c.invoke("window", {"pid": 1, "window_id": 2, "op": "minimize"}))
    assert e.value.code == "no_window_control"


def test_closing_a_window_asks_even_in_a_grant(tmp_path):
    c, d, asked = make(tmp_path, approve=True)
    run(c.invoke("window", {"pid": 1, "window_id": 2, "op": "close"}))
    run(c.invoke("window", {"pid": 1, "window_id": 2, "op": "zoom"}))
    n = len(asked)
    run(c.invoke("window", {"pid": 1, "window_id": 2, "op": "close"}))
    assert len(asked) == n + 1 and "close" in asked[-1].lower()


def test_open_a_file_is_a_hand_off_inside_the_allowed_folder_only(tmp_path):
    c, d, _ = make(tmp_path)
    docs = tmp_path / "docs"
    docs.mkdir()
    (docs / "a.txt").write_text("x")

    def resolve(p):
        full = str((docs / p).resolve())
        if not full.startswith(str(docs.resolve())):
            raise ToolError("path_outside_workspace", "outside")
        return full
    c.resolve_path = resolve
    out = run(c.invoke("open", {"bundle_id": "com.apple.textedit", "path": "a.txt"}))
    call = sent(d, "launch_app")[-1][1]
    assert call["urls"] == [str((docs / "a.txt").resolve())] and out["result"]["handoff"]["reason"] == "open"
    with pytest.raises(ToolError) as e:
        run(c.invoke("open", {"bundle_id": "com.apple.textedit", "path": "../../etc/passwd"}))
    assert e.value.code == "path_outside_workspace"
    with pytest.raises(ToolError) as e:
        run(c.invoke("open", {"bundle_id": "com.apple.textedit", "url": "https://example.com"}))
    assert e.value.code == "use_browser_tools"
    c.host.mode = "never"
    with pytest.raises(ToolError) as e:
        run(c.invoke("open", {"bundle_id": "com.apple.textedit", "path": "a.txt"}))
    assert e.value.code == "needs_own_desktop"
    # the plain launch_app with urls is still refused: only `open` goes through the gate
    c.host.mode = "auto"
    with pytest.raises(ToolError) as e:
        run(c.invoke("launch_app", {"bundle_id": "com.apple.textedit", "urls": ["/tmp/x"]}))
    assert e.value.code == "needs_own_desktop"
    with pytest.raises(ToolError) as e:
        run(c.invoke("open", {"path": "a.txt"}))
    assert e.value.code == "invalid_args"


# ---------------------------------------------------------------- clipboard, recording, pictures
def test_the_clipboard_asks_every_time_in_every_mode(tmp_path):
    c, d, asked = make(tmp_path, approve=True)
    d.reply["clipboard_read"] = {"ok": True, "text": "hello", "types": ["public.utf8-plain-text"]}
    out = run(c.invoke("clipboard_read", {}))
    assert out["result"]["text"] == "hello" and sent(d, "clipboard_read")[-1][1]["include_text"] is True and len(asked) == 1
    run(c.invoke("clipboard_write", {"text": "x" * 10}))
    assert len(asked) == 2 and sent(d, "clipboard_write")[-1][1]["text"] == "x" * 10
    run(c.invoke("clipboard_read", {"approval_mode": "auto", "auto_allow": ["quit_close", "destructive", "protected_apps", "passwords"]}))
    assert len(asked) == 3
    with pytest.raises(ToolError) as e:
        run(c.invoke("clipboard_write", {"image_path": "/etc/passwd"}))
    assert e.value.code == "invalid_args"
    with pytest.raises(ToolError) as e:
        run(c.invoke("clipboard_write", {"file_path": "/etc/passwd"}))
    assert e.value.code == "no_workspaces"


def test_the_clipboard_asks_when_the_user_declines_nothing_is_sent(tmp_path):
    c, d, asked = make(tmp_path)
    c.set_approval(True)

    async def deny(summary, kind, t):
        return False
    c.approval = deny
    with pytest.raises(ToolError) as e:
        run(c.invoke("clipboard_read", {}))
    assert e.value.code == "denied_locally" and not sent(d, "clipboard_read")


def test_record_starts_and_stops_a_recording_in_the_node_home_after_asking(tmp_path):
    c, d, asked = make(tmp_path, approve=True)
    out = run(c.invoke("record", {"on": True}))
    start = sent(d, "start_recording")[-1][1]
    assert out["result"]["recording"] is True and start["output_dir"].startswith(str(tmp_path / "computer" / "recordings")) and len(asked) == 1
    out = run(c.invoke("record", {"on": False}))
    assert out["result"]["recording"] is False and sent(d, "stop_recording")
    # the agent cannot name the driver's recorder with its own folder
    for t in ("start_recording", "stop_recording"):
        assert f"- {t}" in manifest_text(["com.apple.textedit"])
        with pytest.raises(ToolError) as e:
            run(c.invoke(t, {"output_dir": "/tmp/x"}))
        assert e.value.code == "unknown_tool"


def test_cursor_position_answers_for_the_agent_cursor_on_the_users_mac(tmp_path):
    c, d, _ = make(tmp_path)
    d.reply["get_agent_cursor_state"] = {"x": 10, "y": 20, "visible": True}
    out = run(c.invoke("cursor_position", {}))
    assert out["result"] == {"x": 10, "y": 20, "visible": True, "of": "agent_cursor"} and not sent(d, "get_cursor_position")
    c.host.kind = "vm"
    d.reply["get_cursor_position"] = {"x": 1, "y": 2}
    assert run(c.invoke("cursor_position", {}))["result"]["of"] == "pointer"


def test_screenshot_region_is_a_zoom_and_scale_shrinks_the_picture(tmp_path):
    c, d, _ = make(tmp_path)
    big = png(400, 200)
    d.reply["zoom"] = {"ok": True, "image": big}
    out = run(c.invoke("screenshot", {"pid": 1, "window_id": 2, "region": [0, 0, 100, 50], "scale": 0.5}))
    z = sent(d, "zoom")[-1][1]
    assert (z["x1"], z["y1"], z["x2"], z["y2"]) == (0, 0, 100, 50)
    assert out["images"] and out["images"][0]["mime"] in ("image/jpeg", "image/png")
    with pytest.raises(ToolError) as e:
        run(c.invoke("screenshot", {"pid": 1, "window_id": 2, "region": [1, 2]}))
    assert e.value.code == "invalid_args"
    out = run(c.invoke("screenshot", {"pid": 1, "window_id": 2}))
    assert sent(d, "get_window_state")[-1][1]["pid"] == 1 and "elements" in out["result"]


def test_image_size_reads_png_and_jpeg_headers():
    assert abilities.image_size(base64.b64decode(png(8, 4))) == (8, 4)
    jpeg = b"\xff\xd8\xff\xe0\x00\x04ab\xff\xc0\x00\x11\x08\x00\x10\x00\x20\x03" + b"\x00" * 20
    assert abilities.image_size(jpeg) == (32, 16)


def test_export_image_saves_the_picture_in_an_allowed_folder(tmp_path):
    c, d, _ = make(tmp_path)
    out_dir = tmp_path / "ws"
    out_dir.mkdir()
    c.resolve_path = lambda p: str(out_dir / p)
    d.reply["get_window_state"] = {"elements": [{"element_index": 1, "element_token": "s1:1", "role": "AXButton", "label": "x"}], "screenshot": png(40, 40)}
    out = run(c.invoke("export_image", {"pid": 1, "window_id": 2, "name": "shot", "folder": "."}))
    assert out["result"]["saved"].endswith("shot.png") and (out_dir / "shot.png").read_bytes()[:4] == b"\x89PNG"
    c.resolve_path = None
    with pytest.raises(ToolError) as e:
        run(c.invoke("export_image", {"pid": 1, "window_id": 2}))
    assert e.value.code == "no_workspaces"


def test_a_batch_can_hold_the_new_actions(tmp_path, monkeypatch):
    monkeypatch.setattr(abilities, "KEY_GAP_S", 0)
    c, d, _ = make(tmp_path)
    read(c)
    out = run(c.invoke("batch", {"steps": [{"action": "key", "args": {"pid": 1, "window_id": 2, "element_index": 4, "keys": "cmd+a"}},
                                           {"action": "triple_click", "args": {"pid": 1, "window_id": 2, "x": 3, "y": 4}}]}))
    assert out["result"]["completed"] == 2


# The `action` enum of the cloud's computer_use schema (python/hermes_cloud/hermes_plugin/__init__.py COMPUTER_ACTIONS): every name must run here.
MODEL_ACTIONS = [
    "list_apps", "list_windows", "get_window_state", "screenshot", "menu", "read_text", "read_pixels", "compare_to_reference", "verify",
    "cursor_position", "wait", "click", "double_click", "triple_click", "right_click", "middle_click", "mouse_move", "mouse_down", "mouse_up",
    "drag", "stroke", "scroll", "type_text", "paste_text", "set_value", "key", "hold_key", "undo", "redo", "launch_app", "quit_app",
    "hide_app", "window", "open", "invoke_menu", "clipboard_read", "clipboard_write", "export_image", "record", "batch", "desktops",
    "open_desktop", "close_desktop"]


def test_every_action_the_model_is_offered_exists_on_the_node():
    from hermes_node.tools.computer.constants import COMPOSED, TOOLS
    from hermes_node.tools.computer.session import DESKTOP_ACTIONS
    for a in MODEL_ACTIONS:
        assert a in TOOLS or a in COMPOSED or alias(a, {})[0] != a or a in DESKTOP_ACTIONS or a == "batch", a


def test_undo_redo_and_the_other_aliases_run(tmp_path, monkeypatch):
    monkeypatch.setattr(abilities, "KEY_GAP_S", 0)
    c, d, _ = make(tmp_path)
    read(c)
    run(c.invoke("undo", {"pid": 1, "window_id": 2, "element_index": 4, "steps": 2}))
    assert [a["keys"] for _, a in sent(d, "hotkey")] == [["cmd", "z"]] * 2
    run(c.invoke("redo", {"pid": 1, "window_id": 2, "element_index": 4}))
    assert sent(d, "hotkey")[-1][1]["keys"] == ["cmd", "shift", "z"]
    run(c.invoke("left_click", {"pid": 1, "window_id": 2, "element_token": "s1:4", "look": False}))
    assert sent(d, "click")

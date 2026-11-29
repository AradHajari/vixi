"""The AI cursor's words (tools/cursor_label.py): the Python twin of apps/browser-extension/src/background/tools/cursor.ts."""
from __future__ import annotations

import json

from hermes_node.tools.cursor_label import clip_name, cursor_label, cursor_message, host_label, safe_name


def test_names_the_element_or_just_the_action():
    assert cursor_label("click", {}, {"name": "Sign in"}) == {"labelKey": "click", "labelArg": "Sign in"}
    assert cursor_label("hover", {}, {"name": "Menu"}) == {"labelKey": "hover", "labelArg": "Menu"}
    assert cursor_label("drag", {}, {"name": "Card 3"}) == {"labelKey": "drag", "labelArg": "Card 3"}
    assert cursor_label("click", {}) == {"labelKey": "clickAny"}
    assert cursor_label("click", {}, {"name": "   "}) == {"labelKey": "clickAny"}
    assert cursor_label("type", {}) == {"labelKey": "typeAny"}


def test_long_names_are_cut_at_40_and_cleaned():
    long = "Subscribe to the newsletter and get a free copy of our quarterly report"
    arg = cursor_label("click", {}, {"name": long})["labelArg"]
    assert len(arg) == 40 and arg.endswith("…")
    assert clip_name("  a\n\tb \x00c​d  ") == "a b c d"
    assert clip_name(42) == ""


def test_typing_never_shows_what_is_typed_and_a_password_field_says_only_password():
    assert cursor_label("type", {"text": "hunter2"}, {"name": "Email"}) == {"labelKey": "type", "labelArg": "Email"}
    pw = cursor_label("type", {"text": "hunter2"}, {"name": "Password", "secret": "password"})
    assert pw == {"labelKey": "typePw"} and "hunter2" not in json.dumps(pw)
    assert cursor_label("type", {"text": "4242"}, {"name": "Card number", "secret": "hidden"}) == {"labelKey": "typeAny"}
    assert cursor_label("click", {}, {"name": "Card number", "secret": "hidden"}) == {"labelKey": "clickAny"}


def test_credential_looking_names_are_dropped():
    assert safe_name("sk-live_abcdefghijklmnop1234") == ""
    assert safe_name("eyJhbGciOiJIUzI1NiJ9.payload.sig") == ""
    assert safe_name("AbCdEfGhIjKlMnOpQrStUvWxYz0123456789") == ""
    assert safe_name("Sign in with Google") == "Sign in with Google"


def test_scroll_directions():
    assert cursor_label("scroll", {"direction": "down"}) == {"labelKey": "scrollDown", "dir": "down"}
    assert cursor_label("scroll", {"direction": "up"}) == {"labelKey": "scrollUp", "dir": "up"}
    assert cursor_label("scroll", {"direction": "top"}) == {"labelKey": "scrollTop", "dir": "up"}
    assert cursor_label("scroll", {"to": "bottom"}) == {"labelKey": "scrollBottom", "dir": "down"}
    assert cursor_label("scroll", {"dy": -300}) == {"labelKey": "scrollUp", "dir": "up"}
    assert cursor_label("scroll", {}) == {"labelKey": "scrollDown", "dir": "down"}


def test_keys_and_navigation():
    assert cursor_label("press", {"key": "Enter"}) == {"labelKey": "press", "labelArg": "Enter"}
    assert cursor_label("press", {"key": "Shift+p"}) == {"labelKey": "pressAny"}  # a single character may be typed text
    assert cursor_label("press", {}) == {"labelKey": "pressAny"}
    assert cursor_label("navigate", {"url": "https://www.github.com/org/repo?token=abc#x"}) == {"labelKey": "open", "labelArg": "github.com"}
    assert cursor_label("navigate", {"url": "https://user:pass@secret.example.com/"}) == {"labelKey": "open", "labelArg": "secret.example.com"}
    assert cursor_label("navigate", {"url": "javascript:alert(1)"}) == {"labelKey": "openAny"}
    assert cursor_label("navigate", {"action": "reload"}) == {"labelKey": "reload"}
    assert host_label("") == ""


def test_the_overlay_message():
    m = cursor_message("click", {}, {"x": 10, "y": 20, "name": "Send"})
    assert m == {"op": "cursor", "action": "click", "labelKey": "click", "labelArg": "Send", "x": 10, "y": 20}
    m = cursor_message("drag", {}, {"x": 1, "y": 2}, {"x": 30, "y": 40})
    assert m["action"] == "drag" and m["to"] == {"x": 30, "y": 40}
    assert "x" not in cursor_message("press", {"key": "Enter"}) and cursor_message("press", {"key": "Enter"})["action"] == "move"


def test_double_right_click_and_select_have_their_own_words_and_actions():
    assert cursor_label("click", {"double": True}, {"name": "Row"}) == {"labelKey": "dblclick", "labelArg": "Row"}
    assert cursor_label("click", {"button": "right"}) == {"labelKey": "rightclickAny"}
    assert cursor_label("select", {}, {"name": "Fruit"}) == {"labelKey": "select", "labelArg": "Fruit"}
    assert cursor_message("click", {"double": True}, {"x": 1, "y": 2})["action"] == "dblclick"
    assert cursor_message("click", {"button": "right"}, {"x": 1, "y": 2})["action"] == "rightclick"
    assert cursor_message("select", {}, {"x": 1, "y": 2})["action"] == "click"


def test_typing_and_scrolling_send_no_point_they_are_a_status_at_rest():
    m = cursor_message("type", {"text": "hunter2"}, {"x": 5, "y": 6, "name": "Email"})
    assert m == {"op": "cursor", "action": "type", "labelKey": "type", "labelArg": "Email"}
    assert "x" not in cursor_message("scroll", {"direction": "down"}, {"x": 5, "y": 6})
    assert cursor_message("hover", {}, {"x": 5, "y": 6})["x"] == 5


def test_every_label_key_the_node_sends_exists_in_the_overlay_table_in_every_locale():
    import re
    from pathlib import Path

    from hermes_node.tools.cursor_label import LOOK_KINDS

    js = (Path(__file__).resolve().parents[1] / "src/hermes_node/tools/vixi_overlay.js").read_text(encoding="utf8")
    start = js.index("var CURSOR_STRINGS")
    rows = re.findall(r'^\s*"([\w-]+)": (\{.*\}),$', js[start: js.index("CURSOR-STRINGS-END")], re.M)
    assert len(rows) == 23
    tables = {loc: json.loads(body) for loc, body in rows}
    keys = set(LOOK_KINDS) | {"working", "click", "clickAny", "dblclick", "dblclickAny", "rightclick", "rightclickAny", "hover", "hoverAny",
                              "drag", "dragAny", "type", "typeAny", "typePw", "scrollDown", "scrollUp", "scrollTop", "scrollBottom",
                              "press", "pressAny", "open", "openAny", "back", "forward", "reload", "select", "selectAny"}
    for loc, table in tables.items():
        assert not keys - set(table), (loc, keys - set(table))
        assert all(table[k] for k in keys), loc


def test_look_kinds_label_only_steps_without_a_pointer():
    from hermes_node.tools.cursor_label import cursor_message

    for kind in ("reading", "looking", "checking", "waiting", "viewing", "searching", "upload", "finishing", "stillWorking"):
        msg = cursor_message(kind, {"selector": "#secret-field"})
        assert msg == {"op": "cursor", "action": "move", "labelKey": kind}

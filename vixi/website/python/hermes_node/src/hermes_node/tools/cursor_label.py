"""The AI cursor's words: turns a browser.* tool call into the short label and aim of the cursor that glides across the page
(tools/vixi_overlay.js, op "cursor"). The Python twin of apps/browser-extension/src/background/tools/cursor.ts: keep both in step
(tests: test_cursor_label.py, apps/browser-extension/test/cursor.test.ts).

A label is a table key + one argument; the page localises it (the CURSOR_STRINGS table of vixi_overlay.js, generated from
overlay-i18n.ts). The argument is only ever an element's accessible NAME (label, aria-label, visible text, placeholder), a host
name or a key name. Never typed text, a field's value, a URL path or query, or anything from a password / card / one-time-code
field.
"""
from __future__ import annotations

import re
from typing import Any
from urllib.parse import urlsplit

MAX_NAME = 40
# The longest the real input waits for the cursor to arrive (the glide is 260-450 ms; a drag adds its second leg).
MAX_GLIDE_S = 0.8

_CTRL = re.compile("[\u0000-\u001f\u007f​-‏  ]")
_SECRETISH = (re.compile(r"(^|\s)(sk-|pk_|ghp_|xox[bap]-|eyJ)[\w-]{8,}"), re.compile(r"(^|\s)[A-Za-z0-9_+/=-]{28,}(\s|$)"))

# Steps with no pointer: the label says what Vixi is doing and the cursor rests in the bottom-right corner (vixi_overlay.js).
LOOK_KINDS = ("reading", "looking", "checking", "waiting", "viewing", "searching", "upload", "finishing", "stillWorking")
ACTION = {"click": "click", "select": "click", "type": "type", "hover": "hover", "drag": "drag", "scroll": "scroll", "press": "move", "navigate": "move"}
# Only a mouse action moves the cursor to the target; typing and scrolling are a status at rest.
NO_POINT = ("type", "scroll")
# After this long a step that sets its own label says "Still working…" (the overlay repeats it while pinged every STILL_EVERY_S).
STILL_AFTER_S = 4.0
STILL_EVERY_S = 1.5


def clip_name(v: Any, limit: int = MAX_NAME) -> str:
    """One line, no control characters, at most `limit` characters (an ellipsis marks the cut). Empty for non-strings."""
    if not isinstance(v, str):
        return ""
    s = re.sub(r"\s+", " ", _CTRL.sub(" ", v)).strip()
    return s[: limit - 1].rstrip() + "…" if len(s) > limit else s


def safe_name(name: Any, secret: Any = None) -> str:
    """An element's name for a label, or "" when it should stay out of it."""
    if secret == "hidden":
        return ""
    n = clip_name(name)
    return "" if not n or any(p.search(n) for p in _SECRETISH) else n


def host_label(url: Any) -> str:
    """The host of a URL for "Opening github.com" (no scheme, "www.", path, query or credentials)."""
    if not isinstance(url, str) or not url.strip():
        return ""
    raw = url.strip()
    if not re.match(r"^[a-z][a-z0-9+.-]*:", raw, re.I):
        raw = "https://" + raw
    try:
        u = urlsplit(raw)
        host = u.hostname or ""
    except ValueError:
        return ""
    if u.scheme not in ("http", "https") or not host:
        return ""
    return clip_name(re.sub(r"^www\.", "", host))


def cursor_label(kind: str, args: dict[str, Any], target: dict[str, Any] | None = None) -> dict[str, str]:
    """{"labelKey", "labelArg"?, "dir"?} for one tool call. `kind`: click, type, hover, drag, scroll, press, navigate."""
    target = target or {}
    if kind in LOOK_KINDS:  # a step that only looks at the page: the label says so, no pointer
        return {"labelKey": kind}
    name = safe_name(target.get("name"), target.get("secret"))

    def arg(key: str, any_key: str) -> dict[str, str]:
        return {"labelKey": key, "labelArg": name} if name else {"labelKey": any_key}

    if kind == "click":
        if args.get("double") is True:
            return arg("dblclick", "dblclickAny")
        if args.get("button") == "right":
            return arg("rightclick", "rightclickAny")
        return arg("click", "clickAny")
    if kind == "select":
        return arg("select", "selectAny")
    if kind == "hover":
        return arg("hover", "hoverAny")
    if kind == "drag":
        return arg("drag", "dragAny")
    if kind == "type":
        # The field's name, or only "Password" for a password field: never what is typed.
        if target.get("secret") == "password":
            return {"labelKey": "typePw"}
        return arg("type", "typeAny")
    if kind == "scroll":
        to = args.get("to") if isinstance(args.get("to"), str) else args.get("direction") if isinstance(args.get("direction"), str) else ""
        dy = args.get("dy") if isinstance(args.get("dy"), (int, float)) and not isinstance(args.get("dy"), bool) else 0
        if re.fullmatch("top", to, re.I):
            return {"labelKey": "scrollTop", "dir": "up"}
        if re.fullmatch("bottom", to, re.I):
            return {"labelKey": "scrollBottom", "dir": "down"}
        if re.fullmatch("up", to, re.I) or (not to and dy < 0):
            return {"labelKey": "scrollUp", "dir": "up"}
        return {"labelKey": "scrollDown", "dir": "down"}
    if kind == "press":
        key = args.get("key").strip() if isinstance(args.get("key"), str) else ""
        last = key.split("+")[-1]
        # A single character may be part of something typed: say "a key", not which.
        if not key or len(last) <= 1:
            return {"labelKey": "pressAny"}
        return {"labelKey": "press", "labelArg": clip_name(key)}
    if kind == "navigate":
        action = args.get("action") if isinstance(args.get("action"), str) else ""
        if action in ("back", "forward", "reload"):
            return {"labelKey": action}
        host = host_label(args.get("url"))
        return {"labelKey": "open", "labelArg": host} if host else {"labelKey": "openAny"}
    return {"labelKey": "clickAny"}


def cursor_message(kind: str, args: dict[str, Any], at: dict[str, Any] | None = None, to: dict[str, Any] | None = None) -> dict[str, Any]:
    """The overlay message: `at` = {"x", "y", "name", "secret"} of the element or point (None: label only), `to` = {"x", "y"}."""
    label = cursor_label(kind, args, at)
    action = ACTION.get(kind, "move")
    if kind == "click" and args.get("double") is True:
        action = "dblclick"
    elif kind == "click" and args.get("button") == "right":
        action = "rightclick"
    msg: dict[str, Any] = {"op": "cursor", "action": action, **label}
    if at and kind not in NO_POINT and isinstance(at.get("x"), (int, float)) and isinstance(at.get("y"), (int, float)):
        msg["x"], msg["y"] = at["x"], at["y"]
    if to and isinstance(to.get("x"), (int, float)) and isinstance(to.get("y"), (int, float)):
        msg["to"] = {"x": to["x"], "y": to["y"]}
    return msg

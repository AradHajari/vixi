"""The user's own browser (docs/BROWSER.md): socket route ``POST /browser/<tool>`` behind the ``user_browser_*`` tools.

The plugin sends ``{browser?, <tool args>}``; this module validates the args per tool, maps them to the HNP tool
``browser.<tool>`` and picks a timeout. ``HandsRouter.invoke(..., cap="browser")`` then sends it to the browser
node (the Vixi AI browser extension, or a vixi-node with Safari control on). Nothing here ever falls back to
another device: an offline browser is ``browser_offline``.
"""
from __future__ import annotations

import re
from typing import Any

TOOLS = ("tabs", "open", "close", "activate", "navigate", "snapshot", "text", "click", "type", "press", "select",
         "scroll", "screenshot", "evaluate", "wait",
         # v0.7 (docs/BROWSER.md "Everything a user can do"): inspect, devtools, rich input, tab and window management
         "hover", "dom", "find", "storage", "console", "errors", "network", "dialog", "drag", "upload", "emulate", "pdf",
         "downloads", "window", "tab_action",
         # v0.9.4 (docs/BROWSER-PARITY.md): set a form control by ref, and a filmstrip of a run (the cloud assembles the GIF)
         "form_input", "record")
# Tools that wait for a page load or a condition get longer.
SLOW = {"record": 45.0, "open": 45.0, "navigate": 45.0, "wait": 100.0, "upload": 60.0, "console": 30.0, "network": 30.0, "pdf": 45.0,
        "window": 45.0, "drag": 30.0, "downloads": 40.0}
DEFAULT_TIMEOUT_S = 30.0
MAX_WAIT_MS = 90_000
NEEDS_TAB = {"close", "activate", "navigate", "snapshot", "text", "click", "type", "press", "select", "scroll",
             "screenshot", "evaluate", "wait", "hover", "dom", "find", "storage", "console", "errors", "network",
             "dialog", "drag", "upload", "emulate", "pdf", "downloads", "tab_action", "form_input", "record"}
# Tools that default to the active tab of the focused window when `tab` is omitted (never close / activate / tab_action:
# acting on a tab the model did not name is fine for reading or typing, not for closing or rearranging it).
DEFAULT_TAB_OK = NEEDS_TAB - {"close", "activate", "tab_action"}
UPLOAD_MAX_BYTES = 5 * 1024 * 1024
UPLOAD_MAX_FILES = 5
DOM_MODES = ("outer_html", "inner_html", "inner_text", "attributes", "computed_style", "box", "path", "selection", "source")
DEVICES = ("iphone-15", "pixel-8", "ipad", "laptop", "desktop")
NETWORKS = ("offline", "slow-3g", "fast-3g", "4g")
TAB_ACTIONS = ("pin", "unpin", "mute", "unmute", "move", "duplicate", "group", "ungroup")
WINDOW_ACTIONS = ("list", "new", "close", "focus", "state", "move", "resize")
WINDOW_STATES = ("normal", "minimized", "maximized", "fullscreen")
GROUP_COLORS = ("grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange")
# Directories on the instance a file may be uploaded from (never $HERMES_HOME itself: keys and settings live there).
UPLOAD_ROOTS = ("workspaces", "cache", "uploads", "home")

_REF_RE = re.compile(r"^(f\d{1,6}:)?[A-Za-z0-9_-]{1,32}$")
_SCHEME_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.-]*:")
_DOMAIN_LIKE = re.compile(r"^[^\s/:]+\.[^\s/:]+(:\d+)?(/.*)?$|^localhost(:\d+)?(/.*)?$")
KEYS_RE = re.compile(r"^((Meta|Control|Ctrl|Alt|Option|Shift|Cmd|Command)\+){0,3}[^\s+]{1,20}$")
MODIFIERS = {"shift", "ctrl", "control", "alt", "option", "opt", "cmd", "command", "meta", "super", "win"}
RECORD_ACTIONS = ("start", "stop", "status", "clear", "frame")
FORM_VALUE_MAX = 20_000


class Invalid(ValueError):
    pass


def timeout_for(tool: str) -> float:
    return SLOW.get(tool, DEFAULT_TIMEOUT_S)


def _tab(v: Any) -> str:
    if isinstance(v, bool) or v is None:
        raise Invalid("tab must be a tab id from user_browser_tabs")
    if isinstance(v, (int, float)):
        v = str(int(v))
    if not isinstance(v, str) or not v.strip() or len(v) > 64:
        raise Invalid("tab must be a tab id from user_browser_tabs")
    return v.strip()


def _str(d: dict[str, Any], k: str, limit: int, *, required: bool = False) -> str | None:
    v = d.get(k)
    if v is None or v == "":
        if required:
            raise Invalid(f"{k} is required")
        return None
    if not isinstance(v, str):
        raise Invalid(f"{k} must be a string")
    if len(v) > limit:
        raise Invalid(f"{k} is too long (max {limit} characters)")
    return v


def _bool(d: dict[str, Any], k: str) -> bool | None:
    v = d.get(k)
    if v is None:
        return None
    if not isinstance(v, bool):
        raise Invalid(f"{k} must be true or false")
    return v


def _num(d: dict[str, Any], k: str, lo: float, hi: float, *, integer: bool = True) -> int | float | None:
    v = d.get(k)
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise Invalid(f"{k} must be a number")
    v = max(lo, min(float(v), hi))
    return int(v) if integer else v


def normalize_url(u: str) -> str:
    u = u.strip()
    if not _SCHEME_RE.match(u):
        if _DOMAIN_LIKE.match(u):
            u = "https://" + u
        else:
            raise Invalid("url must be a full http(s) URL, e.g. https://mail.google.com")
    scheme = u.split(":", 1)[0].lower()
    if scheme not in ("http", "https") and u.lower() != "about:blank":
        raise Invalid("only http(s) URLs (or about:blank) can be opened in the user's browser")
    return u


def _target(d: dict[str, Any], out: dict[str, Any], *, required: bool, coords: bool = False) -> None:
    ref = _str(d, "ref", 32)
    if ref is not None:
        if not _REF_RE.match(ref.strip()):
            raise Invalid("ref must be a ref from user_browser_snapshot, like e12 (or f3:e12 inside an iframe)")
        out["ref"] = ref.strip()
    sel = _str(d, "selector", 2000)
    if sel is not None:
        out["selector"] = sel
    if coords:
        x, y = _num(d, "x", 0, 100_000, integer=False), _num(d, "y", 0, 100_000, integer=False)
        if (x is None) != (y is None):
            raise Invalid("x and y go together")
        if x is not None:
            out["x"], out["y"] = x, y
    if required and not any(k in out for k in ("ref", "selector", "x")):
        raise Invalid("say what to act on: ref (from user_browser_snapshot)" + (", selector or x/y" if coords
                                                                               else " or selector"))


_FRAME_RE = re.compile(r"^(top|f?\d{1,6})$")


def _frame(d: dict[str, Any], out: dict[str, Any]) -> None:
    f = d.get("frame")
    if f is None or f == "":
        return
    f = str(int(f)) if isinstance(f, (int, float)) and not isinstance(f, bool) else f
    if not isinstance(f, str) or not _FRAME_RE.match(f.strip()):
        raise Invalid("frame must be a frame id from user_browser_snapshot, like f3 (or top)")
    out["frame"] = f.strip()


def _point_spec(v: Any, what: str) -> dict[str, Any]:
    if not isinstance(v, dict):
        raise Invalid(f"{what} must be an object: {{ref}}, {{selector}} or {{x, y}}")
    out: dict[str, Any] = {}
    _target(v, out, required=True, coords=True)
    _frame(v, out)
    return out


def _upload_path(raw: str) -> str:
    """The instance file behind a `path` (inside the allowed directories) -> its absolute path."""
    import os
    from pathlib import Path
    home = Path(os.environ.get("HERMES_HOME", "/opt/data")).resolve()
    p = Path(raw).expanduser()
    p = (home / "workspaces" / p) if not p.is_absolute() else p
    p = p.resolve()
    allowed = [home / r for r in UPLOAD_ROOTS] + [Path("/tmp").resolve()]
    if not any(p == a or a in p.parents for a in allowed):
        raise Invalid(f"files can only be uploaded from the workspace ({home}/workspaces), cache or /tmp, not {raw}")
    if not p.is_file():
        raise Invalid(f"no such file on the instance: {raw}")
    return str(p)


def _upload_files(d: dict[str, Any]) -> list[dict[str, Any]]:
    import base64
    import mimetypes
    from pathlib import Path
    files = d.get("files")
    if not isinstance(files, list) or not files:
        raise Invalid("files is required: [{path}] (a file in your workspace) or [{name, text}]")
    if len(files) > UPLOAD_MAX_FILES:
        raise Invalid(f"at most {UPLOAD_MAX_FILES} files per upload")
    out: list[dict[str, Any]] = []
    for f in files:
        if isinstance(f, str):
            f = {"path": f}
        if not isinstance(f, dict):
            raise Invalid("each file is {path} or {name, text}")
        if f.get("path"):
            path = Path(_upload_path(str(f["path"])))
            if path.stat().st_size > UPLOAD_MAX_BYTES:
                raise Invalid(f"{path.name} is larger than {UPLOAD_MAX_BYTES // (1024 * 1024)} MB")
            name = str(f.get("name") or path.name)[:200]
            mime = str(f.get("mime") or mimetypes.guess_type(name)[0] or "application/octet-stream")[:100]
            out.append({"name": name, "mime": mime, "data_b64": base64.b64encode(path.read_bytes()).decode()})
        elif isinstance(f.get("text"), str) and f.get("name"):
            raw = f["text"].encode()
            if len(raw) > UPLOAD_MAX_BYTES:
                raise Invalid("text file too large")
            name = str(f["name"])[:200]
            out.append({"name": name, "mime": str(f.get("mime") or mimetypes.guess_type(name)[0] or "text/plain")[:100],
                        "data_b64": base64.b64encode(raw).decode()})
        else:
            raise Invalid("each file needs a path (a file in your workspace) or name + text")
    return out


def _modifiers(d: dict[str, Any]) -> list[str] | None:
    """`modifiers`: ["shift", "ctrl", "alt", "cmd"] (a click's held keys); also accepts "cmd+shift"."""
    v = d.get("modifiers")
    if v is None or v == "" or v == []:
        return None
    if isinstance(v, str):
        v = [p for p in re.split(r"[+,\s]+", v) if p]
    if not isinstance(v, list) or len(v) > 4 or not all(isinstance(m, str) and m.strip().lower() in MODIFIERS for m in v):
        raise Invalid("modifiers must be a list of shift, ctrl, alt, cmd")
    return [m.strip().lower() for m in v]


def _regex(d: dict[str, Any], k: str) -> str | None:
    v = _str(d, k, 300)
    if v is None:
        return None
    try:
        re.compile(v)
    except re.error as exc:
        raise Invalid(f"{k} is not a valid regular expression: {exc}") from None
    return v


def validate(tool: str, d: dict[str, Any]) -> dict[str, Any]:
    """Model args -> HNP args for ``browser.<tool>`` (raises Invalid). `browser` and `tab` handling: see agent."""
    if tool not in TOOLS:
        raise Invalid(f"unknown browser tool {tool}")
    out: dict[str, Any] = {}
    if tool in NEEDS_TAB and d.get("tab") not in (None, ""):
        out["tab"] = _tab(d["tab"])
    if tool in NEEDS_TAB and (bg := _bool(d, "background")) is not None:
        out["background"] = bg   # work on the tab without bringing it to the front
    if tool == "tabs":
        return out
    if tool == "open":
        out["url"] = normalize_url(_str(d, "url", 8000, required=True) or "")
        if (a := _bool(d, "active")) is not None:
            out["active"] = a
        if (bg := _bool(d, "background")) is not None:
            out["background"] = bg
        if d.get("window") not in (None, ""):
            w = d["window"]
            out["window"] = str(int(w)) if isinstance(w, (int, float)) and not isinstance(w, bool) else _str(d, "window", 64)
        if (g := _str(d, "group", 60)) is not None:
            out["group"] = g
    elif tool == "navigate":
        url, action = _str(d, "url", 8000), _str(d, "action", 10)
        if (url is None) == (action is None):
            raise Invalid(("both url and action were given; send only one" if url is not None else
                           "neither url nor action was given") + ': user_browser_navigate {"url": "https://example.com"} '
                           'or {"action": "back"} (back, forward, reload)')
        if url is not None:
            out["url"] = normalize_url(url)
        else:
            if action not in ("back", "forward", "reload"):
                raise Invalid("action must be back, forward or reload")
            out["action"] = action
            if (hard := _bool(d, "hard")) is not None:
                out["hard"] = hard
    elif tool in ("snapshot", "text"):
        mc = _num(d, "max_chars", 1000, 100_000)
        if mc is not None:
            out["max_chars"] = mc
        _target(d, out, required=False)
        _frame(d, out)
        if (fr := _bool(d, "frames")) is not None:
            out["frames"] = fr
        if tool == "text" and (off := _num(d, "offset", 0, 10_000_000)) is not None:
            out["offset"] = off
        if tool == "text" and (main := _bool(d, "main")) is not None:
            out["main"] = main
        if tool == "snapshot":
            flt = _str(d, "filter", 12)
            if flt is not None:
                if flt not in ("interactive", "all"):
                    raise Invalid("filter must be interactive (only elements with a ref) or all")
                out["filter"] = flt
            if (dep := _num(d, "depth", 0, 50)) is not None:
                out["depth"] = dep
    elif tool == "click":
        _target(d, out, required=True, coords=True)
        _frame(d, out)
        button = _str(d, "button", 10)
        if button is not None:
            if button not in ("left", "right", "middle"):
                raise Invalid("button must be left, right or middle")
            out["button"] = button
        if (dbl := _bool(d, "double")) is not None:
            out["double"] = dbl
        if (n := _num(d, "clicks", 1, 3)) is not None:
            out["clicks"] = n
        if (mods := _modifiers(d)) is not None:
            out["modifiers"] = mods
    elif tool == "type":
        _target(d, out, required=False)
        _frame(d, out)
        text = d.get("text")
        if not isinstance(text, str):
            raise Invalid("text is required")
        if len(text) > 20_000:
            raise Invalid("text is too long (max 20000 characters)")
        out["text"] = text
        for k in ("clear", "submit"):
            if (b := _bool(d, k)) is not None:
                out[k] = b
    elif tool == "press":
        key = (_str(d, "key", 200, required=True) or "").strip() if d.get("key") != " " else " "
        parts = key.split() if key.strip() else [" "]
        if len(parts) > 20 or not all(KEYS_RE.match(k) or k == " " for k in parts):
            raise Invalid("key must be a key name like Enter, Tab, Escape, ArrowDown or Meta+a (several separated by spaces: Meta+a Backspace)")
        out["key"] = key
        if (n := _num(d, "repeat", 1, 100)) is not None:
            out["repeat"] = n
    elif tool == "select":
        _target(d, out, required=True)
        _frame(d, out)
        value, label = _str(d, "value", 1000), _str(d, "label", 1000)
        if value is None and label is None:
            raise Invalid("give value or label of the option to select")
        if value is not None:
            out["value"] = value
        if label is not None:
            out["label"] = label
    elif tool == "scroll":
        _target(d, out, required=False)
        _frame(d, out)
        direction = _str(d, "direction", 10)
        if direction is not None:
            if direction not in ("down", "up", "top", "bottom", "left", "right"):
                raise Invalid("direction must be down, up, top, bottom, left or right")
            out["direction"] = direction
        for k in ("dy", "dx"):
            v = _num(d, k, -100_000, 100_000)
            if v is not None:
                out[k] = v
        if (n := _num(d, "amount", 1, 100)) is not None:
            out["amount"] = n
        x, y = _num(d, "x", 0, 100_000, integer=False), _num(d, "y", 0, 100_000, integer=False)
        if (x is None) != (y is None):
            raise Invalid("x and y go together")
        if x is not None and "ref" not in out and "selector" not in out:
            out["x"], out["y"] = x, y     # scroll the pane under this viewport point
        if not any(k in out for k in ("direction", "dy", "dx", "ref", "selector")):
            out["direction"] = "down"
    elif tool == "screenshot":
        if (fp := _bool(d, "full_page")) is not None:
            out["full_page"] = fp
        _target(d, out, required=False)
        _frame(d, out)
        clip = d.get("clip")
        region = d.get("region")
        if clip is None and region is not None:     # zoom: [x0, y0, x1, y1] corners in viewport CSS pixels
            if (not isinstance(region, (list, tuple)) or len(region) != 4
                    or not all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in region)
                    or region[2] <= region[0] or region[3] <= region[1]):
                raise Invalid("region must be [x0, y0, x1, y1] (top-left and bottom-right corners in viewport pixels)")
            clip = {"x": region[0], "y": region[1], "width": region[2] - region[0], "height": region[3] - region[1]}
        if (sc := _num(d, "scale", 0.1, 4, integer=False)) is not None:
            out["scale"] = sc
        if clip is not None:
            if not isinstance(clip, dict) or not all(isinstance(clip.get(k), (int, float)) for k in ("x", "y", "width", "height")):
                raise Invalid("clip must be {x, y, width, height} in viewport pixels")
            out["clip"] = {k: float(clip[k]) for k in ("x", "y", "width", "height")}
    elif tool == "evaluate":
        out["expression"] = _str(d, "expression", 20_000, required=True)
    elif tool == "wait":
        for k in ("text", "selector", "gone", "url_contains"):
            v = _str(d, k, 2000)
            if v is not None:
                out[k] = v
        if (ni := _bool(d, "network_idle")) is not None:
            out["network_idle"] = ni
        ms = _num(d, "ms", 0, MAX_WAIT_MS)
        if ms is not None:
            out["ms"] = ms
        if not any(k in out for k in ("text", "selector", "gone", "url_contains", "network_idle", "ms")):
            raise Invalid("give text, selector, gone, url_contains or network_idle to wait for, or ms to wait")
        tm = _num(d, "timeout_ms", 100, MAX_WAIT_MS)
        if tm is not None:
            out["timeout_ms"] = tm
    elif tool == "hover":
        _target(d, out, required=True, coords=True)
        _frame(d, out)
        if (ms := _num(d, "duration_ms", 0, 5000)) is not None:
            out["duration_ms"] = ms
    elif tool == "dom":
        _target(d, out, required=False)
        _frame(d, out)
        mode = _str(d, "mode", 20) or "outer_html"
        if mode not in DOM_MODES:
            raise Invalid("mode must be one of " + ", ".join(DOM_MODES))
        out["mode"] = mode
        if mode not in ("selection", "source") and not any(k in out for k in ("ref", "selector")):
            raise Invalid("say which element: ref or selector")
        for k, hi in (("max_chars", 200_000), ("offset", 10_000_000), ("limit", 200)):
            if (v := _num(d, k, 0, hi)) is not None:
                out[k] = v
        props = d.get("properties")
        if props is not None:
            if not isinstance(props, list) or len(props) > 40 or not all(isinstance(x, str) and len(x) < 60 for x in props):
                raise Invalid("properties must be a list of CSS property names")
            out["properties"] = props
    elif tool == "find":
        text, query = _str(d, "text", 500), _str(d, "query", 300)
        if text is None and query is None:
            raise Invalid('pass query (describe the element: "search box", "blue Sign in button") or text (words to find on the page)')
        if text is not None:
            out["text"] = text
        if query is not None:
            out["query"] = query
        _frame(d, out)
        for k in ("case_sensitive", "select"):
            if (b := _bool(d, k)) is not None:
                out[k] = b
        if (v := _num(d, "limit", 1, 100)) is not None:
            out["limit"] = v
    elif tool == "storage":
        kind = _str(d, "kind", 10) or "local"
        if kind not in ("local", "session", "cookies"):
            raise Invalid("kind must be local, session or cookies")
        out["kind"] = kind
        _frame(d, out)
        keys = d.get("keys")
        if keys is not None:
            if not isinstance(keys, list) or len(keys) > 50 or not all(isinstance(x, str) for x in keys):
                raise Invalid("keys must be a list of strings")
            out["keys"] = keys
        if (v := _num(d, "limit", 1, 300)) is not None:
            out["limit"] = v
    elif tool in ("console", "errors", "network", "downloads"):
        if (v := _num(d, "limit", 1, 300 if tool == "network" else 500)) is not None:
            out["limit"] = v
        if (v := _num(d, "wait_ms", 0, 30_000)) is not None:
            out["wait_ms"] = v
        if tool == "console":
            level = _str(d, "level", 60)
            if level is not None:
                if not all(x.strip() in ("all", "log", "info", "warn", "error", "debug", "exception", "violation") for x in level.split(",")):
                    raise Invalid("level must be all, log, info, warn, error, debug, exception or a comma list")
                out["level"] = level
            if (c := _str(d, "contains", 200)) is not None:
                out["contains"] = c
            if (c := _regex(d, "pattern")) is not None:
                out["pattern"] = c
            for k in ("clear", "reload"):
                if (b := _bool(d, k)) is not None:
                    out[k] = b
            if (v := _num(d, "since", 0, 1_000_000_000)) is not None:
                out["since"] = v
        elif tool == "network":
            for k in ("url_contains", "method", "type"):
                if (c := _str(d, k, 300)) is not None:
                    out[k] = c
            if (c := _regex(d, "url_pattern")) is not None:
                out["url_pattern"] = c
            st = d.get("status")
            if st is not None and st != "":
                st = str(st).strip().lower()
                if not re.match(r"^([1-5]\d\d|[1-5]xx)$", st):
                    raise Invalid("status must be like 404 or 4xx")
                out["status"] = st
            for k in ("failed_only", "body", "clear", "reload"):
                if (b := _bool(d, k)) is not None:
                    out[k] = b
            if (v := _num(d, "since", 0, 1_000_000_000)) is not None:
                out["since"] = v
            if (rid := _str(d, "request_id", 80)) is not None:
                out["request_id"] = rid
    elif tool == "dialog":
        action = _str(d, "action", 10) or "status"
        if action not in ("accept", "dismiss", "status"):
            raise Invalid("action must be accept, dismiss or status")
        out["action"] = action
        if (t := _str(d, "text", 2000)) is not None:
            out["text"] = t
    elif tool == "drag":
        out["from"] = _point_spec(d.get("from"), "from")
        if d.get("to") is not None:
            out["to"] = _point_spec(d.get("to"), "to")
        else:
            for k in ("dx", "dy"):
                if (v := _num(d, k, -100_000, 100_000, integer=False)) is not None:
                    out[k] = v
            if "dx" not in out and "dy" not in out:
                raise Invalid("give to ({ref}, {selector} or {x, y}) or dx / dy")
        if (v := _num(d, "steps", 2, 40)) is not None:
            out["steps"] = v
    elif tool == "upload":
        _target(d, out, required=True, coords=True)    # a ref / selector, or x / y of a drop target
        _frame(d, out)
        out["files"] = _upload_files(d)
    elif tool == "emulate":
        if _bool(d, "reset"):
            out["reset"] = True
            return out
        dev = _str(d, "device", 20)
        if dev is not None:
            if dev.lower() not in DEVICES:
                raise Invalid("device must be one of " + ", ".join(DEVICES))
            out["device"] = dev.lower()
        for k, hi in (("width", 4000), ("height", 4000)):
            if (v := _num(d, k, 100, hi)) is not None:
                out[k] = v
        if (v := _num(d, "dpr", 1, 5, integer=False)) is not None:
            out["dpr"] = v
        if (b := _bool(d, "mobile")) is not None:
            out["mobile"] = b
        if (u := _str(d, "user_agent", 400)) is not None:
            out["user_agent"] = u
        cs = _str(d, "color_scheme", 10)
        if cs is not None:
            if cs not in ("dark", "light"):
                raise Invalid("color_scheme must be dark or light")
            out["color_scheme"] = cs
        for k in ("locale", "timezone"):
            if (v := _str(d, k, 60)) is not None:
                out[k] = v
        g = d.get("geolocation")
        if g is not None:
            if not isinstance(g, dict) or not all(isinstance(g.get(k), (int, float)) for k in ("latitude", "longitude")):
                raise Invalid("geolocation must be {latitude, longitude}")
            out["geolocation"] = {"latitude": float(g["latitude"]), "longitude": float(g["longitude"])}
        net = _str(d, "network", 10)
        if net is not None:
            if net not in NETWORKS:
                raise Invalid("network must be one of " + ", ".join(NETWORKS))
            out["network"] = net
        if len(out) == (1 if "tab" in out else 0) + (1 if "background" in out else 0):
            raise Invalid("say what to emulate: device, width + height, user_agent, color_scheme, locale, timezone, geolocation, network, or reset=true")
    elif tool == "pdf":
        for k in ("landscape", "background_graphics"):
            if (b := _bool(d, k)) is not None:
                out[k] = b
    elif tool == "window":
        action = _str(d, "action", 10) or "list"
        if action not in WINDOW_ACTIONS:
            raise Invalid("action must be one of " + ", ".join(WINDOW_ACTIONS))
        out["action"] = action
        if d.get("window") not in (None, ""):
            w = d["window"]
            out["window"] = str(int(w)) if isinstance(w, (int, float)) and not isinstance(w, bool) else _str(d, "window", 64)
        if d.get("tab") not in (None, ""):
            out["tab"] = _tab(d["tab"])     # the window of this tab (resize / move / focus / state / close)
        if action in ("close", "focus", "state", "move", "resize") and "window" not in out and "tab" not in out:
            raise Invalid("window is required (a window id from user_browser_tabs or action=list), or a tab in it")
        if (u := _str(d, "url", 8000)) is not None:
            out["url"] = normalize_url(u)
        st = _str(d, "state", 12)
        if st is not None:
            if st not in WINDOW_STATES:
                raise Invalid("state must be " + ", ".join(WINDOW_STATES))
            out["state"] = st
        if action == "state" and "state" not in out:
            raise Invalid("state is required")
        if (b := _bool(d, "incognito")) is not None:
            out["incognito"] = b
        for k in ("left", "top", "width", "height"):
            if (v := _num(d, k, -10_000, 10_000)) is not None:
                out[k] = v
    elif tool == "form_input":
        _target(d, out, required=True)
        _frame(d, out)
        v = d.get("value", None)
        if "value" not in d or v is None:
            raise Invalid("value is required: text, a number, true / false (checkbox, switch, radio) or a list (multi-select)")
        if isinstance(v, list):
            if len(v) > 50 or not all(isinstance(x, (str, int, float)) and not isinstance(x, bool) for x in v):
                raise Invalid("a value list takes up to 50 strings or numbers")
            v = [str(x) for x in v]
        elif isinstance(v, str):
            if len(v) > FORM_VALUE_MAX:
                raise Invalid(f"value is too long (max {FORM_VALUE_MAX} characters)")
        elif not isinstance(v, (bool, int, float)):
            raise Invalid("value must be text, a number, true / false or a list")
        out["value"] = v
    elif tool == "record":
        action = _str(d, "action", 10) or "status"
        if action not in RECORD_ACTIONS:
            raise Invalid("action must be start, stop, export, status or clear")
        out["action"] = action
        if (n := _num(d, "max_frames", 2, 60)) is not None:
            out["max_frames"] = n
        if (n := _num(d, "width", 320, 1000)) is not None:
            out["width"] = n
        if (n := _num(d, "index", 0, 100)) is not None:
            out["index"] = n
    elif tool == "tab_action":
        action = _str(d, "action", 12, required=True)
        if action not in TAB_ACTIONS:
            raise Invalid("action must be one of " + ", ".join(TAB_ACTIONS))
        out["action"] = action
        if "tab" not in out:
            raise Invalid("tab is required (see user_browser_tabs)")
        if d.get("window") not in (None, ""):
            w = d["window"]
            out["window"] = str(int(w)) if isinstance(w, (int, float)) and not isinstance(w, bool) else _str(d, "window", 64)
        if (v := _num(d, "index", -1, 10_000)) is not None:
            out["index"] = v
        if (t := _str(d, "title", 60) or _str(d, "name", 60)) is not None:    # `name` is accepted for `title`
            out["title"] = t
        if isinstance(d.get("tabs"), list):
            others = [_tab(x) for x in d["tabs"][:50] if x not in (None, "")]
            if others:
                out["tabs"] = others
        c = _str(d, "color", 10)
        if c is not None:
            if c not in GROUP_COLORS:
                raise Invalid("color must be one of " + ", ".join(GROUP_COLORS))
            out["color"] = c
        if action == "move" and "index" not in out and "window" not in out:
            raise Invalid("move needs index and/or window")
    return out


def active_tab(tabs_result: Any) -> str | None:
    """The active tab of the focused window from a ``browser.tabs`` result (else the first active tab)."""
    if not isinstance(tabs_result, dict) or not isinstance(tabs_result.get("tabs"), list):
        return None
    tabs = [t for t in tabs_result["tabs"] if isinstance(t, dict) and t.get("tab") is not None]
    focused = tabs_result.get("focused_window")
    for t in tabs:
        if t.get("active") and focused is not None and str(t.get("window")) == str(focused):
            return str(t["tab"])
    for t in tabs:
        if t.get("active"):
            return str(t["tab"])
    return None


# ------------------------------------------------------------------ the tabs a chat opened (owner 2026-11-27, sf2 #2)
# A chat that opened a tab per page left a pile of identical tabs in the user's Chrome and as many "Idle" screens in the Live
# pane. Now: one tab per chat and browser (a later `open` loads in it), and a finished turn closes the tabs the chat opened
# unless the person needs one (`keep_open` on open / navigate: a sign-in, a 2FA code, an approval, "leave it open") or took it over.

class ChatTabs:
    """session -> {(node_id, tab): {"kind", "keep"}} for the tabs Vixi opened in the user's browsers. In memory only: a restart
    forgets them (nothing is closed that this process did not open)."""

    def __init__(self) -> None:
        self._tabs: dict[str, dict[tuple[str, str], dict[str, Any]]] = {}

    def opened(self, session: str | None, node_id: str | None, tab: Any, keep: bool = False) -> None:
        if not session or not node_id or tab in (None, ""):
            return
        rec = self._tabs.setdefault(session, {}).setdefault((str(node_id), str(tab)), {"keep": False})
        rec["keep"] = rec["keep"] or bool(keep)

    def keep(self, session: str | None, tab: Any, keep: bool = True) -> None:
        for (_, t), rec in (self._tabs.get(session or "") or {}).items():
            if t == str(tab):
                rec["keep"] = keep

    def closed(self, tab: Any, node_id: str | None = None) -> None:
        for tabs in self._tabs.values():
            for key in [k for k in tabs if k[1] == str(tab) and (node_id is None or k[0] == str(node_id))]:
                tabs.pop(key, None)

    def reusable(self, session: str | None, node_id: str | None = None) -> tuple[str, str] | None:
        """The chat's newest tab to load the next page in (in ``node_id``'s browser when given)."""
        tabs = self._tabs.get(session or "") or {}
        for nid, tab in reversed(list(tabs)):
            if node_id is None or nid == str(node_id):
                return nid, tab
        return None

    def take(self, session: str | None) -> list[tuple[str, str]]:
        """At turn end: the chat's tabs to close. Kept ones stay tracked for this one turn end only (the next turn reuses them and
        closes them when it ends, unless it keeps them again)."""
        tabs = self._tabs.get(session or "") or {}
        out = [k for k, rec in tabs.items() if not rec.get("keep")]
        for k in out:
            tabs.pop(k, None)
        for rec in tabs.values():
            rec["keep"] = False
        if not tabs:
            self._tabs.pop(session or "", None)
        return out

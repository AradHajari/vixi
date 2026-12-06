"""The rest of what a best-in-class computer-use tool offers (docs/COMPUTER-PARITY.md): friendly names, keys with repeat, held keys, a mouse
button pressed over several calls, window and app control, open a file, a recording of the run, the clipboard, a screenshot of a region.

Nothing here talks to the screen by itself. `alias` renames a call (and its arguments) into one the node already runs; `Abilities` composes
several of those. Every step goes through `Computer._run`, so the allowed apps, the secret-field rule, approvals, risk keys, hand-offs and
Emergency Stop apply to each step exactly as if the agent had sent it alone.
"""

from __future__ import annotations

import asyncio
import base64
import os
import re
import struct
import time
from pathlib import Path
from typing import Any, Callable

from hermes_node.tools import ToolError
from hermes_node.tools.computer import xplat
from hermes_node.tools.computer.view import refused_as, sips_jpeg

MAX_KEY_STEPS = 60          # key presses one call may send (repeat x chords)
KEY_GAP_S = 0.04            # between two presses of a repeat: an app animating a pressed key drops the next one that arrives at once
HOLD_MAX_S, HOLD_GAP_S = 10.0, 0.1       # hold_key: at most this long, one press per gap (the keyboard's auto-repeat)
POINTER_TTL_S = 60.0        # a mouse_down nobody releases is forgotten after this long
MAX_RECORDINGS = 20         # folders kept under <home>/computer/recordings (the oldest go when a new one starts)
USE_BROWSER = ("a website is not opened with computer_use: it would show the user's whole screen. Next: use the user_browser_* tools "
               "(their own browser, or Vixi's own Chrome window).")

# ---------------------------------------------------------------- names
# Names other computer-use tools use for the same thing: accepted, never listed to the model.
ACTION_ALIASES = {
    "left_click": "click", "type": "type_text", "paste": "paste_text", "left_click_drag": "drag", "hover": "mouse_move",
    "get_app_state": "get_window_state", "read_screen": "get_window_state", "scroll_at": "scroll", "list_windows_all": "list_windows",
    "left_mouse_down": "mouse_down", "left_mouse_up": "mouse_up", "cursor": "cursor_position", "press": "key", "hotkey_chord": "key",
    "close_app": "quit_app", "minimize": "window", "maximize": "window", "move_window": "window", "resize_window": "window",
}
KEY_NAMES = {"enter": "return", "kp_enter": "return", "esc": "escape", "backspace": "delete", "del": "delete", "page_up": "pageup", "pgup": "pageup",
             "prior": "pageup", "page_down": "pagedown", "pgdn": "pagedown", "next": "pagedown", "arrow_up": "up", "arrow_down": "down",
             "arrow_left": "left", "arrow_right": "right", "spacebar": "space", "return": "return", "plus": "+", "minus": "-"}
MAC_MODS = {"command": "cmd", "cmd": "cmd", "super": "cmd", "meta": "cmd", "win": "cmd", "windows": "cmd", "control": "ctrl", "ctrl": "ctrl",
            "alt": "option", "option": "option", "opt": "option", "shift": "shift", "fn": "fn"}
# Windows / Linux: the model says `cmd` for the shortcut key (the driver edge sends ctrl); the logo key stays `win`.
XPLAT_MODS = {"command": "cmd", "cmd": "cmd", "meta": "cmd", "control": "ctrl", "ctrl": "ctrl", "alt": "alt", "option": "alt", "opt": "alt",
              "shift": "shift", "super": "win", "win": "win", "windows": "win", "fn": "fn"}
CLICKS = {"click", "double_click", "right_click", "triple_click", "middle_click"}


def _mods(v: Any, xp: bool) -> list[str]:
    """Modifier keys as a list in the driver's words: a list, or a "cmd+shift" / "cmd shift" string."""
    if isinstance(v, str):
        v = [p for p in re.split(r"[+\s,]+", v) if p]
    table = XPLAT_MODS if xp else MAC_MODS
    return [table.get(str(m).lower(), str(m).lower()) for m in v or []] if isinstance(v, (list, tuple)) else []


def _pair(v: Any) -> tuple[float, float] | None:
    if isinstance(v, (list, tuple)) and len(v) == 2 and all(isinstance(c, (int, float)) and not isinstance(c, bool) for c in v):
        return float(v[0]), float(v[1])
    return None


def alias(action: str, args: dict[str, Any], xp: bool | None = None) -> tuple[str, dict[str, Any]]:
    """The call the node runs for `action` (friendly names and argument spellings become the ones the driver knows)."""
    xp = xplat.is_xplat() if xp is None else xp
    a = dict(args)
    act = ACTION_ALIASES.get(action, action)
    if action == "triple_click":
        act, a["count"] = "click", 3
    elif action == "middle_click":
        act, a["button"] = "click", "middle"
    elif action in ("undo", "redo"):
        act, a["keys"], a["repeat"] = "key", "cmd+z" if action == "undo" else "cmd+shift+z", a.pop("steps", a.get("repeat", 1))
    elif action in ("minimize", "maximize"):
        a.setdefault("op", "minimize" if action == "minimize" else "zoom")
    elif action == "secondary_action":
        act, a["action"] = "click", a.pop("name", a.get("action") or "show_menu")
    # coordinates: [x, y] under the names other tools use
    for k in ("coordinate", "coordinates", "xy", "at", "point"):
        p = _pair(a.get(k))
        if p and "x" not in a and act not in ("zoom", "drag"):
            a.pop(k)
            a["x"], a["y"] = p
    if act == "drag":
        for src, dst in (("start_coordinate", "from"), ("from", "from"), ("start", "from"), ("end", "to"), ("to", "to")):
            p = _pair(a.get(src))
            if p:
                a.pop(src)
                a[f"{dst}_x"], a[f"{dst}_y"] = p
        p = _pair(a.pop("coordinate", None)) if "to_x" not in a else None
        if p:
            a["to_x"], a["to_y"] = p
        path = a.get("path")
        if isinstance(path, list) and len(path) >= 2 and all(_pair(q) for q in path):
            if len(path) == 2:
                a.pop("path")
                (a["from_x"], a["from_y"]), (a["to_x"], a["to_y"]) = path
            else:
                act, a["points"], a["units"] = "stroke", a.pop("path"), "px"
        if isinstance(a.get("duration"), (int, float)) and "duration_ms" not in a:
            a["duration_ms"] = int(a.pop("duration") * 1000)
    if act in CLICKS | {"click", "drag", "scroll", "stroke"}:
        m = _mods(a.pop("modifiers", None) or a.pop("modifier", None), xp)
        if m:
            a["modifier"] = m
    if act == "scroll":
        for src, dst in (("scroll_direction", "direction"), ("scroll_amount", "amount")):
            if src in a:
                a[dst] = a.pop(src)
    if act == "wait" and isinstance(a.get("duration"), (int, float)):
        a.setdefault("seconds", a.pop("duration"))
    if action == "window" or act == "window":
        pass
    return act, a


# ---------------------------------------------------------------- keys
def parse_keys(spec: Any, xp: bool | None = None) -> list[list[str]]:
    """"cmd+shift+s", "Return", "ctrl+a Delete" (a sequence), or ["cmd", "c"] -> chords [[modifiers..., key], ...] in the driver's words."""
    xp = xplat.is_xplat() if xp is None else xp
    table = XPLAT_MODS if xp else MAC_MODS
    if isinstance(spec, (list, tuple)):
        spec = "+".join(str(k) for k in spec)
    if not isinstance(spec, str) or not spec.strip():
        raise ToolError("invalid_args", "key needs `keys`: a combo like \"cmd+shift+s\", one key like \"return\", or several separated by spaces "
                                        "(\"cmd+a delete\"). Names: letters, digits, return, tab, escape, space, delete, up/down/left/right, "
                                        "home, end, pageup, pagedown, f1-f12; modifiers cmd, ctrl, option (alt), shift")
    chords: list[list[str]] = []
    for word in spec.split():
        parts = [p for p in re.split(r"\+(?=.)", word) if p] if len(word) > 1 else [word]
        mods, key = [], None
        for i, p in enumerate(parts):
            low = p.lower()
            if low in table and i < len(parts) - 1:
                mods.append(table[low])
            elif key is None:
                key = KEY_NAMES.get(low, low)
            else:
                raise ToolError("invalid_args", f"'{word}' has two non-modifier keys; send one combo per chord (\"cmd+c cmd+v\")")
        if key is None or (key in table and not mods and False) or (key in table and mods):
            raise ToolError("invalid_args", f"'{word}' is only modifiers: add the key to press with them (\"cmd+shift+s\")")
        chords.append(mods + [key])
    return chords


def chord_call(chord: list[str]) -> tuple[str, dict[str, Any]]:
    """One chord as the call the node knows: a bare key is press_key, a combo is hotkey."""
    return ("press_key", {"key": chord[0]}) if len(chord) == 1 else ("hotkey", {"keys": chord})


# ---------------------------------------------------------------- pictures
def image_size(raw: bytes) -> tuple[int, int] | None:
    """(width, height) of a PNG or JPEG from its header."""
    if raw[:8] == b"\x89PNG\r\n\x1a\n" and len(raw) >= 24:
        return struct.unpack(">II", raw[16:24])
    if raw[:2] == b"\xff\xd8":
        i = 2
        while i + 9 < len(raw):
            if raw[i] != 0xFF:
                i += 1
                continue
            m = raw[i + 1]
            if m in (0xC0, 0xC1, 0xC2):
                h, w = struct.unpack(">HH", raw[i + 5:i + 9])
                return w, h
            if m in (0xD8, 0x01) or 0xD0 <= m <= 0xD7:
                i += 2
                continue
            i += 2 + struct.unpack(">H", raw[i + 2:i + 4])[0]
    return None


def rescale(images: list[dict[str, Any]], scale: float) -> list[dict[str, Any]]:
    """The pictures at `scale` (0.1 to 1) of their size, as JPEG: smaller to send, still readable. A picture that cannot be resized stays."""
    out = []
    for img in images:
        try:
            raw = base64.b64decode(img["data"])
            size = image_size(raw)
            small = sips_jpeg(raw, max(64, int(max(size) * scale)), 70) if size else None
        except (ValueError, KeyError, OSError):
            small = None
        out.append({"mime": "image/jpeg", "data": base64.b64encode(small).decode("ascii"), "width": None, "height": None} if small else img)
    return out


def scale_of(v: Any) -> float | None:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not 0 < v < 1:
        return None
    return max(0.1, float(v))


WINDOW_CONTROLS = {
    "minimize": (("AXMinimizeButton", "MinimizeButton"), ("minimize", "minimise")),
    "zoom": (("AXZoomButton", "ZoomButton"), ("zoom", "maximize", "maximise", "restore")),
    "fullscreen": (("AXFullScreenButton", "FullScreenButton"), ("enter full screen", "exit full screen", "full screen")),
    "close": (("AXCloseButton", "CloseButton"), ("close",)),
}


def find_control(elements: list[Any], op: str) -> dict[str, Any] | None:
    """The window's own minimize / zoom / full-screen / close button in a window read: by subrole (macOS), else by its label."""
    subs, labels = WINDOW_CONTROLS[op]
    els = [e for e in elements if isinstance(e, dict) and e.get("element_token")]
    hit = [e for e in els if str(e.get("subrole") or "") in subs]
    if not hit:
        hit = [e for e in els if str(e.get("label") or e.get("title") or "").strip().lower() in labels
               and "button" in str(e.get("role") or "").lower()]
    return hit[0] if hit else None


class Abilities:
    """Mixed into `Computer`: the composed actions (`COMPOSED` in constants.py). Uses `self._run`, `self.ctx`, `self.mem`, `self.actions`."""

    # set by the node to the file tools' workspace resolver (path -> real path inside an allowed folder, or ToolError)
    resolve_path: Callable[[str], str] | None = None

    async def _compose(self, tool: str, args: dict[str, Any], timeout_s: float, cancel: asyncio.Event | None, look: bool) -> dict[str, Any]:
        fn = getattr(self, f"_do_{tool}")
        return await fn(args, timeout_s, cancel, look)

    # ------------------------------------------------------------ helpers
    @staticmethod
    def _base(args: dict[str, Any], *own: str) -> dict[str, Any]:
        """The arguments that name where the step goes (pid, window_id, element_token, approval_mode, ...): everything but this action's own."""
        return {k: v for k, v in args.items() if k not in own}

    def _pid_of(self, args: dict[str, Any]) -> int:
        """The pid of the app an action names (`pid`, or `bundle_id` / `app` as list_apps showed it)."""
        if args.get("pid") is not None:
            return int(args["pid"])
        want = str(args.get("bundle_id") or args.get("app") or "").lower()
        if want:
            for pid, bundle in self.mem.pid_bundle.items():
                if bundle.lower() == want:
                    return int(pid)
            for (kind, pid), (bundle, name) in self.mem.targets.items():
                if kind == "pid" and (bundle.lower() == want or (name or "").lower() == want):
                    return int(pid)
        raise ToolError("unknown_app", "name the app by pid: call list_apps (it lists running apps with their pid and bundle_id), then pass pid")

    def _app_name(self, pid: int) -> str:
        t = self.mem.targets.get(("pid", str(pid)))
        if t and t[1]:
            return t[1]
        bundle = self.mem.pid_bundle.get(str(pid)) or (t[0] if t else "")
        return bundle.rsplit(".", 1)[-1].capitalize() if bundle else ""

    async def _direct(self, tool: str, args: dict[str, Any], timeout: float = 10.0) -> Any:
        """A driver call that is not an action on a window (cursor and recording state): inside the session, never named by the agent."""
        async with self.ctx.lock:
            await self._ensure_session()
            return await self._driver_call(tool, args, timeout)

    def _failed(self, out: dict[str, Any]) -> bool:
        res = out.get("result")
        return isinstance(res, dict) and (refused_as(res, "") or res.get("ok") is False and bool(res.get("code")))

    # ------------------------------------------------------------ clicks with modifiers or a count of three
    async def _pixel_click(self, tool: str, call_args: dict[str, Any]) -> Any:
        """A click that the accessibility press cannot express: with modifier keys held (the driver sends those as real mouse input in the
        front, so on the user's own computer it is a hand-off) or three clicks (a line). Runs at the element's centre when given a token.
        None: no point to click at (the normal route reports why)."""
        acts, mem = self.actions, self.mem
        at = {k: call_args[k] for k in ("pid", "window_id", "modifier", "count", "button") if call_args.get(k) is not None}
        if isinstance(call_args.get("x"), (int, float)) and isinstance(call_args.get("y"), (int, float)):
            at.update(x=call_args["x"], y=call_args["y"])
        else:
            fr, g = mem.frame_of(call_args), mem.geom
            if not fr or not g or str(g.get("window_id")) != str(fr[1]):
                return None
            f = fr[2]
            at.update(zip(("x", "y"), acts.canvas.px(float(f["x"]) + float(f["w"]) / 2, float(f["y"]) + float(f["h"]) / 2)))
            at.update(pid=fr[0], window_id=fr[1])
        from hermes_node.tools.computer.actions import needs_front
        on_host, res = acts.on_host, None
        if on_host and not at.get("modifier"):
            res = await acts.call(tool, at, 15.0)          # three clicks need no front where the window is visible
            if not needs_front(res):
                return res
        async with acts.fg(f"{tool}:modifier" if at.get("modifier") else f"{tool}:x{at.get('count', 1)}", at["pid"], at["window_id"]):
            if not on_host:
                await acts.call("bring_to_front", {"pid": at["pid"], "window_id": at["window_id"]}, 8.0)
            res = await acts.call(tool, {**at, "delivery_mode": "foreground"}, 20.0)
        return {**res, "lane": "fg"} if isinstance(res, dict) else res

    # ------------------------------------------------------------ keys
    async def _do_key(self, args, timeout_s, cancel, look):
        """Key combos (`cmd+shift+s`), one key, or a sequence (`cmd+a delete`), repeated up to 60 times in all."""
        chords = parse_keys(args.get("keys") if args.get("keys") is not None else args.get("key", args.get("text")))
        try:
            repeat = int(args.get("repeat", 1))
        except (TypeError, ValueError):
            repeat = 1
        steps = chords * max(1, repeat)
        if len(steps) > MAX_KEY_STEPS:
            raise ToolError("invalid_args", f"at most {MAX_KEY_STEPS} key presses in one call (repeat x keys): lower repeat, or send it again")
        base = self._base(args, "keys", "key", "text", "repeat", "steps")
        return await self._press(steps, base, timeout_s, cancel, look, KEY_GAP_S)

    async def _do_hold_key(self, args, timeout_s, cancel, look):
        """Hold a key for `seconds` (at most 10): sent as the keyboard's auto-repeat (one press every 0.1 s). The driver has no separate key
        down / key up, so a key that must stay pressed while something else happens is not possible; clicks take `modifiers` for that."""
        chords = parse_keys(args.get("keys") if args.get("keys") is not None else args.get("key", args.get("text")))
        if len(chords) != 1:
            raise ToolError("invalid_args", "hold_key holds one key or combo (\"w\", \"shift+up\")")
        try:
            secs = float(args.get("seconds", args.get("duration", 1.0)))
        except (TypeError, ValueError):
            secs = 1.0
        secs = min(max(secs, 0.1), HOLD_MAX_S)
        n = max(1, round(secs * 10))
        base = self._base(args, "keys", "key", "text", "seconds", "duration")
        out = await self._press(chords * n, base, timeout_s, cancel, look, HOLD_GAP_S)
        if isinstance(out.get("result"), dict):
            out["result"].update(held_seconds=secs, note="sent as repeated presses at the keyboard repeat rate (no separate key-down and key-up)")
        return out

    async def _press(self, steps: list[list[str]], base: dict[str, Any], timeout_s: float, cancel: asyncio.Event | None, look: bool,
                     gap: float) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for i, chord in enumerate(steps):
            tool, extra = chord_call(chord)
            out = await self._run(tool, {**base, **extra}, timeout_s, cancel, look=look and i == len(steps) - 1)
            if self._failed(out):
                out["result"] = {**out["result"], "sent": i, "of": len(steps)}
                return out
            if i < len(steps) - 1:
                await asyncio.sleep(gap)
        if isinstance(out.get("result"), dict) and len(steps) > 1:
            out["result"] = {**out["result"], "sent": len(steps)}
        return out

    # ------------------------------------------------------------ the pointer
    async def _do_mouse_move(self, args, timeout_s, cancel, look):
        """Move the pointer: in the background only the agent's own cursor moves (and a hover-only control is revealed where the app allows).
        Between mouse_down and mouse_up it adds a waypoint to the drag. `real: true` moves the user's real pointer: a hand-off, like any
        step that needs the front."""
        pend = self.ctx.pointer
        if pend and self.clock() - pend["at"] <= POINTER_TTL_S and isinstance(args.get("x"), (int, float)):
            pend["path"].append([float(args["x"]), float(args["y"])])
            return {"result": {"ok": True, "waypoints": len(pend["path"]) - 1, "note": "the button is pressed for real at mouse_up"}}
        a = self._base(args, "real")
        if args.get("real") is True:
            a["delivery_mode"] = "foreground"
        return await self._run("move_cursor", a, timeout_s, cancel, look=False)

    async def _do_mouse_down(self, args, timeout_s, cancel, look):
        """Start a press-drag-release: nothing is pressed now. The press, the moves and the release are sent together at mouse_up, so a
        button is never left held between turns (a stuck button on the user's screen is impossible)."""
        p = args.get("x"), args.get("y")
        if args.get("pid") is None or args.get("window_id") is None or not all(isinstance(c, (int, float)) for c in p):
            raise ToolError("invalid_args", "mouse_down needs pid, window_id and x, y (picture pixels of that window)")
        self.ctx.pointer = {"at": self.clock(), "pid": args["pid"], "window_id": args["window_id"], "path": [[float(p[0]), float(p[1])]],
                            "button": args.get("button") or "left", "modifier": args.get("modifier")}
        return {"result": {"ok": True, "pressed": False, "next": "mouse_move to the waypoints (optional), then mouse_up at the end point: "
                                                               "the drag happens then (nothing is held in between)"}}

    async def _do_mouse_up(self, args, timeout_s, cancel, look):
        pend, self.ctx.pointer = self.ctx.pointer, None
        if not pend or self.clock() - pend["at"] > POINTER_TTL_S:
            raise ToolError("no_mouse_down", "there is no mouse_down to release (or it was more than a minute ago). Next: mouse_down at the "
                                             "start point, then mouse_up at the end point, or use drag {from_x, from_y, to_x, to_y}")
        if isinstance(args.get("x"), (int, float)) and isinstance(args.get("y"), (int, float)):
            pend["path"].append([float(args["x"]), float(args["y"])])
        path = [p for i, p in enumerate(pend["path"]) if i == 0 or p != pend["path"][i - 1]]
        where = {"pid": pend["pid"], "window_id": pend["window_id"], **{k: v for k, v in args.items() if k in ("approval_mode", "auto_allow")}}
        mod = {"modifier": pend["modifier"]} if pend.get("modifier") else {}
        if len(path) == 1:
            return await self._run("click", {**where, "x": path[0][0], "y": path[0][1], "button": pend["button"], **mod}, timeout_s, cancel, look=look)
        if len(path) == 2:
            drag = {"from_x": path[0][0], "from_y": path[0][1], "to_x": path[1][0], "to_y": path[1][1], "button": pend["button"], **mod}
            return await self._run("drag", {**where, **drag}, timeout_s, cancel, look=look)
        return await self._run("stroke", {**where, "points": path, "units": "px", **mod}, timeout_s, cancel, look=look)

    async def _do_cursor_position(self, args, timeout_s, cancel, look):
        """Where the agent's own cursor is (screen points). The user's real pointer is theirs: it is not reported on their own Mac; on
        Vixi's own desktop it is the pointer there."""
        host = self.ctx.desk.is_host
        res = await self._direct("get_agent_cursor_state" if host else "get_cursor_position", {})
        return {"result": {**(res if isinstance(res, dict) else {"value": res}), "of": "agent_cursor" if host else "pointer"}}

    # ------------------------------------------------------------ apps and windows
    async def _do_quit_app(self, args, timeout_s, cancel, look):
        """Quit an app the way a person does (its Quit menu item; Windows / Linux: the quit shortcut), so it can ask to save. Always asks the
        user. `force: true` force-quits an app Vixi launched itself."""
        pid = self._pid_of(args)
        base = self._base(args, "bundle_id", "app", "force", "pid")
        if args.get("force") is True:
            return await self._run("kill_app", {**base, "pid": pid}, timeout_s, cancel, look=False)
        if xplat.is_xplat():
            wid = await self._main_window(pid)
            out = await self._run("hotkey", {**base, "pid": pid, "window_id": wid, "keys": ["cmd", "q"]}, timeout_s, cancel, look=False)
        else:
            name = self._app_name(pid)
            if not name:
                raise ToolError("unknown_app", "call list_apps first so Vixi knows the app's name, then quit_app {pid}")
            out = await self._run("invoke_menu", {**base, "pid": pid, "path": [name, f"Quit {name}"]}, timeout_s, cancel, look=False)
        if not self._failed(out):
            await asyncio.sleep(0.5)
            apps = await self._direct("list_apps", {}, 10.0)
            running = any(isinstance(a, dict) and a.get("pid") == pid and a.get("running", True) for a in (apps or {}).get("apps", []))
            out["result"] = {**(out.get("result") if isinstance(out.get("result"), dict) else {}), "quit": not running,
                             **({} if not running else {"hint": "still running: it may be asking to save. Look at the app's window and answer its sheet, "
                                                                  "or quit_app again; force: true is the last resort"})}
        return out

    async def _do_hide_app(self, args, timeout_s, cancel, look):
        """Hide an app (macOS: its Hide menu item; Windows / Linux: minimize its window). It keeps running."""
        pid = self._pid_of(args)
        base = self._base(args, "bundle_id", "app", "pid")
        if xplat.is_xplat():
            return await self._do_window({**base, "pid": pid, "window_id": await self._main_window(pid), "op": "minimize"}, timeout_s, cancel, look)
        name = self._app_name(pid)
        if not name:
            raise ToolError("unknown_app", "call list_apps first so Vixi knows the app's name, then hide_app {pid}")
        return await self._run("invoke_menu", {**base, "pid": pid, "path": [name, f"Hide {name}"]}, timeout_s, cancel, look=look)

    async def _main_window(self, pid: int) -> Any:
        res = await self._direct("list_windows", {"pid": pid}, 10.0)
        wins = [w for w in (res or {}).get("windows", []) if isinstance(w, dict) and w.get("pid") == pid]
        wins.sort(key=lambda w: ((w.get("bounds") or {}).get("width", 0) * (w.get("bounds") or {}).get("height", 0)), reverse=True)
        if not wins:
            raise ToolError("no_window", "that app has no window to act on. Next: list_windows {pid}, or launch_app it first")
        return wins[0]["window_id"]

    async def _do_window(self, args, timeout_s, cancel, look):
        """Window control by `op`: minimize | zoom | fullscreen | close | restore, or move / resize by x, y, width, height (any you leave out
        keep their value). minimize / zoom / fullscreen / close press the window's own button, in the background; close always asks;
        restore brings a minimized window back and is a hand-off on the user's own computer."""
        pid, wid = args.get("pid"), args.get("window_id")
        if pid is None or wid is None:
            raise ToolError("needs_target", "name the window: pid and window_id from list_windows")
        base = self._base(args, "op", "x", "y", "width", "height")
        op = str(args.get("op") or "").lower().replace("-", "").replace("_", "")
        op = {"maximize": "zoom", "unminimize": "restore", "fullscreen": "fullscreen", "enterfullscreen": "fullscreen"}.get(op, op)
        geometry = [args.get(k) for k in ("x", "y", "width", "height")]
        if op in WINDOW_CONTROLS:
            st = await self.actions._read(pid, wid, shot=False)
            el = find_control((st or {}).get("elements") or [], op)
            if not el:
                raise ToolError("no_window_control", f"this window has no {op} button Vixi can press (an app-drawn window, or another Space). "
                                                     "Next: move or resize it with x, y, width, height, or use a keyboard shortcut (key).")
            out = await self._run("click", {**base, "element_token": el["element_token"]}, timeout_s, cancel, look=look)
            if isinstance(out.get("result"), dict):
                out["result"]["window_op"] = op
            return out
        if op == "restore":
            async with self.actions.fg("restore_window", pid, wid):
                res = await self._driver_call("bring_to_front", {"pid": pid, "window_id": wid}, 8.0)
            win = await self._window_info(pid, wid)
            return {"result": {"ok": not refused_as(res or {}, ""), "window_op": "restore", "window": win,
                               **({} if win and win.get("is_on_screen") else {"hint": "the window is still not on screen: it may be on another Space or still minimized"})}}
        if op and op != "frame":
            raise ToolError("invalid_args", "window op is one of minimize, zoom, fullscreen, close, restore; or give x, y, width, height to move / resize")
        if not any(isinstance(v, (int, float)) for v in geometry):
            raise ToolError("invalid_args", "window needs op (minimize, zoom, fullscreen, close, restore) or x, y, width, height to move / resize")
        win = await self._window_info(pid, wid)
        b = (win or {}).get("bounds") or {}
        frame = {}
        for k, v in zip(("x", "y", "width", "height"), geometry):
            v = v if isinstance(v, (int, float)) and not isinstance(v, bool) else b.get(k)
            if not isinstance(v, (int, float)):
                raise ToolError("window_unreadable", "that window's position is unknown: call list_windows {pid}, then pass all of x, y, width, height")
            frame[k] = v
        return await self._run("set_window_frame", {**base, **frame}, timeout_s, cancel, look=look)

    async def _window_info(self, pid: Any, wid: Any) -> dict[str, Any] | None:
        res = await self._direct("list_windows", {"pid": pid}, 10.0)
        return next((w for w in (res or {}).get("windows", []) if isinstance(w, dict) and w.get("window_id") == wid), None)

    async def _do_open(self, args, timeout_s, cancel, look):
        """Open a file (a folder the user allowed) or a non-web link in an allowed app (`bundle_id`). The app raises its window, so on the user's
        own computer this is a hand-off: it waits for the user to be idle, is refused if the user switched hand-offs off, and gives the front back.
        Websites are never opened here."""
        items = [x for k in ("urls", "url", "path", "file", "paths") for x in (args.get(k) if isinstance(args.get(k), list) else [args.get(k)]) if x]
        if not items or not all(isinstance(x, str) for x in items):
            raise ToolError("invalid_args", "open needs `path` (a file in a folder the user allowed) or `url` (a non-web link), and `bundle_id` of "
                                            "the allowed app that opens it")
        if not isinstance(args.get("bundle_id"), str):
            raise ToolError("invalid_args", "open needs `bundle_id`: the allowed app that should open it (list_apps shows them)")
        urls = []
        for x in items:
            if re.match(r"^(https?|ftp|ws)s?:", x, re.I):
                raise ToolError("use_browser_tools", USE_BROWSER)
            if re.match(r"^[a-z][a-z0-9+.\-]+:(?!\\)", x, re.I) and not re.match(r"^[A-Za-z]:[\\/]", x):
                urls.append(x)         # mailto:, tel:, a custom scheme: handed to the app as it is
                continue
            if self.resolve_path is None:
                raise ToolError("no_workspaces", "no folder is allowed for Vixi on this computer yet: the user adds one in Vixi AI > Settings")
            urls.append(self.resolve_path(x))
        base = self._base(args, "url", "urls", "path", "file", "paths")
        self.ctx.opening = True
        try:
            return await self._run("launch_app", {**base, "urls": urls}, timeout_s, cancel, look=False)
        finally:
            self.ctx.opening = False

    # ------------------------------------------------------------ looking
    async def _do_screenshot(self, args, timeout_s, cancel, look):
        """The window's picture and elements (get_window_state), or just `region` [x1, y1, x2, y2] of it enlarged (zoom), at `scale` 0.1-1 of
        the size (smaller to send)."""
        region = args.get("region")
        base = self._base(args, "region", "scale")
        if region is not None:
            if not (isinstance(region, (list, tuple)) and len(region) == 4 and all(isinstance(v, (int, float)) for v in region)):
                raise ToolError("invalid_args", "region is [x1, y1, x2, y2] in picture pixels of the window (top-left and bottom-right corners)")
            out = await self._run("zoom", {**base, **dict(zip(("x1", "y1", "x2", "y2"), region))}, timeout_s, cancel, look=False)
        else:
            out = await self._run("get_window_state", base, timeout_s, cancel, look=False)
        sc = scale_of(args.get("scale"))
        if sc and out.get("images"):
            out["images"] = await asyncio.to_thread(rescale, out["images"], sc)
        return out

    async def _do_export_image(self, args, timeout_s, cancel, look):
        """Save the window's picture as a file in a folder the user allowed (`name`, `folder`): for the user to keep or other tools to use."""
        if self.resolve_path is None:
            raise ToolError("no_workspaces", "no folder is allowed for Vixi on this computer yet: the user adds one in Vixi AI > Settings")
        name = os.path.basename(str(args.get("name") or "").strip()) or time.strftime("window-%Y%m%d-%H%M%S")
        out = await self._run("get_window_state", self._base(args, "name", "folder"), timeout_s, cancel, look=False)
        img = (out.get("images") or [None])[-1]
        if not img:
            raise ToolError("no_picture", "the window gave no picture to save: read it first (get_window_state), or it is on another Space")
        ext = "png" if img.get("mime") == "image/png" else "jpg"
        if not name.lower().endswith((".png", ".jpg", ".jpeg")):
            name += f".{ext}"
        dest = self.resolve_path(os.path.join(str(args.get("folder") or "."), name))
        from hermes_node.tools.paths import deny_sensitive_write
        deny_sensitive_write(dest, name)
        raw = base64.b64decode(img["data"])
        Path(dest).parent.mkdir(parents=True, exist_ok=True)
        Path(dest).write_bytes(raw)
        return {"result": {"ok": True, "saved": dest, "bytes": len(raw)}}

    # ------------------------------------------------------------ recording a run
    async def _do_record(self, args, timeout_s, cancel, look):
        """`on: true` starts a recording of this run on the user's computer (each step's before / after picture and what was done, plus a
        video on a Mac); `on: false` stops it. The files stay on the user's computer (<node home>/computer/recordings): they are for the user to
        replay or check, not sent to the model. Asks the user first."""
        on = args.get("on", args.get("state", True)) not in (False, "stop", "off")
        mode = args.get("approval_mode") if args.get("approval_mode") in ("manual", "smart", "auto") else None
        allow = frozenset(str(k) for k in args.get("auto_allow") or [] if isinstance(k, str)) if mode == "auto" else frozenset()
        if on:
            async with self.ctx.lock:
                await self._ensure_session()
                await self._approve("record", {}, mode, self._epoch, allow)
            root = self.home / "computer" / "recordings"
            root.mkdir(parents=True, exist_ok=True)
            for old in sorted(p for p in root.iterdir() if p.is_dir())[:-(MAX_RECORDINGS - 1)]:
                import shutil
                shutil.rmtree(old, ignore_errors=True)
            folder = root / time.strftime("%Y%m%d-%H%M%S")
            folder.mkdir(exist_ok=True)
            res = await self._direct("start_recording", {"output_dir": str(folder), "record_video": not xplat.is_xplat()}, 20.0)
            if isinstance(res, dict) and refused_as(res, ""):
                return {"result": res}
            return {"result": {"ok": True, "recording": True, "folder": str(folder),
                               "note": "steps from now on are saved on the user's computer (before / after picture and action per step). record {on: false} stops it"}}
        res = await self._direct("stop_recording", {}, 30.0)
        state = await self._direct("get_recording_state", {}, 10.0)
        return {"result": {"ok": True, "recording": False, **({"stopped": res} if isinstance(res, dict) else {}),
                           **({"state": state} if isinstance(state, dict) else {})}}

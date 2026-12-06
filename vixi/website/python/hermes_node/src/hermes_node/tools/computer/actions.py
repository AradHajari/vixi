"""Things the node does for the agent around a driver call: pixel -> element, healing stale tokens, typing into the focused field,
long text as a value, launching into a readable window, auxiliary windows, and the picture that comes back after an action."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re
from typing import Any, AsyncIterator, Awaitable, Callable

from hermes_node.osutil import pid_alive
from hermes_node.tools import ToolError
from hermes_node.tools.computer import ocr
from hermes_node.tools.computer.constants import (INPUT_TOOLS, TYPING_TOOLS, LONG_TEXT_CHARS, LOOK_AFTER, LOOK_AFTER_SETTLE_S, LOOK_SETTLE_CONFIRMED_S, LOOK_SETTLE_S, MAY_OPEN_WINDOW, SHEET_DONE_BUTTONS, SNAPSHOT_MAX_AGE_S)
from hermes_node.tools.computer.constants import IMAGE_KEYS, TARGETED
from hermes_node.tools.computer.canvas import Canvas
from hermes_node.tools.computer.menus import Menus, _norm
from hermes_node.tools.computer.guard import OFF_SPACE_MESSAGE, is_secret, mentions_secret, sheet_tokens as sheet_tokens_of
from hermes_node.tools.computer.memory import ScreenMemory
from hermes_node.tools.computer.windows import classify
from hermes_node.tools.computer.handoff import Burst, Desk
from hermes_node.tools.computer.view import CLICKABLE_ROLES, TEXT_INPUT_ROLES, image_changed, off_space, refusal_code, refused_as

Call = Callable[[str, dict[str, Any], float], Awaitable[Any]]      # (tool, args, timeout) -> driver answer; adds the session itself
MIN_WINDOW_H = 100      # a freshly opening window is often still a 52 px strip


PANEL_NOTE = ("This window's own tree is empty (a panel or popover). You can still act in it: click x, y (picture pixels), type_text, press_key "
              "with its window_id. The node brings that exact window to the front and checks it is here before anything is sent; if it cannot, "
              "the call is refused with off_space and nothing is typed.")
log = logging.getLogger("hermes_node.computer")
_PID_LINE = re.compile(r'"pid"\s*=\s*(\d+)')


def _alive(pid: int) -> bool:
    return pid_alive(pid)      # never os.kill(pid, 0) directly: on Windows that terminates the process


async def _lsappinfo_pid(bundle_id: str) -> int | None:
    """`lsappinfo info -only pid -app <bundle>` prints `"pid"=1234`; nothing (or an error) when the app is not running."""
    try:
        proc = await asyncio.create_subprocess_exec("/usr/bin/lsappinfo", "info", "-only", "pid", "-app", bundle_id,
                                                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
        out, _ = await asyncio.wait_for(proc.communicate(), 2.0)
    except (OSError, asyncio.TimeoutError):
        return None
    m = _PID_LINE.search(out.decode("utf-8", "replace"))
    return int(m.group(1)) if m else None


def sized_windows(res: Any, pid: Any = None) -> list[dict[str, Any]]:
    """The real-sized windows of a listing, the visible ones (then the largest) first. A launched window is often not "on screen"
    yet (another Space, behind others); the driver reads it all the same, so any real-sized window counts."""
    wins = [w for w in ((res or {}).get("windows") or []) if isinstance(w, dict) and (pid is None or w.get("pid") == pid)
            and (w.get("bounds") or {}).get("height", 0) > MIN_WINDOW_H]
    wins.sort(key=lambda w: (bool(w.get("is_on_screen")), w["bounds"].get("width", 0) * w["bounds"].get("height", 0)), reverse=True)
    return wins


def view_args(pid: Any, window_id: Any, shot: bool = True) -> dict[str, Any]:
    """Arguments to read a window. `shot=False` for the node's own reads (tokens, state): no picture is captured or encoded."""
    return {"pid": pid, **({"window_id": window_id} if window_id is not None else {}), **({} if shot else {"include_screenshot": False})}


def settle_for(res: Any) -> float:
    """How long to wait before looking again: short when the driver itself confirmed the effect (or pressed through accessibility)."""
    if isinstance(res, dict) and (res.get("effect") == "confirmed" or res.get("via") in ("ax_press", "ax", "accessibility")):
        return LOOK_SETTLE_CONFIRMED_S
    return LOOK_SETTLE_S


def own_label(e: dict[str, Any]) -> Any:
    """An element's label, or None when it has none of its own: a Save sheet's name field is labelled with its own content, which
    changes as soon as text goes in."""
    label = e.get("label") or e.get("title")
    return None if not label or label == e.get("value") else label


def _at(e: dict[str, Any], frame: Any) -> bool:
    f = e.get("frame") if isinstance(e.get("frame"), dict) else {}
    return isinstance(frame, dict) and abs(f.get("x", -999) - frame.get("x", 0)) <= 4 and abs(f.get("y", -999) - frame.get("y", 0)) <= 4


def find_field(old: dict[str, Any], elements: list[Any]) -> dict[str, Any] | None:
    """The element of a fresh read that is `old` (a field of a sheet whose label may have changed with its content): by role, label and
    place; else by its token; else the one of that role at the same place; else the only one of that role in the sheet, or the focused
    one. None when it is not clearly one element: never a guess between several."""
    els = [e for e in elements if isinstance(e, dict) and e.get("element_token")]
    token = match_element(old, els)
    if token is None:
        token = next((e["element_token"] for e in els if e["element_token"] == old.get("element_token") and e.get("role") == old.get("role")), None)
    if token is None:
        near = [e for e in els if e.get("role") == old.get("role") and _at(e, old.get("frame"))]
        token = near[0]["element_token"] if len(near) == 1 else None
    if token is None:
        inside = sheet_tokens_of(els)
        mine = [e for e in els if e.get("role") == old.get("role") and e["element_token"] in inside]
        focused = [e for e in mine if e.get("focused") is True]
        token = mine[0]["element_token"] if len(mine) == 1 else focused[0]["element_token"] if len(focused) == 1 else None
    return next((e for e in els if e["element_token"] == token), None)


def open_menu(elements: list[Any], popup: dict[str, Any]) -> tuple[bool, list[dict[str, Any]]]:
    """(is a menu open under this pop-up button, its items): the elements deeper than the pop-up, up to the next one at its depth. A
    driver may show the menu (an AXMenu, or the pop-up `expanded`) without its items: then (True, [])."""
    items: list[dict[str, Any]] = []
    shown, inside = popup.get("expanded") is True, False
    for e in elements:
        if not isinstance(e, dict):
            continue
        if e.get("element_token") == popup.get("element_token"):
            inside = True
            continue
        if inside:
            if isinstance(e.get("depth"), int) and isinstance(popup.get("depth"), int) and e["depth"] <= popup["depth"]:
                break
            shown = shown or e.get("role") in ("AXMenu", "AXMenuItem")
            if e.get("role") == "AXMenuItem" and e.get("element_token"):
                items.append(e)
    return shown, items


def match_element(old: dict[str, Any], elements: list[Any]) -> str | None:
    """The token of the element in a fresh read that is the same as `old` (same role and label; the nearest to where it was when
    several match). None when it is not clearly one element: never a guess."""
    role, label, frame = old.get("role"), own_label(old), old.get("frame")
    same = [e for e in elements if isinstance(e, dict) and e.get("role") == role and own_label(e) == label and e.get("element_token")]
    if len(same) > 1 and isinstance(frame, dict):
        def far(e: dict[str, Any]) -> float:
            f = e.get("frame") if isinstance(e.get("frame"), dict) else {}
            return abs(f.get("x", 0) - frame.get("x", 0)) + abs(f.get("y", 0) - frame.get("y", 0))
        same.sort(key=far)
        if far(same[0]) > 4 or far(same[1]) <= far(same[0]) + 4:
            return None
    elif len(same) != 1 or not label:
        # an element with no label (a Save sheet's name field) is the same element when it sits at the same place and nothing else of its role does
        if not label and isinstance(frame, dict):
            near = [e for e in same if _at(e, frame)]
            return near[0]["element_token"] if len(near) == 1 else None
        return None
    if isinstance(frame, dict) and isinstance(same[0].get("frame"), dict):
        # one element with that name, but it must still be where the old one was (within its own size): a same-named element
        # elsewhere (a history row, a hidden twin) is a different element, and pressing it is a wrong click
        f, g = frame, same[0]["frame"]
        reach = max(f.get("w", f.get("width", 0)) or 0, f.get("h", f.get("height", 0)) or 0, 20)
        if abs(g.get("x", 0) - f.get("x", 0)) > reach or abs(g.get("y", 0) - f.get("y", 0)) > reach:
            return None
    return same[0]["element_token"]


# Refusals that mean "this needs the app in front" (AppKit disables menu items and default buttons of an inactive app; some surfaces drop
# input that is not foreground). On the host they go through the hand-off gate; on Vixi's own desktop they are simply re-sent foreground.
KEY_NAMES = {" ": "space", "\n": "return", "\t": "tab"}
PLAIN_KEYS = set("=-/.,;'[]\\`")
SHIFTED = {"*": "8", "+": "=", "(": "9", ")": "0", "%": "5", "$": "4", "#": "3", "@": "2", "!": "1", "^": "6", "&": "7", "_": "-",
           ":": ";", '"': "'", "<": ",", ">": ".", "?": "/", "{": "[", "}": "]", "|": "\\", "~": "`"}
FG_CODES = ("background_unavailable", "window_not_key", "element_disabled")
FG_TOOLS = ("click", "double_click", "right_click", "drag", "scroll", "press_key", "hotkey", "type_text")


def needs_front(res: Any) -> bool:
    """Did the driver refuse only because the app is not in front? (element_disabled counts only when the driver says the background
    is why: a really disabled button stays a refusal.)"""
    if not isinstance(res, dict) or not refused_as(res, ""):
        return False
    r = res.get("refusal") if isinstance(res.get("refusal"), dict) else {}
    code = str(r.get("driver_code") or r.get("code") or res.get("code") or "")
    msg = str(r.get("message") or res.get("reason") or "").lower()
    if code == "element_disabled":
        return "background" in msg
    return code in FG_CODES or "background_unavailable" in msg or "disabled while the app is in the background" in msg


class Actions:
    def __init__(self, mem: ScreenMemory, call: Call, desk: Desk | None = None):
        self.mem, self.call = mem, call
        self.desk = desk if desk is not None else Desk(id="vm-test", kind="vm")
        self.burst: Burst | None = None          # the last hand-off of the current action (reported as `handoff`)
        self._sheet_name = ""                    # the last name typed into a sheet's field
        self._owners: dict[str, Any] = {}        # window id -> the pid that owns it when that is not the app (a sandboxed panel's service)
        self.canvas = Canvas(self)
        self.menus = Menus(self)

    # ------------------------------------------------------------ the one way to put an app in front (docs/COMPUTER-USE-V2.md §2.3)
    @property
    def on_host(self) -> bool:
        return self.desk.is_host

    async def on_current_space(self, pid: Any, wid: Any) -> bool | None:
        """Is the window on the Space the user is looking at? (None: unknown, e.g. a window that is not listed.)"""
        if pid is None or wid is None:
            return None
        try:
            res = await self.call("list_windows", {"pid": pid}, 8.0)
        except Exception:  # noqa: BLE001
            return None
        rec = next((w for w in (res or {}).get("windows") or [] if isinstance(w, dict) and str(w.get("window_id")) == str(wid)), None)
        return None if rec is None else rec.get("on_current_space") is not False

    @contextlib.asynccontextmanager
    async def fg(self, reason: str, pid: Any = None, wid: Any = None) -> AsyncIterator[Burst]:
        """Hold the desk's foreground for one step: every bring_to_front, foreground delivery, desktop-scope event and clipboard paste
        in this module happens inside one of these. On the host the gate decides (idle user, same Space, setting); on a VM it only
        keeps two agents from fighting over the one key window."""
        here = await self.on_current_space(pid, wid) if self.on_host else None
        async with self.desk.foreground(reason, on_current_space=here) as b:
            self.burst = b
            yield b

    async def retry_in_front(self, tool: str, call_args: dict[str, Any], res: dict[str, Any]) -> dict[str, Any]:
        """The driver refused only because the app is not in front: re-send it in the foreground, through the gate. invoke_menu has no
        foreground mode: the window is brought to the front for it (and the user's app is given the front back by the gate)."""
        if not needs_front(res):
            return res
        pid, wid = call_args.get("pid"), call_args.get("window_id")
        async with self.fg(f"{tool}:{refusal_code(res) or 'background_unavailable'}", pid, wid):
            if tool == "invoke_menu":
                if wid is not None:
                    await self.call("bring_to_front", {"pid": pid, "window_id": wid}, 8.0)
                again = await self.call(tool, call_args, 15.0)
            elif tool in FG_TOOLS and wid is not None:
                again = await self.call(tool, {**call_args, "delivery_mode": "foreground"}, 20.0)
            else:
                return res
        return {**again, "lane": "fg"} if isinstance(again, dict) else again

    # ------------------------------------------------------------ pixels and long text, decided before the call
    def element_at_point(self, tool: str, call_args: dict[str, Any]) -> dict[str, Any] | None:
        """A click by picture pixels (x, y) only works while the window is visible on screen, and lands wherever the pixel lands;
        a click on the element under that pixel is the accessibility action: it works on windows that are hidden or on another
        Space, and cannot miss. Map the pixel to the smallest clickable element of the last picture (None: nothing clickable is
        there, or the picture is not the one the pixel was read from: the pixel click goes ahead)."""
        if tool != "click" or call_args.get("element_token") is not None or call_args.get("element_index") is not None:
            return None
        x, y, g = call_args.get("x"), call_args.get("y"), self.mem.geom
        if not isinstance(x, (int, float)) or not isinstance(y, (int, float)) or not g or call_args.get("button") not in (None, "left"):
            return None
        if g.get("pid") != call_args.get("pid") or (call_args.get("window_id") is not None and g.get("window_id") != call_args.get("window_id")):
            return None
        sx, sy = g["x"] + x / g["scale"], g["y"] + y / g["scale"]
        best: tuple[float, dict[str, Any]] | None = None
        for _, e in self.mem.tokens():
            f = e.get("frame")
            if e.get("role") not in CLICKABLE_ROLES or not isinstance(f, dict) or e.get("enabled") is False:
                continue
            fx, fy, fw, fh = f.get("x"), f.get("y"), f.get("w", f.get("width")), f.get("h", f.get("height"))
            if not all(isinstance(v, (int, float)) for v in (fx, fy, fw, fh)) or not (fx <= sx <= fx + fw and fy <= sy <= fy + fh):
                continue
            if best is None or fw * fh < best[0]:
                best = (fw * fh, e)
        if best is None or not best[1].get("element_token"):
            return None
        out = {k: v for k, v in call_args.items() if k not in ("x", "y", "delivery_mode", "count", "modifier")}
        out["element_token"] = best[1]["element_token"]
        return out

    # ------------------------------------------------------------ sheets: the one place that knows how to act in a Save/Open sheet
    CLICKS = ("click", "double_click", "right_click")

    def in_sheet(self, tool: str, args: dict[str, Any]) -> bool:
        """Does this call act on a sheet? (an element of the sheet, or keys for a window that has a sheet open.)"""
        tok = args.get("element_token", args.get("element_index"))
        if tok is not None and str(tok) in self.mem.sheet_tokens:
            return tool in INPUT_TOOLS
        if tool in ("press_key", "hotkey") and tok is None:
            modal = self.mem.modal.get(str(args.get("pid")))
            return bool(modal and str(args.get("window_id")) == str(modal["window_id"])) or \
                bool(self.mem.sheet_view and self.mem.sheet_view == (args.get("pid"), args.get("window_id")))
        return False

    def _screen_point(self, token: Any) -> tuple[float, float]:
        """Centre of an element in native screen pixels (what a windowless click takes): its frame is in screen points, the backing
        scale (2 on a Retina Mac) is the picture's `screenshot_scale`."""
        fr, g = self.mem.frames.get(str(token)), self.mem.geom
        if not fr or not g or not isinstance(g.get("scale"), (int, float)):
            raise ToolError("sheet_unreadable", "cannot place that sheet element on the screen; call get_window_state on the document "
                                                "window again and retry")
        f = fr[2]
        k = g.get("backing", g["scale"])
        return (float(f["x"]) + float(f["w"]) / 2) * k, (float(f["y"]) + float(f["h"]) / 2) * k

    async def act_in_sheet(self, tool: str, args: dict[str, Any]) -> dict[str, Any]:
        """Act in a sheet (Save, Open, a dialog). On the host: in the background first (accessibility press / value, keys to the window:
        measured to work with driver 0.44 except for the buttons AppKit disables while the app is inactive); what the background cannot
        do goes through the hand-off gate. On Vixi's own desktop: the foreground protocol below, inside the desk's burst."""
        if self.on_host:
            res = await self._sheet_in_background(tool, args)
            if res is not None:
                return res
        modal = self.mem.modal.get(str(args.get("pid"))) or {}
        async with self.fg(f"sheet:{tool}", args.get("pid"), modal.get("window_id") or args.get("window_id")):
            if self.on_host and tool in self.CLICKS + ("press_key", "hotkey") and args.get("element_token", args.get("element_index")) is not None \
                    or self.on_host and tool in ("press_key", "hotkey"):
                res = await self._sheet_foreground_target(tool, args)
                if res is not None:
                    return res
            return await self._sheet_in_front(tool, args)

    def _sheet_parent(self, args: dict[str, Any]) -> tuple[Any, Any, Any]:
        pid = args["pid"]
        modal = self.mem.modal.get(str(pid)) or {}
        parent = modal.get("parent") or (self.mem.sheet_view or (None, None))[1] or args.get("window_id")
        return pid, parent, modal.get("window_id") or parent

    async def _sheet_in_background(self, tool: str, args: dict[str, Any]) -> dict[str, Any] | None:
        """A sheet's elements live in its parent window's tree, so they are addressed through the parent (pid, parent window, token): an
        accessibility press or value write, no activation. None = this needs the front (the caller takes it to the gate)."""
        pid, parent, _sheet = self._sheet_parent(args)
        tok = args.get("element_token", args.get("element_index"))
        before = (self.mem.element(args) or (self.mem.old.get(str(tok)) or (None, {}))[1]) if tok is not None else {}
        where = {"pid": pid, "window_id": parent}
        if tool in self.CLICKS and tok is not None:
            res = await self.call(tool, {**where, "element_token": tok}, 15.0)
            if needs_front(res) or not isinstance(res, dict):
                return None
            if refused_as(res, ""):
                return res
            res = {**res, "via": "sheet_ax", "lane": "bg"}
            if before.get("role") == "AXButton" and _norm(own_label(before)) in SHEET_DONE_BUTTONS:
                res = {**res, **await self._sheet_outcome(pid, parent)}
            return res
        if tool in ("press_key", "hotkey"):
            keys = {k: v for k, v in args.items() if k in ("key", "modifiers", "keys")}
            res = await self.call(tool, {**keys, **where}, 15.0)
            if needs_front(res) or not isinstance(res, dict) or refused_as(res, ""):
                return None
            return {**res, "lane": "bg"}
        text = args.get("value") if tool == "set_value" else args.get("text")
        if tok is None or not isinstance(text, str):
            return None
        res = await self.call("set_value", {**where, "element_token": tok, "value": text}, 15.0)
        if needs_front(res) or not isinstance(res, dict) or refused_as(res, ""):
            return None
        if before.get("role") == "AXPopUpButton":
            await asyncio.sleep(0.3)
            st, popup = await self._popup_now(pid, parent, {**before, "element_token": tok})
            value = popup.get("value") if popup else None
            if isinstance(value, str) and _norm(value) == _norm(text):
                return {"ok": True, "via": "sheet_popup_ax", "lane": "bg", "field_value": self._shown(value, before, popup)}
            return None
        out = await self._read_field(pid, parent, {**before, "element_token": tok}, text)
        return {**out, "lane": "bg"} if out.get("ok") else None

    async def _sheet_foreground_target(self, tool: str, args: dict[str, Any]) -> dict[str, Any] | None:
        """Inside a hand-off burst on the host: the same press or keys, delivered foreground to the sheet's parent (the driver fronts the
        window, acts, restores). None = fall back to the full foreground protocol in the same burst."""
        pid, parent, _sheet = self._sheet_parent(args)
        tok = args.get("element_token", args.get("element_index"))
        before = (self.mem.element(args) or (self.mem.old.get(str(tok)) or (None, {}))[1]) if tok is not None else {}
        call_args = {"pid": pid, "window_id": parent, "delivery_mode": "foreground", **({"element_token": tok} if tok is not None else {}),
                     **{k: v for k, v in args.items() if k in ("key", "modifiers", "keys")}}
        res = await self.call(tool, call_args, 15.0)
        if not isinstance(res, dict) or refused_as(res, ""):
            return None
        res = {**res, "via": "sheet_foreground", "lane": "fg"}
        if tool in self.CLICKS and before.get("role") == "AXButton" and _norm(own_label(before)) in SHEET_DONE_BUTTONS:
            res = {**res, **await self._sheet_outcome(pid, parent)}
        return res

    async def _sheet_in_front(self, tool: str, args: dict[str, Any]) -> dict[str, Any]:
        """Measured protocol (docs/handoffs/sheets-driver-findings.md, WORKING PROTOCOL): the sheet
        is not the key window, so first activate ITS OWN window, and leave it frontmost. Keys then work addressed to it (foreground). Text
        goes through a desktop-scope type_text into the focused field after a select-all. Clicks must be WINDOWLESS screen clicks (a click
        addressed to a pid / window never lands on a sheet). The result is read back from the parent window's tree.
        Desktop-scope input only after `hold_front` has proven the target app is frontmost and its window on this Space; otherwise
        nothing is sent. Everything the node does for a sheet is in this function: tune the sequence here."""
        pid = args["pid"]
        try:        # which window is the sheet NOW: a remembered one can be the previous sheet (its id is gone, so nothing could be fronted)
            self.present_windows(self.mem.learn_windows(await self.call("list_windows", {"pid": pid}, 8.0)))
        except Exception:  # noqa: BLE001 - keep what is remembered
            pass
        modal = self.mem.modal.get(str(pid)) or {}
        parent = modal.get("parent") or (self.mem.sheet_view or (None, None))[1] or args.get("window_id")
        sheet = modal.get("window_id") or parent
        tok = args.get("element_token", args.get("element_index"))
        fg = {"delivery_mode": "foreground"}
        before = (self.mem.element(args) or (self.mem.old.get(str(tok)) or (None, {}))[1]) if tok is not None else {}
        if await self.hold_front(pid, sheet, settle=True, parent=parent) and tok is not None:
            tok, before = await self._sheet_element_again(pid, parent, before)      # the window moved: the old frames are stale
        if tool in self.CLICKS:
            x, y = self._screen_point(tok)
            res = await self.call("click", {"x": x, "y": y, "scope": "desktop"}, 15.0)
            res = {**res, "via": "sheet_screen_click"} if isinstance(res, dict) else res
            if before.get("role") == "AXButton" and _norm(own_label(before)) in SHEET_DONE_BUTTONS and isinstance(res, dict) \
                    and not refused_as(res, ""):
                res = {**res, **await self._sheet_outcome(pid, parent)}
            return res
        if tool in ("press_key", "hotkey"):
            return await self.call(tool, {k: v for k, v in args.items() if k in ("key", "modifiers", "keys")} |
                                   {"pid": pid, "window_id": sheet, **fg}, 15.0)
        text = args.get("value") if tool == "set_value" else args.get("text")
        if not isinstance(text, str):
            raise ToolError("invalid_args", f"{tool} needs text for the sheet's field")
        if before.get("role") == "AXPopUpButton":
            return await self.pick_in_popup(pid, parent, sheet, tok, before, text)
        res: dict[str, Any] = {}
        x, y = self._screen_point(tok)  # once: the read-back below renews the tokens, the field stays where it is
        for attempt in range(2):        # select-all sometimes lands before the click has focused the field: the read-back tells, so once more
            await self.call("click", {"x": x, "y": y, "scope": "desktop"}, 15.0)                              # focus the field
            await asyncio.sleep(0.25 if attempt else 0.1)
            await self.hold_front(pid, sheet, settle=False, parent=parent)      # still ours right before the keys go out, or nothing is typed
            # to the frontmost app (just proven): a window-addressed key needs the sheet's own window id, which is not always known
            await self.call("hotkey", {"keys": ["cmd", "a"], "scope": "desktop"}, 15.0)                       # select what is there
            await asyncio.sleep(0.1)
            typed = await self.call("type_text", {"text": text, "scope": "desktop"}, 30.0)                    # into the focused field
            if isinstance(typed, dict) and refused_as(typed, ""):
                return typed
            res = await self._read_field(pid, parent, {**before, "element_token": tok}, text)
            if res.get("ok"):
                break
        return res

    async def _read_field(self, pid: Any, parent: Any, before: dict[str, Any], text: str) -> dict[str, Any]:
        """Read the sheet's field back from the parent's tree. The tree lags the typed text by a few hundred ms on a busy Mac: one retry.
        The field is found again by token, place or as the sheet's only field (its label follows its content)."""
        now, st, value = None, None, None
        for _ in range(2):
            await asyncio.sleep(LOOK_AFTER_SETTLE_S)
            st = await self._read(pid, parent, shot=False)
            now = find_field(before, (st or {}).get("elements") or []) if st else None
            value = now.get("value") if now else None
            if isinstance(value, str):
                break
        if st is None:
            return {"ok": False, "code": "sheet_unreadable",
                    "hint": "I could not read the sheet back. Look at the picture; if the name is there, continue."}
        shown = self._shown(value, before, now)
        if isinstance(value, str) and value.strip().replace("/", ":") == text.strip().replace("/", ":"):
            self._sheet_name = text.strip()
            return {"ok": True, "via": "sheet_type", "field_value": shown}
        return {"ok": False, "code": "text_not_in_field", "field_shows": shown,
                "hint": "The sheet's field did not take the text. Look at the picture: if the field is not focused, click it by token and "
                        "retry once; otherwise tell the user. Do not type into the document and do not use the menu bar."}

    async def _sheet_outcome(self, pid: Any, parent: Any) -> dict[str, Any]:
        """After a sheet's Save / Open / OK button: is the sheet gone? (the parent's tree has no AXSheet any more). The document's title
        is reported only when it is the name that was typed: an unchanged title ("Untitled 8") proves nothing."""
        await asyncio.sleep(LOOK_AFTER_SETTLE_S)
        st = await self._read(pid, parent)
        if st is None:
            return {}
        closed = not any(e.get("role") == "AXSheet" for e in st.get("elements") or [] if isinstance(e, dict))
        out: dict[str, Any] = {"sheet_closed": closed}
        if not closed:
            out["hint"] = "A sheet is still open (a Replace? question, or a bad folder). Read it and answer it."
            return out
        out["via"] = "sheet_button"
        name = self._sheet_name
        title = next((str(w.get("title") or "") for w in await self._windows_of(pid) if str(w.get("window_id")) == str(parent)), "")
        if name and title and title.rsplit(".", 1)[0] in (name, name.rsplit(".", 1)[0]):
            out["document_title"] = title
        return out

    async def _close_menu(self, pid: Any, sheet: Any) -> None:
        """Escape addressed to the sheet, only ever sent while a menu is proven open (on a closed menu it would cancel the sheet)."""
        try:
            await self.hold_front(pid, sheet, settle=False)
        except ToolError:
            return                      # not provably in front: Escape would go to another app
        await self.call("press_key", {"key": "escape", "scope": "desktop"}, 15.0)

    async def _popup_now(self, pid: Any, parent: Any, old: dict[str, Any]) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
        st = await self._read(pid, parent)
        return st, (find_field(old, st.get("elements") or []) if st else None)

    async def pick_in_popup(self, pid: Any, parent: Any, sheet: Any, tok: Any, before: dict[str, Any], want: str) -> dict[str, Any]:
        """Choose an entry of a pop-up button in a sheet (Where, File Format) by its label: open the menu, click the entry, read the
        pop-up's value back. Every desktop-scope event comes after `hold_front` (the caller gated the first click; the item click and the
        keys are gated again, because opening a menu can change what is in front). A driver that shows the menu but not its items gets
        type-select plus Return, and only while the menu is proven open: Return on a closed menu would press the sheet's Save."""
        old = {**before, "element_token": tok}
        if _norm(before.get("value")) == _norm(want):
            return {"ok": True, "via": "sheet_popup", "field_value": self._shown(before.get("value"), before), "unchanged": True}
        x, y = self._screen_point(tok)
        await self.call("click", {"x": x, "y": y, "scope": "desktop"}, 15.0)                                  # opens the menu
        await asyncio.sleep(0.3)
        st, popup = await self._popup_now(pid, parent, old)
        if st is None or popup is None:
            return {"ok": False, "code": "sheet_unreadable", "hint": "I could not read the pop-up. Look at the picture; nothing more was sent."}
        opened, items = open_menu(st["elements"], popup)
        if not opened:                                   # the click did not open a menu: no key goes out (Return would press Save)
            return {"ok": False, "code": "popup_not_set", "field_shows": self._shown(popup.get("value"), before, popup),
                    "hint": "The pop-up's menu did not open. Look at the picture and try once more, or tell the user."}
        if items:
            labels = [str(own_label(i) or i.get("value") or "") for i in items]
            w = _norm(want)
            hits = next((h for h in ([i for i, l in enumerate(labels) if _norm(l) == w], [i for i, l in enumerate(labels) if _norm(l).startswith(w)],
                                     [i for i, l in enumerate(labels) if w in _norm(l)]) if h), [])
            if len(hits) > 1:       # the menu repeats the current entry at its top (checked) and again in its list: one entry
                rest = [i for i in hits if items[i].get("selected") is not True]
                if rest and len({labels[i] for i in rest}) == 1:
                    hits = rest[:1]
            if len(hits) != 1:
                await self._close_menu(pid, sheet)
                return {"ok": False, "code": "option_not_found", "entries": [l for l in labels if l][:12],
                        "hint": ("Several entries match; set_value again with the full name of one of them." if hits else
                                 "No entry has that name; set_value with one of the entries. For a folder that is not listed, press cmd+shift+g "
                                 "and type the path, then Return.")}
            item, chosen = items[hits[0]], labels[hits[0]]
            if item.get("enabled") is False:
                await self._close_menu(pid, sheet)
                return {"ok": False, "code": "option_disabled", "entries": [chosen], "hint": "That entry is greyed out; choose another."}
            # The entry is chosen by the keyboard, not by a click on its frame: an open menu hangs below the document, its frames in the
            # tree drift from where it is drawn, and the driver refuses a background click over another app's window. The menu is proven
            # open (read just above); type-select takes the full label, Return confirms it.
        else:
            chosen = want
        want_typed = chosen
        await self.hold_front(pid, sheet, settle=False, parent=parent, raise_window=False)      # the menu is open: do not raise (it would close)
        typed = await self.call("type_text", {"text": want_typed, "scope": "desktop"}, 30.0)
        if isinstance(typed, dict) and refused_as(typed, ""):
            return typed
        for _ in range(3):          # the tree lags the type-select: give it a few reads before deciding the menu is gone
            await asyncio.sleep(0.3)
            st, popup = await self._popup_now(pid, parent, old)
            if st is not None and popup is not None and open_menu(st["elements"], popup)[0]:
                break
        if st is None or popup is None or not open_menu(st["elements"], popup)[0]:      # the menu went away by itself: no Return
            return {"ok": False, "code": "popup_not_set", "field_shows": self._shown(popup.get("value") if popup else None, before, popup),
                    "hint": "The pop-up's menu closed before the entry was chosen. Look at the picture and try once more."}
        await self.call("press_key", {"key": "return", "scope": "desktop"}, 15.0)      # to the frontmost app, proven by hold_front above
        for _ in range(3):      # the tree lags the pick on a busy Mac: read it up to three times before calling it unset
            await asyncio.sleep(0.35)
            st, popup = await self._popup_now(pid, parent, old)
            value = popup.get("value") if popup else None
            shown = self._shown(value, before, popup)
            if isinstance(value, str) and _norm(value) in (_norm(chosen), _norm(want)):
                return {"ok": True, "via": "sheet_popup", "field_value": shown}
        if popup is not None and open_menu(st["elements"], popup)[0]:
            await self._close_menu(pid, sheet)
        return {"ok": False, "code": "popup_not_set", "field_shows": shown,
                "hint": "The pop-up did not take that entry. Look at the picture and try once more, or tell the user."}

    async def _sheet_element_again(self, pid: Any, parent: Any, before: dict[str, Any]) -> tuple[Any, dict[str, Any]]:
        """The sheet's window was moved to be acted on: read its parent again and find the same element (same role and label, where it
        was plus however far the window moved: a Save sheet's name field has no label). Not clearly one element: refused, nothing clicked."""
        was = dict(self.mem.geoms.get(str(parent)) or {})
        st = await self._read(pid, parent)
        now = self.mem.geoms.get(str(parent)) or {}
        old = {k: before[k] for k in ("role", "label", "title", "value", "frame") if k in before}
        f = old.get("frame")
        if isinstance(f, dict) and all(isinstance(g.get(k), (int, float)) for g in (was, now) for k in ("x", "y")):
            old["frame"] = {**f, "x": f.get("x", 0) + now["x"] - was["x"], "y": f.get("y", 0) + now["y"] - was["y"]}
        token = match_element(old, (st or {}).get("elements") or []) if st else None
        if token is None:
            raise ToolError("stale_snapshot", "the window moved; call get_window_state and act again")
        return token, self.mem.snapshots.get(str(token)) or {}

    async def ensure_front(self, tool: str, args: dict[str, Any]) -> None:
        """Keys and text for a window that is not an app's main window (a panel, a popover, an Open panel, a colour panel) reach it only
        when it is the active window: activate that exact window first, once."""
        pid, wid = args.get("pid"), args.get("window_id")
        if self.on_host:        # never pre-emptively: the keys go to the window in the background; a refusal takes the gate (retry_in_front)
            return
        if tool not in TYPING_TOOLS or pid is None or wid is None or self.mem.kinds.get(str(wid)) in (None, "document"):
            return
        if getattr(self.mem, "fronted", None) == (str(pid), str(wid)):
            return
        async with self.fg("panel_keys", pid, wid):
            await self.call("bring_to_front", {"pid": pid, "window_id": wid}, 8.0)
        self.mem.fronted = (str(pid), str(wid))

    def target_window(self, tool: str, args: dict[str, Any]) -> dict[str, Any]:
        """Every call that puts input into a window names that window. An element's own window (the picture its token came from) wins
        over anything else, so a field of a sheet is never sent to the document window; with no element, a window that has a sheet over
        it is addressed through the sheet. The driver is then given window_id explicitly (it does not re-pick the app's main window)."""
        if tool not in INPUT_TOOLS:
            return args
        pid, wid = self.mem.window_of(args)
        if wid is None and pid is not None and (modal := self.mem.modal.get(str(pid))):
            wid = modal["window_id"]
        if pid is None and wid is not None and (hit := self.mem.targets.get(("window_id", str(wid)))):
            pid = next((k[1] for k, v in self.mem.targets.items() if k[0] == "pid" and v == hit), None)
        if wid is not None and args.get("window_id") is None and (own := self.mem.targets.get(("pid", str(pid)))):
            self.mem.targets.setdefault(("window_id", str(wid)), own)     # a window our own picture showed, of an app already allowed
        return {**args, **({"pid": pid} if pid is not None else {}), **({"window_id": wid} if wid is not None else {})}

    async def resolve_field(self, tool: str, args: dict[str, Any]) -> dict[str, Any]:
        """type_text / paste_text with no element go to "the pid's focused element", which in an app with a sheet is often the document.
        When the target window is a sheet or panel, read it and name the text field: the focused one, else the only one, else refuse
        and list the fields so the agent picks by token."""
        pid, wid = args.get("pid"), args.get("window_id")
        if tool not in ("type_text", "paste_text") or args.get("element_token") or args.get("element_index") is not None or wid is None:
            return args
        modal = self.mem.modal.get(str(pid))
        if not ((modal and str(modal["window_id"]) == str(wid)) or (self.mem.sheet_view == (pid, wid))):
            return args
        read = (modal or {}).get("parent") or wid      # a sheet's own tree is empty: its fields are in the window it hangs from
        if (str(self.mem.snap_view[0]), str(self.mem.snap_view[1])) != (str(pid), str(read)) and not await self._read(pid, read):
            return args
        fields = [(k, e) for k, e in self.mem.tokens() if e.get("role") in TEXT_INPUT_ROLES and not is_secret(e)
                  and (not self.mem.sheet_tokens or k in self.mem.sheet_tokens)]
        pick = [f for f in fields if f[1].get("focused")] or (fields if len(fields) == 1 else [])
        if len(pick) == 1:
            return {**args, "element_token": pick[0][1].get("element_token") or pick[0][0]}
        names = ", ".join(f"{e.get('label') or e.get('title') or e.get('role')}={e.get('element_token')}" for _, e in fields[:8]) or "none found"
        raise ToolError("no_field", f"say which field of this window the text is for: pass its element_token ({names}). "
                                    "Use set_value to replace a field's content (a file name), click Save/OK by token")

    def is_web(self, args: dict[str, Any]) -> bool:
        tok = args.get("element_token", args.get("element_index"))
        return tok is not None and str(tok) in self.mem.web_tokens

    async def web_fill(self, args: dict[str, Any]) -> dict[str, Any]:
        """set_value on a field of a web page: the page's renderer ignores the accessibility write (the driver would say ok and nothing
        would change). Focus the field with its element, select what is in it, and paste. The driver cannot read a web field back, so the
        answer is `unverifiable`: the agent checks the picture."""
        keys = {k: v for k, v in args.items() if k in ("pid", "window_id", "element_token", "element_index")}
        text = args.get("value")
        if not isinstance(text, str):
            raise ToolError("invalid_args", "set_value needs the value to set")
        if (self.mem.element(args) or {}).get("role") == "AXPopUpButton":
            return await self.web_select(keys, text)
        await self.call("hotkey", {**keys, "keys": ["cmd", "a"]}, 15.0)
        if not text:
            res = await self.call("press_key", {**keys, "key": "delete"}, 15.0)
        elif self.on_host:
            res = await self.call("type_text", {**keys, "text": text}, 120.0)      # typed in the background: no clipboard on the host
        else:
            res = await self.paste_text({**keys, "text": text})
        if isinstance(res, dict) and refused_as(res, ""):
            return res
        return {"ok": True, "effect": "unverifiable", "via": "web_paste", "check": "look at the picture: a web field cannot be read back"}

    async def web_select(self, keys: dict[str, Any], value: str) -> dict[str, Any]:
        """A page's <select>: select-all + typing would land in whatever field had focus before. The driver picks the option itself, but
        Chromium lists the options only while its window is visible (another Space: "No option matching"); then the option's name is
        typed on the select as key presses, the page's own type-ahead (measured with cua-driver 0.72, Chrome 158, background)."""
        res = await self.call("set_value", {**keys, "value": value}, 30.0)
        if not (isinstance(res, dict) and "no option matching" in str((res.get("refusal") or {}).get("message") or "").lower()):
            return res
        prefix = re.match(r"[a-z0-9]*", value.strip().lower()).group(0)[:12]
        if not prefix:
            return res
        for i, ch in enumerate(prefix):
            got = await self.call("press_key", {**(keys if i == 0 else {k: v for k, v in keys.items() if k in ("pid", "window_id")}),
                                                "key": ch}, 15.0)
            if isinstance(got, dict) and refused_as(got, ""):
                return got
        return {"ok": True, "effect": "unverifiable", "via": "web_select_keys",
                "check": "look at the picture: the option was chosen by typing its name on the closed list"}

    def replaces_field(self, tool: str, call_args: dict[str, Any]) -> tuple[str, dict[str, Any]] | None:
        """Text for a one-line field of a sheet or panel (a file name, a search box) REPLACES what is there: set_value, not an insertion
        into the old name (which is how "Untitled" became "Untitledmy file")."""
        el, text = self.mem.element(call_args), call_args.get("text")
        tok = call_args.get("element_token")
        in_sheet = (tok is not None and str(tok) in self.mem.sheet_tokens) or \
            (self.mem.modal.get(str(call_args.get("pid"))) or {}).get("window_id") == call_args.get("window_id")
        if tool != "type_text" or not isinstance(text, str) or el is None or not in_sheet or is_secret(el):
            return None
        if el.get("role") not in ("AXTextField", "AXComboBox", "AXSearchField") or el.get("value") in (None, ""):
            return None
        keep = {k: v for k, v in call_args.items() if k in ("pid", "window_id", "element_token", "element_index", "session")}
        return "set_value", {**keep, "value": text}

    def verify_typed(self, tool: str, args: dict[str, Any], before: dict[str, Any] | None, res: Any, after: dict[str, Any] | None) -> Any:
        """After text went into a field, the fresh picture must show it there. If it does not, say so (and where it went wrong) instead
        of reporting success while the text sits in another window or was dropped."""
        text = args.get("value") if tool == "set_value" else args.get("text")
        if tool not in ("type_text", "set_value") or not isinstance(text, str) or not before or not after or not isinstance(res, dict):
            return res
        # only where the driver could judge the effect: a web view's field does not echo what was typed (it says "unverifiable")
        if refused_as(res, "") or res.get("effect") in (None, "unverifiable", "refused") or before.get("role") not in TEXT_INPUT_ROLES \
                or is_secret(before):
            return res
        token = match_element({k: before[k] for k in ("role", "label", "title", "value", "frame") if k in before}, after.get("elements") or [])
        now = next((e for e in after.get("elements") or [] if e.get("element_token") == token), None)
        value = now.get("value") if now else None
        if not isinstance(value, str) or (text.strip() in value if tool == "type_text" else value.strip() == text.strip()):
            return res
        return {"ok": False, "code": "text_not_in_field", "field_shows": self._shown(value, before, now),
                "hint": "The text is not in that field. Do not type it again: set_value on the field's element_token (with the window_id), "
                        "then click the button by token; in a save panel Return confirms and Escape cancels."}

    @staticmethod
    def _shown(value: Any, *els: dict[str, Any] | None) -> str | None:
        """What a field holds, for the agent: never the value of an element that mentions a secret (the same rule as the window reads,
        view.compact_element), even when it is not a field a secret is typed into (a document about passwords)."""
        if not isinstance(value, str) or any(e and mentions_secret(e) for e in els):
            return None
        return value[:200]

    # ------------------------------------------------------------ honest results: did anything change?
    CHANGE_CHECKED = {"click", "double_click", "right_click", "type_text", "set_value", "press_key", "hotkey", "invoke_menu", "scroll"}

    @staticmethod
    def _sig(elements: Any) -> frozenset:
        return frozenset((e.get("role"), e.get("label") or e.get("title"), str(e.get("value"))[:80], e.get("selected"), e.get("focused"))
                         for e in elements or [] if isinstance(e, dict) and e.get("role") not in ("MenuBarItem",))

    def watch(self, args: dict[str, Any]) -> tuple[frozenset, str | None, tuple[str, str]]:
        """What the window looks like before an action: its element signature and last picture (for `verify_changed`)."""
        pid, wid = self.mem.window_of(args)
        key = (str(pid), str(wid))
        return self._sig(self.mem.snapshots.values()), self.mem.last_shot.get(key), key

    def verify_changed(self, tool: str, args: dict[str, Any], res: Any, before: tuple[frozenset, str | None, tuple[str, str]], after: dict[str, Any] | None) -> Any:
        """The driver says `ok`, but only the screen knows. When the window read after an action shows the same elements and the same
        picture as before, and the driver did not itself confirm the effect, the action did nothing: say so, with the way on, instead of
        returning success (the agent would carry on from a state that never happened)."""
        if tool not in self.CHANGE_CHECKED or not after or not isinstance(res, dict) or refused_as(res, "") or res.get("effect") == "confirmed" \
                or "field_value" in res:      # (a sheet field is already read back by the node itself)
            return res
        if after.get("off_space_staleness"):
            return res      # a browser on another Space neither paints nor updates its tree: an unchanged read proves nothing
        if self._sig(after.get("elements")) != before[0] or not before[0]:
            return res
        frac = image_changed(before[1], self.mem.last_shot.get(before[2]))
        if frac is None or frac >= 0.0005:
            return res          # the picture moved, or cannot be compared: the driver's answer stands
        return {**res, "ok": False, "code": "no_change", "effect": "no_change",
                "hint": "Nothing on the screen changed after this action. Do not repeat it. Look at the picture, then try another route: the "
                        "element's own token instead of x,y, a menu item (invoke_menu), a keyboard shortcut, or bring the window to the front "
                        "(bring_to_front) first. If the action cannot be seen (a Calculator key, a web page), check with zoom or read_text."}

    def long_text_as_value(self, tool: str, call_args: dict[str, Any]) -> tuple[str, dict[str, Any]] | None:
        """type_text types about 20 characters a second. Long text into an EMPTY text field is the same as setting its value, in
        one step (a field that already has text keeps typing: set_value would replace it)."""
        text, el = call_args.get("text"), self.mem.element(call_args)
        if tool != "type_text" or not isinstance(text, str) or len(text) <= LONG_TEXT_CHARS or el is None:
            return None
        if str(call_args.get("element_token")) in self.mem.web_tokens:
            return None         # a web page's renderer ignores accessibility value writes: it is pasted instead
        if el.get("role") not in TEXT_INPUT_ROLES or is_secret(el) or el.get("value") not in (None, ""):
            return None
        keep = {k: v for k, v in call_args.items() if k in ("pid", "window_id", "element_token", "element_index", "session")}
        return "set_value", {**keep, "value": text}

    async def repoint_token(self, tool: str, args: dict[str, Any]) -> dict[str, Any]:
        """A token from a picture that has since been replaced (earlier steps of a batch changed the window) is pointed at the same
        element of a fresh read (same role and label, nearest to where it was) instead of failing the step. Unclear: left as it is."""
        tok = args.get("element_token")
        if tool not in INPUT_TOOLS or tok is None or str(tok) in self.mem.snapshots or str(tok) not in self.mem.old:
            return args
        (pid, wid), old = self.mem.old[str(tok)]
        if pid is None:
            return args
        st = await self._read(pid, wid, shot=False)
        new = match_element(old, (st or {}).get("elements") or []) if st else None
        return {**args, "element_token": new} if new else args

    POINT_KEYS = ("xy", "point", "coordinates", "coords", "position", "pos")

    @classmethod
    def normalize_point(cls, tool: str, args: dict[str, Any]) -> dict[str, Any]:
        """A coordinate click may name its point as a list ([x, y]) under a few spellings: it is x and y for the driver."""
        if tool not in ("click", "double_click", "right_click", "scroll", "drag") or "x" in args:
            return args
        for k in cls.POINT_KEYS + (("at",) if tool != "drag" else ()):
            v = args.get(k)
            if isinstance(v, (list, tuple)) and len(v) == 2 and all(isinstance(c, (int, float)) and not isinstance(c, bool) for c in v):
                return {**{a: b for a, b in args.items() if a != k}, "x": v[0], "y": v[1]}
        return args

    async def click_centre(self, tool: str, call_args: dict[str, Any]) -> Any:
        """The accessibility press of an element failed (AXPress -25205: the control takes no AX action): click where it is instead, as real
        mouse input at the element's centre."""
        fr, g = self.mem.frame_of(call_args), self.mem.geom
        if not fr or not g or str(g.get("window_id")) != str(fr[1]):
            return None
        f = fr[2]
        x, y = self.canvas.px(float(f["x"]) + float(f["w"]) / 2, float(f["y"]) + float(f["h"]) / 2)
        at = {"pid": fr[0], "window_id": fr[1], "x": x, "y": y}
        res = await self.call(tool, at, 15.0) if self.on_host else {"refusal": {"code": "background_unavailable"}}   # host: background first
        if needs_front(res):
            async with self.fg("centre_click", fr[0], fr[1]):
                res = await self.call(tool, {**at, "delivery_mode": "foreground"}, 15.0)
        return res

    async def exact_keys(self, tool: str, call_args: dict[str, Any]) -> Any:
        """Keys for one window of an app that has several (same_pid_keyboard_ambiguity): activate that exact window, then send the keys to it as
        foreground input."""
        pid, wid = call_args.get("pid"), call_args.get("window_id")
        if pid is None or wid is None:
            return None
        async with self.fg("exact_window_keys", pid, wid):
            try:
                await self.call("bring_to_front", {"pid": pid, "window_id": wid}, 8.0)
            except Exception:  # noqa: BLE001 - a panel cannot be brought to front; the keys still go to its window
                pass
            self.mem.fronted = (str(pid), str(wid))
            return await self.call(tool, {**call_args, "delivery_mode": "foreground"}, 20.0)

    async def unresolved_route(self, tool: str, args: dict[str, Any]) -> dict[str, Any] | None:
        """A window the driver cannot read (a popover, the Colors panel, an Open panel: ax_window_unresolved) is still reachable: bring that
        exact window to the front, here, and check it is (hold_front); then clicks by picture position become desktop clicks at the screen
        position, text becomes desktop typing, keys go to its window as foreground input. If it cannot be brought here the call is refused
        and nothing is sent. The model never has to ask for a route."""
        pid, wid = args.get("pid"), args.get("window_id")
        if pid is None or wid is None or str(wid) not in self.mem.unresolved or tool not in INPUT_TOOLS:
            return None
        g = self.mem.geoms.get(str(wid))
        click = tool in self.CLICKS and isinstance(args.get("x"), (int, float)) and bool(g)
        text = tool in ("type_text", "paste_text") and isinstance(args.get("text"), str)
        if not (click or text or tool in ("press_key", "hotkey")):
            return None
        async with self.fg("unreadable_window", pid, wid):
            return await self._unresolved_in_front(tool, args, pid, wid, g, click, text)

    async def _unresolved_in_front(self, tool: str, args: dict[str, Any], pid: Any, wid: Any, g: Any, click: bool, text: bool) -> dict[str, Any]:
        moved = await self.hold_front(pid, wid, settle=True)
        if click:
            if moved:       # the picture's pixels describe where the window was: it cannot be re-read, so no click at an old point
                raise ToolError("stale_snapshot", "the window moved; call get_window_state and click again")
            k = g.get("backing", 2.0)
            res = await self.call(tool, {"x": (g["x"] + args["x"] / g["scale"]) * k, "y": (g["y"] + args["y"] / g["scale"]) * k, "scope": "desktop"}, 15.0)
        elif text:
            await self.hold_front(pid, wid, settle=False)
            res = await self.call("type_text", {"text": args["text"], "scope": "desktop"}, 30.0)
        else:
            res = await self.call(tool, {**args, "delivery_mode": "foreground"}, 15.0)
        return {**res, "via": "exact_window"} if isinstance(res, dict) else res

    async def refresh_for_typing(self, args: dict[str, Any], now: float) -> dict[str, Any]:
        """Typing, keys and set_value need a window read that is current (what has focus, which field the token means). Models take
        seconds per turn, so a click followed by typing routinely crosses the freshness limit: the node reads the window itself and
        re-points a token from the older picture at the same element, instead of refusing. A real problem (a secret field, a window
        that cannot be read) is still refused by the guard afterwards."""
        mem = self.mem
        modal = mem.modal.get(str(args.get("pid"))) or {}
        tok = args.get("element_token", args.get("element_index"))
        # a sheet's fields are read from the window it hangs from (its own tree is empty)
        sheet = modal and str(args.get("window_id")) == str(modal.get("window_id")) and modal.get("parent") is not None
        want = (args.get("pid"), modal["parent"] if sheet else args.get("window_id"))
        right_window = want[1] is None or (str(mem.snap_view[0]), str(mem.snap_view[1])) == (str(want[0]), str(want[1]))
        fresh = bool(mem.snapshots) and not mem.focus_dirty and now - mem.snap_at <= SNAPSHOT_MAX_AGE_S and right_window
        if fresh and (tok is None or str(tok) in mem.snapshots):
            return args
        old = mem.old.get(str(tok)) if tok is not None else None
        fr, lv = mem.frame_of(args), mem.last_view or {}
        if args.get("pid") is not None:
            pid, wid = args["pid"], want[1]
        elif old:
            pid, wid = old[0]
        elif fr:
            pid, wid = fr[0], fr[1]
        else:
            pid, wid = lv.get("pid"), lv.get("window_id")
        if pid is None:
            return args
        try:
            st = await self.call("get_window_state", view_args(pid, wid, shot=False), 15.0)
        except Exception:  # noqa: BLE001 - the guard refuses with the way on
            return args
        if not isinstance(st, dict) or off_space(st) or st.get("refusal") or not st.get("elements"):
            return args
        mem.remember("get_window_state", st)
        mem.last_view = view_args(pid, wid)
        if tok is not None and str(tok) not in mem.snapshots and old:
            new = match_element(old[1], st["elements"])
            if new:
                args = {**{k: v for k, v in args.items() if k not in ("element_token", "element_index")}, "element_token": new}
        return args

    async def focus_window(self, args: dict[str, Any]) -> dict[str, Any]:
        """Bring a window to the user's current Space and, if it sits outside the screen (a colour panel, an inspector), back onto it.
        On the host this would take the user's screen: it is not needed there (input works on any Space in the background)."""
        if self.on_host:
            raise ToolError("not_on_host", "focus_window is not used on the user's own Mac: Vixi works there in the background, on any Space, "
                                           "without bringing windows forward. Act on the window directly (by element_token). If a step really "
                                           "needs the app in front, the node takes a short hand-off itself; for long foreground work use "
                                           "open_desktop.")
        async with self.fg("focus_window", args.get("pid"), args.get("window_id")):
            return (await self._focus(args.get("pid"), args.get("window_id")))[0]

    async def _focus(self, pid: Any, wid: Any) -> tuple[dict[str, Any], Any]:
        """focus_window, and the driver's bring_to_front answer (which app ended up in front)."""
        front = await self.call("bring_to_front", view_args(pid, wid), 8.0)
        listing = await self.call("list_windows", {"pid": pid}, 8.0)
        win = next((w for w in (listing or {}).get("windows", []) if isinstance(w, dict) and w.get("window_id") == wid), None)
        screen = await self.call("get_screen_size", {}, 5.0)
        b = (win or {}).get("bounds") or {}
        sw, sh = (screen or {}).get("width"), (screen or {}).get("height")
        out: dict[str, Any] = {"focused": True, "window": win}
        if win and win.get("on_current_space") is True:
            self.mem.elsewhere.pop(str(wid), None)
        if all(isinstance(v, (int, float)) for v in (sw, sh, b.get("x"), b.get("y"), b.get("width"), b.get("height"))):
            if b["x"] + b["width"] < 50 or b["y"] + b["height"] < 50 or b["x"] > sw - 50 or b["y"] > sh - 50:
                frame = {"x": 100, "y": 100, "width": min(b["width"], sw - 200), "height": min(b["height"], sh - 200)}
                moved = await self.call("set_window_frame", {**view_args(pid, wid), **frame}, 8.0)
                out.update({"moved_onto_screen": True, "frame": frame, "set_window_frame": moved if refused_as(moved or {}, "") else "ok"})
        return out, front

    # ---- keeping input in the window it is for
    # A desktop-scope click or type_text has no target: it goes to whatever app is frontmost. It is only ever sent after hold_front.
    FRONT_FACTS = ("front_process_matches_target", "frontmost_pid", "workspace_frontmost_pid")

    @classmethod
    def front_facts(cls, res: Any) -> dict[str, Any]:
        """What a bring_to_front answer says about the front. cua-driver 0.38 reports it under `observed` ({code, activated,
        exact_window_effect, observed: {front_process_matches_target, frontmost_pid, workspace_frontmost_pid, ...}}); an older driver
        put the same fields at the top level."""
        if not isinstance(res, dict):
            return {}
        obs = res.get("observed") if isinstance(res.get("observed"), dict) else {}
        return {k: obs[k] if obs.get(k) is not None else res.get(k) for k in cls.FRONT_FACTS}

    async def front_pid(self, res: Any = None) -> Any:
        """The pid of the frontmost app: what a bring_to_front answer reports, else the app the driver's app list marks `active` ("is it
        the system-frontmost app?", list_apps in cua-driver 0.38). None: unknown (the caller then treats the target as NOT in front)."""
        facts = self.front_facts(res)
        for k in ("frontmost_pid", "workspace_frontmost_pid"):
            if facts.get(k) is not None:
                return facts[k]
        try:
            apps = await self.call("list_apps", {}, 15.0)
        except Exception:  # noqa: BLE001 - unknown is "not in front"
            return None
        active: set[str] = set()

        def walk(v: Any) -> None:
            if isinstance(v, list):
                for x in v:
                    walk(x)
            elif isinstance(v, dict):
                if v.get("active") is True and v.get("pid") is not None:
                    active.add(str(v["pid"]))
                for x in v.values():
                    if isinstance(x, (list, dict)):
                        walk(x)
        walk(apps)
        return next(iter(active)) if len(active) == 1 else None

    async def _in_front(self, res: Any, pids: set[str]) -> bool:
        """Did bring_to_front leave one of `pids` (the app; a sandboxed Open/Save panel's own service when its window belongs to one) as
        the frontmost process? The driver's own match is the answer when it gives one; a refusal or no answer is "not in front"."""
        if not isinstance(res, dict):
            return False
        if refused_as(res, ""):
            # cua-driver 0.21 answers a sheet's bring_to_front with a refusal ("not verified as frontmost and focused") although the app was
            # activated: that is "no answer", so the system's active app decides, exactly as for a driver that does not say who is in front.
            code = (res.get("refusal") or {}).get("driver_code") if isinstance(res.get("refusal"), dict) else None
            if code != "bring_to_front_exact_window_unverified":
                return False
            front = await self.front_pid(None)
            return front is not None and str(front) in pids
        match = self.front_facts(res).get("front_process_matches_target")
        if isinstance(match, bool):
            return match
        front = await self.front_pid(res)
        return front is not None and str(front) in pids

    async def _here(self, pid: Any, wid: Any, parent: Any) -> tuple[bool, list[dict[str, Any]], Any]:
        """Is the window (or, when the sheet's own window is not listed, its parent) on this Space and not hidden? Per window: on a Mac
        with several displays each display has its own current Space. Not listed under the app: looked up among all windows (a sandboxed
        Open/Save panel belongs to a panel service, not the app). Not listed at all: not provably here. Also returns the listed windows
        and the pid that owns the window."""
        def find(wins: list[dict[str, Any]]) -> dict[str, Any] | None:
            for want in (wid, parent):
                rec = next((w for w in wins if want is not None and str(w.get("window_id")) == str(want)), None)
                if rec is not None:
                    return rec
            return None

        def windows(listing: Any) -> list[dict[str, Any]]:
            return [w for w in (listing.get("windows") if isinstance(listing, dict) else None) or [] if isinstance(w, dict)]

        try:
            wins = windows(self.mem.learn_windows(await self.call("list_windows", {"pid": pid}, 8.0)))
        except Exception:  # noqa: BLE001
            wins = []
        rec = find(wins)
        if rec is None:
            try:        # every app's windows: only searched here, never remembered or shown (apps that are not allowed stay private)
                rec = find(windows(await self.call("list_windows", {}, 8.0)))
            except Exception:  # noqa: BLE001
                rec = None
            if rec is not None:
                wins = [*wins, rec]
        if rec is None:
            return False, wins, pid
        here = rec.get("on_current_space") is not False and rec.get("is_on_screen") is not False
        return here, wins, rec.get("pid") if rec.get("pid") is not None else pid

    def _moved(self, wins: list[dict[str, Any]], ids: tuple[Any, ...]) -> bool:
        """Does a window now sit somewhere other than where its last picture was taken (more than 2 pt off)?"""
        for wid in ids:
            rec = next((w for w in wins if wid is not None and str(w.get("window_id")) == str(wid)), None)
            g = self.mem.geoms.get(str(wid)) or (self.mem.geom if str(self.mem.geom.get("window_id")) == str(wid) else None)
            b = (rec or {}).get("bounds") or {}
            if not rec or not g:
                continue
            for bk, gk in (("x", "x"), ("y", "y"), ("width", "w"), ("height", "h")):
                if isinstance(b.get(bk), (int, float)) and isinstance(g.get(gk), (int, float)) and abs(b[bk] - g[gk]) > 2:
                    return True
        return False

    async def hold_front(self, pid: Any, wid: Any, *, settle: bool, parent: Any = None, raise_window: bool = True) -> bool:
        """The only gate for input with no target window. Bring that exact window to the front and prove that its app IS the frontmost
        process (not the driver's "verified" code: a sheet reports unverified even when it worked) and, on the first event of an action
        (`settle`), that the window is on this Space and not hidden. One recovery: focus_window (brings it here and onto the screen; the
        input action's own approval covers it, like bring_launch_here). Still not proven: refused, nothing sent. Returns True when the
        window now sits elsewhere than in the last picture (its coordinates are stale)."""
        owner = self._owners.get(str(wid), pid)

        async def front_once() -> Any:
            try:
                return await self.call("bring_to_front", view_args(owner, wid), 8.0)
            except Exception:  # noqa: BLE001 - a driver error is a refusal below, never input sent anyway
                return None

        if not raise_window:
            # an open pop-up menu: raising the window dismisses the menu, so only PROVE the app is in front (never act on it)
            front = await self.front_pid(None)
            if front is None or str(front) not in {str(pid), str(owner)}:
                self.mem.fronted = None
                raise ToolError("not_frontmost", "another app is in front, so nothing was typed (the keys would have gone to it). "
                                                 "Next: call get_window_state for this window and retry once; if it happens again, tell the user.")
            self.mem.fronted = (str(pid), str(wid))
            return False
        res = await front_once()
        here, wins = True, []
        if settle:
            here, wins, found = await self._here(pid, wid, parent)
            if str(found) != str(owner):         # the window belongs to another process (a sandboxed panel's service): front that one
                owner = found
                res = await front_once()
        front = await self._in_front(res, {str(pid), str(owner)})
        moved = False
        if not (front and here):
            try:
                out, res = await self._focus(owner, wid)
            except Exception:  # noqa: BLE001
                out, res = {}, None
            moved = bool(out.get("moved_onto_screen"))
            front = await self._in_front(res, {str(pid), str(owner)})
            here, wins, _ = await self._here(pid, wid, parent)
            if not here:
                self.mem.fronted = None
                raise ToolError("off_space", "that window is on another Space or hidden and could not be brought here, so nothing was "
                                             "clicked or typed. Next: call focus_window {pid, window_id}, then get_window_state, then "
                                             "retry; if it stays elsewhere, tell the user to switch to it.")
            if not front:       # never name the other app: apps that are not allowed stay private
                self.mem.fronted = None
                raise ToolError("not_frontmost", "another app is in front, so nothing was clicked or typed (the keys would have gone "
                                                 "to it). Next: call get_window_state for this window and retry once; if it happens "
                                                 "again, tell the user.")
        if str(owner) != str(pid):
            self._owners[str(wid)] = owner
        self.mem.fronted = (str(pid), str(wid))
        return moved or self._moved(wins, (wid, parent))

    async def paste_text(self, args: dict[str, Any]) -> dict[str, Any]:
        """Text over a couple of hundred characters through the clipboard (type_text manages about 20 characters a second): the clipboard
        is read once to put it back, set to the text, pasted with cmd+v, and restored, even when the paste fails. What the clipboard held
        stays on this computer: only the number of characters pasted goes back to the agent. A clipboard holding anything but text
        (an image, files) is left alone and the paste is refused."""
        text = args.get("text")
        if not isinstance(text, str) or not text:
            raise ToolError("invalid_args", "paste_text needs the text to paste")
        if self.on_host:
            # The user's clipboard is theirs: on the host the text is inserted by accessibility (instant in native fields) or typed into the
            # window in the background (web fields), never through the clipboard.
            keys = {k: v for k, v in args.items() if k in ("pid", "window_id", "element_token", "element_index")}
            res = await self.call("type_text", {**keys, "text": text}, 120.0)
            if isinstance(res, dict) and refused_as(res, ""):
                return res
            return {"ok": True, "typed_chars": len(text), "via": "type_text", "lane": "bg", **({"effect": res.get("effect")} if isinstance(res, dict) else {})}
        before = await self.call("clipboard_read", {"include_text": True}, 5.0)
        kinds = [str(t).lower() for t in (before or {}).get("types", []) if t]
        if any(not any(w in t for w in ("text", "string", "utf8")) for t in kinds):
            raise ToolError("clipboard_busy", "the clipboard holds something that is not text and would be lost. Use type_text, or "
                            "set_value on the field")
        previous = (before or {}).get("text")
        keys = {k: v for k, v in args.items() if k in ("pid", "window_id", "element_token", "element_index", "delivery_mode")}
        try:
            await self.call("clipboard_write", {"text": text}, 5.0)
            res = await self.call("hotkey", {**keys, "keys": ["cmd", "v"]}, 15.0)
        finally:
            try:
                await self.call("clipboard_write", {"text": previous if isinstance(previous, str) else ""}, 5.0)
            except Exception:  # noqa: BLE001 - the paste itself is what the agent asked for
                pass
        if isinstance(res, dict) and refused_as(res, ""):
            return res
        return {"ok": True, "pasted_chars": len(text), "via": "clipboard"}

    async def type_as_keys(self, call_args: dict[str, Any], res: dict[str, Any]) -> dict[str, Any]:
        """type_text into a window with no text field in focus (driver 0.44 refuses it: no_focused_text_input), e.g. Calculator's keypad:
        each character as a key press to that window, in the background (US layout for shifted symbols). Anything that is not a plain
        key is left alone and the original refusal stands."""
        text = str(call_args.get("text") or "")
        steps: list[tuple[str, dict[str, Any]]] = []
        for ch in text:
            if ch in KEY_NAMES:
                steps.append(("press_key", {"key": KEY_NAMES[ch]}))
            elif ch.isascii() and (ch.isalnum() or ch in PLAIN_KEYS):
                steps.append(("hotkey", {"keys": ["shift", ch.lower()]}) if ch.isupper() else ("press_key", {"key": ch}))
            elif ch in SHIFTED:
                steps.append(("hotkey", {"keys": ["shift", SHIFTED[ch]]}))
            else:
                return res
        if not steps or len(steps) > 200:
            return res
        base = {k: v for k, v in call_args.items() if k in ("pid", "window_id", "session")}
        for tool, extra in steps:
            r = await self.call(tool, {**base, **extra}, 10.0)
            if isinstance(r, dict) and refused_as(r, ""):
                return {**r, "typed_chars": steps.index((tool, extra))}
        return {"ok": True, "via": "keys", "typed_chars": len(text), "effect": "unverifiable"}

    async def read_text(self, args: dict[str, Any]) -> dict[str, Any]:
        """Characters of a region that the element list does not carry (a Calculator display, a game score, a canvas label): zoom on it
        and read it on this computer when macOS text recognition is reachable. Otherwise the enlarged picture comes back for the model."""
        zargs = {k: v for k, v in args.items() if k in ("pid", "window_id", "x1", "y1", "x2", "y2")}
        if not all(k in zargs for k in ("x1", "y1", "x2", "y2")):
            # driver 0.44's zoom needs a region (screenshot pixels): no region asked = the whole window, from the last picture's size
            g = self.mem.geoms.get(str(args.get("window_id"))) or {}
            w, h, sc = g.get("w"), g.get("h"), g.get("scale") or 1
            if not (isinstance(w, (int, float)) and isinstance(h, (int, float))):
                st = await self.call("get_window_state", {k: v for k, v in args.items() if k in ("pid", "window_id")}, 20.0)
                w, h, sc = st.get("screenshot_width"), st.get("screenshot_height"), 1
            if isinstance(w, (int, float)) and isinstance(h, (int, float)):
                zargs.update(x1=0, y1=0, x2=int(w * sc), y2=int(h * sc))
        zoom = await self.call("zoom", zargs, 15.0)
        if not isinstance(zoom, dict) or refused_as(zoom, ""):
            return zoom
        image = next((v for k, v in zoom.items() if isinstance(v, str) and len(v) > 256 and k in IMAGE_KEYS), None)
        text = await asyncio.to_thread(ocr.recognize, image) if image else None
        if text is not None:
            return {**zoom, "text": text}
        return {**zoom, "text": None, "note": "no on-device text recognition here: read the characters from the enlarged picture"}

    async def verify(self, args: dict[str, Any]) -> dict[str, Any]:
        """Check what is on screen without another picture: expect = [{label, role?, enabled?, selected?, value?}], all must hold
        (the driver polls until timeout_s, default 2). Answers satisfied or not, per predicate."""
        expect = args.get("expect")
        if not (isinstance(expect, list) and 1 <= len(expect) <= 8 and all(isinstance(x, dict) and x.get("label") for x in expect)):
            raise ToolError("invalid_args", "verify needs expect: 1 to 8 items like {label, role?, enabled?, selected?, value?}")
        preds = []
        for x in expect:
            sel = {"label_contains": str(x["label"]), **({"role": str(x["role"])} if x.get("role") else {})}
            el: dict[str, Any] = {"selector": sel, "exists": True}
            for k, out in (("enabled", "enabled"), ("selected", "selected"), ("value", "value_equals")):
                if x.get(k) is not None:
                    el[out] = x[k]
            preds.append({"element": el})
        t = args.get("timeout_s")
        return await self.call("verify_state", {**{k: v for k, v in args.items() if k in ("pid", "window_id")}, "expect": preds,
                                                "timeout_ms": int(min(max(t, 0), 10) * 1000) if isinstance(t, (int, float)) else 2000}, 15.0)

    async def wait_for(self, pid: Any, wid: Any, label: str, timeout_s: float) -> bool:
        """Poll the window until an element whose label or value contains `label` shows up (a panel that opens, a launch finishing)."""
        end = asyncio.get_event_loop().time() + min(max(timeout_s, 0.5), 10.0)
        needle = label.lower()
        while True:
            try:
                st = await self.call("get_window_state", view_args(pid, wid, shot=False), 15.0)
            except Exception:  # noqa: BLE001
                return False
            if isinstance(st, dict) and any(needle in f"{e.get('label') or e.get('title') or ''} {e.get('value') or ''}".lower()
                                            for e in st.get("elements") or [] if isinstance(e, dict)):
                return True
            if asyncio.get_event_loop().time() >= end:
                return False
            await asyncio.sleep(0.5)

    # ------------------------------------------------------------ recovering from a refusal
    async def type_into_focused(self, tool: str, call_args: dict[str, Any], res: dict[str, Any]) -> dict[str, Any]:
        """The driver will not send keys to a window of an app that has a second window (it cannot prove which one gets them) and
        asks for "an exact element action". The window's focused text field IS the exact element: type into it by token."""
        if tool not in ("type_text", "press_key", "hotkey") or call_args.get("element_token"):
            return res
        fields = [e for _, e in self.mem.tokens() if e.get("role") in TEXT_INPUT_ROLES and not is_secret(e)]
        if tool != "type_text":         # keys only need an element to say which window of the app they are for: the focused one
            fields = [e for _, e in self.mem.tokens() if e.get("focused") and not is_secret(e)] or fields
        areas = [e for e in fields if e.get("role") == "AXTextArea"]
        # the focused one, else the document's only text area (a toolbar's font-size box is a field too), else the only field
        focused = [e for e in fields if e.get("focused")] or (areas if len(areas) == 1 else fields if len(fields) == 1 else [])
        if len(focused) != 1 or not focused[0].get("element_token"):
            return res
        try:
            again = await self.call(tool, {**call_args, "element_token": focused[0]["element_token"]}, 30.0)
        except ToolError:
            return res
        return {**again, "via": "focused_element"} if isinstance(again, dict) and again.get("effect") != "refused" else res

    async def inline_edit(self, tool: str, call_args: dict[str, Any], res: dict[str, Any]) -> dict[str, Any]:
        """Finder's rename (and any inline field editor): the editor is a top-level element of the tree, not a child of the window, so
        the driver cannot prove it belongs to the window and refuses to address it. It has the keyboard focus, though (a new folder or
        Return on a selected file starts it): after the app is proven frontmost, select-all and type go to the frontmost app, and
        the field is read back. Return is the caller's step (press_key), as with any field."""
        el = self.mem.element(call_args) or {}
        text = call_args.get("value") if tool == "set_value" else call_args.get("text")
        pid, wid = call_args.get("pid"), call_args.get("window_id")
        if not isinstance(text, str) or el.get("role") not in TEXT_INPUT_ROLES or is_secret(el) or pid is None:
            return res
        # Fronting the window would END the edit (the editor commits when the window is activated again): when the app is already the
        # frontmost one (a menu item or a click just put it there) the keys go straight to its editor; otherwise nothing is sent.
        front = await self.front_pid(None)
        if front is None or str(front) != str(pid):
            return res
        async with self.fg("inline_editor", pid, wid):
            front = await self.front_pid(None)
            if front is None or str(front) != str(pid):       # the user moved on while the gate waited: nothing is typed
                return res
            if tool == "set_value":
                await self.call("hotkey", {"keys": ["cmd", "a"], "scope": "desktop"}, 15.0)
                await asyncio.sleep(0.1)
            typed = await self.call("type_text", {"text": text, "scope": "desktop"}, 30.0)
        if isinstance(typed, dict) and refused_as(typed, ""):
            return typed
        await asyncio.sleep(LOOK_AFTER_SETTLE_S)
        st = await self._read(pid, wid, shot=False)
        now = find_field({**el, "element_token": call_args["element_token"]}, (st or {}).get("elements") or []) if st else None
        value = now.get("value") if now else None
        if tool == "set_value" and isinstance(value, str) and value != text:
            return {"ok": False, "code": "text_not_in_field", "field_shows": self._shown(value, el, now),
                    "hint": "The editor did not take the text. Look at the picture; click the item and try once more, or tell the user."}
        return {"ok": True, "via": "inline_editor", "field_value": self._shown(value, el, now) if isinstance(value, str) else None,
                "hint": "Press Return (press_key) to confirm the new name."}

    # File > New and friends for an app with no document window: the driver wants a window_id for any menu command
    MENU_KEYS: dict[tuple[str, ...], list[str]] = {
        ("file", "new"): ["cmd", "n"], ("file", "new window"): ["cmd", "n"], ("file", "new finder window"): ["cmd", "n"],
        ("file", "new document"): ["cmd", "n"], ("file", "new tab"): ["cmd", "t"], ("file", "open"): ["cmd", "o"],
        ("file", "open…"): ["cmd", "o"],
    }

    async def _activate_app(self, bundle: str) -> None:
        """Bring a running app to the front by bundle id, as clicking its Dock icon does (macOS `open -b`); best effort, the caller
        checks who is in front afterwards. Only on the host (`open -b` acts on THIS Mac): on one of Vixi's desktops the keys go to the
        app's process in the background instead."""
        if self.desk.id != "host":
            return
        try:
            proc = await asyncio.create_subprocess_exec("open", "-b", bundle, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
            await asyncio.wait_for(proc.wait(), 5.0)
        except Exception:  # noqa: BLE001
            log.debug("computer: could not activate %s", bundle)

    async def windowless_menu(self, call_args: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any] | None]:
        """invoke_menu without a window_id (the app has no window open: TextEdit after its last document closed). Any window of the app
        is enough for the driver (an Open panel too), so the app's windows are looked up. With none at all, the app is brought to the
        front and the command's own keyboard shortcut is pressed (File > New is cmd+n); a command without a known shortcut says so."""
        pid = call_args["pid"]
        try:
            wins = self.mem.learn_windows(await self.call("list_windows", {"pid": pid}, 8.0)).get("windows") or []
        except Exception:  # noqa: BLE001
            wins = []
        real = sized_windows({"windows": wins}, pid)
        if real:
            return {**call_args, "window_id": real[0]["window_id"]}, None
        path = tuple(_norm(str(x)) for x in (call_args.get("path") or []))
        keys = self.MENU_KEYS.get(path)
        bundle = self.mem.pid_bundle.get(str(pid))
        if keys is None or not bundle:
            return call_args, {"refusal": {"code": "no_window", "message": "that app has no window open, and the menu command needs one"},
                               "hint": "Open a window first: launch_app, then invoke_menu {pid, path: [\"File\", \"New\"]} or hotkey cmd+n."}
        launched = await self.call("launch_app", {"bundle_id": bundle}, 20.0)       # starts it in the BACKGROUND: it never takes the front
        if isinstance(launched, dict) and refused_as(launched, ""):
            return call_args, launched
        async with self.fg("windowless_menu"):
            return await self._windowless_in_front(call_args, pid, bundle, keys)

    async def _windowless_in_front(self, call_args: dict[str, Any], pid: Any, bundle: str, keys: list[str]) -> tuple[dict[str, Any], dict[str, Any] | None]:
        # An app that is already running with no window stays behind whatever is in front (Warp, the terminal): launch_app never
        # fronts it and the driver's bring_to_front needs a window ("No eligible top-level windows"). LaunchServices does the
        # same as a click on its Dock icon. Then PROVE the app is the frontmost one before any key goes to the front app.
        front = await self.front_pid(None)
        if front is None or str(front) != str(pid):
            await self._activate_app(bundle)
            for attempt in range(6):
                front = await self.front_pid(None)
                if front is not None and str(front) == str(pid):
                    break
                await asyncio.sleep(0.3)
        if front is None or str(front) != str(pid):
            return call_args, {"refusal": {"code": "not_frontmost", "message": "the app could not be brought to the front, so nothing was sent"}}
        try:        # activating it may have opened a window (TextEdit shows its Open panel): then the driver's own menu path works
            wins = self.mem.learn_windows(await self.call("list_windows", {"pid": pid}, 8.0)).get("windows") or []
        except Exception:  # noqa: BLE001
            wins = []
        real = sized_windows({"windows": wins}, pid)
        if real:
            return {**call_args, "window_id": real[0]["window_id"]}, None
        res = await self.call("hotkey", {"keys": keys, "scope": "desktop"}, 15.0)
        return call_args, ({**res, "via": "menu_shortcut", "shortcut": "+".join(keys)} if isinstance(res, dict) else res)

    async def key_to_frontmost(self, tool: str, call_args: dict[str, Any], res: dict[str, Any]) -> dict[str, Any]:
        """A key for an app whose focus is an inline editor (Finder's rename) is refused: no window is "key", the editor is not in a
        window's tree. When the app IS the frontmost one, the key goes to the frontmost app, as it would from a keyboard."""
        front = await self.front_pid(None)
        pid = call_args.get("pid")
        if pid is None or front is None or str(front) != str(pid):
            return res
        keep = {k: v for k, v in call_args.items() if k in ("key", "modifiers", "keys")}
        async with self.fg("key_to_front_app", pid, call_args.get("window_id")):
            front = await self.front_pid(None)
            if front is None or str(front) != str(pid):
                return res
            again = await self.call(tool, {**keep, "scope": "desktop"}, 15.0)
        return {**again, "via": "frontmost_app"} if isinstance(again, dict) and not refused_as(again, "") else res

    async def heal(self, tool: str, call_args: dict[str, Any], res: dict[str, Any]) -> dict[str, Any]:
        """The driver only honours the tokens of a window's LATEST snapshot, and every picture that comes back with an action is a
        new snapshot: a token from the picture before it (several calls planned from one picture, or the model answering a turn
        late) is refused as stale. The element is still there: read the window, find the same role and label (nearest to where
        it was when several match) and run the same action on that. Anything unclear stays a refusal, never a guess."""
        mem, tok = self.mem, str(call_args.get("element_token"))
        known = mem.old.get(tok) or ((mem.snap_view, mem.snapshots[tok]) if tok in mem.snapshots else None)
        if not known:
            return res
        (pid, wid), old = known
        if pid is None:
            return res
        try:
            st = await self.call("get_window_state", view_args(pid, wid), 15.0)
            if not isinstance(st, dict) or not st.get("elements"):
                return res
            mem.remember("get_window_state", st)
            token = match_element(old, st["elements"])
            if token is None:
                return res
            again = await self.call(tool, {**call_args, "element_token": token}, 30.0)
        except Exception:  # noqa: BLE001 - healing is a bonus; the refusal stands
            return res
        return {**again, "healed": True} if isinstance(again, dict) and not refused_as(again, "") else res

    # ------------------------------------------------------------ windows: launching, other Spaces, panels
    async def bring_launch_here(self, res: dict[str, Any]) -> dict[str, Any]:
        """Make a freshly launched app readable. Right after the launch its window is often still opening (a thin strip, not "on
        screen"): wait for it to get its size. macOS gives a window on another Space no accessibility tree and refuses every input
        route to it, so a window that came up elsewhere is brought here like a person opening the app (the launch's approval
        covers it). Besides this, the node only switches Spaces to bring the exact window an approved input action is for (hold_front);
        a window that is only read is reported, never moved here."""
        pid = res.get("pid")
        if pid is None:
            return res
        for attempt in range(20):          # ~2 s in all, polled every 0.1 s; nothing to wait for when the window is already sized
            if sized_windows(res) or attempt == 19:
                break
            await asyncio.sleep(0.1)
            fresh = await self._relist(res, pid)
            if fresh is None:
                return res
            res = fresh
        sized = sized_windows(res)
        if not sized or any(w.get("on_current_space") is not False for w in sized):
            return res
        if self.on_host:        # the driver reads and acts on windows of any Space in the background: the user's Space stays theirs
            return res
        try:
            await self.call("bring_to_front", {"pid": pid, "window_id": sized[0].get("window_id")}, 8.0)
        except Exception:  # noqa: BLE001 - the launch itself worked; the agent can still bring_to_front by hand
            return res
        moved = await self._relist(res, pid)
        return {**moved, "moved_to_this_space": True} if moved is not None and moved is not res else res

    def _alive_here(self, pid: int) -> bool:
        """Is `pid` a live process? Checked on this Mac only for the host desk: on one of Vixi's desktops the pid lives in the VM, and
        its driver's own app list (running: true) is the answer."""
        return _alive(pid) if self.desk.id == "host" else True

    async def live_app(self, bundle_id: str, claimed_pid: Any, *aliases: Any) -> tuple[int | None, bool]:
        """The pid of the running app with this bundle id, from macOS itself (LaunchServices), never from the driver's own record.
        `aliases`: other spellings of the id (the driver's canonical one: lsappinfo is case-sensitive). Returns (live_pid, changed);
        (None, False) when the app is not running."""
        names = list(dict.fromkeys(b for b in (*aliases, bundle_id) if isinstance(b, str) and b))
        pid = None
        for b in names if self.desk.id == "host" else ():      # lsappinfo knows THIS Mac; one of Vixi's desktops is another Mac
            pid = await _lsappinfo_pid(b)
            if pid is not None:
                break
        # a VM's app list lags a launch: seconds for a small app, up to ~15 s for a big one's first start over the shared folder
        # (Chrome: macOS checks the whole signature once). Polled, so a quick app returns at once.
        tries = 1 if self.desk.id == "host" else 27
        for i in range(tries):
            if pid is not None:
                break
            if i:
                await asyncio.sleep(0.75)
            pid = await self._list_apps_pid(bundle_id)
        return pid, pid is not None and str(pid) != str(claimed_pid)

    async def _list_apps_pid(self, bundle_id: str) -> int | None:
        try:
            apps = await self.call("list_apps", {}, 30.0)
        except Exception:  # noqa: BLE001
            return None
        found: list[int] = []

        def walk(v: Any) -> None:
            if isinstance(v, list):
                for x in v:
                    walk(x)
            elif isinstance(v, dict):
                b = v.get("bundle_id") or v.get("bundleId") or v.get("bundle")
                pid = v.get("pid")
                if isinstance(b, str) and b.lower() == bundle_id.lower() and isinstance(pid, int) and not isinstance(pid, bool):
                    if all(v.get(k) is not False for k in ("running", "is_running")):      # `active` = frontmost, not running
                        found.append(pid)
                for x in v.values():
                    if isinstance(x, (list, dict)):
                        walk(x)
        walk(apps)
        return next((p for p in found if self._alive_here(p)), None)

    async def settle_launch(self, res: dict[str, Any], bundle_id: str) -> dict[str, Any]:
        """After launch_app: make sure the pid the agent (and the whitelist) gets is the live process, then bring the window here.
        An app that is running with no window says so and names the next step; the node opens nothing by itself."""
        old = res.get("pid")
        pid, changed = await self.live_app(bundle_id, old, res.get("bundle_id"))
        if pid is None and isinstance(old, int) and not isinstance(old, bool) and self._alive_here(old):
            pid, changed = old, False       # neither lookup found it, but the driver's own pid is a live process: keep it
        if pid is None and self.desk.id != "host":
            # on one of Vixi's desktops: the launch answer's own window list names the app's process
            wpids = {w.get("pid") for w in res.get("windows") or [] if isinstance(w, dict) and isinstance(w.get("pid"), int)}
            if len(wpids) == 1:
                pid, changed = wpids.pop(), True
        name = str(res.get("name") or res.get("app_name") or bundle_id.rsplit(".", 1)[-1])
        if pid is None:
            return {**res, "pid": None, "running": False,
                    "note": f"{name} did not start. Call list_apps for the exact bundle_id, wait 2 seconds and launch once more."}
        self.mem.pid_bundle[str(pid)] = bundle_id.lower()
        if changed:
            log.info("computer.launch pid corrected old=%s new=%s", old, pid)
            if old is not None:
                self.mem.forget_pid(old)
            res = {**res, "pid": pid, "pid_corrected": True}
            if isinstance(res.get("windows"), list):
                res["windows"] = [{**w, "pid": pid} if isinstance(w, dict) and str(w.get("pid")) == str(old) else w for w in res["windows"]]
            res = await self._relist(res, pid) or res
        res = await self.bring_launch_here(res)
        if not sized_windows(res):
            res = {**res, "window_ready": False,
                   "note": f'{name} is running (pid {pid}) but has no window open yet. Open one with invoke_menu {{pid: {pid}, path: ["File", "New"]}} '
                           f"(or hotkey cmd+n), then call list_windows {{pid: {pid}}} and get_window_state."}
        return res

    async def _relist(self, res: dict[str, Any], pid: Any) -> dict[str, Any] | None:
        try:
            fresh = await self.call("list_windows", {"pid": pid}, 8.0)
        except Exception:  # noqa: BLE001
            return None
        if isinstance(fresh, dict) and fresh.get("windows"):
            return {**res, "windows": self.mem.learn_windows(fresh)["windows"]}
        return res

    async def _find_readable_window(self, pid: Any) -> dict[str, Any] | None:
        """An app can open several windows (TextEdit: a hidden file panel and the document, which shows up a moment later): list its
        windows again and read each one the driver can, the visible ones first."""
        for _ in range(6):
            try:
                fresh = self.mem.learn_windows(await self.call("list_windows", {"pid": pid}, 8.0))
            except Exception:  # noqa: BLE001
                return None
            for w in sized_windows(fresh if isinstance(fresh, dict) else {}):
                try:
                    st = await self.call("get_window_state", view_args(pid, w.get("window_id")), 15.0)
                except Exception:  # noqa: BLE001
                    continue
                if isinstance(st, dict) and not off_space(st) and st.get("elements"):
                    return {**st, "window_id": st.get("window_id", w.get("window_id")), "pid": pid}
            await asyncio.sleep(0.15)
        return None

    async def reread_unresolved(self, call_args: dict[str, Any], st: dict[str, Any]) -> dict[str, Any]:
        """A window read that came back empty ("ax_window_unresolved"): the window was opened a moment ago and its accessibility tree
        is not there yet (wait, read again), or it is on another Space. The node does not switch the user's Space for a read: the
        answer says so (`off_space`) and the agent, or the user, decides (bring_to_front asks first)."""
        try:
            for _ in range(8):
                await asyncio.sleep(0.15)
                again = await self.call("get_window_state", call_args, 15.0)
                if isinstance(again, dict) and not off_space(again):
                    return again
        except Exception:  # noqa: BLE001
            return st
        panel = self.mem.kinds.get(str(call_args.get("window_id"))) in ("panel", "sheet")
        return {**st, "unresolved": True, "off_space": True, "note": PANEL_NOTE if panel else OFF_SPACE_MESSAGE}

    def present_windows(self, res: Any) -> Any:
        """A window listing the agent can act on: leftover strips and helpers dropped (counted), every window with its kind
        (document, sheet, panel), whether it is on screen / on this Space, and which sheet blocks it. Also keeps track of the sheet
        each app has open, so input is never sent past it."""
        if not isinstance(res, dict) or not isinstance(res.get("windows"), list):
            return res
        by_pid: dict[str, list[dict[str, Any]]] = {}
        for w in res["windows"]:
            if isinstance(w, dict):
                by_pid.setdefault(str(w.get("pid")), []).append(w)
        shown, hidden = [], 0
        for pid, wins in by_pid.items():
            recs = classify(wins)
            hidden += len(wins) - len(recs)
            self._track_modal(pid, recs)
            src = {str(w["window_id"]): w for w in wins if w.get("window_id") is not None}
            for r in recs:
                w = src.get(str(r["window_id"]), {})
                shown.append({**w, **r})
        return {**{k: v for k, v in res.items() if k != "windows"}, "windows": shown, **({"hidden_small_windows": hidden} if hidden else {})}

    def _track_modal(self, pid: str, recs: list[dict[str, Any]]) -> None:
        self.mem.kinds.update({str(r["window_id"]): r["kind"] for r in recs})
        for r in recs:
            if r.get("on_current_space") is True:
                self.mem.elsewhere.pop(str(r["window_id"]), None)
        self.mem.overlays[pid] = [r for r in recs if r["kind"] == "panel"]
        self.mem.update_modal(pid)
        for r in recs:      # the window a sheet blocks and the sheet itself, as the agent should see them
            m = self.mem.modal.get(pid)
            if m and str(r["window_id"]) == str(m["window_id"]):
                r["kind"] = "sheet"
            elif m and str(r["window_id"]) == str(m.get("parent")):
                r["blocked_by"] = m["window_id"]

    async def scan_windows(self, pid: Any, current: Any) -> dict[str, Any]:
        """The app's windows after an action: what opened, what closed (against the ids the agent has been shown), and the sheet that
        now blocks a window, if any."""
        try:
            fresh = self.mem.learn_windows(await self.call("list_windows", {"pid": pid}, 8.0))
        except Exception:  # noqa: BLE001
            return {}
        wins = [w for w in (fresh.get("windows") if isinstance(fresh, dict) else None) or [] if isinstance(w, dict)]
        recs = classify(wins)
        self._track_modal(str(pid), recs)
        known = self.mem.windows.get(str(pid))
        now = {str(r["window_id"]) for r in recs}
        every = {str(w["window_id"]) for w in wins if w.get("window_id") is not None}      # strips too: a strip is not "closed"
        out: dict[str, Any] = {"modal": self.mem.modal.get(str(pid))}
        if known is not None:
            fmt = lambda r: {k: r[k] for k in ("window_id", "title", "kind", "size", "on_screen") if k in r}      # noqa: E731
            new = [fmt(r) for r in recs if str(r["window_id"]) not in known and r["window_id"] != current]
            closed = sorted(known - every)
            if new:
                out["new_windows"] = new
            if closed:
                out["closed_windows"] = closed
        self.mem.windows[str(pid)] = every
        return out

    # ------------------------------------------------------------ a window the node can find again
    async def _windows_of(self, pid: Any) -> list[dict[str, Any]]:
        try:
            self.mem.remember_pids(await self.call("list_apps", {}, 30.0))
            fresh = self.mem.learn_windows(await self.call("list_windows", {"pid": pid} if pid is not None else {}, 8.0))
        except Exception:  # noqa: BLE001
            return []
        self.mem.note_windows(fresh)
        return classify([w for w in (fresh.get("windows") if isinstance(fresh, dict) else None) or [] if isinstance(w, dict)
                         and (pid is None or str(w.get("pid")) == str(pid))])

    @staticmethod
    def _names(recs: list[dict[str, Any]]) -> str:
        return ", ".join(f"{r['window_id']} '{r['title']}'" if r["title"] else str(r["window_id"]) for r in recs[:6]) or "none"

    async def resolve_target(self, tool: str, args: dict[str, Any]) -> dict[str, Any]:
        """A window or app the node has lost track of (after a restart, or a window that was renumbered) is looked up again instead of
        refused. A window id that no longer exists is replaced by the app's only window; with several, the error lists them."""
        pid, wid, targets = args.get("pid"), args.get("window_id"), self.mem.targets
        if tool not in TARGETED or (pid is None and wid is None):
            return args
        if (wid is not None and ("window_id", str(wid)) in targets) or (wid is None and ("pid", str(pid)) in targets):
            return args
        recs = await self._windows_of(pid)
        if wid is None or ("window_id", str(wid)) in targets or not recs or pid is None:
            return args
        usable = [r for r in recs if r["on_screen"] or r["kind"] == "document"]
        if len(usable) == 1:
            return {**args, "window_id": usable[0]["window_id"]}
        raise ToolError("window_not_found", f"window {wid} is not one of this app's windows any more. Its windows now: {self._names(recs)}. "
                                            "Call get_window_state with one of them.")

    async def recover_window(self, tool: str, call_args: dict[str, Any], res: dict[str, Any]) -> dict[str, Any]:
        """The driver says the window id is gone: list the app's windows again and, when one clearly is the window meant, run the call
        on it. Otherwise hand the agent the current windows with the refusal."""
        pid = call_args.get("pid")
        recs = await self._windows_of(pid)
        usable = [r for r in recs if r["window_id"] != call_args.get("window_id") and (r["on_screen"] or r["kind"] == "document")]
        if len(usable) == 1:
            try:
                again = await self.call(tool, {**call_args, "window_id": usable[0]["window_id"]}, 30.0)
            except ToolError:
                return res
            if isinstance(again, dict) and not refused_as(again, ""):
                return {**again, "window_resolved": usable[0]["window_id"]}
        return {**res, "windows_now": [{k: r[k] for k in ("window_id", "title", "kind", "on_screen")} for r in recs],
                "hint": "that window id is gone: use one of windows_now"}

    # ------------------------------------------------------------ the picture after an action
    def look_target(self, tool: str, args: dict[str, Any], res: Any) -> tuple[Any, Any, list[Any]] | None:
        """(pid, window_id, other window ids) to re-read after `tool`, or None: nothing to show."""
        if not isinstance(res, dict) or res.get("refusal"):
            return None
        if tool == "launch_app":
            # the app's main window comes back with the launch: no list_windows + get_window_state round trips first
            pid = res.get("pid")
            wins = sized_windows(res, pid)
            if pid is None or not wins:
                return None
            return pid, wins[0].get("window_id"), [w.get("window_id") for w in wins[1:3]]   # TextEdit opens two: a file panel and a document
        if tool not in LOOK_AFTER or refused_as(res, ""):
            return None
        pid, wid = args.get("pid"), args.get("window_id")
        if pid is None:
            fr = self.mem.frame_of(args)
            if fr:
                pid, wid = fr[0], fr[1]
        return None if pid is None else (pid, wid, [])

    async def look_after(self, tool: str, args: dict[str, Any], res: Any, *, yield_to: Callable[[], bool] = lambda: False) -> dict[str, Any] | None:
        """Re-read the window an action just changed (None: nothing to show, or the action was refused). `yield_to()` is true when
        the next call of the same burst is waiting: it will look itself, one picture for all."""
        target = self.look_target(tool, args, res)
        if target is None:
            return None
        pid, wid, _others = target
        try:
            if tool != "launch_app":        # a launch already waited for a sized window
                await asyncio.sleep(settle_for(res))
            if tool != "launch_app" and yield_to():
                return None
            # the window list (new panels, sheets) is read at the same time as the window: ~0.6 s less per action
            wants_scan = tool in MAY_OPEN_WINDOW or tool == "launch_app" or bool(self.mem.modal.get(str(pid)))
            st, seen0 = await asyncio.gather(self.call("get_window_state", view_args(pid, wid), 15.0),
                                             self.scan_windows(pid, wid) if wants_scan else asyncio.sleep(0, {}))
        except Exception:  # noqa: BLE001 - the action itself succeeded; looking again is a bonus
            return None
        if isinstance(st, dict) and off_space(st) and tool == "launch_app":
            found = await self._find_readable_window(pid)
            if found:
                st, wid = found, found.get("window_id")
        if isinstance(st, dict) and off_space(st):
            st = await self.reread_unresolved(view_args(pid, wid), st)
        if not isinstance(st, dict) or st.get("refusal"):
            return None
        self.mem.remember("get_window_state", st)      # fresh snapshot: the next typing call is not "stale"
        self.mem.last_view = view_args(pid, wid)
        if wants_scan:
            seen = dict(seen0 or {})
            self.mem.update_modal(pid)         # the scan and the read finished in either order: the sheet is known only from both
            seen["modal"] = self.mem.modal.get(str(pid))
            modal = seen.get("modal")
            extra = {k: seen[k] for k in ("new_windows", "closed_windows") if k in seen}
            here = st.get("window_id", wid)
            if modal and str(modal["window_id"]) != str(here):
                note = (f"A sheet (window {modal['window_id']}) is open over window {here} and blocks it. Its elements are marked "
                        "sheet:true in this list: act on them with their element_token (the node clicks and types for you); "
                        "the rest of the window is blocked.")
                sheet = await self._read(pid, modal["window_id"])        # normally unreadable: a sheet's own tree is empty
                if sheet:
                    self.mem.last_view = view_args(pid, modal["window_id"])
                    return {**sheet, **extra, "blocked_window": here, "modal": {"window_id": modal["window_id"], "title": modal.get("title"), "note": note}}
                st = {**st, "modal": {"window_id": modal["window_id"], "title": modal.get("title"), "note": note}}
            st = {**st, **extra}
        return st

    async def _read(self, pid: Any, wid: Any, shot: bool = True) -> dict[str, Any] | None:
        try:
            st = await self.call("get_window_state", view_args(pid, wid, shot), 15.0)
        except Exception:  # noqa: BLE001
            return None
        if not isinstance(st, dict) or st.get("refusal") or off_space(st) or not st.get("elements"):
            return None
        self.mem.remember("get_window_state", st)
        return st

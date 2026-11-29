"""What the node last saw: element tokens, frames, which app owns each pid / window, where the picture sits on screen."""

from __future__ import annotations

from typing import Any, Callable

from hermes_node.tools.computer.constants import IMAGE_KEYS
from hermes_node.tools.computer.guard import bundle_of, is_secret, sheet_tokens, web_tokens
from hermes_node.tools.computer.view import MENU_ROLES, off_space

Frame = tuple[Any, Any, dict[str, Any]]      # (pid, window_id, frame)


def _is_token(k: Any) -> bool:
    return isinstance(k, str) and k.startswith("s") and ":" in k


class ScreenMemory:
    def __init__(self, clock: Callable[[], float]):
        self.clock = clock
        self.reset()

    def reset(self) -> None:
        self.panels = getattr(self, "panels", {})                # pid -> window id of the Colors panel: survives a session reset (the app keeps it)
        self.snapshots: dict[str, dict[str, Any]] = {}   # element token/index -> element, from the last window state
        self.snap_at = 0.0                  # when that window state was read
        self.focus_dirty = True             # an action since then may have moved focus
        self.pid_bundle: dict[str, str] = {}   # pid -> bundle id, from list_apps
        self.last_view: dict[str, Any] | None = None   # pid / window_id of the last window read after an action
        self.old: dict[str, tuple[tuple[Any, Any], dict[str, Any]]] = {}   # token of a replaced snapshot -> ((pid, window_id), element)
        self.snap_view: tuple[Any, Any] = (None, None)
        self.geom: dict[str, Any] = {}      # where the last picture sits on screen: window origin and pixels per point
        self.frames: dict[str, Frame] = {}
        self.targets: dict[tuple[str, str], tuple[str, str]] = {}   # ("pid"|"window_id", id) -> (bundle id, name), from the driver
        self.windows: dict[str, set[str]] = {}   # pid -> window ids already shown to the agent
        self.modal: dict[str, dict[str, Any]] = {}     # pid -> {window_id, parent_window_id, title}: a sheet / dialog / panel over its window
        self.sheet_tokens: set[str] = set()            # tokens of the elements inside a sheet of the last window read
        self.sheet_view: tuple[Any, Any] | None = None     # (pid, window_id) of that read, when it holds a sheet
        self.overlays: dict[str, list[dict[str, Any]]] = {}   # pid -> windows lying inside another window of the app (panels, popovers, sheets)
        self.last_shot: dict[tuple[str, str], str] = {}       # (pid, window_id) -> the last picture of that window (base64), for change checks
        self.geoms: dict[str, dict[str, Any]] = {}            # window id -> where its last picture sits on screen
        self.unresolved: set[str] = set()                    # windows whose accessibility tree came back empty (panels, popovers): reached by exact-window routing
        self.elsewhere: dict[str, float] = {}          # window id -> when a read found it on another Space (or hidden): typing into it is refused as off_space
        self.kinds: dict[str, str] = {}                # window id -> document / sheet / panel, from the window lists
        self.fronted: tuple[str, str] | None = None    # the (pid, window id) the node last activated itself
        self.web_tokens: set[str] = set()              # tokens inside a web page (AXWebArea) of the last window read

    # ------------------------------------------------------------ lookups
    def target(self, args: dict[str, Any]) -> tuple[str, str] | None:
        for k in ("window_id", "pid"):
            if args.get(k) is not None:
                return self.targets.get((k, str(args[k])))
        return None

    def element(self, args: dict[str, Any]) -> dict[str, Any] | None:
        for k in ("element_token", "element_index"):
            if args.get(k) is not None:
                return self.snapshots.get(str(args[k]))
        return None

    def update_modal(self, pid: Any) -> None:
        """A sheet blocks its window only when the parent's own tree says so (an AXSheet in it) AND a window lies over that parent: that
        window is the sheet's own. A popover or panel over a window (Freeform's shape picker) is not a sheet and blocks nothing."""
        sv, key = self.sheet_view, str(pid)
        hit = [r for r in self.overlays.get(key, []) if sv and str(sv[0]) == key and str(r.get("over")) == str(sv[1])]
        if hit:
            self.modal[key] = {"window_id": hit[0]["window_id"], "title": hit[0]["title"], "parent": hit[0].get("over")}
        else:
            self.modal.pop(key, None)

    def window_of(self, args: dict[str, Any]) -> tuple[Any, Any]:
        """(pid, window_id) a call acts on: the window of its element token (the picture the token came from) before anything the call
        says itself, so an element of a sheet is never sent to the document window."""
        tok = args.get("element_token", args.get("element_index"))
        fr = self.frames.get(str(tok)) if tok is not None else None
        if fr:
            return fr[0], fr[1]
        old = self.old.get(str(tok)) if tok is not None else None
        if old and old[0][0] is not None:
            return old[0]
        return args.get("pid"), args.get("window_id")

    def frame_of(self, args: dict[str, Any]) -> Frame | None:
        return self.frames.get(str(args.get("element_token", args.get("element_index", ""))))

    def bundle_of_call(self, tool: str, args: dict[str, Any]) -> str | None:
        """The allowed app this call acts on (None: unknown, so it always asks)."""
        if tool == "launch_app" and isinstance(args.get("bundle_id"), str):
            return args["bundle_id"].lower()
        t = self.target(args)
        if t:
            return t[0].lower()
        fr = self.frame_of(args)
        if fr:
            hit = self.targets.get(("pid", str(fr[0]))) or self.targets.get(("window_id", str(fr[1])))
            return hit[0].lower() if hit else None
        return None

    def secret_may_have_focus(self) -> bool:
        """A focused secret field, or focus unknown while any secret field is on screen: fail closed. Window content only: the menu bar
        holds no fields."""
        els = [e for e in self.snapshots.values() if e.get("role") not in MENU_ROLES]
        if any(e.get("focused") and is_secret(e) for e in els):
            return True
        return not any(e.get("focused") for e in els) and any(is_secret(e) for e in els)

    # ------------------------------------------------------------ learning from driver answers
    def remember_pids(self, res: Any) -> None:
        """pid -> bundle id from the driver's app list: window entries carry only a pid, so this is how a window is tied to an app."""
        def walk(v: Any) -> None:
            if isinstance(v, list):
                for x in v:
                    walk(x)
            elif isinstance(v, dict):
                b = bundle_of(v)
                if b and v.get("pid") is not None:
                    self.pid_bundle[str(v["pid"])] = b
                for x in v.values():
                    if isinstance(x, (list, dict)):
                        walk(x)
        walk(res)

    def forget_pid(self, pid: Any) -> None:
        """A pid that no longer names the app (a stale driver record): nothing may be aimed at it any more."""
        key = str(pid)
        self.pid_bundle.pop(key, None)
        self.targets.pop(("pid", key), None)
        for table in (self.windows, self.modal, self.overlays, self.panels):
            table.pop(key, None)

    def tag_windows(self, res: Any) -> Any:
        """Give every window entry its app's bundle id (unknown pid: none, and it is then dropped from listings)."""
        def walk(v: Any) -> Any:
            if isinstance(v, list):
                return [walk(x) for x in v]
            if isinstance(v, dict):
                out = {k: walk(x) for k, x in v.items()}
                if "window_id" in out and bundle_of(out) is None and str(out.get("pid")) in self.pid_bundle:
                    out["bundle_id"] = self.pid_bundle[str(out["pid"])]
                return out
            return v
        return walk(res)

    def remember_targets(self, res: Any) -> None:
        """pid / window_id -> app, from the driver's own listing (not from anything the caller says)."""
        def walk(v: Any) -> None:
            if isinstance(v, list):
                for x in v:
                    walk(x)
            elif isinstance(v, dict):
                b = bundle_of(v)
                if b:
                    name = str(v.get("name") or v.get("app_name") or v.get("app") or b)
                    for k in ("pid", "window_id"):
                        if v.get(k) is not None:
                            self.targets[(k, str(v[k]))] = (b, name)
                for x in v.values():
                    if isinstance(x, (list, dict)):
                        walk(x)
        walk(res)

    def learn_windows(self, res: Any) -> Any:
        """A window listing (list_windows, launch_app): tag, remember, and return the tagged listing."""
        tagged = self.tag_windows(res)
        self.remember_targets(tagged)
        return tagged

    def note_windows(self, res: Any) -> None:
        """Window ids the agent has been shown (a listing or a launch), so a window that opens later can be reported as new."""
        def walk(v: Any) -> None:
            if isinstance(v, list):
                for x in v:
                    walk(x)
            elif isinstance(v, dict):
                if v.get("window_id") is not None and v.get("pid") is not None:
                    self.windows.setdefault(str(v["pid"]), set()).add(str(v["window_id"]))
                for x in v.values():
                    if isinstance(x, (list, dict)):
                        walk(x)
        walk(res)

    def remember(self, tool: str, res: dict[str, Any]) -> None:
        if tool in ("list_apps", "list_windows"):
            self.remember_targets(res)
            return
        if tool not in ("get_window_state", "get_accessibility_tree"):
            return
        self.snap_at, self.focus_dirty = self.clock(), False
        for k, e in self.snapshots.items():          # keep what the replaced snapshot's tokens pointed at (see Actions.heal)
            if _is_token(k) and e.get("role") not in MENU_ROLES:
                self.old[k] = (self.snap_view, {x: e[x] for x in ("role", "label", "title", "frame") if x in e})
        while len(self.old) > 3000:                  # about the last dozen pictures
            self.old.pop(next(iter(self.old)))
        self.snap_view = (res.get("pid"), res.get("window_id"))
        wb, sc = res.get("window_bounds"), res.get("screenshot_scale")
        if isinstance(wb, dict) and isinstance(sc, (int, float)) and sc > 0:
            # `scale` = picture pixels per screen point: the picture is shrunk to fit (max 1568 px), so it is NOT the backing scale for a
            # big window (a 920 pt window is 1568 px wide = 1.70, not 2.0). `backing` = native pixels per point (what a desktop click takes).
            sw, ww = res.get("screenshot_width"), wb.get("width")
            pic = sw / ww if isinstance(sw, (int, float)) and isinstance(ww, (int, float)) and ww > 0 else sc
            self.geom = {"pid": res.get("pid"), "window_id": res.get("window_id"), "x": wb.get("x", 0), "y": wb.get("y", 0), "scale": pic,
                         "backing": sc, "w": ww, "h": wb.get("height")}
        wkey = str(res.get("window_id"))
        if self.geom.get("window_id") == res.get("window_id"):
            self.geoms[wkey] = dict(self.geom)
        if res.get("degraded") and not res.get("elements"):
            self.unresolved.add(wkey)
        else:
            self.unresolved.discard(wkey)
        # driver 0.38 reads a window on another Space like any other (full tree) and says so in `on_current_space`: that read is the proof
        if off_space(res) or res.get("off_space") is True or res.get("on_current_space") is False:
            self.elsewhere[wkey] = self.clock()
        else:
            self.elsewhere.pop(wkey, None)
        shot = next((v for k, v in res.items() if k in IMAGE_KEYS and isinstance(v, str) and len(v) > 256), None)
        if shot:
            self.last_shot[(str(res.get("pid")), str(res.get("window_id")))] = shot
        else:       # a read without a picture (the node's own): the older picture no longer shows this window, so no change check uses it
            self.last_shot.pop((str(res.get("pid")), str(res.get("window_id"))), None)
        self.snapshots.clear()
        self.frames.clear()
        self.web_tokens = web_tokens(res.get("elements") or [])[0]
        self.sheet_tokens, self.sheet_view = sheet_tokens(res.get("elements") or []), None
        if self.sheet_tokens:
            self.sheet_view = (res.get("pid"), res.get("window_id"))
        self.update_modal(res.get("pid"))
        for e in (res.get("elements") or [])[:5000]:
            if isinstance(e, dict):
                for k in ("element_token", "element_index"):
                    if e.get(k) is not None:
                        self.snapshots[str(e[k])] = e
                        if isinstance(e.get("frame"), dict):
                            self.frames[str(e[k])] = (res.get("pid"), res.get("window_id"), e["frame"])

    def tokens(self):
        """The (token, element) pairs of the last window read (not the menu bar's index entries)."""
        return [(k, e) for k, e in self.snapshots.items() if _is_token(k)]

    def filter_listing(self, tool: str, res: Any, allowed: set[str]) -> Any:
        """list_apps / list_windows reveal only allowed apps (names and titles of anything else stay private)."""
        if tool not in ("list_apps", "list_windows"):
            return res

        def keep(e: Any) -> bool:
            b = bundle_of(e)
            if b is None:  # a window or app the node could not tie to a bundle id stays private; plain values stay
                return not (isinstance(e, dict) and ("window_id" in e or "pid" in e))
            return b.lower() in allowed

        def walk(v: Any) -> Any:
            if isinstance(v, list):
                return [walk(x) for x in v if keep(x)]
            if isinstance(v, dict):
                return {k: walk(x) for k, x in v.items()}
            return v
        return walk(res)

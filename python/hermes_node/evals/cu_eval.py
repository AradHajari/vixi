"""Computer use v2, live on this Mac through the INSTALLED node (docs/COMPUTER-USE-V2.md §3): every action goes through the node's
local socket (`computer.invoke`, same path as the cloud's calls, under the helper's identity).

    uv run python evals/cu_eval.py [host|parallel|lease|desktop|limits|crash|all]

Host flows run while the user keeps working: an interference monitor reads the user's frontmost app, active Space, real cursor and
clipboard change count before and after each flow, and the flow fails if any of them moved because of Vixi (`untouched`). The desktop
flows open Vixi's own desktop (a macOS VM) and check that the user's apps run there and a file saved there lands in the user's shared
folder on this Mac.
"""

from __future__ import annotations

import concurrent.futures as cf
import ctypes
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

MAC = sys.platform == "darwin"
HOME = Path(os.environ.get("HERMES_NODE_HOME") or (Path.home() / "Library/Application Support/Tavix/node" if MAC else Path.home() / "vixi/node"))
# the apps each flow uses, per OS (Linux: GNOME's own apps + the Firefox snap, as on a stock Ubuntu desktop)
APPS = ({"calc": "com.apple.calculator", "text": "com.apple.TextEdit", "web": "com.google.Chrome", "area": "TextArea", "mod": "cmd"} if MAC else
        {"calc": "org.gnome.Calculator", "text": "org.gnome.TextEditor", "web": os.environ.get("VIXI_EVAL_WEB", "firefox_firefox"),
         "area": "text box", "mod": "ctrl",
         # Vixi's own desktop (a private X display) cannot run snap-packaged apps: their confinement only reaches the session's display
         "desk_web": os.environ.get("VIXI_EVAL_DESK_WEB", "org.mozilla.firefox-tarball")})
LUME = os.environ.get("VIXI_LUME", str(Path.home() / ".vixi-dev/lume/lume"))
SHARED = Path.home() / "Vixi Desktop Test"
FIXTURE = Path(__file__).parent / "fixtures" / "cu_probe_page.html"
RESULTS: list[tuple[str, bool, str]] = []


# ------------------------------------------------------------------ the node
class Node:
    def __init__(self) -> None:
        self.token = (HOME / "control.token").read_text().strip()
        self.n = 0

    def op(self, op: str, **req: Any) -> Any:
        self.n += 1
        s = socket.socket(socket.AF_UNIX)
        s.settimeout(400)
        s.connect(str(HOME / "node.sock"))
        try:
            s.sendall((json.dumps({"id": self.n, "op": op, "token": self.token, **req}) + "\n").encode())
            buf = b""
            while not buf.endswith(b"\n"):
                chunk = s.recv(1 << 20)
                if not chunk:
                    break
                buf += chunk
        finally:
            s.close()
        return json.loads(buf)

    def cu(self, action: str, agent: str = "eval", desktop: str | None = None, timeout_s: float = 120, **args: Any) -> dict[str, Any]:
        a = {**args, "agent": agent, **({"desktop": desktop} if desktop else {})}
        r = self.op("computer.invoke", action=action, args=a, approval_mode="auto", timeout_s=timeout_s)
        if not r.get("ok"):
            return {"error": r.get("code") or "error", "message": r.get("error")}
        out = r["result"]
        inner = out.get("result") if isinstance(out, dict) else None
        return {**{k: v for k, v in out.items() if k != "result"}, **inner} if isinstance(inner, dict) else out


# ------------------------------------------------------------------ the user's desk (what must not move)
def _objc():
    ctypes.CDLL("/System/Library/Frameworks/AppKit.framework/AppKit")
    lib = ctypes.CDLL("/usr/lib/libobjc.A.dylib")
    lib.objc_getClass.restype = ctypes.c_void_p
    lib.sel_registerName.restype = ctypes.c_void_p
    return lib


if MAC:
    _LIB = _objc()
    _SL = ctypes.CDLL("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight")
    _SL.CGSMainConnectionID.restype = ctypes.c_int
    _SL.CGSGetActiveSpace.restype = ctypes.c_uint64
    _SL.CGSGetActiveSpace.argtypes = [ctypes.c_int]
    _CG = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")


class _Pt(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


if MAC:
    _CG.CGEventCreate.restype = ctypes.c_void_p
    _CG.CGEventCreate.argtypes = [ctypes.c_void_p]
    _CG.CGEventGetLocation.restype = _Pt
    _CG.CGEventGetLocation.argtypes = [ctypes.c_void_p]


def _send(obj, sel, restype=ctypes.c_void_p):
    f = ctypes.CFUNCTYPE(restype, ctypes.c_void_p, ctypes.c_void_p)(("objc_msgSend", _LIB))
    return f(obj, _LIB.sel_registerName(sel.encode()))


def _mac_desk() -> dict[str, Any]:
    ws = _send(_LIB.objc_getClass(b"NSWorkspace"), "sharedWorkspace")
    app = _send(ws, "frontmostApplication")
    bid = _send(app, "bundleIdentifier")
    front = _send(bid, "UTF8String", ctypes.c_char_p).decode() if bid else None
    pb = _send(_LIB.objc_getClass(b"NSPasteboard"), "generalPasteboard")
    clip = int(_send(pb, "changeCount", ctypes.c_long))
    ev = _CG.CGEventCreate(None)
    p = _CG.CGEventGetLocation(ev)
    return {"front": front, "space": int(_SL.CGSGetActiveSpace(_SL.CGSMainConnectionID())), "cursor": (round(p.x), round(p.y)), "clip": clip}


def _mac_idle_s() -> float:
    _CG.CGEventSourceSecondsSinceLastEventType.restype = ctypes.c_double
    _CG.CGEventSourceSecondsSinceLastEventType.argtypes = [ctypes.c_int32, ctypes.c_uint32]
    return float(_CG.CGEventSourceSecondsSinceLastEventType(1, 0xFFFFFFFF))


_ATSPI_FRONT = r"""
import gi; gi.require_version("Atspi", "2.0"); from gi.repository import Atspi
d = Atspi.get_desktop(0); front = None
for i in range(d.get_child_count()):
    a = d.get_child_at_index(i)
    for j in range(a.get_child_count() if a else 0):
        w = a.get_child_at_index(j)
        if w and w.get_state_set().contains(Atspi.StateType.ACTIVE):
            front = f"{a.get_name()}|{w.get_name()}"
print(front or "")
"""


def _linux_desk() -> dict[str, Any]:
    """The user's GNOME desk: the active window (AT-SPI, the system python's gi: the eval's venv has none). Wayland exposes no global
    pointer position or clipboard counter to other clients, so only the front window can be checked; `space` is GNOME's workspace."""
    r = subprocess.run(["/usr/bin/python3", "-c", _ATSPI_FRONT], capture_output=True, text=True, timeout=20)
    ws = subprocess.run(["gdbus", "call", "--session", "--dest", "org.gnome.Shell", "--object-path", "/org/gnome/Shell",
                         "--method", "org.freedesktop.DBus.Properties.Get", "org.gnome.Shell", "OverviewActive"], capture_output=True, text=True)
    return {"front": r.stdout.strip() or None, "space": ws.stdout.strip(), "cursor": None, "clip": None}


def _linux_idle_s() -> float:
    r = subprocess.run(["gdbus", "call", "--session", "--dest", "org.gnome.Mutter.IdleMonitor", "--object-path",
                        "/org/gnome/Mutter/IdleMonitor/Core", "--method", "org.gnome.Mutter.IdleMonitor.GetIdletime"], capture_output=True, text=True)
    try:
        return int(r.stdout.strip("()\n ,").split()[-1].rstrip(",)")) / 1000.0
    except (ValueError, IndexError):
        return 1e9


def desk() -> dict[str, Any]:
    return _mac_desk() if MAC else _linux_desk()


def idle_s() -> float:
    return _mac_idle_s() if MAC else _linux_idle_s()


def touched(before: dict[str, Any], after: dict[str, Any], user_active: bool) -> list[str]:
    """What changed on the user's desk. While the user is active their own front app / Space / cursor may change by themselves: then
    only a switch INTO an app Vixi drove counts (front == one of Vixi's targets), never the user's own moves."""
    out = []
    if before["clip"] != after["clip"]:
        out.append("clipboard")
    if not user_active:
        if before["front"] != after["front"]:
            out.append(f"front:{before['front']}->{after['front']}")
        if before["space"] != after["space"]:
            out.append(f"space:{before['space']}->{after['space']}")
        if before["cursor"] != after["cursor"]:
            out.append("cursor")
    return out


def record(name: str, ok: bool, note: str = "") -> None:
    RESULTS.append((name, ok, note))
    print(f"{'PASS' if ok else 'FAIL'}  {name}  {note}", flush=True)


def _top_owner() -> str | None:
    """The app of the topmost normal window on the user's screen (what they SEE in front, even when that app is not active)."""
    try:
        sys.path.insert(0, str(Path(__file__).parents[1] / "src"))
        from hermes_node.tools.computer import hostos
        ws = hostos.onscreen_windows() or []
    except Exception:  # noqa: BLE001
        return None
    w = next((w for w in ws if w.get("layer") in (0, None)), None)
    return str(w.get("owner")) if w else None


class Flicker:
    """Samples the user's front app, Space and topmost window every 50 ms while a flow runs: a change that reverts before the flow
    ends (Chrome raised its window and macOS switched Spaces for ~2 s, 2026-11-08) is still a change the user saw."""
    def __init__(self) -> None:
        self.base = {**desk(), "top": _top_owner()}
        self.seen: list[str] = []
        self.stop = False
        self.t = threading.Thread(target=self.run, daemon=True)
        self.t.start()

    def run(self) -> None:
        while not self.stop:
            d = {**desk(), "top": _top_owner()}
            for k in ("front", "space", "top"):
                if d[k] != self.base[k]:
                    note = f"{k}:{self.base[k]}->{d[k]}"
                    if note not in self.seen:
                        self.seen.append(note)
            time.sleep(0.05)

    def end(self) -> list[str]:
        self.stop = True
        self.t.join(2)
        return self.seen


def watched(name: str, fn, targets: tuple[str, ...] = ()) -> Any:
    b, t0 = desk(), time.time()
    fl = Flicker()
    try:
        out = fn()
    except Exception as e:  # noqa: BLE001
        fl.end()
        record(name, False, f"raised {type(e).__name__}: {e}")
        return None
    flicker = fl.end()
    a = desk()
    active = idle_s() < time.time() - t0      # the user touched the Mac during the flow
    moved = touched(b, a, active)
    if not active:
        moved += [f"flicker {f}" for f in flicker if f"{f.split(':')[0]}:" not in " ".join(moved)]
    else:       # the user's own moves are theirs; a switch INTO one of Vixi's apps (even for a moment) is not
        names = {t.lower() for t in targets} | {t.split(".")[-1].lower() for t in targets}
        moved += [f"flicker {f}" for f in flicker if f.split("->")[-1].strip().lower() in names]
    if a["front"] in targets and b["front"] != a["front"]:
        moved.append(f"front->{a['front']} (Vixi's app)")
    ok, note = (out if isinstance(out, tuple) else (bool(out), ""))
    record(name, ok and not moved, (note + (f" | TOUCHED {moved}" if moved else " | untouched") + (" (user active)" if active else "")).strip())
    return out


# ------------------------------------------------------------------ helpers
def elements(st: dict[str, Any]) -> list[dict[str, Any]]:
    return st.get("elements") or (st.get("state") or {}).get("elements") or []


def find(st: dict[str, Any], role: str | None = None, label: str | None = None) -> dict[str, Any] | None:
    for e in elements(st):
        r = str(e.get("role") or "")
        if (role is None or r.removeprefix("AX") == role.removeprefix("AX")) and (label is None or str(e.get("label") or "").strip() == label):
            return e
    return None


def window_of(node: Node, agent: str, pid: int, desktop: str | None = None, title_has: str = "") -> int | None:
    for _ in range(30):
        lw = node.cu("list_windows", agent, desktop, pid=pid)
        wins = [w for w in (lw.get("windows") or []) if w.get("pid") == pid and w.get("kind") in (None, "document", "window")
                and title_has in str(w.get("title") or "")]
        if wins:
            return wins[0]["window_id"]
        time.sleep(0.5)
    return None


def launch(node: Node, bundle: str, agent: str, desktop: str | None = None) -> int | None:
    r = node.cu("launch_app", agent, desktop, bundle_id=bundle)
    return r.get("pid")


def quit_app(bundle: str) -> None:
    if MAC:
        subprocess.run(["osascript", "-e", f'tell application id "{bundle}" to quit saving no'], capture_output=True, timeout=20)
    else:
        subprocess.run(["pkill", "-f", "gnome-calculator"], capture_output=True)


# ------------------------------------------------------------------ flows on the user's Mac (background)
def read_ready(node: Node, agent: str, desktop: str | None, pid: int, wid: int, need: int = 3) -> dict[str, Any]:
    """Read the window until its elements are there (an app that just started, in a just-booted VM, answers with its shell first)."""
    st: dict[str, Any] = {}
    for _ in range(10):
        st = node.cu("get_window_state", agent, desktop, pid=pid, window_id=wid)
        if len(elements(st)) >= need:
            break
        time.sleep(1)
    return st


CALC_LABELS = {"*": ("×", "*", "Multiply"), "=": ("=", "Calculate result"), "+": ("+", "Add"), "-": ("−", "-", "Subtract")}


def calc_by_buttons(node: Node, agent: str, desktop: str | None, pid: int, wid: int, expr: str, want: str) -> tuple[bool, str]:
    """GNOME Calculator: press its buttons as elements (AT-SPI actions: background on any desktop), then read the display."""
    st = read_ready(node, agent, desktop, pid, wid)
    vias, missing = [], []
    for ch in expr:
        labels = CALC_LABELS.get(ch, (ch,))
        b = next((e for e in elements(st) if str(e.get("role")) in ("button", "push button") and str(e.get("label") or "").strip() in labels), None)
        if b is None:
            missing.append(ch)
            continue
        r = node.cu("click", agent, desktop, pid=pid, window_id=wid, element_token=b["element_token"])
        vias.append(r.get("via") or r.get("error") or "ok")
        st = node.cu("get_window_state", agent, desktop, pid=pid, window_id=wid)      # fresh tokens after every press
    rt = node.cu("read_text", agent, desktop, pid=pid, window_id=wid)
    shown = str(rt.get("text") or "") + " " + " ".join(str(e.get("value") or e.get("label") or "") for e in elements(st)
                                                       if str(e.get("role")) in ("text box", "text", "label", "editbar"))
    return want in shown.replace(",", ""), f"clicks={sorted(set(map(str, vias)))} missing={missing} display~{want in shown}"


def calc(node: Node, agent: str, expr: str = "12*12=", want: str = "144", desktop: str | None = None) -> tuple[bool, str]:
    pid = launch(node, APPS["calc"], agent, desktop)
    wid = window_of(node, agent, pid, desktop)
    if not MAC:
        return calc_by_buttons(node, agent, desktop, pid, wid, expr, want)
    read_ready(node, agent, desktop, pid, wid)
    clear = node.cu("press_key", agent, desktop, pid=pid, window_id=wid, key="escape")
    r = node.cu("type_text", agent, desktop, pid=pid, window_id=wid, text=expr)
    rt = node.cu("read_text", agent, desktop, pid=pid, window_id=wid)
    shown = str(rt.get("text") or "")
    ok = want in shown.replace(",", "")
    return ok, f"via={r.get('via')} display={shown.strip()[:40]!r} {r.get('error') or ''} {rt.get('error') or ''} {clear.get('error') or ''}".strip()


def new_doc_linux(node: Node, agent: str, desktop: str | None) -> tuple[int | None, int | None]:
    """GNOME Text Editor: a new tab in its window through the "New tab" button (an element: background), never a document the user
    already has open. The window id stays; the new tab's text box is the one the next read shows."""
    pid = launch(node, APPS["text"], agent, desktop)
    wid = window_of(node, agent, pid, desktop)
    if wid is None:
        return pid, None
    st = read_ready(node, agent, desktop, pid, wid, 2)
    nt = next((e for e in elements(st) if str(e.get("role")) == "button" and str(e.get("label") or "").lower().startswith("new tab")), None)
    if nt is None:
        return pid, None
    node.cu("click", agent, desktop, pid=pid, window_id=wid, element_token=nt["element_token"])
    time.sleep(0.8)
    return pid, wid


def new_doc(node: Node, agent: str, desktop: str | None = None) -> tuple[int | None, int | None]:
    """A fresh TextEdit document made in the background (cmd+n to the app; never the user's own documents)."""
    if not MAC:
        return new_doc_linux(node, agent, desktop)
    pid = launch(node, APPS["text"], agent, desktop)
    time.sleep(1)
    lw = node.cu("list_windows", agent, desktop, pid=pid)
    before = {w["window_id"] for w in (lw.get("windows") or []) if w.get("pid") == pid}
    any_wid = next(iter(before), None)
    if any_wid is not None:
        st = node.cu("get_window_state", agent, desktop, pid=pid, window_id=any_wid)
        nd = find(st, "Button", "New Document")
        if nd:                                                     # the open panel came first
            node.cu("click", agent, desktop, pid=pid, window_id=any_wid, element_token=nd["element_token"])
        else:
            node.cu("hotkey", agent, desktop, pid=pid, window_id=any_wid, keys=[APPS["mod"], "n"])
    for _ in range(40):
        lw = node.cu("list_windows", agent, desktop, pid=pid)
        new = [w["window_id"] for w in (lw.get("windows") or []) if w.get("pid") == pid and w["window_id"] not in before
               and w.get("kind") in (None, "document")]
        if new:
            return pid, new[0]
        time.sleep(0.3)
    return pid, None


def textedit(node: Node, agent: str, text: str, desktop: str | None = None) -> tuple[bool, str]:
    pid, wid = new_doc(node, agent, desktop)
    if wid is None:
        return False, "no new document"
    st = read_ready(node, agent, desktop, pid, wid, 2)
    body = find(st, APPS["area"])
    if not body:
        return False, f"no text area in {wid}"
    r = node.cu("type_text", agent, desktop, pid=pid, window_id=wid, element_token=body["element_token"], text=text)
    val = ""
    for _ in range(6):      # a window off the user's Space reports its new text a moment late, longer while other agents work
        st = node.cu("get_window_state", agent, desktop, pid=pid, window_id=wid)
        val = str((find(st, APPS["area"]) or {}).get("value") or "")
        if text in val:
            break
        time.sleep(1.0)
    return text in val, f"wid={wid} typed={text in val} {r.get('error') or ''}".strip()


def chrome_page(node: Node, agent: str, desktop: str | None = None, page: str | None = None, bundle: str | None = None) -> tuple[bool, str]:
    """Right-click, drag across a canvas and scroll in a web page: the gaps cua was known for. The page writes what it got into its
    title (cu_probe_page.html). Opened as a new tab by launch_app urls (background), closed again at the end."""
    url = page or FIXTURE.as_uri()
    r = node.cu("launch_app", agent, desktop, bundle_id=bundle or APPS["web"], urls=[url])
    if desktop is None:
        # the user's own screen: a page is never opened there (the app would raise its window / switch the Space); the gestures are
        # proven on Vixi's own desktop
        return r.get("error") == "needs_own_desktop", f"open page on the user's screen -> {r.get('error')}"
    pid = r.get("pid")
    wid = None
    for _ in range(30):
        lw = node.cu("list_windows", agent, desktop, pid=pid)
        wid = next((w["window_id"] for w in (lw.get("windows") or []) if w.get("pid") == pid and "cu-probe" in str(w.get("title"))), None)
        if wid:
            break
        time.sleep(0.5)
    if wid is None:
        return False, f"page window not found ({r.get('error') or ''} {r.get('message') or ''})"
    st = node.cu("get_window_state", agent, desktop, pid=pid, window_id=wid)
    sw, sh = st.get("screenshot_width") or 1600, st.get("screenshot_height") or 1000     # x, y are picture pixels
    bx, by, cy = int(sw * 0.25), int(sh * 0.35), int(sh * 0.8)     # the fixture: target box top-left quarter, canvas bottom half
    out = [node.cu("right_click", agent, desktop, pid=pid, window_id=wid, x=bx, y=by),
           node.cu("press_key", agent, desktop, pid=pid, window_id=wid, key="escape"),
           node.cu("drag", agent, desktop, pid=pid, window_id=wid, from_x=int(sw * 0.2), from_y=cy, to_x=int(sw * 0.7), to_y=cy),
           node.cu("scroll", agent, desktop, pid=pid, window_id=wid, x=bx, y=by, direction="down", amount=3)]
    time.sleep(0.5)
    lw = node.cu("list_windows", agent, desktop, pid=pid)
    title = next((w.get("title") for w in (lw.get("windows") or []) if w.get("window_id") == wid), "")
    kinds = str(title).split("[", 1)[1].split("]", 1)[0].split(",") if "[" in str(title) else []
    ok = "contextmenu" in kinds and "drag" in kinds
    if desktop:           # Vixi's own desktop: close the test tab. On the user's Mac never: cmd+w closes whichever tab is active
        node.cu("hotkey", agent, desktop, pid=pid, window_id=wid, keys=[APPS["mod"], "w"])
    errs = [o.get("error") for o in out if o.get("error")]
    return ok, f"title={title!r} {errs or ''}".strip()


def host_flows(node: Node) -> None:
    watched("host: Calculator 12*12 in the background", lambda: calc(node, "h-calc"), (APPS["calc"],))
    watched("host: TextEdit typing in the background", lambda: textedit(node, "h-text", "Vixi typed this in the background."),
            (APPS["text"],))
    watched("host: a web page is never opened on the user's screen", lambda: chrome_page(node, "h-web"), (APPS["web"],))
    hk = node.cu("hotkey", "h-text", pid=0, keys=[APPS["mod"], "s"])           # an unknown window: refused before anything is sent
    record("host: no blind keys", "error" in hk, str(hk.get("error")))


def parallel(node: Node) -> None:
    """Three agents at once on the user's Mac, each in its own app (after the earlier flows' window leases lapsed)."""
    time.sleep(21)
    def go():
        with cf.ThreadPoolExecutor(3) as ex:
            fs = {"calc": ex.submit(calc, node, "p-a", "7*8=", "56"), "text": ex.submit(textedit, node, "p-b", "three helpers at once"),
                  "web": ex.submit(chrome_page, node, "p-c")}
            res = {k: f.result() for k, f in fs.items()}
        return all(v[0] for v in res.values()), json.dumps({k: v for k, v in res.items()})[:400]
    t0 = time.time()
    watched("parallel: 3 agents on the host at once", go, (APPS["calc"], APPS["text"], APPS["web"]))
    st = node.op("status")["result"]["computer"]
    record("parallel: agents listed", len([a for a in st.get("agents", []) if a["agent"].startswith("p-")]) >= 3, f"{time.time() - t0:.0f}s")


def lease(node: Node) -> None:
    """Two agents typing into the SAME window: the second waits, then gets window_busy (never interleaved input)."""
    pid, wid = new_doc(node, "l-a")
    st = node.cu("get_window_state", "l-a", pid=pid, window_id=wid)
    body = find(st, APPS["area"])
    node.cu("type_text", "l-a", pid=pid, window_id=wid, element_token=body["element_token"], text=" a")
    st_b = node.cu("get_window_state", "l-b", pid=pid, window_id=wid)
    t0 = time.time()
    r = node.cu("type_text", "l-b", pid=pid, window_id=wid, element_token=find(st_b, APPS["area"])["element_token"], text=" b")
    record("lease: second agent in the same window gets window_busy", r.get("error") == "window_busy", f"after {time.time() - t0:.0f}s")


# ------------------------------------------------------------------ Vixi's own desktop
def desktop(node: Node) -> None:
    """Vixi's own desktop through the installed node: the user's apps run there, menus/sheets/foreground work, a web page takes
    right-click and drags, and the host keeps working at the same time. (Folder sharing needs the user's Touch ID to allow a folder:
    `shares` proves it with the same desktop code in-process.)"""
    t0 = time.time()
    o = node.cu("open_desktop", "v", timeout_s=300)
    did = o.get("desktop")
    record("desktop: open_desktop", bool(did), f"{did} in {time.time() - t0:.0f}s {o.get('error') or ''} {o.get('message') or ''}")
    if not did:
        return
    watched("desktop: Calculator 9*9 on Vixi's desktop", lambda: calc(node, "v-calc", "9*9=", "81", did))

    def text_save_linux() -> tuple[bool, str]:
        """GNOME Text Editor on Vixi's desktop: ctrl+s, name the file into the user's shared folder (it appears in the desktop's
        home as a link), Enter. The file must land in the user's real folder."""
        shared = Path(os.environ.get("VIXI_EVAL_FOLDERS", "").split(os.pathsep)[0] or Path.home() / "VixiTest")
        proof = shared / "vixi-desktop-proof.txt"
        proof.unlink(missing_ok=True)
        ok, note = textedit(node, "v", "Saved from Vixi's own desktop.", did)
        if not ok:
            return ok, note
        wid = int(note.split("wid=")[1].split()[0])
        pid = launch(node, APPS["text"], "v", did)
        k = node.cu("hotkey", "v", did, pid=pid, window_id=wid, keys=["ctrl", "s"])
        field, dlg, st = None, None, {}
        for _ in range(12):
            time.sleep(0.8)
            lw = node.cu("list_windows", "v", did, pid=pid)
            dlgs = sorted(w["window_id"] for w in lw.get("windows") or [] if "save" in str(w.get("title") or "").lower())
            if not dlgs:
                continue
            dlg = dlgs[-1]                                  # the newest save dialog
            st = node.cu("get_window_state", "v", did, pid=pid, window_id=dlg)
            # GTK 4 exposes the whole app's tree from every window: the newest dialog's controls come last
            field = next((e for e in reversed(elements(st)) if str(e.get("role")) in ("text box", "text", "entry")
                          and "name" in str(e.get("label") or "").lower()), None)
            if field:
                break
        if not field:
            return False, f"no save dialog (ctrl+s={k.get('error') or 'ok'} {k.get('message') or ''})"[:200]
        # the folder as Vixi's desktop sees it: a link in its own home (GTK's name field takes a full path, not "~")
        desk_home = HOME / "computer" / "desktops" / did.replace("vm-", "vixi-", 1) / "home"
        node.cu("set_value", "v", did, pid=pid, window_id=dlg, element_token=field["element_token"], value=str(desk_home / shared.name / proof.name))
        st = node.cu("get_window_state", "v", did, pid=pid, window_id=dlg)
        save = next((x for x in reversed(elements(st)) if str(x.get("role")) in ("button", "push button") and str(x.get("label")) in ("Save", "_Save")), None)
        e = (node.cu("click", "v", did, pid=pid, window_id=dlg, element_token=save["element_token"]) if save else
             node.cu("press_key", "v", did, pid=pid, window_id=dlg, key="return"))
        for _ in range(10):
            if proof.exists():
                break
            time.sleep(0.5)
        landed = proof.exists() and "Saved from Vixi" in proof.read_text(errors="replace")
        return landed, f"landed_in_user_folder={landed} enter={e.get('error') or 'ok'}"

    def textedit_save() -> tuple[bool, str]:
        if not MAC:
            return text_save_linux()
        ok, note = textedit(node, "v", "Saved from Vixi's own desktop.", did)
        if not ok:
            return ok, note
        wid = int(note.split("wid=")[1].split()[0])
        pid = launch(node, APPS["text"], "v", did)
        r = node.cu("invoke_menu", "v", did, pid=pid, window_id=wid, path=["File", "Save"])
        name, st = None, {}
        for _ in range(10):
            time.sleep(0.8)
            st = node.cu("get_window_state", "v", did, pid=pid, window_id=wid)
            name = next((e for e in elements(st) if str(e.get("role")) == "TextField"), None)
            if name:
                break
        if not name:
            return False, f"no Save sheet (menu={r.get('error') or 'ok'} {r.get('message') or ''})"[:200]
        node.cu("set_value", "v", did, pid=pid, window_id=wid, element_token=name["element_token"], value="vixi-desktop-proof")
        save = find(node.cu("get_window_state", "v", did, pid=pid, window_id=wid), "Button", "Save")
        c = node.cu("click", "v", did, pid=pid, window_id=wid, element_token=save["element_token"])
        time.sleep(1.5)
        lw = node.cu("list_windows", "v", did, pid=pid)
        title = next((w.get("title") for w in lw.get("windows") or [] if w.get("window_id") == wid), "")
        return "vixi-desktop-proof" in str(title), f"menu={r.get('error') or 'ok'} save={c.get('error') or 'ok'} title={title!r}"
    watched("desktop: TextEdit File > Save… with its sheet on Vixi's desktop" if MAC else
            "desktop: Text Editor save dialog on Vixi's desktop, file lands in the user's folder", textedit_save)
    import base64
    # the Mac VM cannot see this Mac's files: the page goes as a data: URL. Vixi's Linux desktop shares the filesystem, and Firefox
    # refuses a top-level data:text/html opened from outside
    page = "data:text/html;base64," + base64.b64encode(FIXTURE.read_bytes()).decode() if MAC else FIXTURE.as_uri()
    watched("desktop: Chrome (user's app) right-click/drag/scroll on Vixi's desktop", lambda: chrome_page(node, "v-web", did, page, APPS.get("desk_web")))

    def both() -> tuple[bool, str]:
        with cf.ThreadPoolExecutor(2) as ex:
            a = ex.submit(calc, node, "both-host", "6*7=", "42")
            b = ex.submit(calc, node, "both-vm", "8*8=", "64", did)
            ra, rb = a.result(), b.result()
        return ra[0] and rb[0], f"host={ra[1][:40]} vm={rb[1][:40]}"
    watched("desktop: host and Vixi's desktop at the same time", both, (APPS["calc"],))


def shares(node: Node) -> None:
    """Folder sharing with the same DesktopManager code the node runs (in-process: allowing a folder in the node needs Touch ID):
    a file written on Vixi's desktop lands in the user's folder on this Mac, /Applications is read-only there."""
    import asyncio
    sys.path.insert(0, str(Path(__file__).parents[1] / "src"))
    from hermes_node.tools.computer.desktops import DesktopManager
    SHARED.mkdir(exist_ok=True)
    proof = SHARED / "written-in-vixi-desktop.txt"
    proof.unlink(missing_ok=True)
    home = Path(os.environ.get("TMPDIR", "/tmp")) / "vixi-share-eval"
    (home / "computer" / "desktops").mkdir(parents=True, exist_ok=True)
    shutil.copy(HOME / "computer" / "desktops" / "id_ed25519", home / "computer" / "desktops" / "id_ed25519")
    os.chmod(home / "computer" / "desktops" / "id_ed25519", 0o600)
    m = DesktopManager(home, folders=lambda: [str(SHARED)])

    async def go():
        rec = await m.open(fresh=True)
        d = m.driver(rec.id)
        code, out = await d.sh(f"ls '/Volumes/My Shared Files'; echo hi > '/Volumes/My Shared Files/{SHARED.name}/{proof.name}'; "
                               "touch '/Volumes/My Shared Files/Applications/x' 2>&1; echo done")
        await m.close(rec.id)
        return out
    try:
        out = asyncio.run(go())
    except Exception as e:  # noqa: BLE001
        record("shares: user's folder read-write, apps read-only", False, f"{type(e).__name__}: {e}")
        return
    landed = proof.exists() and proof.read_text().strip() == "hi"
    refused = "Read-only" in out or "Operation not permitted" in out
    record("shares: user's folder read-write, apps read-only", landed and refused,
           f"landed={landed} apps_refused={refused} | " + out.replace("\n", " | ")[:160])
    proof.unlink(missing_ok=True)
    shutil.rmtree(home, ignore_errors=True)


def limits(node: Node) -> None:
    ls = node.cu("desktops", "lim")
    record("limits: desktops lists host + capacity", any(d["id"] == "host" for d in ls.get("desktops", [])),
           f"capacity={ls.get('capacity')} can_open_more={ls.get('can_open_more')} why_not={ls.get('why_not')}")
    o = node.cu("open_desktop", "lim", fresh=True, timeout_s=300)
    if o.get("error"):
        record("limits: an extra desktop is refused with a reason when the Mac has no room", o["error"] in ("no_room_for_desktop", "desktop_limit"),
               f"{o['error']}: {str(o.get('message'))[:160]}")
    else:
        record("limits: an extra desktop opened (the Mac had room)", True, str(o.get("desktop")))
        c = node.cu("close_desktop", "lim", desktop=o["desktop"])
        record("limits: the extra clone is deleted on close", bool(c.get("deleted")), str(c))


def lume_ls() -> list[dict[str, Any]]:
    out = subprocess.run([LUME, "ls", "--format", "json"], capture_output=True, text=True, env={**os.environ, "LUME_TELEMETRY_ENABLED": "0"}).stdout
    i = out.find("[")
    return json.loads(out[i:]) if i >= 0 else []


def crash(node: Node) -> None:
    """The node dies with a desktop running: on its next start nothing of Vixi's is left running."""
    running = [v["name"] for v in lume_ls() if v["name"].startswith("vixi-") and v["status"] == "running"]
    subprocess.run(["launchctl", "kill", "SIGKILL", f"gui/{os.getuid()}/dev.tavix.node"], capture_output=True)
    time.sleep(6)
    node2 = Node()
    for _ in range(30):
        try:
            node2.op("ping")
            break
        except OSError:
            time.sleep(1)
    node2 = Node()
    node2.cu("desktops", "after-crash", timeout_s=200)
    left = [v["name"] for v in lume_ls() if v["name"].startswith("vixi-c-") or (v["name"].startswith("vixi-") and v["status"] == "running")]
    record("crash: a killed node leaves no Vixi desktop running", not left, f"before={running} after={left}")


def close_all(node: Node) -> None:
    ls = node.cu("desktops", "end")
    for d in ls.get("desktops", []):
        if d["id"] != "host" and d.get("state") == "running":
            node.cu("close_desktop", "end", desktop=d["id"], timeout_s=120)
    left = [v["name"] for v in lume_ls() if v["status"] == "running" and v["name"].startswith("vixi-")]
    record("cleanup: no Vixi desktop left running", not left, str(left))


def main() -> int:
    what = sys.argv[1] if len(sys.argv) > 1 else "all"
    node = Node()
    flows = {"host": host_flows, "parallel": parallel, "lease": lease, "desktop": desktop, "limits": limits, "crash": crash, "close": close_all,
             "shares": shares}
    order = list(flows) if what == "all" else what.split(",")
    for k in order:
        flows[k](node)
        if k == "crash":
            node = Node()
    quit_app(APPS["calc"])          # never TextEdit or Chrome: the user may have their own documents/tabs open there
    bad = [r for r in RESULTS if not r[1]]
    print(f"\n{len(RESULTS) - len(bad)}/{len(RESULTS)} passed")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())

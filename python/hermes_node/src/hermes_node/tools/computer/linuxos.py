"""Small facts about the user's Linux computer (stdlib + ctypes Xlib, no python-xlib): idle time, front app, the on-screen window
stack, memory, disk, power. Same functions and safe answers as `macos` (see hostos.py).

X11 (or XWayland apps on a Wayland session) is read through libX11 + EWMH properties (_NET_CLIENT_LIST_STACKING, _NET_ACTIVE_WINDOW,
_NET_WM_PID, _NET_CURRENT_DESKTOP / _NET_WM_DESKTOP). A pure Wayland session exposes no global window stack: those answers are
"unknown" (None), and callers treat unknown conservatively. Idle time comes from GNOME's IdleMonitor over D-Bus (X11 and Wayland),
else the X screensaver extension.
"""

from __future__ import annotations

import ast
import ctypes
import ctypes.util
import json
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

# ------------------------------------------------------------------ Xlib through ctypes
_X: dict[str, Any] = {}
_ul, _vp = ctypes.c_ulong, ctypes.c_void_p


class _XWindowAttributes(ctypes.Structure):
    _fields_ = [("x", ctypes.c_int), ("y", ctypes.c_int), ("width", ctypes.c_int), ("height", ctypes.c_int),
                ("border_width", ctypes.c_int), ("depth", ctypes.c_int), ("visual", _vp), ("root", _ul), ("class", ctypes.c_int),
                ("bit_gravity", ctypes.c_int), ("win_gravity", ctypes.c_int), ("backing_store", ctypes.c_int),
                ("backing_planes", _ul), ("backing_pixel", _ul), ("save_under", ctypes.c_int), ("colormap", _ul),
                ("map_installed", ctypes.c_int), ("map_state", ctypes.c_int), ("all_event_masks", ctypes.c_long),
                ("your_event_mask", ctypes.c_long), ("do_not_propagate_mask", ctypes.c_long), ("override_redirect", ctypes.c_int),
                ("screen", _vp)]


class _XScreenSaverInfo(ctypes.Structure):
    _fields_ = [("window", _ul), ("state", ctypes.c_int), ("kind", ctypes.c_int), ("til_or_since", _ul), ("idle", _ul),
                ("eventMask", _ul)]


IS_VIEWABLE = 2


def _xlib() -> dict[str, Any] | None:
    """libX11 + an open display (DISPLAY), once. None on a machine with no X display (pure Wayland without XWayland, headless)."""
    if _X:
        return None if _X.get("failed") else _X
    try:
        if not os.environ.get("DISPLAY"):
            raise OSError("no DISPLAY")
        x = ctypes.CDLL(ctypes.util.find_library("X11") or "libX11.so.6")
        x.XOpenDisplay.restype, x.XOpenDisplay.argtypes = _vp, [ctypes.c_char_p]
        x.XDefaultRootWindow.restype, x.XDefaultRootWindow.argtypes = _ul, [_vp]
        x.XInternAtom.restype, x.XInternAtom.argtypes = _ul, [_vp, ctypes.c_char_p, ctypes.c_int]
        x.XGetWindowProperty.restype = ctypes.c_int
        x.XGetWindowProperty.argtypes = [_vp, _ul, _ul, ctypes.c_long, ctypes.c_long, ctypes.c_int, _ul, ctypes.POINTER(_ul),
                                         ctypes.POINTER(ctypes.c_int), ctypes.POINTER(_ul), ctypes.POINTER(_ul), ctypes.POINTER(_vp)]
        x.XFree.argtypes = [_vp]
        x.XGetWindowAttributes.restype, x.XGetWindowAttributes.argtypes = ctypes.c_int, [_vp, _ul, ctypes.POINTER(_XWindowAttributes)]
        x.XTranslateCoordinates.restype = ctypes.c_int
        x.XTranslateCoordinates.argtypes = [_vp, _ul, _ul, ctypes.c_int, ctypes.c_int, ctypes.POINTER(ctypes.c_int),
                                            ctypes.POINTER(ctypes.c_int), ctypes.POINTER(_ul)]
        x.XSetErrorHandler.restype, x.XSetErrorHandler.argtypes = _vp, [_vp]
        dpy = x.XOpenDisplay(None)
        if not dpy:
            raise OSError("cannot open display")
        # a window that closes between listing and reading must not kill the node (Xlib's default handler exits the process)
        handler = ctypes.CFUNCTYPE(ctypes.c_int, _vp, _vp)(lambda d, e: 0)
        x.XSetErrorHandler(handler)
        _X.update(x=x, dpy=dpy, root=x.XDefaultRootWindow(dpy), handler=handler, atoms={})
    except (OSError, AttributeError):
        _X["failed"] = True
    return None if _X.get("failed") else _X


def _atom(name: str) -> int:
    c = _X
    a = c["atoms"].get(name)
    if a is None:
        a = c["atoms"][name] = c["x"].XInternAtom(c["dpy"], name.encode(), 0)
    return a


def _prop(win: int, name: str, max_items: int = 4096) -> list[int]:
    """A CARDINAL/WINDOW property as a list of ints (32-bit format items come back as C longs)."""
    c = _xlib()
    if c is None:
        return []
    typ, fmt, n, after, data = _ul(), ctypes.c_int(), _ul(), _ul(), _vp()
    rc = c["x"].XGetWindowProperty(c["dpy"], win, _atom(name), 0, max_items, 0, 0, ctypes.byref(typ), ctypes.byref(fmt),
                                   ctypes.byref(n), ctypes.byref(after), ctypes.byref(data))
    if rc != 0 or not data.value:
        return []
    try:
        if fmt.value != 32:
            return []
        arr = ctypes.cast(data, ctypes.POINTER(_ul))
        return [int(arr[i]) for i in range(n.value)]
    finally:
        c["x"].XFree(data)


def _geometry(win: int) -> tuple[int, int, int, int, bool] | None:
    c = _xlib()
    if c is None:
        return None
    a = _XWindowAttributes()
    if not c["x"].XGetWindowAttributes(c["dpy"], win, ctypes.byref(a)):
        return None
    rx, ry, child = ctypes.c_int(), ctypes.c_int(), _ul()
    c["x"].XTranslateCoordinates(c["dpy"], win, c["root"], 0, 0, ctypes.byref(rx), ctypes.byref(ry), ctypes.byref(child))
    return rx.value, ry.value, a.width, a.height, a.map_state == IS_VIEWABLE


def _exe_of(pid: int | None) -> str | None:
    if not pid:
        return None
    try:
        return Path(os.readlink(f"/proc/{pid}/exe")).name
    except OSError:
        try:
            return Path(f"/proc/{pid}/comm").read_text().strip() or None
        except OSError:
            return None


OVERLAY_EXES = {"cua-driver", "cua-cursor-theme"}


# ------------------------------------------------------------------ GNOME Wayland: cua's WinRects Shell helper
# A Wayland client cannot see other windows. On GNOME the driver's own Shell helper (winrects@cua, shipped in the driver's
# wayland-helper/ and installed per user by the node: gnome_helper.py) answers on the session bus: the window stack with the focused
# window, and activation of one exact window. Without it on Wayland, every answer here is "unknown".
HELPER = ("org.cua.WinRects", "/org/cua/WinRects", "org.cua.WinRects")


def is_wayland() -> bool:
    return os.environ.get("XDG_SESSION_TYPE") == "wayland" or bool(os.environ.get("WAYLAND_DISPLAY"))


def _helper(method: str, *args: str, timeout: float = 3.0) -> str | None:
    gdbus = shutil.which("gdbus")
    if not gdbus or not os.environ.get("DBUS_SESSION_BUS_ADDRESS"):
        return None
    try:
        r = subprocess.run([gdbus, "call", "--session", "--dest", HELPER[0], "--object-path", HELPER[1], "--method",
                            f"{HELPER[2]}.{method}", *args], capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.SubprocessError):
        return None
    return r.stdout.strip() if r.returncode == 0 else None


def helper_windows() -> list[dict[str, Any]] | None:
    """The helper's window list (GetRects), front to back; None without the helper."""
    out = _helper("GetRects")
    if not out:
        return None
    try:
        v = ast.literal_eval(out)               # gdbus prints GVariant text: ('<json>',) parses as a Python literal
        rows = json.loads(v[0] if isinstance(v, tuple) else v)
    except (ValueError, SyntaxError, TypeError, IndexError):
        return None
    return sorted((r for r in rows if isinstance(r, dict)), key=lambda r: -int(r.get("stacking") or 0)) if isinstance(rows, list) else None


def helper_active() -> bool:
    return _helper("GetVersion") is not None


def foreground_ok() -> bool:
    """Can a step put a window in front on the user's desktop at all? Not on Wayland: input to a focused window goes through the
    RemoteDesktop portal, which asks the user in a system dialog (and then drives their real pointer). Those steps go to Vixi's own
    desktop instead."""
    return not is_wayland()


def onscreen_windows() -> list[dict[str, Any]] | None:
    """Every viewable top-level window on the current workspace, front to back (EWMH stacking order on X11; the Shell helper's
    stack on GNOME Wayland). None: unknown (no X display, a window manager without EWMH, Wayland without the helper)."""
    if is_wayland():
        rows = helper_windows()
        if rows is None:
            return None             # Wayland: native windows are not in the X stack, so "not listed" would wrongly mean "not visible"
        return [{"window_id": r.get("id"), "pid": r.get("pid"), "layer": 0, "owner": _exe_of(r.get("pid")) or "", "x": r.get("x"),
                 "y": r.get("y"), "w": r.get("w"), "h": r.get("h")} for r in rows if r.get("visible") and (_exe_of(r.get("pid")) or "") not in OVERLAY_EXES]
    c = _xlib()
    if c is None:
        return None
    stack = _prop(c["root"], "_NET_CLIENT_LIST_STACKING")          # bottom to top
    if not stack:
        return None
    cur = (_prop(c["root"], "_NET_CURRENT_DESKTOP") or [None])[0]
    out: list[dict[str, Any]] = []
    for w in reversed(stack):
        g = _geometry(w)
        if g is None or not g[4]:
            continue                                                  # unmapped: minimised or hidden
        desk = (_prop(w, "_NET_WM_DESKTOP") or [None])[0]
        if cur is not None and desk is not None and desk not in (cur, 0xFFFFFFFF):
            continue                                                  # on another workspace
        pid = (_prop(w, "_NET_WM_PID") or [None])[0]
        owner = _exe_of(pid) or ""
        if owner in OVERLAY_EXES:
            continue
        out.append({"window_id": w, "pid": pid, "layer": 0, "owner": owner, "x": g[0], "y": g[1], "w": g[2], "h": g[3]})
    return out


def frontmost() -> tuple[int | None, str | None]:
    """(pid, desktop-app id or executable name) of the active window; (None, None) when unknown."""
    if is_wayland():
        f = next((r for r in helper_windows() or [] if r.get("focused")), None)
        return (f.get("pid"), _exe_of(f.get("pid"))) if f else (None, None)
    c = _xlib()
    if c is None:
        return None, None
    act = (_prop(c["root"], "_NET_ACTIVE_WINDOW") or [0])[0]
    if not act:
        return None, None
    pid = (_prop(act, "_NET_WM_PID") or [None])[0]
    return pid, _exe_of(pid)


def activate_pid(pid: int) -> bool:
    """Give one of `pid`'s windows the front again: _NET_ACTIVE_WINDOW through xdotool when installed (a client message by hand is
    refused by focus-stealing prevention in most window managers anyway). False when it cannot."""
    if is_wayland():           # the helper activates one exact window (the pid's topmost) and says whether it took focus
        w = next((r for r in helper_windows() or [] if r.get("pid") == pid and r.get("visible")), None)
        return bool(w) and "true" in (_helper("Activate", str(int(w["id"]))) or "")
    tool = shutil.which("xdotool")
    if not tool or not pid:
        return False
    try:
        r = subprocess.run([tool, "search", "--onlyvisible", "--pid", str(int(pid)), "windowactivate", "%1"],
                           capture_output=True, timeout=5)
        return r.returncode == 0
    except (OSError, subprocess.SubprocessError, ValueError):
        return False


# ------------------------------------------------------------------ idle
def user_idle_s() -> float:
    """Seconds since the last real keyboard/mouse input. GNOME's IdleMonitor (works on X11 and Wayland), else XScreenSaver.
    0.0 (busy) when unknown."""
    gdbus = shutil.which("gdbus")
    if gdbus and os.environ.get("DBUS_SESSION_BUS_ADDRESS"):
        try:
            r = subprocess.run([gdbus, "call", "--session", "--dest", "org.gnome.Mutter.IdleMonitor", "--object-path",
                                "/org/gnome/Mutter/IdleMonitor/Core", "--method", "org.gnome.Mutter.IdleMonitor.GetIdletime"],
                               capture_output=True, text=True, timeout=3)
            m = re.search(r"uint64 (\d+)", r.stdout)
            if r.returncode == 0 and m:
                return int(m.group(1)) / 1000.0
        except (OSError, subprocess.SubprocessError):
            pass
    c = _xlib()
    if c is None:
        return 0.0
    try:
        xss = ctypes.CDLL(ctypes.util.find_library("Xss") or "libXss.so.1")
        xss.XScreenSaverAllocInfo.restype = ctypes.POINTER(_XScreenSaverInfo)
        xss.XScreenSaverQueryInfo.argtypes = [_vp, _ul, ctypes.POINTER(_XScreenSaverInfo)]
        info = xss.XScreenSaverAllocInfo()
        if not info or not xss.XScreenSaverQueryInfo(c["dpy"], c["root"], info):
            return 0.0
        v = info.contents.idle / 1000.0
        c["x"].XFree(info)
        return v
    except (OSError, AttributeError):
        return 0.0


# ------------------------------------------------------------------ memory, disk, power
def _meminfo() -> dict[str, int]:
    out: dict[str, int] = {}
    try:
        for line in Path("/proc/meminfo").read_text().splitlines():
            k, _, v = line.partition(":")
            n = v.strip().split()
            if n and n[0].isdigit():
                out[k] = int(n[0]) * 1024
    except OSError:
        pass
    return out


def ram_bytes() -> int:
    return _meminfo().get("MemTotal", 0)


def available_memory_bytes() -> int:
    return _meminfo().get("MemAvailable", 0)


def memory_pressure_level() -> int:
    """1 normal, 2 warning, 4 critical, from pressure stall information (PSI: share of time tasks waited for memory over the last
    10 s), else from how much memory is still available. 0 unknown."""
    try:
        txt = Path("/proc/pressure/memory").read_text()
        some = float(re.search(r"some avg10=([\d.]+)", txt).group(1))       # type: ignore[union-attr]
        full = float(re.search(r"full avg10=([\d.]+)", txt).group(1))       # type: ignore[union-attr]
        return 4 if full >= 10 or some >= 40 else 2 if some >= 10 else 1
    except (OSError, AttributeError, ValueError):
        pass
    m = _meminfo()
    if not m.get("MemTotal"):
        return 0
    share = m.get("MemAvailable", 0) / m["MemTotal"]
    return 4 if share < 0.05 else 2 if share < 0.12 else 1


def free_disk_bytes(path: str) -> int:
    try:
        return shutil.disk_usage(path).free
    except OSError:
        return 0


def power() -> dict[str, Any]:
    out: dict[str, Any] = {"on_battery": False, "percent": None, "thermal_limited": False}
    base = Path("/sys/class/power_supply")
    try:
        for d in base.iterdir():
            typ = (d / "type").read_text().strip() if (d / "type").exists() else ""
            if typ == "Mains" and (d / "online").exists():
                out["on_battery"] = (d / "online").read_text().strip() == "0"
            elif typ == "Battery" and (d / "capacity").exists():
                out["percent"] = int((d / "capacity").read_text().strip() or 0)
    except (OSError, ValueError):
        pass
    return out


# ------------------------------------------------------------------ launching an allowed app the way the desktop does
def launch_desktop(desktop_file: str, urls: list[str], env: dict[str, str]) -> bool:
    """Start an app from its .desktop file (`gio launch`, else `gtk-launch`): desktop activation, what snaps and flatpaks expect.
    Used only for an app the user allowed, when the driver's own launch cannot name it (driver 0.44 bounded mode launches only
    absolute programs, and a snap's launcher is /usr/bin/snap). Does not wait for the app."""
    gio, gtk = shutil.which("gio"), shutil.which("gtk-launch")
    if gio:
        argv = [gio, "launch", desktop_file, *urls]
    elif gtk:
        argv = [gtk, os.path.basename(desktop_file).removesuffix(".desktop"), *urls]
    else:
        return False
    try:
        subprocess.Popen(argv, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
                         cwd=env.get("HOME") if env.get("VIXI_DESK") else None)
        return True
    except OSError:
        return False


# ------------------------------------------------------------------ whose process is it: the user's desktop or one of Vixi's
def desk_of(pid: Any) -> str | None:
    """The Vixi desktop a process runs on (its VIXI_DESK, set for everything started there), None for the user's own processes.
    Unreadable (another user's process): "?"."""
    if not Path("/proc/self/environ").exists():
        return None                                   # no procfs (not Linux): nothing to tell apart
    try:
        env = Path(f"/proc/{int(pid)}/environ").read_bytes()
    except (OSError, ValueError, TypeError):
        return "?"
    for kv in env.split(b"\0"):
        if kv.startswith(b"VIXI_DESK="):
            return kv[10:].decode(errors="replace")
    return None

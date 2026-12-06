"""Small facts about the user's Windows PC (contract in hostos.py), read from user32/kernel32/dwmapi through ctypes.

Everything is read-only except `activate_pid`, which only gives the user's own window the front back. Off Windows, or when a call fails,
every answer is the safe "unknown": the user counts as busy, the front app and the window stack are unknown."""

from __future__ import annotations

import ctypes
import ntpath
import shutil
import sys
from ctypes import wintypes
from typing import Any

_DLLS: dict[str, Any] = {}
# pid -> the window it last had in front: activate_pid gives back that exact window, not just any window of the app
_front_hwnd: dict[int, int] = {}

PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
GA_ROOT = 2
GW_OWNER = 4
GWL_EXSTYLE = -20
WS_EX_TOPMOST = 0x8
WS_EX_TOOLWINDOW = 0x80
SW_RESTORE = 9
DWMWA_EXTENDED_FRAME_BOUNDS = 9
DWMWA_CLOAKED = 14             # set for windows on another virtual desktop and suspended Store apps
OVERLAY_EXES = {"cua-driver.exe", "cua-cursor-theme.exe"}

_ENUMPROC = getattr(ctypes, "WINFUNCTYPE", ctypes.CFUNCTYPE)(ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p)


class _LastInput(ctypes.Structure):
    _fields_ = [("cbSize", ctypes.c_uint32), ("dwTime", ctypes.c_uint32)]


class _MemStatus(ctypes.Structure):
    _fields_ = [("dwLength", ctypes.c_uint32), ("dwMemoryLoad", ctypes.c_uint32), ("ullTotalPhys", ctypes.c_uint64),
                ("ullAvailPhys", ctypes.c_uint64), ("ullTotalPageFile", ctypes.c_uint64), ("ullAvailPageFile", ctypes.c_uint64),
                ("ullTotalVirtual", ctypes.c_uint64), ("ullAvailVirtual", ctypes.c_uint64), ("ullAvailExtendedVirtual", ctypes.c_uint64)]


class _PowerStatus(ctypes.Structure):
    _fields_ = [("ACLineStatus", ctypes.c_uint8), ("BatteryFlag", ctypes.c_uint8), ("BatteryLifePercent", ctypes.c_uint8),
                ("SystemStatusFlag", ctypes.c_uint8), ("BatteryLifeTime", ctypes.c_uint32), ("BatteryFullLifeTime", ctypes.c_uint32)]


class _Rect(ctypes.Structure):
    _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long), ("right", ctypes.c_long), ("bottom", ctypes.c_long)]


def _typed(name: str, lib: Any) -> Any:
    """Prototypes, so 64-bit handles are not cut to the default int."""
    H, D, B, P = ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_void_p
    protos = {
        "user32": {"GetForegroundWindow": (H, []), "GetAncestor": (H, [H, ctypes.c_uint]), "GetWindow": (H, [H, ctypes.c_uint]),
                   "GetWindowThreadProcessId": (D, [H, P]), "IsWindow": (B, [H]), "IsWindowVisible": (B, [H]), "IsIconic": (B, [H]),
                   "GetWindowLongW": (ctypes.c_long, [H, ctypes.c_int]), "SetForegroundWindow": (B, [H]), "BringWindowToTop": (B, [H]),
                   "ShowWindow": (B, [H, ctypes.c_int]), "AttachThreadInput": (B, [D, D, B]), "AllowSetForegroundWindow": (B, [D]),
                   "EnumWindows": (B, [_ENUMPROC, P]), "GetWindowRect": (B, [H, P]), "GetLastInputInfo": (B, [P])},
        "kernel32": {"OpenProcess": (H, [D, B, D]), "CloseHandle": (B, [H]), "QueryFullProcessImageNameW": (B, [H, D, P, P]),
                     "GetApplicationUserModelId": (ctypes.c_long, [H, P, P]), "GetCurrentThreadId": (D, []), "GetTickCount": (D, []),
                     "GlobalMemoryStatusEx": (B, [P]), "GetSystemPowerStatus": (B, [P])},
        "dwmapi": {"DwmGetWindowAttribute": (ctypes.c_long, [H, D, P, D])},
    }[name]
    for fn, (res, args) in protos.items():
        f = getattr(lib, fn)
        f.restype, f.argtypes = res, args
    return lib


def _dll(name: str) -> Any:
    if name not in _DLLS:
        try:
            _DLLS[name] = _typed(name, ctypes.WinDLL(name, use_last_error=True)) if sys.platform == "win32" else None   # type: ignore[attr-defined]
        except (OSError, AttributeError):
            _DLLS[name] = None
    return _DLLS[name]


def _pid_of(u: Any, hwnd: int) -> int:
    pid = ctypes.c_uint32()
    u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return int(pid.value)


def _exe_of(pid: int) -> str | None:
    """Lowercase image name (msedge.exe) of a process; None when it cannot be opened."""
    k = _dll("kernel32")
    h = k.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid) if k is not None and pid else None
    if not h:
        return None
    try:
        buf, n = ctypes.create_unicode_buffer(1024), ctypes.c_uint32(1024)
        return ntpath.basename(buf.value).lower() if k.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(n)) and buf.value else None
    finally:
        k.CloseHandle(h)


def _app_id(pid: int) -> str | None:
    """The id the node uses for an app (xplat.app_id): the AUMID of a packaged app, else the lowercase exe name."""
    k = _dll("kernel32")
    h = k.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid) if k is not None and pid else None
    if h:
        try:
            buf, n = ctypes.create_unicode_buffer(512), ctypes.c_uint32(512)
            if k.GetApplicationUserModelId(h, ctypes.byref(n), buf) == 0 and buf.value:
                return buf.value
        finally:
            k.CloseHandle(h)
    return _exe_of(pid)


def _root(u: Any, hwnd: int) -> int:
    return int(u.GetAncestor(hwnd, GA_ROOT) or hwnd)


def _main_window(u: Any, pid: int) -> int:
    """The pid's topmost visible, unowned, non-tool window; 0 when it has none."""
    found: list[int] = []

    def visit(h: Any, _: Any) -> int:
        if h and _pid_of(u, h) == pid and u.IsWindowVisible(h) and not u.GetWindow(h, GW_OWNER) and \
                not (u.GetWindowLongW(h, GWL_EXSTYLE) & WS_EX_TOOLWINDOW):
            found.append(int(h))
            return 0
        return 1

    u.EnumWindows(_ENUMPROC(visit), None)
    return found[0] if found else 0


def user_idle_s() -> float:
    """Seconds since the last keyboard/mouse input in this session (GetLastInputInfo). 0.0 (busy) when unknown."""
    u, k = _dll("user32"), _dll("kernel32")
    if u is None or k is None:
        return 0.0
    try:
        li = _LastInput(ctypes.sizeof(_LastInput), 0)
        if not u.GetLastInputInfo(ctypes.byref(li)):
            return 0.0
        return ((int(k.GetTickCount()) - li.dwTime) & 0xFFFFFFFF) / 1000.0
    except Exception:  # noqa: BLE001
        return 0.0


def frontmost() -> tuple[int | None, str | None]:
    """(pid, app id) of the user's foreground window; (None, None) when unknown (none, or a service session with no desktop)."""
    u = _dll("user32")
    if u is None:
        return None, None
    try:
        hwnd = u.GetForegroundWindow()
        if not hwnd:
            return None, None
        hwnd = _root(u, hwnd)
        pid = _pid_of(u, hwnd)
        if not pid:
            return None, None
        _front_hwnd.pop(pid, None)
        _front_hwnd[pid] = hwnd
        while len(_front_hwnd) > 16:
            _front_hwnd.pop(next(iter(_front_hwnd)))
        return pid, _app_id(pid)
    except Exception:  # noqa: BLE001
        return None, None


def activate_pid(pid: int) -> bool:
    """Give `pid` the foreground again: the exact window last read in front for it, else its main window. A background process may
    not take the foreground by itself, so this joins the input queue of the current foreground thread for the call
    (AttachThreadInput), which Windows accepts. True only when that window really is in front afterwards."""
    u, k = _dll("user32"), _dll("kernel32")
    if u is None or k is None or not pid:
        return False
    try:
        lh = _front_hwnd.get(pid)
        hwnd = lh if lh and u.IsWindow(lh) and u.IsWindowVisible(lh) and _pid_of(u, lh) == pid else _main_window(u, pid)
        if not hwnd:
            return False
        u.AllowSetForegroundWindow(pid)
        fg = u.GetForegroundWindow()
        fg_thread = int(u.GetWindowThreadProcessId(fg, None)) if fg else 0
        me = int(k.GetCurrentThreadId())
        attached = bool(fg_thread and fg_thread != me and u.AttachThreadInput(me, fg_thread, True))
        try:
            if u.IsIconic(hwnd):
                u.ShowWindow(hwnd, SW_RESTORE)
            u.BringWindowToTop(hwnd)
            u.SetForegroundWindow(hwnd)
        finally:
            if attached:
                u.AttachThreadInput(me, fg_thread, False)
        now = u.GetForegroundWindow()
        return bool(now) and _root(u, now) == hwnd
    except Exception:  # noqa: BLE001
        return False


def _bounds(u: Any, hwnd: int) -> tuple[int, int, int, int]:
    """The visible frame in screen pixels (DWM's, without the invisible resize border), else the window rect."""
    r = _Rect()
    d = _dll("dwmapi")
    if d is None or d.DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, ctypes.byref(r), ctypes.sizeof(r)) != 0:
        u.GetWindowRect(hwnd, ctypes.byref(r))
    return r.left, r.top, r.right - r.left, r.bottom - r.top


def _cloaked(hwnd: int) -> bool:
    d = _dll("dwmapi")
    v = ctypes.c_uint32(0)
    return d is not None and d.DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, ctypes.byref(v), ctypes.sizeof(v)) == 0 and v.value != 0


def onscreen_windows() -> list[dict[str, Any]] | None:
    """Every window the user can see, front to back: visible, not minimised, not cloaked (another virtual desktop), no tool windows and
    no agent cursor overlay. window_id is the HWND, the driver's window_id; layer 1 for always-on-top windows. None when unknown."""
    u = _dll("user32")
    if u is None:
        return None
    hwnds: list[int] = []

    def visit(h: Any, _: Any) -> int:
        if h:
            hwnds.append(int(h))
        return 1

    try:
        if not u.EnumWindows(_ENUMPROC(visit), None):
            return None
        out: list[dict[str, Any]] = []
        exes: dict[int, str | None] = {}
        for h in hwnds:
            if not u.IsWindowVisible(h) or u.IsIconic(h) or _cloaked(h):
                continue
            ex = u.GetWindowLongW(h, GWL_EXSTYLE) & 0xFFFFFFFF
            if ex & WS_EX_TOOLWINDOW:
                continue
            x, y, w, hh = _bounds(u, h)
            if w <= 0 or hh <= 0:
                continue
            pid = _pid_of(u, h)
            if pid not in exes:
                exes[pid] = _exe_of(pid)
            if exes[pid] in OVERLAY_EXES:
                continue
            out.append({"window_id": h, "pid": pid, "layer": 1 if ex & WS_EX_TOPMOST else 0, "owner": exes[pid] or "",
                        "x": x, "y": y, "w": w, "h": hh})
        return out
    except Exception:  # noqa: BLE001
        return None


def _memstatus() -> _MemStatus | None:
    k = _dll("kernel32")
    m = _MemStatus()
    m.dwLength = ctypes.sizeof(_MemStatus)
    try:
        return m if k is not None and k.GlobalMemoryStatusEx(ctypes.byref(m)) else None
    except Exception:  # noqa: BLE001
        return None


def ram_bytes() -> int:
    m = _memstatus()
    return int(m.ullTotalPhys) if m else 0


def available_memory_bytes() -> int:
    m = _memstatus()
    return int(m.ullAvailPhys) if m else 0


def memory_pressure_level() -> int:
    """1 normal, 2 warning, 4 critical (from the memory load percentage); 0 unknown."""
    m = _memstatus()
    if not m:
        return 0
    return 4 if m.dwMemoryLoad >= 92 else 2 if m.dwMemoryLoad >= 85 else 1


def free_disk_bytes(path: str) -> int:
    try:
        return shutil.disk_usage(path).free
    except OSError:
        return 0


def power() -> dict[str, Any]:
    k = _dll("kernel32")
    s = _PowerStatus()
    try:
        if k is None or not k.GetSystemPowerStatus(ctypes.byref(s)):
            raise OSError
    except Exception:  # noqa: BLE001
        return {"on_battery": False, "percent": None, "thermal_limited": False}
    return {"on_battery": s.ACLineStatus == 0, "percent": None if s.BatteryLifePercent == 255 else int(s.BatteryLifePercent),
            "thermal_limited": False}

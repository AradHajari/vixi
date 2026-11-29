"""Small facts about the user's Mac that the node reads itself (stdlib + ctypes, no PyObjC): how long the user has been idle, which app
is in front, putting it back in front, and how much memory/disk/power the machine has for Vixi's own desktops.

Everything here is read-only except `activate_pid` (used only to give the user's own app back the front after a hand-off burst).
Every function degrades to a safe answer off macOS or when a framework cannot be loaded: "the user is busy", "unknown front app",
"no room for a VM".
"""

from __future__ import annotations

import ctypes
import ctypes.util
import os
import re
import shutil
import subprocess
import sys
from typing import Any

_CG: Any = None
_OBJC: Any = None

# CGEventSourceStateID / CGEventType: the HID system state counts only real hardware input (keyboard, mouse, trackpad), not events
# that software posts to one process, so the agent's own background input never looks like the user.
_HID_STATE = 1
_ANY_INPUT = 0xFFFFFFFF


def _cg() -> Any:
    global _CG
    if _CG is None and sys.platform == "darwin":
        try:
            cg = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
            cg.CGEventSourceSecondsSinceLastEventType.restype = ctypes.c_double
            cg.CGEventSourceSecondsSinceLastEventType.argtypes = [ctypes.c_int32, ctypes.c_uint32]
            _CG = cg
        except OSError:
            _CG = False
    return _CG or None


def user_idle_s() -> float:
    """Seconds since the user last touched the keyboard, mouse or trackpad. 0.0 (busy) when unknown."""
    cg = _cg()
    if cg is None:
        return 0.0
    try:
        v = float(cg.CGEventSourceSecondsSinceLastEventType(_HID_STATE, _ANY_INPUT))
    except Exception:  # noqa: BLE001
        return 0.0
    return v if v >= 0 else 0.0


# ------------------------------------------------------------------ Objective-C (NSWorkspace / NSRunningApplication) through ctypes
def _objc() -> Any:
    global _OBJC
    if _OBJC is None and sys.platform == "darwin":
        try:
            ctypes.CDLL("/System/Library/Frameworks/AppKit.framework/AppKit")
            lib = ctypes.CDLL(ctypes.util.find_library("objc") or "/usr/lib/libobjc.A.dylib")
            lib.objc_getClass.restype = ctypes.c_void_p
            lib.objc_getClass.argtypes = [ctypes.c_char_p]
            lib.sel_registerName.restype = ctypes.c_void_p
            lib.sel_registerName.argtypes = [ctypes.c_char_p]
            _OBJC = lib
        except OSError:
            _OBJC = False
    return _OBJC or None


def _send(obj: Any, sel: str, *args: Any, restype: Any = ctypes.c_void_p, argtypes: tuple = ()) -> Any:
    lib = _objc()
    f = ctypes.CFUNCTYPE(restype, ctypes.c_void_p, ctypes.c_void_p, *argtypes)(("objc_msgSend", lib))
    return f(obj, lib.sel_registerName(sel.encode()), *args)


def frontmost() -> tuple[int | None, str | None]:
    """(pid, bundle id) of the app the user has in front; (None, None) when unknown."""
    lib = _objc()
    if lib is None:
        return None, None
    try:
        pool = _send(lib.objc_getClass(b"NSAutoreleasePool"), "new")
        try:
            ws = _send(lib.objc_getClass(b"NSWorkspace"), "sharedWorkspace")
            app = _send(ws, "frontmostApplication")
            if not app:
                return None, None
            pid = int(_send(app, "processIdentifier", restype=ctypes.c_int32))
            bid = _send(app, "bundleIdentifier")
            s = _send(bid, "UTF8String", restype=ctypes.c_char_p) if bid else None
            return pid, (s.decode() if s else None)
        finally:
            _send(pool, "drain")
    except Exception:  # noqa: BLE001
        return None, None


def activate_pid(pid: int) -> bool:
    """Give the app `pid` the front again (NSRunningApplication activate). Used only to hand the user's own app back after a burst."""
    lib = _objc()
    if lib is None or not pid:
        return False
    try:
        pool = _send(lib.objc_getClass(b"NSAutoreleasePool"), "new")
        try:
            app = _send(lib.objc_getClass(b"NSRunningApplication"), "runningApplicationWithProcessIdentifier:", ctypes.c_int32(pid),
                        argtypes=(ctypes.c_int32,))
            if not app:
                return False
            # NSApplicationActivateAllWindows (1): the user's app comes back exactly as it was, full-screen Space included
            return bool(_send(app, "activateWithOptions:", ctypes.c_ulong(1), restype=ctypes.c_bool, argtypes=(ctypes.c_ulong,)))
        finally:
            _send(pool, "drain")
    except Exception:  # noqa: BLE001
        return False


# ------------------------------------------------------------------ machine resources (the governor's inputs)
def _sysctl(name: str) -> str:
    try:
        return subprocess.run(["/usr/sbin/sysctl", "-n", name], capture_output=True, text=True, timeout=5).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def ram_bytes() -> int:
    v = _sysctl("hw.memsize")
    return int(v) if v.isdigit() else 0


def cpu_count() -> int:
    return os.cpu_count() or 1


def memory_pressure_level() -> int:
    """kern.memorystatus_vm_pressure_level: 1 normal, 2 warning, 4 critical (0 unknown)."""
    v = _sysctl("kern.memorystatus_vm_pressure_level")
    return int(v) if v.isdigit() else 0


def available_memory_bytes() -> int:
    """Memory that can be handed to a new VM without memory pressure: the kernel's own figure (kern.memorystatus_level, the percentage
    `memory_pressure` reports as "free": free, reclaimable cache and what compression can still make room for), else free + inactive +
    speculative + purgeable pages."""
    lvl = _sysctl("kern.memorystatus_level")
    if lvl.isdigit() and 0 < int(lvl) <= 100 and ram_bytes():
        return ram_bytes() * int(lvl) // 100
    try:
        out = subprocess.run(["/usr/bin/vm_stat"], capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return 0
    m = re.search(r"page size of (\d+) bytes", out)
    page = int(m.group(1)) if m else 16384
    pages = 0
    for key in ("Pages free", "Pages inactive", "Pages speculative", "Pages purgeable"):
        mm = re.search(rf"{key}:\s+(\d+)", out)
        if mm:
            pages += int(mm.group(1))
    return pages * page


def free_disk_bytes(path: str) -> int:
    try:
        return shutil.disk_usage(path).free
    except OSError:
        return 0


def power() -> dict[str, Any]:
    """{on_battery, percent, thermal_limited}: a VM is not started on a low battery or a throttled Mac."""
    out: dict[str, Any] = {"on_battery": False, "percent": None, "thermal_limited": False}
    try:
        b = subprocess.run(["/usr/bin/pmset", "-g", "batt"], capture_output=True, text=True, timeout=5).stdout
        out["on_battery"] = "Battery Power" in b
        m = re.search(r"(\d+)%", b)
        out["percent"] = int(m.group(1)) if m else None
        t = subprocess.run(["/usr/bin/pmset", "-g", "therm"], capture_output=True, text=True, timeout=5).stdout
        m = re.search(r"CPU_Speed_Limit\s*=\s*(\d+)", t)
        out["thermal_limited"] = bool(m and int(m.group(1)) < 80)
    except (OSError, subprocess.SubprocessError):
        pass
    return out


# ------------------------------------------------------------------ the on-screen window stack (CGWindowListCopyWindowInfo through ctypes)
class _CGRect(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double), ("w", ctypes.c_double), ("h", ctypes.c_double)]


_CF: dict[str, Any] = {}
OVERLAY_OWNERS = {"cua-driver", "CuaDriver", "cua-cursor-theme"}


def _cf() -> dict[str, Any] | None:
    if _CF:
        return _CF or None
    try:
        cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
        cg = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
        vp = ctypes.c_void_p
        cg.CGWindowListCopyWindowInfo.restype, cg.CGWindowListCopyWindowInfo.argtypes = vp, [ctypes.c_uint32, ctypes.c_uint32]
        cg.CGRectMakeWithDictionaryRepresentation.restype = ctypes.c_bool
        cg.CGRectMakeWithDictionaryRepresentation.argtypes = [vp, ctypes.POINTER(_CGRect)]
        cf.CFArrayGetCount.restype, cf.CFArrayGetCount.argtypes = ctypes.c_long, [vp]
        cf.CFArrayGetValueAtIndex.restype, cf.CFArrayGetValueAtIndex.argtypes = vp, [vp, ctypes.c_long]
        cf.CFDictionaryGetValue.restype, cf.CFDictionaryGetValue.argtypes = vp, [vp, vp]
        cf.CFNumberGetValue.restype, cf.CFNumberGetValue.argtypes = ctypes.c_bool, [vp, ctypes.c_int, vp]
        cf.CFStringCreateWithCString.restype, cf.CFStringCreateWithCString.argtypes = vp, [vp, ctypes.c_char_p, ctypes.c_uint32]
        cf.CFRelease.argtypes = [vp]
        cf.CFStringGetCString.restype, cf.CFStringGetCString.argtypes = ctypes.c_bool, [vp, ctypes.c_char_p, ctypes.c_long, ctypes.c_uint32]
        keys = {k: cf.CFStringCreateWithCString(None, k.encode(), 0x08000100)
                for k in ("kCGWindowNumber", "kCGWindowOwnerPID", "kCGWindowLayer", "kCGWindowBounds", "kCGWindowOwnerName")}
        _CF.update(cf=cf, cg=cg, keys=keys)
    except (OSError, AttributeError):
        _CF["failed"] = True
    return None if _CF.get("failed") else _CF


def onscreen_windows() -> list[dict[str, Any]] | None:
    """Every window on screen on the current Space, front to back: {window_id, pid, layer, x, y, w, h} in screen points. Bounds, owner
    and order need no permission (titles would). None: unknown (not macOS, or the call failed)."""
    if sys.platform != "darwin":
        return None
    c = _cf()
    if c is None:
        return None
    cf, cg, keys = c["cf"], c["cg"], c["keys"]
    arr = cg.CGWindowListCopyWindowInfo(1 | 16, 0)          # on screen only, no desktop elements; front to back
    if not arr:
        return None
    out: list[dict[str, Any]] = []
    try:
        for i in range(cf.CFArrayGetCount(arr)):
            d = cf.CFArrayGetValueAtIndex(arr, i)

            def num(k: str) -> int | None:
                v = cf.CFDictionaryGetValue(d, keys[k])
                n = ctypes.c_int64()
                return int(n.value) if v and cf.CFNumberGetValue(v, 4, ctypes.byref(n)) else None
            r = _CGRect()
            b = cf.CFDictionaryGetValue(d, keys["kCGWindowBounds"])
            if not b or not cg.CGRectMakeWithDictionaryRepresentation(b, ctypes.byref(r)):
                continue
            owner = ""
            o = cf.CFDictionaryGetValue(d, keys["kCGWindowOwnerName"])
            buf = ctypes.create_string_buffer(256)
            if o and cf.CFStringGetCString(o, buf, 256, 0x08000100):
                owner = buf.value.decode(errors="replace")
            if owner in OVERLAY_OWNERS:
                continue                                    # the agent cursor overlay itself: it never hides anything
            out.append({"window_id": num("kCGWindowNumber"), "pid": num("kCGWindowOwnerPID"), "layer": num("kCGWindowLayer"),
                        "owner": owner, "x": r.x, "y": r.y, "w": r.w, "h": r.h})
    finally:
        cf.CFRelease(arr)
    return out

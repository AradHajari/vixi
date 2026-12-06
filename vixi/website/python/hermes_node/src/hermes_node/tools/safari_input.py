"""Real pointer input for Safari without taking the user's screen (stdlib + ctypes, no PyObjC).

Apple Events can only run JavaScript, so clicks and keys in Safari are synthetic DOM events. Two kinds of input CAN be real, and
both are posted straight to Safari's process with `CGEventPostToPid` (never to the HID tap), so the user's own cursor, focus and
Space are untouched:

* a scroll WHEEL event (pixel units) at a screen point: the page gets real `wheel` events (maps, virtual lists, anything that listens
  to them) and Safari scrolls the pane under the point itself. (A scroll event carries only its location, not a window number: Safari
  routes it, so safari.py sends it only for Safari's front window.)
* a mouse MOVE at a screen point: the only thing that can open a CSS `:hover` menu. WebKit applies it to the window only while that
  window is the key window, so callers (safari.py `t_hover`) send it only when Safari is already frontmost and the user is idle.

macOS may drop events posted to another process unless the app running the node has the Accessibility permission, and gives no
error when it does. So nothing here is trusted blindly: the callers measure the result (scroll position before / after) and fall
back to the page agent. Nothing in this module activates, raises or focuses anything. Off macOS every function returns False.
"""
from __future__ import annotations

import ctypes
import ctypes.util
import os
import subprocess
import sys
from typing import Any

# CGEventType / fields (CGEventTypes.h)
_MOUSE_MOVED = 5
_SCROLL_UNIT_PIXEL = 0
_F_SCROLL_IS_CONTINUOUS = 88
_F_WINDOW_UNDER_POINTER = 91
_F_WINDOW_UNDER_POINTER_CAN_HANDLE = 92
_F_MOUSE_SUBTYPE = 7            # kCGMouseEventSubtype (0 = default)

_CG: Any = None


class _Point(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


def _lib() -> Any:
    global _CG
    if _CG is None:
        _CG = False
        if sys.platform == "darwin":
            try:
                cg = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
                cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
                cg.CGEventCreateScrollWheelEvent2.restype = ctypes.c_void_p
                cg.CGEventCreateScrollWheelEvent2.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32,
                                                              ctypes.c_int32, ctypes.c_int32, ctypes.c_int32]
                cg.CGEventCreateMouseEvent.restype = ctypes.c_void_p
                cg.CGEventCreateMouseEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint32, _Point, ctypes.c_uint32]
                cg.CGEventSetLocation.restype = None
                cg.CGEventSetLocation.argtypes = [ctypes.c_void_p, _Point]
                cg.CGEventSetIntegerValueField.restype = None
                cg.CGEventSetIntegerValueField.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int64]
                cg.CGEventGetIntegerValueField.restype = ctypes.c_int64
                cg.CGEventGetIntegerValueField.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
                cg.CGEventGetLocation.restype = _Point
                cg.CGEventGetLocation.argtypes = [ctypes.c_void_p]
                cg.CGEventPostToPid.restype = None
                cg.CGEventPostToPid.argtypes = [ctypes.c_int32, ctypes.c_void_p]
                cf.CFRelease.restype = None
                cf.CFRelease.argtypes = [ctypes.c_void_p]
                cg._cf = cf
                _CG = cg
            except (OSError, AttributeError):
                _CG = False
    return _CG or None


def available() -> bool:
    return _lib() is not None


def make_wheel(x: float, y: float, dx: float, dy: float, window_id: int) -> Any:
    """A pixel scroll event at screen point (x, y) in top-left global points, aimed at `window_id`. `dy` > 0 scrolls the content down
    (like a finger moving up), `dx` > 0 to the right. Returns the CGEventRef (release with `release`), or None when unavailable.
    (CoreGraphics' own sign is positive = up / left, hence the negation.)"""
    cg = _lib()
    if cg is None:
        return None
    ev = cg.CGEventCreateScrollWheelEvent2(None, _SCROLL_UNIT_PIXEL, 2, -int(round(dy)), -int(round(dx)), 0)
    if not ev:
        return None
    cg.CGEventSetLocation(ev, _Point(float(x), float(y)))
    cg.CGEventSetIntegerValueField(ev, _F_SCROLL_IS_CONTINUOUS, 1)
    if window_id:
        cg.CGEventSetIntegerValueField(ev, _F_WINDOW_UNDER_POINTER, int(window_id))
        cg.CGEventSetIntegerValueField(ev, _F_WINDOW_UNDER_POINTER_CAN_HANDLE, int(window_id))
    return ev


def make_move(x: float, y: float, window_id: int) -> Any:
    cg = _lib()
    if cg is None:
        return None
    ev = cg.CGEventCreateMouseEvent(None, _MOUSE_MOVED, _Point(float(x), float(y)), 0)
    if not ev:
        return None
    if window_id:
        cg.CGEventSetIntegerValueField(ev, _F_WINDOW_UNDER_POINTER, int(window_id))
        cg.CGEventSetIntegerValueField(ev, _F_WINDOW_UNDER_POINTER_CAN_HANDLE, int(window_id))
    return ev


def release(ev: Any) -> None:
    cg = _lib()
    if cg is not None and ev:
        cg._cf.CFRelease(ev)


def safari_pid() -> int | None:
    """The pid of the running Safari (the user's own app, not a helper)."""
    if sys.platform != "darwin":
        return None
    try:
        out = subprocess.run(["pgrep", "-x", "Safari"], capture_output=True, text=True, timeout=3).stdout.split()
    except (OSError, subprocess.SubprocessError):
        return None
    return int(out[0]) if out and out[0].isdigit() else None


class RealInput:
    """What safari.py uses (a fake with the same two methods stands in for it in tests)."""

    def pid(self) -> int | None:
        # Safety belt (the owner's GUI-safety rule): a test run never posts input to the real Safari. Tests inject a fake pointer.
        if os.environ.get("PYTEST_CURRENT_TEST") and not os.environ.get("VIXI_ALLOW_REAL_INPUT"):
            return None
        return safari_pid()

    def wheel(self, pid: int, window_id: int, x: float, y: float, dx: float, dy: float) -> bool:
        cg = _lib()
        ev = make_wheel(x, y, dx, dy, window_id)
        if cg is None or ev is None:
            return False
        try:
            cg.CGEventPostToPid(int(pid), ev)
            return True
        finally:
            release(ev)

    def move(self, pid: int, window_id: int, x: float, y: float) -> bool:
        cg = _lib()
        ev = make_move(x, y, window_id)
        if cg is None or ev is None:
            return False
        try:
            cg.CGEventPostToPid(int(pid), ev)
            return True
        finally:
            release(ev)

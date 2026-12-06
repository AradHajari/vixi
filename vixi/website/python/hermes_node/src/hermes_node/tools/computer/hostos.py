"""The user's own computer, one interface on every OS: idle time, the front app, the on-screen window stack, memory, disk, power.

Callers (hand-off gate, cursor visibility, the desktops governor) import from here, never from an OS module. Each OS module
(`macos`, `linuxos`, `winos`) implements the same functions with the same safe answers when something cannot be read:
  user_idle_s() -> float            seconds since real keyboard/mouse input; 0.0 (busy) when unknown
  frontmost() -> (pid, app_id)      the app the user is in; (None, None) when unknown
  activate_pid(pid) -> bool         give an app the front again (hand-off restore only)
  onscreen_windows() -> list | None every on-screen window front to back {window_id, pid, layer, owner, x, y, w, h}; None unknown
  ram_bytes(), available_memory_bytes(), memory_pressure_level() (1 normal, 2 warning, 4 critical, 0 unknown),
  free_disk_bytes(path), power() -> {on_battery, percent, thermal_limited}
"""

from __future__ import annotations

import sys
from typing import Any

if sys.platform == "darwin":
    from hermes_node.tools.computer import macos as _os
elif sys.platform == "win32":
    from hermes_node.tools.computer import winos as _os           # type: ignore[no-redef]
else:
    from hermes_node.tools.computer import linuxos as _os         # type: ignore[no-redef]

NAME = {"darwin": "Mac", "win32": "PC"}.get(sys.platform, "computer")     # how messages name the user's machine

user_idle_s = _os.user_idle_s
frontmost = _os.frontmost
activate_pid = _os.activate_pid
onscreen_windows = _os.onscreen_windows
ram_bytes = _os.ram_bytes
available_memory_bytes = _os.available_memory_bytes
memory_pressure_level = _os.memory_pressure_level
free_disk_bytes = _os.free_disk_bytes
power = _os.power
foreground_ok = getattr(_os, "foreground_ok", lambda: True)    # False: the OS asks the user before any input in front (Wayland portal)


def spot_visible(windows: list[dict[str, Any]], window_id: Any, pid: Any, x: float | None = None, y: float | None = None) -> bool:
    """Can the user see `window_id` at screen point (x, y) (its centre when no point)? False when the window is not on screen (another
    Space / virtual desktop / workspace, minimised), or a normal window of another app is in front of that spot. The app's own windows
    in front (a sheet, a popover, a menu) are part of what it is doing, and so are system overlays above normal windows (layer > 0):
    neither hides it."""
    order = [w for w in windows if (w.get("layer") or 0) == 0]
    idx = next((i for i, w in enumerate(order) if str(w.get("window_id")) == str(window_id)), None)
    if idx is None:
        return False
    me = order[idx]
    if x is None or y is None:
        x, y = me["x"] + me["w"] / 2, me["y"] + me["h"] / 2
    if not (me["x"] <= x <= me["x"] + me["w"] and me["y"] <= y <= me["y"] + me["h"]):
        return False
    for w in order[:idx]:
        if str(w.get("pid")) == str(pid):
            continue
        if w["x"] <= x <= w["x"] + w["w"] and w["y"] <= y <= w["y"] + w["h"]:
            return False
    return True

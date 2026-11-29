"""Small facts about the user's Windows PC (see hostos.py for the contract). Implemented and verified on a Windows PC:
docs/handoffs/cu-windows-pc.md §3B replaces this file. Until then every answer is the safe "unknown": the user counts as busy (no
hand-off bursts), the window stack is unknown, and no desktop is planned into memory that cannot be read."""

from __future__ import annotations

import shutil
from typing import Any


def user_idle_s() -> float:
    return 0.0


def frontmost() -> tuple[int | None, str | None]:
    return None, None


def activate_pid(pid: int) -> bool:
    return False


def onscreen_windows() -> list[dict[str, Any]] | None:
    return None


def ram_bytes() -> int:
    return 0


def available_memory_bytes() -> int:
    return 0


def memory_pressure_level() -> int:
    return 0


def free_disk_bytes(path: str) -> int:
    try:
        return shutil.disk_usage(path).free
    except OSError:
        return 0


def power() -> dict[str, Any]:
    return {"on_battery": False, "percent": None, "thermal_limited": False}

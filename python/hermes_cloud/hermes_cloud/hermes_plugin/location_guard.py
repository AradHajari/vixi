"""Device positions stay one-time (F5/F6, docs/INTEGRATIONS.md §3).

"Use my location" puts the device position into the chat once, rounded to ~100 m, so the weather or maps tool can use
it for that answer. It must not become a long-term fact: this ``pre_tool_call`` hook blocks a ``memory`` write whose
text carries a latitude,longitude pair (the agent may still save a city or neighbourhood the user names themselves).
"""
from __future__ import annotations

import re
from typing import Any

MEMORY_TOOLS = {"memory"}
WRITE_ACTIONS = {"add", "replace", "update", "save", "set", "append"}
# two decimals or more on both numbers: "43.653, -79.383" or "43.65,-79.38"; plain counts like "3, 4" do not match
COORDS = re.compile(r"(?<![\d.])-?\d{1,2}\.\d{2,}\s*,\s*-?\d{1,3}\.\d{2,}(?![\d.])")
MESSAGE = ("Not saved: device positions shared with 'Use my location' are for this answer only and never go into memory. "
           "If the user wants a home place remembered, save the city or area name they give, not coordinates.")


def _strings(v: Any, depth: int = 0):
    if depth > 3:
        return
    if isinstance(v, str):
        yield v
    elif isinstance(v, dict):
        for x in v.values():
            yield from _strings(x, depth + 1)
    elif isinstance(v, (list, tuple)):
        for x in v:
            yield from _strings(x, depth + 1)


def has_coords(text: str) -> bool:
    return bool(COORDS.search(text or ""))


def pre_tool_call(tool_name: str = "", args: Any = None, **_: Any):
    try:
        if tool_name not in MEMORY_TOOLS or not isinstance(args, dict):
            return None
        action = str(args.get("action") or "add").lower()
        if action not in WRITE_ACTIONS:
            return None
        if any(has_coords(s) for s in _strings({k: v for k, v in args.items() if k not in ("old_text", "action", "target")})):
            return {"action": "block", "message": MESSAGE}
        return None
    except Exception:  # noqa: BLE001 - never break a tool call over this
        return None

"""macOS privacy denials are one plain instruction, never a loop of retries (owner's real run 2026-11-24).

The Mac node runs without a Files-and-Folders / Full Disk Access grant for Downloads, Documents, Desktop and friends.
A run of "List the 8 largest files in Downloads" tried 8 command variants (ls, find, du, AppleScript, ps) that each failed
with ``Operation not permitted`` or Finder's ``-10004``, then went on for minutes. This transform recognises a terminal /
node_run result that is a privacy denial and:

* the first time in a turn appends ONE instruction the agent relays: what is blocked and where to switch it on;
* from the second denial on, replaces the next-step advice with a hard stop: do not try another variant, answer now.

Pure stdlib; no state beyond a small per-session counter (restarts after a 3 minute pause).
"""
from __future__ import annotations

import json
import re
import time
from typing import Any

#: A protected folder (or the home folder itself) named in the failure.
_PROTECTED = re.compile(r"/(Downloads|Documents|Desktop|Library|Movies|Music|Pictures)\b|/Users/[^/\s:]+(?=:)", re.I)
_DENIED = re.compile(r"Operation not permitted|privilege violation|\(-10004\)|-10004\b|Permission denied.*(Downloads|Documents|Desktop)", re.I)
_FOLDER_NAME = re.compile(r"/(Downloads|Documents|Desktop|Library|Movies|Music|Pictures)\b", re.I)

#: The one instruction (English: the model answers in the person's language).
INSTRUCTION = ("macOS is blocking Vixi from {folder}. Tell the person: open System Settings > Privacy & Security > "
               "Files and Folders (or Full Disk Access), turn on Vixi AI, then ask again.")
STOP = ("macOS keeps refusing ({n} commands in this turn failed with a privacy denial). Do NOT try another command, "
        "variant, AppleScript or path for this folder. Stop now and answer: " + INSTRUCTION)
TOOLS = ("terminal", "node_run", "node_read_file", "node_list_files", "node_write_file", "execute_code")

#: A pause this long between two denials is a new request: the count starts over.
WINDOW_S = 180.0
_counts: dict[str, tuple[int, float]] = {}
_MAX_SESSIONS = 2000


def denial(result: str) -> str | None:
    """The folder a privacy-denied result names (``"your Downloads folder"``), or None when it is not a privacy denial."""
    if not isinstance(result, str) or len(result) > 20000 or not _DENIED.search(result):
        return None
    m = _FOLDER_NAME.search(result)
    if m:
        return f"your {m.group(1).title()} folder"
    return "that folder" if _PROTECTED.search(result) or "-10004" in result else None


def transform_tool_result(tool_name: str = "", result: Any = None, session_id: str | None = None, **_: Any) -> str | None:
    if tool_name not in TOOLS or not isinstance(result, str):
        return None
    folder = denial(result)
    key = str(session_id or "")
    if folder is None:
        return None
    now = time.monotonic()
    prev, at = _counts.get(key, (0, 0.0))
    n = (prev if now - at <= WINDOW_S else 0) + 1
    _counts[key] = (n, now)
    while len(_counts) > _MAX_SESSIONS:
        _counts.pop(next(iter(_counts)))
    note = INSTRUCTION.format(folder=folder) if n == 1 else STOP.format(n=n, folder=folder)
    try:
        data = json.loads(result)
    except ValueError:
        data = None
    if isinstance(data, dict):
        data["next_step"] = note
        return json.dumps(data, ensure_ascii=False)
    return result + "\n\n" + note

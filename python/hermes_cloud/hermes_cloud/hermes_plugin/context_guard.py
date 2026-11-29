"""Harness read guard: a per-turn inline-read budget for the main chat (docs/handoffs/context/DESIGN.md, TC-1).

Small models read page after page into the main chat (6 docs pages: 43-70K tokens of prompt) even when the prompt says
helpers should read them. The prompt text explains (web_extract's description, prompt_shape.WEB_EXTRACT_MAIN_CHAT; the
research and docs leaves); this module enforces, deterministically and only at the tail (``transform_tool_result``
changes the result before it enters the context, so the cached prefix never moves):

- It counts, per main-chat turn, the reads that land inline: each page of a web_extract call (one call takes up to 5
  URLs, so a call is not one item), user_browser_text / _snapshot / _dom, file_inspect, connected_api, node_read_file,
  the cloud browser's text reads and mcp_* results. A read of LARGE chars or more is an item.
- At the 2nd item of a turn (and once more at the 6th) the result carries one line: read one or two here, hand the
  rest to helpers in one delegate_task call (the same rule as web_extract's description).
- In a chat on the Fast option, past SPILL_AFTER inline chars in the turn (and for every web_extract page after the
  first two of a call), a large read is written to $HERMES_HOME/cache/spillover/ and the result keeps its head
  (HEAD chars) plus the path and the same line.

Never: helper sessions (a helper reads its own pages), small results, or read_file. read_file only adds to the turn's
char count: upstream pins it unspillable (tools/budget_config.py PINNED_THRESHOLDS) because a spilled read_file result
read back with read_file would be spilled again, and reading the spill files (cache/spillover, cache/web,
cache/delegation) or code is how the work gets done. Long document-reading jobs with read_file are work_progress's: it
asks once for results as the agent goes and pins its own files at a compaction (the person may have asked for the
reading to happen here, so no delegate nudge there).
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import threading
import time
from pathlib import Path
from typing import Any

log = logging.getLogger("hermes_cloud.context_guard")

LARGE = 4000              # chars: a read this big is an item
NUDGE_AT = (2, 6)         # items in one turn
SPILL_AFTER = 40_000      # inline read chars in one turn, Fast option only
PAGES_PER_CALL = 2        # web_extract pages kept whole per call on Fast once the turn has a large read
HEAD = 1500
SPILL_KEEP = 200          # newest spill files kept
SESSIONS_MAX = 2000
READ_TOOLS = frozenset({"web_extract", "user_browser_text", "user_browser_snapshot", "user_browser_dom", "file_inspect",
                        "connected_api", "node_read_file", "browser_snapshot", "browser_get_text", "browser_exec"})
COUNT_ONLY = frozenset({"read_file"})
# Same rule and words as web_extract's main-chat sentence (prompt_shape.WEB_EXTRACT_MAIN_CHAT) and the research / docs
# leaves; helpers are never nudged (a helper reads its own pages).
NUDGE = ("[Vixi] {n} pages read in the main chat this turn (~{k}K tokens). 3+ long pages go to helpers, "
         "one per page in one delegate_task call, so their text never fills the chat; read one or two here "
         "(unless the person asked you to read them yourself).")
SPILLED = ("[Vixi] Shortened to keep this chat small: the first {head} characters are above; the full text "
           "({n} chars) is in {path} (read_file with offset/limit). Several pages go to helpers instead, one per page "
           "in one delegate_task call.")


class _Turn:
    __slots__ = ("turn", "chars", "items", "nudged")

    def __init__(self, turn: str) -> None:
        self.turn, self.chars, self.items, self.nudged = turn, 0, 0, 0


_turns: dict[str, _Turn] = {}
_models: dict[str, str] = {}
_lock = threading.Lock()


def _home() -> Path:
    return Path(os.environ.get("HERMES_HOME") or "/opt/data")


def is_helper(session_id: str) -> bool:
    try:
        from . import delegation_ext
        return bool(delegation_ext.member_for(session_id) or delegation_ext.root_session(session_id))
    except Exception:  # noqa: BLE001 - unknown: treat as the main chat (the guard only shortens)
        return False


def is_fast(session_id: str) -> bool:
    """The chat runs on the Fast option: its own pick in the model picker, else its model is the fast tier's."""
    try:
        from . import model_tiers
        pick = model_tiers.picked(session_id)
        if pick:
            return pick == "fast"
        return model_tiers.tier_of(_models.get(session_id)) == "fast"
    except Exception:  # noqa: BLE001
        return False


def pre_llm_call(session_id: Any = None, model: Any = None, **_: Any) -> None:
    """Remembers the chat's model for ``is_fast`` (the transform hook is not told). Injects nothing."""
    if session_id and isinstance(model, str) and model:
        with _lock:
            _models.pop(str(session_id), None)
            _models[str(session_id)] = model
            while len(_models) > SESSIONS_MAX:
                _models.pop(next(iter(_models)))
    return None


def _turn(sid: str, turn_id: str) -> _Turn:
    t = _turns.get(sid)
    if t is None or (turn_id and t.turn != turn_id):
        _turns.pop(sid, None)
        t = _turns[sid] = _Turn(turn_id)
        while len(_turns) > SESSIONS_MAX:
            _turns.pop(next(iter(_turns)))
    return t


def _spill(text: str, call_id: str, tag: str = "") -> str | None:
    try:
        d = _home() / "cache" / "spillover"
        d.mkdir(parents=True, exist_ok=True)
        safe = re.sub(r"[^A-Za-z0-9_.-]", "_", call_id or hashlib.sha256(text.encode()).hexdigest()[:12])[:60]
        path = d / f"read-{int(time.time() * 1000)}-{safe}{tag}.txt"
        path.write_text(text, encoding="utf-8")
        try:
            os.chmod(path, 0o600)
            files = sorted(d.glob("read-*.txt"), key=lambda p: p.stat().st_mtime)
            for old in files[:-SPILL_KEEP]:
                old.unlink(missing_ok=True)
        except OSError:
            pass
        return str(path)
    except OSError:
        log.debug("context guard: spill failed", exc_info=True)
        return None


def _short(text: str, path: str) -> str:
    return text[:HEAD].rstrip() + " …\n\n" + SPILLED.format(head=HEAD, n=len(text), path=path)


def _note(t: _Turn) -> str | None:
    due = [n for n in NUDGE_AT if t.items >= n]
    if due and t.nudged < len(due):
        t.nudged = len(due)
        return NUDGE.format(n=t.items, k=max(1, round(t.chars / 4000)))
    return None


def _with_note(out: str, note: str) -> str:
    try:
        obj = json.loads(out)
    except ValueError:
        obj = None
    if isinstance(obj, dict) and "vixi_note" not in obj:
        obj["vixi_note"] = note
        return json.dumps(obj, ensure_ascii=False)
    return f"{out}\n\n{note}"


def _pages(data: Any) -> list[dict[str, Any]] | None:
    res = data.get("results") if isinstance(data, dict) else None
    return [p for p in res if isinstance(p, dict)] if isinstance(res, list) else None


def transform_tool_result(tool_name: str = "", result: Any = None, session_id: str = "", turn_id: str = "",
                          tool_call_id: str = "", **_: Any) -> str | None:
    """See the module docstring. None = leave the result as is."""
    try:
        sid = str(session_id or "")
        name = str(tool_name or "")
        reads = name in READ_TOOLS or name.startswith("mcp_")
        if not sid or not isinstance(result, str) or not (reads or name in COUNT_ONLY):
            return None
        if is_helper(sid):
            return None
        fast = is_fast(sid) if reads else False
        with _lock:
            t = _turn(sid, str(turn_id or ""))
            if not reads:   # read_file: only counted (never shortened); documents are read_ledger's
                t.chars += len(result)
                return None
            out, data, changed = result, None, False
            pages = None
            if name == "web_extract":
                try:
                    data = json.loads(result)
                except ValueError:
                    data = None
                pages = _pages(data)
            if pages is not None:
                kept = 0
                for i, p in enumerate(pages):
                    content = p.get("content")
                    if not isinstance(content, str) or len(content) < LARGE:
                        t.chars += len(content) if isinstance(content, str) else 0
                        continue
                    t.items += 1
                    if fast and (t.chars + len(content) > SPILL_AFTER or kept >= PAGES_PER_CALL):
                        path = _spill(content, str(tool_call_id), f"-{i}")
                        if path:
                            p["content"] = _short(content, path)
                            t.chars += len(p["content"])
                            changed = True
                            continue
                    kept += 1
                    t.chars += len(content)
            else:
                big = len(result) >= LARGE
                if big:
                    t.items += 1
                if big and fast and t.chars + len(result) > SPILL_AFTER:
                    path = _spill(result, str(tool_call_id))
                    if path:
                        out, changed = _short(result, path), True
                t.chars += len(out)
            note = _note(t)
        if data is not None and (changed or note):
            if note:
                data["vixi_note"] = note
            return json.dumps(data, ensure_ascii=False)
        if note:
            return _with_note(out, note)
        return out if changed else None
    except Exception:  # noqa: BLE001 - a guard never breaks a tool result
        log.debug("context guard failed", exc_info=True)
        return None

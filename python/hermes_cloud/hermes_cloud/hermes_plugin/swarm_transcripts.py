"""Transcripts of helpers whose loop runs on another computer, kept by the primary (docs/SWARM.md §14.3; shared interface 4).

A remote helper has no session in the gateway's state.db (its loop runs in ``helper_host.py`` on the host, with no session
DB), so ``GET members/<mid>/transcript`` had nothing to show. The gateway's remote child (``remote_child.py``) rebuilds the
conversation from the replayed host events (goal, streamed text, tool calls and results, then the host's final
``messages_tail``) and appends it here; the sidecar's transcript route reads it.

File ``$HERMES_HOME/swarm/<run>/<member>.transcript.jsonl``: one message per line,
``{"idx", "role", "content", "tool_calls"?, "tool_call_id"?, "name"?, "timestamp"}``. ``idx`` is 1, 2, 3 ... per member,
monotonic and never reused (the read cursor). The last ``KEEP`` (500) are kept: once the file holds ``COMPACT_AT``
lines it is rewritten with the newest ``KEEP`` (tmp + rename: a reader sees the old or the new file, never a mix).

Cost: append-only, one write per batch (the caller batches; text is coalesced into one assistant message per turn, never
a write per delta), no fsync (a crash loses at most the last unwritten batch, and the host's final messages are merged
again when the helper ends). One writer per member (its gateway thread); readers skip a half-written last line.
Stdlib only: imported by the gateway plugin and by the sidecar.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
from pathlib import Path
from typing import Any

KEEP = 500
COMPACT_AT = KEEP + KEEP // 2
CONTENT_MAX = 32_000          # one message's text (an assistant turn, a user message)
TOOL_RESULT_MAX = 8_000       # one tool result (the full output stays on the helper's computer)
ARGS_MAX = 4_000              # one tool call's JSON arguments
ROLES = frozenset({"user", "assistant", "tool", "system"})

_SAFE = re.compile(r"[^A-Za-z0-9._-]+")
_IDX = re.compile(r'^\{"idx":\s*(\d+)')
_LOCK = threading.Lock()
_STATE: dict[str, list[int]] = {}     # path -> [last idx, lines in the file] (this process's writes)
_PATH_LOCKS: dict[str, threading.Lock] = {}


def path_for(run_id: str, member_id: str, *, home: str | os.PathLike[str] | None = None) -> Path:
    base = Path(home or os.environ.get("HERMES_HOME") or "/opt/data")
    return base / "swarm" / (_SAFE.sub("_", str(run_id)) or "_") / f"{_SAFE.sub('_', str(member_id)) or '_'}.transcript.jsonl"


def _clip(text: str, n: int) -> str:
    return text if len(text) <= n else text[: n - 1] + "…"


def _text(content: Any, n: int) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return _clip(content, n)
    if isinstance(content, list):      # multimodal parts: keep the text, name the rest
        parts = []
        for p in content:
            if isinstance(p, dict):
                parts.append(str(p.get("text") or "") if p.get("type") in (None, "text", "input_text", "output_text")
                             else f"[{p.get('type')}]")
            elif isinstance(p, str):
                parts.append(p)
        return _clip("".join(parts), n)
    try:
        return _clip(json.dumps(content, ensure_ascii=False, default=str), n)
    except (TypeError, ValueError):
        return _clip(str(content), n)


def _calls(raw: Any) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for tc in raw if isinstance(raw, list) else []:
        if not isinstance(tc, dict):
            continue
        fn = tc.get("function") if isinstance(tc.get("function"), dict) else {}
        args = fn.get("arguments", tc.get("arguments"))
        if not isinstance(args, str):
            try:
                args = json.dumps(args if args is not None else {}, ensure_ascii=False, default=str)
            except (TypeError, ValueError):
                args = str(args)
        out.append({"id": str(tc.get("id") or ""), "type": "function",
                    "function": {"name": str(fn.get("name") or tc.get("name") or ""), "arguments": _clip(args, ARGS_MAX)}})
    return out


def normalize(m: Any, now: float | None = None) -> dict[str, Any] | None:
    """One message in the stored shape (without ``idx``), or None when it is not a message."""
    if not isinstance(m, dict):
        return None
    role = str(m.get("role") or "")
    if role not in ROLES:
        return None
    out: dict[str, Any] = {"role": role,
                           "content": _text(m.get("content"), TOOL_RESULT_MAX if role == "tool" else CONTENT_MAX)}
    calls = _calls(m.get("tool_calls"))
    if calls:
        out["tool_calls"] = calls
    if m.get("tool_call_id"):
        out["tool_call_id"] = str(m["tool_call_id"])[:128]
    if role == "assistant" and isinstance(m.get("reasoning"), str) and m["reasoning"].strip():
        out["reasoning"] = _clip(m["reasoning"].strip(), CONTENT_MAX)   # shown by the chat's visibility modes (thinking)
    name = m.get("name") or m.get("tool_name")
    if name:
        out["name"] = str(name)[:128]
    ts = m.get("timestamp")
    out["timestamp"] = float(ts) if isinstance(ts, (int, float)) and not isinstance(ts, bool) else (now or time.time())
    return out


def live_path(run_id: str, member_id: str, *, home: str | os.PathLike[str] | None = None) -> Path:
    return path_for(run_id, member_id, home=home).with_name(path_for(run_id, member_id, home=home).name.replace(".transcript.jsonl", ".live.txt"))


def write_live(run_id: str, member_id: str, text: str, *, home: str | os.PathLike[str] | None = None) -> None:
    """The reply a member is writing right now (not a message yet); empty text removes it. Replaced whole (tmp + rename)."""
    try:
        p = live_path(run_id, member_id, home=home)
        if not text:
            p.unlink(missing_ok=True)
            return
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_name(p.name + ".tmp")
        tmp.write_text(text[-CONTENT_MAX:], encoding="utf-8")
        os.replace(tmp, p)
    except OSError:
        pass


def read_live(run_id: str, member_id: str, *, home: str | os.PathLike[str] | None = None) -> str:
    try:
        return live_path(run_id, member_id, home=home).read_text(encoding="utf-8")
    except OSError:
        return ""


def _scan(path: Path) -> list[int]:
    """[last idx, lines] of a file this process has not written yet."""
    try:
        with open(path, "rb") as f:
            lines = f.read().splitlines()
    except OSError:
        return [0, 0]
    last = 0
    for ln in lines:
        mm = _IDX.match(ln.decode("utf-8", "replace"))
        if mm:
            last = max(last, int(mm.group(1)))
    return [last, len(lines)]


def _lock_for(key: str) -> threading.Lock:
    with _LOCK:
        lk = _PATH_LOCKS.get(key)
        if lk is None:
            lk = _PATH_LOCKS[key] = threading.Lock()
        return lk


def append(run_id: str, member_id: str, messages: list[dict[str, Any]], *,
           home: str | os.PathLike[str] | None = None) -> list[dict[str, Any]]:
    """Append ``messages`` (one write); returns them as stored (with ``idx``). Fail-soft: [] when nothing was written."""
    if not run_id or not member_id:
        return []
    now = time.time()
    rows = [r for r in (normalize(m, now) for m in messages or []) if r is not None]
    if not rows:
        return []
    path = path_for(run_id, member_id, home=home)
    key = str(path)
    with _lock_for(key):
        try:
            st = _STATE.get(key)
            if st is None or not path.exists():
                st = _STATE[key] = _scan(path)
            out = []
            for r in rows:
                st[0] += 1
                out.append({"idx": st[0], **r})
            data = "".join(json.dumps(r, ensure_ascii=False, separators=(",", ":"), default=str) + "\n" for r in out)
            path.parent.mkdir(parents=True, exist_ok=True)
            with open(path, "a", encoding="utf-8") as f:
                f.write(data)
            st[1] += len(out)
            if st[1] >= COMPACT_AT:
                st[1] = _compact(path)
            return out
        except OSError:
            _STATE.pop(key, None)   # re-scan next time
            return []


def _compact(path: Path) -> int:
    with open(path, "rb") as f:
        lines = [ln for ln in f.read().splitlines() if _IDX.match(ln.decode("utf-8", "replace"))]
    keep = lines[-KEEP:]
    tmp = path.with_name(path.name + ".tmp")
    with open(tmp, "wb") as f:
        f.write(b"".join(ln + b"\n" for ln in keep))
    os.replace(tmp, path)
    return len(keep)


def read(run_id: str, member_id: str, *, after: int | None = None,
         home: str | os.PathLike[str] | None = None) -> tuple[list[dict[str, Any]], int, bool]:
    """``(messages, cursor, truncated)``: the messages after ``after`` (all kept ones when None; at most ``KEEP``, the
    newest), ``cursor`` = the last ``idx`` returned (else ``after``, or 0), ``truncated`` = older messages the reader has
    not seen were dropped (the 500 cap, or a gap after its cursor)."""
    cur = int(after or 0)
    try:
        with open(path_for(run_id, member_id, home=home), "rb") as f:
            raw = f.read().splitlines()
    except OSError:
        return [], cur, False
    first: int | None = None
    picked: list[tuple[int, bytes]] = []
    for ln in raw:
        mm = _IDX.match(ln[:32].decode("utf-8", "replace"))
        if not mm:
            continue
        i = int(mm.group(1))
        if first is None or i < first:
            first = i
        if i > cur:
            picked.append((i, ln))
    out: list[dict[str, Any]] = []
    for i, ln in picked:
        try:
            m = json.loads(ln)
        except ValueError:
            continue          # a half-written last line: the next read gets it
        if isinstance(m, dict):
            out.append(m)
    out.sort(key=lambda m: m.get("idx") or 0)
    truncated = first is not None and first > cur + 1
    if len(out) > KEEP:
        out, truncated = out[-KEEP:], True
    return out, (int(out[-1]["idx"]) if out else cur), truncated

"""History reads carry a preview of each tool result, not the whole output (sf3-hist, 2026-11-27).

A 400-step chat's ``GET /api/sessions/:id/messages`` was ~5 MB raw because every tool output came back in full. The
apps show a step's output only when it is opened, so the tunnel's json filter shrinks ``role: "tool"`` rows on that read:

* the content keeps its shape: a JSON result stays valid JSON with every key (``ok``, ``error``, ``exit_code``,
  ``screenshot_file``...); only its long strings are cut, each on a line boundary. Plain text is cut to about
  ``PREVIEW_BYTES`` on a line boundary. Multimodal parts keep their images; their text parts are cut the same way.
* a shrunk row gets ``vixi_output: {"bytes": <full size>, "truncated": true}``. Old clients ignore the key and show
  the preview; new ones fetch the whole output when the step is opened:
  ``GET /hermes-cloud/sessions/:sid/tool-output/:messageId`` (``sid`` = the row's own ``session_id``), read straight
  from ``state.db`` (read-only).

Only the display read changes: the stored transcript, the model's context and every in-instance reader (they call the
gateway directly, not through the tunnel) see the full rows. Live ``tool.completed`` events are untouched.
"""
from __future__ import annotations

import json
import re
import sqlite3
from pathlib import Path
from typing import Any, Callable

#: About this much of a tool output is shown before the step is opened.
PREVIEW_BYTES = 2048
#: A row up to this size is sent whole (cutting it would save little and cost a round trip on open).
KEEP_BYTES = 3072
MESSAGES_PATH = re.compile(r"^/api/sessions/([^/]+)/messages$")
#: Stored list/dict contents carry this prefix in ``state.db`` (upstream ``SessionDB._CONTENT_JSON_PREFIX``).
CONTENT_JSON_PREFIX = "\x00json:"


def _size(v: Any) -> int:
    if isinstance(v, str):
        return len(v.encode("utf-8"))
    return len(json.dumps(v, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def cut_text(text: str, limit: int = PREVIEW_BYTES) -> str:
    """The first ``limit`` bytes of ``text``, ended at the last line break when there is one past a quarter of it."""
    raw = text.encode("utf-8")
    if len(raw) <= limit:
        return text
    head = raw[:limit].decode("utf-8", errors="ignore")
    nl = head.rfind("\n")
    return head[:nl + 1] if nl >= len(head) // 4 else head


def _shrink_strings(v: Any, cap: int) -> Any:
    if isinstance(v, str):
        return cut_text(v, cap) if len(v) > cap else v   # len(str) <= bytes: cheap pre-check
    if isinstance(v, list):
        return [_shrink_strings(x, cap) for x in v]
    if isinstance(v, dict):
        return {k: _shrink_strings(x, cap) for k, x in v.items()}
    return v


def _shrink_json(value: Any, limit: int) -> Any | None:
    """``value`` with its long strings cut until it serializes to about ``limit`` bytes; None when strings are not the bulk."""
    for cap in (limit, limit // 2, limit // 4, 256, 128):
        out = _shrink_strings(value, cap)
        if _size(out) <= limit * 2:
            return out
    return None


def _image_part(p: Any) -> bool:
    return isinstance(p, dict) and p.get("type") in ("image_url", "image", "input_image")


def preview_content(content: Any, limit: int = PREVIEW_BYTES) -> tuple[Any, int] | None:
    """``(preview, full_bytes)`` for a tool row's content worth cutting, else None (sent as it is)."""
    if isinstance(content, str):
        full = _size(content)
        if full <= KEEP_BYTES:
            return None
        t = content.strip()
        if t[:1] in ("{", "["):
            try:
                parsed = json.loads(t)
            except ValueError:
                parsed = None
            if isinstance(parsed, (dict, list)):
                small = _shrink_json(parsed, limit)
                if small is not None:
                    return json.dumps(small, ensure_ascii=False), full
        return cut_text(content, limit), full
    if isinstance(content, list):
        text_bytes = sum(_size(p) for p in content if not _image_part(p))
        if text_bytes <= KEEP_BYTES:
            return None   # the bulk is images (or nothing): the step shows them as before
        out: list[Any] = []
        for p in content:
            if isinstance(p, str):
                out.append(cut_text(p, limit))
            elif isinstance(p, dict) and isinstance(p.get("text"), str) and not _image_part(p):
                cut = preview_content(p["text"], limit)
                out.append({**p, "text": cut[0]} if cut else p)
            else:
                out.append(p)
        return out, _size(content)
    return None


def preview_rows(rows: list[Any], limit: int = PREVIEW_BYTES) -> list[Any]:
    """Tool rows shrunk to their preview (in place; also returned). Pure."""
    for row in rows:
        if not isinstance(row, dict) or row.get("role") != "tool":
            continue
        cut = preview_content(row.get("content"), limit)
        if cut is None:
            continue
        row["content"], full = cut
        row["vixi_output"] = {"bytes": full, "truncated": True}
    return rows


def messages_filter(method: str, path: str) -> Callable[[bytes], bytes] | None:
    """Tunnel hook: ``GET /api/sessions/:id/messages`` answers with tool previews. ``?full_output=1`` opts out."""
    if method.upper() != "GET":
        return None
    p, _, q = path.partition("?")
    if not MESSAGES_PATH.match(p.rstrip("/")) or re.search(r"(?:^|&)full_output=(?:1|true)(?:&|$)", q):
        return None

    def apply(raw: bytes) -> bytes:
        data = json.loads(raw)
        rows = data if isinstance(data, list) else next(
            (data[k] for k in ("data", "messages", "items") if isinstance(data, dict) and isinstance(data.get(k), list)), None)
        if not rows or not any(isinstance(r, dict) and r.get("role") == "tool" for r in rows):
            return raw
        preview_rows(rows)
        return json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
    return apply


def chain(*filters: Callable[[str, str], Callable[[bytes], bytes] | None]) -> Callable[[str, str], Callable[[bytes], bytes] | None]:
    """Several json filters as one: each applies to the previous one's output."""
    def pick(method: str, path: str) -> Callable[[bytes], bytes] | None:
        fs = [f for f in (flt(method, path) for flt in filters) if f]
        if not fs:
            return None

        def apply(raw: bytes) -> bytes:
            for f in fs:
                raw = f(raw)
            return raw
        return apply
    return pick


def full_output(state_db: Path, session_id: str, message_id: str) -> dict[str, Any] | None:
    """One tool row's whole output: ``{id, session_id, tool_call_id, content, bytes}``; None when it is not a tool row
    of that session (or the store is not there)."""
    try:
        mid = int(message_id)
    except (TypeError, ValueError):
        return None
    if not state_db.exists():
        return None
    conn = sqlite3.connect(f"file:{state_db}?mode=ro", uri=True, timeout=2.0)
    try:
        conn.execute("PRAGMA busy_timeout=2000")
        row = conn.execute("SELECT session_id, role, content, tool_call_id FROM messages WHERE id = ?", (mid,)).fetchone()
    finally:
        conn.close()
    if not row or row[0] != session_id or row[1] != "tool":
        return None
    content: Any = row[2]
    if isinstance(content, bytes):
        content = content.decode("utf-8", errors="replace")
    if isinstance(content, str) and content.startswith(CONTENT_JSON_PREFIX):
        try:
            content = json.loads(content[len(CONTENT_JSON_PREFIX):])
        except ValueError:
            pass
    return {"id": mid, "session_id": session_id, "tool_call_id": row[3], "content": content,
            "bytes": _size(content if content is not None else "")}

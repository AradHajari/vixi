"""Instance half of "Download your data" (control services/account-export.ts): ``GET /hermes-cloud/account/export``.

A zip built in memory:
  chats/<started>-<slug>-<id>.json   session row + messages (role, content, timestamp, tool name)
  chats/<started>-<slug>-<id>.md     the same chat as a readable transcript
  memory/memory.md, memory/memory.json   the memory tree (Knowledge.export)
  skills/learned/*.md                 skills Vixi learned with the user
  files/index.json                    workspace files (path, size, mtime); the bytes stay on the instance
Chats are added newest first up to MAX_UNCOMPRESSED bytes; any that do not fit are named in TRUNCATED.txt
(and chats/not_included.json) so the person knows exactly which ones to open in the app. ``state.db`` is opened read-only.
"""
from __future__ import annotations

import io
import json
import logging
import re
import sqlite3
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

MAX_UNCOMPRESSED = 200 * 1024 * 1024
MAX_INDEXED_FILES = 50_000


def _ro_connect(path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=2.0)
    try:
        conn.execute("PRAGMA busy_timeout=2000")
        conn.row_factory = sqlite3.Row
    except Exception:
        conn.close()
        raise
    return conn


def _iso(ts: Any) -> str | None:
    try:
        v = float(ts)
    except (TypeError, ValueError):
        return str(ts) if ts else None
    if v > 1e12:
        v /= 1000.0
    return datetime.fromtimestamp(v, tz=timezone.utc).isoformat().replace("+00:00", "Z")


def _slug(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")[:40]
    return s or "chat"


def _cols(conn: sqlite3.Connection, table: str) -> set[str]:
    return {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}


def _chats(state_db: Path):
    """Yields (session dict, [message dicts]) newest first. Columns are read if present (Hermes adds some over time)."""
    if not state_db.exists():
        return
    conn = _ro_connect(state_db)
    try:
        scols = _cols(conn, "sessions")
        mcols = _cols(conn, "messages")
        if not scols or not mcols:
            return
        want_s = [c for c in ("id", "title", "source", "model", "started_at", "ended_at") if c in scols]
        order = "started_at DESC" if "started_at" in scols else "rowid DESC"
        want_m = [c for c in ("role", "content", "timestamp", "tool_name", "tool_calls") if c in mcols]
        morder = "id" if "id" in mcols else "rowid"
        for srow in conn.execute(f"SELECT {', '.join(want_s)} FROM sessions ORDER BY {order}").fetchall():
            s = dict(srow)
            msgs = [dict(m) for m in conn.execute(
                f"SELECT {', '.join(want_m)} FROM messages WHERE session_id = ? ORDER BY {morder}", (s["id"],)).fetchall()]
            yield s, msgs
    finally:
        conn.close()


def _transcript(s: dict, msgs: list[dict]) -> str:
    title = s.get("title") or "Chat"
    lines = [f"# {title}", "", f"Started {_iso(s.get('started_at')) or 'unknown'}", ""]
    for m in msgs:
        role = m.get("role") or "?"
        who = {"user": "You", "assistant": "Vixi", "tool": f"Tool {m.get('tool_name') or ''}".strip(), "system": "System"}.get(role, role)
        when = _iso(m.get("timestamp"))
        lines.append(f"**{who}**" + (f" ({when})" if when else ""))
        lines.append("")
        lines.append(str(m.get("content") or "").rstrip())
        lines.append("")
    return "\n".join(lines) + "\n"


def _files_index(home: Path) -> list[dict]:
    root = home / "workspaces"
    out: list[dict] = []
    if not root.is_dir():
        return out
    for p in sorted(root.rglob("*")):
        if len(out) >= MAX_INDEXED_FILES:
            break
        try:
            if p.is_file() and not p.is_symlink():
                st = p.stat()
                out.append({"path": str(p.relative_to(root)), "size": st.st_size, "modified": _iso(st.st_mtime)})
        except OSError:
            continue
    return out


def _truncated_note(skipped: list[dict]) -> str:
    lines = [f"Your chats are larger than one download can hold ({MAX_UNCOMPRESSED // (1024 * 1024)} MB), so the newest ones "
             f"are included and these {len(skipped)} are not. They are all still in Vixi AI: open one from your chat list "
             "to read it there. chats/not_included.json has the same list.", ""]
    for c in skipped:
        lines.append(f"- {(c.get('started_at') or 'unknown date')[:10]}  {c['title']}  ({c['messages']} messages)")
    return "\n".join(lines) + "\n"


def export_account(home: Path, knowledge: Any | None) -> bytes:
    """The zip described in the module docstring."""
    buf = io.BytesIO()
    used = 0
    skipped: list[dict] = []
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        try:
            for s, msgs in _chats(home / "state.db"):
                started = (_iso(s.get("started_at")) or "unknown")[:10]
                name = f"chats/{started}-{_slug(s.get('title') or (msgs[0].get('content') if msgs else '') or '')}-{_slug(str(s.get('id')))[:24]}"
                record = {"session": {**s, "started_at": _iso(s.get("started_at")), "ended_at": _iso(s.get("ended_at"))},
                          "messages": [{**m, "timestamp": _iso(m.get("timestamp"))} for m in msgs]}
                body = json.dumps(record, ensure_ascii=False, indent=1).encode()
                md = _transcript(s, msgs).encode()
                if used + len(body) + len(md) > MAX_UNCOMPRESSED:
                    # Keep going: a smaller, older chat may still fit. The skipped ones are listed below.
                    skipped.append({"id": s.get("id"), "title": s.get("title") or "Untitled chat",
                                    "started_at": _iso(s.get("started_at")), "messages": len(msgs)})
                    continue
                used += len(body) + len(md)
                z.writestr(f"{name}.json", body)
                z.writestr(f"{name}.md", md)
        except sqlite3.Error as exc:
            log.warning("account export: chats unreadable: %s", exc)
            z.writestr("chats/NOT_INCLUDED.txt", f"Your chats couldn't be read this time ({exc}). Try again later.\n")
        if knowledge is not None:
            try:
                _, md_bytes, _ = knowledge.export("md")
                _, js_bytes, _ = knowledge.export("json")
                z.writestr("memory/memory.md", md_bytes)
                z.writestr("memory/memory.json", js_bytes)
                for sk in json.loads(js_bytes).get("skills", []):
                    z.writestr(f"skills/learned/{_slug(sk.get('path', 'skill').replace('/', '-'))}.md", sk.get("text", ""))
            except Exception as exc:  # noqa: BLE001 - one section failing must not lose the rest
                log.warning("account export: memory unreadable: %s", exc)
                z.writestr("memory/NOT_INCLUDED.txt", "Memory couldn't be read this time. Try again later.\n")
        z.writestr("files/index.json", json.dumps(_files_index(home), ensure_ascii=False, indent=1))
        if skipped:
            z.writestr("chats/not_included.json", json.dumps(skipped, ensure_ascii=False, indent=1))
            z.writestr("TRUNCATED.txt", _truncated_note(skipped))
    return buf.getvalue()


def handle(home: Path, knowledge: Any | None) -> tuple[int, dict[str, str], bytes]:
    body = export_account(home, knowledge)
    day = datetime.now(timezone.utc).date().isoformat()
    return 200, {"content-type": "application/zip", "content-disposition": f'attachment; filename="vixi-chats-{day}.zip"',
                 "cache-control": "private, no-store"}, body

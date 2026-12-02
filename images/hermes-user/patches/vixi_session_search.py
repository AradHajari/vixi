"""Full-text search of past chats for the app's sidebar: ``GET /api/sessions/search?q=&limit=`` (patch p11).

Installed at gateway/platforms/vixi_session_search.py. Upstream indexes every message in SQLite FTS5 (hermes_state_fts.py)
and searches it with ``SessionDB.search_messages`` (FTS5 with its own query sanitising, the CJK/trigram routes and
the LIKE fallback while the index rebuilds); the ``session_search`` tool and the dashboard's ``/api/sessions/search``
both stand on it. The dashboard route lives in the FastAPI web server, which the instance does not run, so this is
the same recipe on the API server the app already talks to: upstream's search, the dashboard's prefix wildcards,
one row per chat (a compression rotation resolves to the live tip, as the dashboard does), hidden sources left out
like the tool does, then title matches to fill the remaining slots. Read only; no SQL of its own.

Answer: ``{"results": [{"session_id", "title", "snippet", "role", "source", "last_active"}]}``; ``snippet`` keeps
upstream's ``>>>``/``<<<`` match markers so the client can highlight the hit.
"""
from __future__ import annotations

import asyncio
import logging
import re
from typing import Any

logger = logging.getLogger(__name__)

MAX_LIMIT = 50
#: Sources the session_search tool hides (tools/session_search_tool._HIDDEN_SESSION_SOURCES): not the user's chats.
HIDDEN_SOURCES = ("kanban", "subagent", "tool")
SEARCH_FIELDS = ("session_id", "role", "snippet", "source", "timestamp")


def prefix_query(q: str) -> str:
    """``nimb`` -> ``nimb*`` so a half-typed word matches (the dashboard's rule); phrases and wildcards stay."""
    return " ".join(tok if tok.startswith('"') or tok.endswith("*") else tok + "*"
                    for tok in re.findall(r'"[^"]*"|\S+', q.strip()))


def search(db: Any, q: str, limit: int = 20) -> list[dict[str, Any]]:
    """Matching chats, best first, one row each (blocking: run it off the event loop)."""
    q = (q or "").strip()
    if not q:
        return []
    limit = max(1, min(int(limit or 20), MAX_LIMIT))
    seen: dict[str, dict[str, Any]] = {}

    def tip(sid: str) -> str:
        try:
            return db.get_compression_tip(sid) or sid
        except Exception:  # noqa: BLE001 - an odd row: keep the matched id
            return sid

    def add(raw_sid: Any, snippet: str, role: Any, source: Any, at: Any) -> None:
        if not raw_sid or len(seen) >= limit:
            return
        sid = tip(str(raw_sid))
        if sid in seen:
            return
        try:
            row = db.get_session(sid) or {}
        except Exception:  # noqa: BLE001
            row = {}
        if row.get("source") in HIDDEN_SOURCES or (source in HIDDEN_SOURCES):
            return
        seen[sid] = {"session_id": sid, "title": row.get("title") or None, "snippet": snippet or "",
                     "role": role if role in ("user", "assistant") else None, "source": row.get("source") or source,
                     "last_active": row.get("last_active") or row.get("started_at") or at}

    matches = db.search_messages(query=prefix_query(q), role_filter=["user", "assistant"],
                                 exclude_sources=list(HIDDEN_SOURCES), limit=max(limit * 5, 50),
                                 fields=SEARCH_FIELDS)
    for m in matches or []:
        add(m.get("session_id"), m.get("snippet") or "", m.get("role"), m.get("source"), m.get("timestamp"))
    if len(seen) < limit:  # the index covers messages only: a word that lives in a title alone
        try:
            rows = db.list_sessions_rich(search_query=q, order_by_last_active=True, limit=limit,
                                         exclude_sources=list(HIDDEN_SOURCES))
        except Exception:  # noqa: BLE001 - best effort, like the dashboard's title lane
            rows = []
        for row in rows or []:
            add(row.get("id"), (row.get("preview") or "").strip(), None, row.get("source"), row.get("last_active"))
    return list(seen.values())


def handler(adapter: Any):
    """The aiohttp handler bound to the API server adapter (its auth and session-db helpers)."""
    from aiohttp import web

    async def handle(request: "web.Request") -> "web.Response":
        auth_err = adapter._check_auth(request)
        if auth_err:
            return auth_err
        from gateway.platforms.vixi_events import adapter_db
        db = await adapter_db(adapter)
        if db is None:
            return adapter._session_db_unavailable()
        q = (request.query.get("q") or "")[:200]
        try:
            limit = int(request.query.get("limit") or 20)
        except ValueError:
            limit = 20
        try:
            results = await asyncio.to_thread(search, db, q, limit)
        except Exception:  # noqa: BLE001 - a broken index answers "nothing found", never a 500 in the sidebar
            logger.warning("vixi session search failed", exc_info=True)
            results = []
        return web.json_response({"results": results})

    return handle

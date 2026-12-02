"""Edit an earlier message / branch a chat from it, for the API server's sessions (patch p12).

Installed at gateway/platforms/vixi_session_edit.py by images/hermes-user/patches. Upstream v0.23 has ``/rewind`` for its
own canonical (TUI/Desktop) sessions: pick an earlier prompt, then either cut the chat back to just before it and send the
edited text (``session.mutate rewind``), or fork a NEW session holding everything before it with the prompt prefilled
(``session.mutate branch``); the original is never touched by a fork. Its API server has no such route: only
``POST /api/sessions/{id}/fork`` (the whole history, CLI ``/branch`` semantics) and no fork-at-a-message. These two routes
give the API server's sessions the same two operations with upstream's own primitives:

``POST /api/sessions/{id}/rewind {"message_id": <row id>}``
    ``SessionDB.rewind_user_turn``: the user turn that row starts and everything after it are soft-deleted (``active=0``,
    recoverable; the ``/undo`` and ``/retry`` implementation). Refused while the chat runs (409 ``run_active``, and
    upstream's own turn-lease guard). The client then sends the edited text as an ordinary turn.

``POST /api/sessions/{id}/branch {"message_id": <row id>, "title"?: str, "through"?: true}``
    upstream's ``_handle_fork_session`` (same request: it reads ``title``/``id`` from the body), then
    ``rewind_user_turn`` on the CHILD at the same user turn: the new chat holds everything before that message. The fork
    stamps the source ``ended_at``/``end_reason='branched'`` (the CLI switches to the child); in Vixi both chats stay in
    use, so a source that was open is reopened (``reopen_session``): it is left exactly as it was. The child keeps
    upstream's ``_branched_from`` marker and lineage title ("Trip #2").
    ``through: true`` (Fork chat from here, under an answer): the branch holds that message's whole turn, its answer
    included, and nothing after it (the last turn: the whole chat); ``text`` is then empty (nothing to prefill).

Both answer ``text`` (the picked prompt, for the composer) and ``target_timestamp`` (when that message was stored: the
sidecar drops what it keeps about the turns that were cut, run outcomes and swarm runs, from that time on).
"""
from __future__ import annotations

import asyncio
import json
from typing import Any

from aiohttp import web


def _err(status: int, code: str, message: str) -> web.Response:
    return web.json_response({"error": {"message": message, "type": "invalid_request_error", "param": None, "code": code}},
                             status=status)


def _turn_ordinal(db: Any, session_id: str, message_id: int) -> tuple[int, dict[str, Any], int] | None:
    """(user-turn ordinal, stored row, number of user turns) of an active user row, on the same projection ``rewind_user_turn`` addresses
    (repaired alternation: a stored ``user;user`` pair is one turn that keeps the first row's identity), else None."""
    from session_rules.turns import user_originated_turn_view
    row = next((m for m in db.get_messages(session_id) if m.get("id") == message_id), None)
    if row is None or row.get("role") != "user":
        return None
    durable = db.get_messages_as_conversation(session_id, include_row_ids=True, repair_alternation=True)
    ids = [m.get("_row_id") for m in durable if user_originated_turn_view(m) is not None]
    ordinal = max((i for i, rid in enumerate(ids) if isinstance(rid, int) and rid <= message_id), default=None)
    return (ordinal, row, len(ids)) if ordinal is not None else None


async def _target(adapter: Any, request: web.Request) -> tuple[Any, str, dict[str, Any], tuple[int, dict[str, Any], int]] | web.Response:
    err = adapter._check_auth(request)
    if err is not None:
        return err
    session_id = request.match_info["session_id"]
    _session, err = await adapter._get_existing_session_or_404(session_id)
    if err is not None:
        return err
    body, err = await adapter._read_json_body(request)
    if err is not None:
        return err
    message_id = body.get("message_id")
    if type(message_id) is not int or message_id <= 0:
        return _err(400, "invalid", "message_id must be the stored id of one of your messages")
    from gateway.platforms.vixi_events import adapter_db
    db = await adapter_db(adapter)
    if db is None:
        return adapter._session_db_unavailable()
    hit = await asyncio.to_thread(_turn_ordinal, db, session_id, message_id)
    if hit is None:
        return _err(409, "not_rewindable", "That message can no longer be changed in this chat.")
    return db, session_id, body, hit


def _text(content: Any) -> str:
    from session_rules.turns import flatten_message_text
    return flatten_message_text(content) if not isinstance(content, str) else content


async def handle_rewind(adapter: Any, request: web.Request) -> web.Response:
    got = await _target(adapter, request)
    if isinstance(got, web.Response):
        return got
    db, session_id, _body, (ordinal, row, _n) = got
    from gateway.platforms import vixi_events
    if vixi_events.active_run(adapter, session_id) is not None:
        return _err(409, "run_active", "Vixi is still working in this chat; stop it before changing an earlier message.")
    from persistence.conversation.messages import RewindTargetUnavailable
    try:
        out = await asyncio.to_thread(db.rewind_user_turn, session_id, ordinal)
    except RewindTargetUnavailable:
        return _err(409, "not_rewindable", "That message can no longer be changed in this chat.")
    except Exception as exc:  # noqa: BLE001 - upstream's turn lease ("live turn") or a history race: retry later
        return _err(409, "run_active", f"The chat changed while rewinding ({type(exc).__name__}). Try again.")
    return web.json_response({
        "object": "vixi.session.rewind", "session_id": session_id, "rewound_count": out.rewound_count,
        "text": out.live_text or _text(row.get("content")), "target_timestamp": row.get("timestamp")})


async def handle_branch(adapter: Any, request: web.Request) -> web.Response:
    got = await _target(adapter, request)
    if isinstance(got, web.Response):
        return got
    db, session_id, body, (ordinal, row, turns) = got
    through = body.get("through") is True
    source = await asyncio.to_thread(db.get_session, session_id) or {}
    was_open = source.get("ended_at") is None
    forked = await adapter._handle_fork_session(request)   # upstream's fork: same request, same body
    if forked.status != 201:
        return forked
    payload = json.loads(forked.body)
    child = (payload.get("session") or {}).get("id")
    try:
        if was_open:
            await asyncio.to_thread(db.reopen_session, session_id)
        # `through`: the branch keeps the turn that message starts, answer included (cut at the NEXT user turn; the last turn
        # has no next one, so the whole copy is kept). Otherwise: everything before the message (the older clients).
        cut = ordinal + 1 if through else ordinal
        if cut < turns:
            await asyncio.to_thread(db.rewind_user_turn, child, cut)
    except Exception as exc:  # noqa: BLE001 - never leave a full copy behind as if it were the branch
        await asyncio.to_thread(db.delete_session, child)
        return _err(409, "not_rewindable", f"Could not branch from that message ({type(exc).__name__}).")
    fork = await asyncio.to_thread(db.get_session, child) or {"id": child, "parent_session_id": session_id}
    return web.json_response({
        "object": "hermes.session", "session": adapter._session_response(fork), "source_session_id": session_id,
        "text": "" if through else _text(row.get("content")), "target_timestamp": row.get("timestamp")}, status=201)


def routes(adapter: Any) -> list[tuple[str, str, Any]]:
    """Rows for ``APIServerAdapter._http_route_table`` (p12)."""
    async def rewind(request: web.Request) -> web.Response:
        return await handle_rewind(adapter, request)

    async def branch(request: web.Request) -> web.Response:
        return await handle_branch(adapter, request)
    return [("POST", "/api/sessions/{session_id}/rewind", rewind),
            ("POST", "/api/sessions/{session_id}/branch", branch)]

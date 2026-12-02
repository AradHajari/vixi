"""``/model reset`` over the session API (image patch p13; copied to ``gateway/platforms/vixi_model_lock.py``).

Upstream's ``POST /api/sessions/{id}/model`` (``_handle_session_model_lock``) pins a chat to a model (the Browser/API
client model lock, persisted in the session's ``model_config.browser_model_lock``), but an API client cannot take the pin
off again: only the ``/model reset`` slash command of the messaging gateway can, for its own override tier. The Vixi app's
per-chat model picker needs "Default" (docs/SWARM.md §4, sidecar ``model_choice.py``), so p13 accepts ``{"reset": true}``
on the same route and runs this: exactly what ``/model reset`` does to the store (``SessionDB.update_session_model`` with
the configured default model, which drops the Browser lock; lineage markers and the transcript are kept). The next turn
then resolves the configured default (config.yaml ``model.default``) again.

Upstream PR: "api_server: POST /api/sessions/{id}/model {reset: true} clears the session model lock".
"""
from __future__ import annotations

import asyncio
import logging
from typing import Any

logger = logging.getLogger(__name__)


async def reset_session_model(adapter: Any, session_id: str) -> Any:
    from aiohttp import web
    from gateway.run import _resolve_gateway_model

    from gateway.platforms.vixi_events import adapter_db
    db = await adapter_db(adapter)
    if db is None:
        return adapter._session_db_unavailable()
    try:
        default = await asyncio.to_thread(_resolve_gateway_model) or ""
    except Exception:  # noqa: BLE001 - an unreadable config still clears the lock; the turn resolves the default itself
        logger.warning("vixi model reset: could not read the default model", exc_info=True)
        default = ""
    try:
        await asyncio.to_thread(db.update_session_model, session_id, default)
    except Exception:  # noqa: BLE001
        logger.warning("vixi model reset failed for %s", session_id, exc_info=True)
        return web.json_response({"error": {"message": "Could not clear the session model lock",
                                            "code": "model_lock_persistence_failed"}}, status=500)
    return web.json_response({
        "object": "hermes.session.model_lock", "session_id": session_id, "reset": True,
        "runtime": {"model": default, "provider": "", "route_source": "global", "model_lock": "cleared"}})

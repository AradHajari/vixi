"""``/api/plugins/vixi-cloud/*``: the owner's computer relay on a Vixi Cloud agent.

``relay`` is the WebSocket the owner's Vixi desktop app dials to share their Chrome and computer with this
agent (:mod:`vixi.relay.hub`, protocol in :mod:`vixi.relay.protocol`). It carries its own credential (the
owner's Vixi access token, checked against the Vixi API and ``VIXI_OWNER_SUB``) because WebSocket upgrades
never pass the dashboard's cookie gate. ``relay/status`` is an ordinary gated route: what is shared now.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, WebSocket

from vixi.relay.hub import HUB

router = APIRouter()


@router.websocket("/relay")
async def relay(ws: WebSocket) -> None:
    await HUB.serve(ws)


@router.get("/relay/status")
async def relay_status() -> dict[str, Any]:
    return HUB.status()

"""``/api/plugins/vixi-cloud/*``: the owner's computer relay on a Vixi Cloud agent.

``relay`` is the WebSocket the owner's Vixi desktop app dials to share their Chrome and computer with this
agent (:mod:`vixi.relay.hub`, protocol in :mod:`vixi.relay.protocol`). It carries its own credential (the
owner's Vixi access token, checked against the Vixi API and ``VIXI_OWNER_SUB``) because WebSocket upgrades
never pass the dashboard's cookie gate. ``relay/status`` is an ordinary gated route: what is shared now.

``machines`` (gated like every dashboard route) lists the owner's paired computers: the Vixi desktop apps
that declared their computer to this agent through upstream's device bridge, online or last seen
(:mod:`vixi.plugins.vixi_cloud.machines`). ``DELETE machines/{device_id}`` forgets an offline one.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, WebSocket

from vixi.plugins.vixi_cloud.machines import COMPUTERS
from vixi.relay.hub import HUB

router = APIRouter()
COMPUTERS.start()  # this module loads in the gateway process that serves the webapp


@router.websocket("/relay")
async def relay(ws: WebSocket) -> None:
    await HUB.serve(ws)


@router.get("/relay/status")
async def relay_status() -> dict[str, Any]:
    return HUB.status()


@router.get("/machines")
async def machines() -> dict[str, Any]:
    return {"machines": COMPUTERS.listing()}


@router.delete("/machines/{device_id}")
async def forget_machine(device_id: str) -> dict[str, Any]:
    if any(row["device_id"] == device_id and row["online"] for row in COMPUTERS.listing()):
        raise HTTPException(status_code=409, detail="This computer is connected now; only an offline one can be removed.")
    if not COMPUTERS.forget(device_id):
        raise HTTPException(status_code=404, detail="No such computer.")
    return {"forgotten": device_id}

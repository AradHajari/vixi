"""Fair cloud helper slots (docs/handoffs/multi-device.md §3): a helper loop on the CLOUD primary takes a slot from
control first, so one person's swarm cannot starve everyone else's on the shared worker.

Gateway (delegation_ext.child_started) -> socket `POST /swarm/lease {member_id, run_id}` -> control
`/internal/instance/helpers/lease` -> `{granted, position?, eta_s?, reason?}`. Granted leases are renewed here every
RENEW_S (control drops them after 90 s without renew, so a crashed container frees its slots); `POST
/swarm/lease/release` returns one. A computer primary does not ask (its own hardware), and neither does anything when
control is older than this feature (404/405: granted, no slot accounting).
"""
from __future__ import annotations

import asyncio
import logging
import os
import time
from typing import Any, Awaitable, Callable

log = logging.getLogger("hermes_cloud.helper_leases")

RENEW_S = 30.0
PRUNE_AFTER_S = 2 * RENEW_S   # a lease this old whose helper is not active in swarm.db is returned, not renewed
Proxy = Callable[..., Awaitable[tuple[int, Any]]]


class HelperLeases:
    def __init__(self, proxy: Proxy, active: Callable[[list[str]], set[str]] | None = None) -> None:
        self.proxy = proxy
        # -> the ids among these whose swarm.db member row is still active (sync; run in a worker thread). Without it
        # a lease leaves only through release(): a gateway that died mid-swarm never sends one, and renewing its
        # leases forever kept control's slots taken.
        self.active = active
        self.held: dict[str, float] = {}       # member_id -> granted at
        self.device = bool(os.environ.get("HERMES_RUNNER_GEN", "").isdigit())
        self.unsupported = False

    async def lease(self, member_id: str, run_id: str) -> dict[str, Any]:
        if self.device or self.unsupported or not member_id:
            return {"granted": True, "local": True}
        if member_id in self.held:
            return {"granted": True}
        st, body = await self.proxy("POST", "/internal/instance/helpers/lease", {"member_id": member_id, "run_id": run_id})
        if st in (404, 405):
            self.unsupported = True
            return {"granted": True, "local": True}
        if st >= 500 or not isinstance(body, dict):
            # control unreachable: do not block the person's work on our own bookkeeping; the instance caps still hold
            return {"granted": True, "degraded": True}
        if body.get("granted"):
            self.held[member_id] = time.time()
        return body

    async def release(self, member_id: str) -> dict[str, Any]:
        if self.held.pop(member_id, None) is None:
            return {"ok": True}
        st, _ = await self.proxy("POST", "/internal/instance/helpers/release", {"member_id": member_id})
        return {"ok": st < 400}

    async def loop(self) -> None:
        while True:
            await asyncio.sleep(RENEW_S)
            if self.held and self.active is not None:
                await self.prune()
            if not self.held:
                continue
            try:
                st, body = await self.proxy("POST", "/internal/instance/helpers/renew", {"member_ids": sorted(self.held)})
                lost = (body or {}).get("lost") if isinstance(body, dict) else None
                for mid in lost or []:
                    self.held.pop(str(mid), None)
            except Exception:  # noqa: BLE001
                log.debug("helper lease renew failed", exc_info=True)

    async def prune(self) -> list[str]:
        """Return the leases of helpers that are no longer running (gateway restarted or crashed: reconcile_boot marked
        them interrupted; or they ended without a release)."""
        cutoff = time.time() - PRUNE_AFTER_S
        old = [mid for mid, at in self.held.items() if at < cutoff]
        if not old or self.active is None:
            return []
        try:
            live = await asyncio.to_thread(self.active, old)
        except Exception:  # noqa: BLE001 - swarm.db unreadable right now: keep renewing, try again next round
            log.debug("helper lease prune failed", exc_info=True)
            return []
        gone = [mid for mid in old if mid not in live]
        for mid in gone:
            try:
                await self.release(mid)
            except Exception:  # noqa: BLE001 - dropped here either way; control's 90 s unrenewed drop frees it
                self.held.pop(mid, None)
        if gone:
            log.info("helper leases: returned %d of helpers no longer running", len(gone))
        return gone

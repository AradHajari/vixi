"""``/api/vixi/*``: the desktop's Vixi Account page and Vixi Cloud card.

The OIDC grant stays in the backend; the renderer only ever sees display data (the model key as a
four-character preview). Mounted by ``hermes_cli/web_server.py`` (one line, ``vixi/UPSTREAM-EDITS.md``),
so upstream's session-token middleware guards every route like the rest of ``/api``.

Expected outcomes, failures included, answer 200 with ``{ok: false, error: {code, message,
retry_after}}``: the desktop's transport reads 401/403 as "the gateway rejected this window" and
502-504 as "the backend is down", and neither is true when the Vixi service declines a request.
Requests that reach the network run under the lock-free config scope of the profile asked for.
"""

from __future__ import annotations

import logging
from importlib import import_module
from typing import Any, Callable, Optional

from fastapi import APIRouter

# By full name, like account.py (a safe worker must not read the top-level ``plugins`` package).
account = import_module(f"{__package__}.account")

logger = logging.getLogger(__name__)


def _failure(exc: account.VixiAccountError) -> dict[str, Any]:
    return {"ok": False, "error": {"code": exc.code, "message": str(exc), "retry_after": exc.retry_after}}


async def _run(profile: Optional[str], fn: Callable[[], dict[str, Any]]) -> dict[str, Any]:
    from hermes_cli.web_routers._common import config_scoped_to_thread

    def _guarded() -> dict[str, Any]:
        try:
            return {"ok": True, **fn()}
        except account.VixiAccountError as exc:
            logger.info("vixi: %s", exc.code)
            return _failure(exc)

    return await config_scoped_to_thread(profile, _guarded)


def _summary_after(op: Callable[[], Any]) -> Callable[[], dict[str, Any]]:
    def run() -> dict[str, Any]:
        op()
        return account.summary()

    return run


def build_router() -> APIRouter:
    router = APIRouter(prefix="/api/vixi", tags=["vixi"])

    @router.get("/account")
    async def get_account(profile: Optional[str] = None) -> dict[str, Any]:
        """The signed-in account from the store (no network): user, plan, allowance, models."""
        return await _run(profile, account.summary)

    @router.post("/account/refresh")
    async def refresh_account(profile: Optional[str] = None) -> dict[str, Any]:
        """Re-read plan, allowance and models from Vixi, then the summary."""
        return await _run(profile, _summary_after(account.refresh_account))

    @router.post("/model-access/rotate")
    async def rotate_model_key(profile: Optional[str] = None) -> dict[str, Any]:
        """Revoke the model key and store a new one."""
        return await _run(profile, _summary_after(account.rotate_key))

    @router.get("/agent")
    async def get_agent(profile: Optional[str] = None) -> dict[str, Any]:
        """The user's cloud agent: ``{url, status, plan}``."""
        return await _run(profile, lambda: {"agent": account.get_agent()})

    @router.post("/agent/wake")
    async def wake_agent(profile: Optional[str] = None) -> dict[str, Any]:
        """Wake a sleeping agent; ``status: provisioning`` with ``retry_after`` while it starts."""
        return await _run(profile, lambda: {"agent": account.wake_agent()})

    return router

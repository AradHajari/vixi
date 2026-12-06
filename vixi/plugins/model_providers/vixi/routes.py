"""``/api/vixi/*``: the desktop's Vixi Account page, Vixi Cloud card and public share links (``share.py``).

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
from typing import Any, Callable, Literal, Optional

from fastapi import APIRouter
from pydantic import BaseModel, Field

# By full name, like account.py (a safe worker must not read the top-level ``plugins`` package).
account = import_module(f"{__package__}.account")
share = import_module(f"{__package__}.share")

logger = logging.getLogger(__name__)

ExpiryDays = Optional[Literal[1, 7, 30]]


class ShareChatBody(BaseModel):
    session_id: str = Field(min_length=1, max_length=200)
    title: Optional[str] = Field(default=None, max_length=200)
    expires_in_days: ExpiryDays = None


class ShareFileBody(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    # A data: URL of up to 25 MB (base64 grows it by a third).
    data_url: str = Field(min_length=6, max_length=36 * 1024 * 1024)
    session_id: Optional[str] = Field(default=None, max_length=200)
    title: Optional[str] = Field(default=None, max_length=200)
    expires_in_days: ExpiryDays = None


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

    @router.get("/shares")
    async def get_shares(profile: Optional[str] = None, session_id: Optional[str] = None) -> dict[str, Any]:
        """The account's public links, newest first (``session_id``: one chat's)."""
        return await _run(profile, lambda: share.list_shares(session_id))

    @router.post("/shares/chat")
    async def share_chat(body: ShareChatBody, profile: Optional[str] = None) -> dict[str, Any]:
        """Snapshot a chat now, redacted, and publish it as a read-only link."""
        return await _run(profile, lambda: {"share": share.share_chat(
            profile, body.session_id, title=body.title, expires_in_days=body.expires_in_days)})

    @router.post("/shares/file")
    async def share_file(body: ShareFileBody, profile: Optional[str] = None) -> dict[str, Any]:
        """Publish one file (read by the renderer through the gateway's file routes) as a link."""
        return await _run(profile, lambda: {"share": share.share_file(
            body.name, body.data_url, session_id=body.session_id, title=body.title,
            expires_in_days=body.expires_in_days)})

    @router.delete("/shares/{share_id}")
    async def revoke_share(share_id: str, profile: Optional[str] = None) -> dict[str, Any]:
        """Stop sharing: the link stops working and the stored copy is deleted."""
        return await _run(profile, lambda: share.revoke_share(share_id))

    return router

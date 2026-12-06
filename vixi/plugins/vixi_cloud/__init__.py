"""Vixi Cloud plugin for a hosted Vixi agent.

Registers, from ``register(ctx)``:

* The ``vixi`` dashboard sign-in provider (``auth.VixiOwnerOIDCProvider``): upstream self-hosted
  OIDC against the Vixi AI accounts service, admitting only the owner (``VIXI_OWNER_SUB``).
  Needs ``VIXI_OIDC_ISSUER``, ``VIXI_OIDC_CLIENT_ID`` and ``VIXI_OWNER_SUB``; when one is missing
  the provider is skipped with a warning and the webapp refuses to start without a provider,
  so a misconfigured container fails closed.
* Push notifications to the owner's devices (``push``), when ``VIXI_API_URL`` and
  ``VIXI_INSTANCE_TOKEN`` are set (``VIXI_PUBLIC_URL`` adds a link back to this Vixi):

  - tool ``vixi_notify`` (toolset ``vixi``) the agent calls to tell the owner something;
  - tool ``vixi_location_reminder`` (``reminders``): a reminder the owner's phone shows on arriving
    at or leaving a place, confirmed and kept on the phone;
  - hook ``on_human_input_request``: "Vixi needs your approval" / "Vixi has a question";
  - hook ``on_session_end``: "Vixi finished" after a completed turn.

  Both hooks stay quiet while someone is actively looking at the session (a viewer with input in
  the last 60 seconds), for delegated children and detached forks, and for turns that came from
  a messaging platform, which delivers its own reply. Without push configuration the tool is not
  registered and the hooks are not installed, so the agent never sees a tool that cannot work.
* The owner's computer (``vixi/relay``, ``vixi/docs/computer-relay.md``): the dashboard plugin
  (``dashboard/manifest.json``) mounts the relay endpoint ``/api/plugins/vixi-cloud/relay`` the Vixi
  desktop app connects out to, and a system-prompt section tells the model that while the owner
  shares, the browser tools drive their own signed-in Chrome and ``computer_use`` their desktop.
  ``VIXI_COMPUTER_RELAY=off`` turns both off.
* Phone approvals (``approvals``): an approval prompt or a single ``clarify`` question becomes an
  actionable notification (Approve / Deny, Reply) the owner can answer from the lock screen; the
  answer goes back into the same waiting prompt (hook ``on_human_input_resolved`` withdraws it from
  the phones when it is answered here). On a cloud agent it rides on the push configuration above;
  on a desktop-local agent (no instance token) it uses this profile's Vixi sign-in (the ``vixi``
  model provider), and only the approval hooks are installed.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from typing import Any, Callable, Optional

from plugins.dashboard_auth._shared import register_provider

from .approvals import PhoneApprovals, cloud_auth, desktop_auth
from .auth import VixiOwnerOIDCProvider, settings_from_env
from .push import ENV_INSTANCE_TOKEN, BackgroundSender, PushClient, PushConfig, PushError
from . import reminders

logger = logging.getLogger(__name__)
_TAG = "vixi-cloud"

ACTIVE_VIEWER_IDLE_SEC = 60.0
COOLDOWN_SEC = 30.0

# Platforms that deliver the agent's reply (and approval prompts) as chat messages themselves.
MESSAGING_PLATFORMS = frozenset({
    "telegram", "discord", "whatsapp", "whatsapp_cloud", "slack", "signal", "mattermost", "matrix",
    "email", "sms", "bluebubbles", "msgraph_webhook", "teams", "imessage", "photon", "irc",
    "feishu", "wecom", "dingtalk", "line",
})

HUMAN_INPUT_COPY: dict[str, tuple[str, str]] = {
    "approval": ("Vixi needs your approval", "Vixi is waiting for you to approve a step before it goes on."),
    "clarify": ("Vixi has a question", "Vixi needs an answer from you to keep going."),
    "sudo": ("Vixi needs a password", "A command is waiting for an administrator password."),
}
HUMAN_INPUT_FALLBACK = ("Vixi needs you", "Vixi is waiting for you before it goes on.")
TURN_COMPLETE_COPY = ("Vixi finished", "Vixi finished what you asked. Open Vixi to see the result.")

NOTIFY_SCHEMA: dict[str, Any] = {
    "name": "vixi_notify",
    "description": (
        "Send a push notification to the owner's phone and other devices. Use it when the owner "
        "asked to be told about something, or when a long task they are not watching needs their "
        "attention or has a result. Keep the title short and the body to one or two plain sentences. "
        "Do not use it to reply in a chat the owner is reading."),
    "parameters": {
        "type": "object",
        "properties": {
            "title": {"type": "string", "description": "Short headline, up to 120 characters."},
            "body": {"type": "string", "description": "The message, up to 500 characters."},
            "url": {
                "type": "string",
                "description": "Optional link to open when tapped. Must be a page of this Vixi."},
            "category": {
                "type": "string",
                "description": "Optional lowercase tag for grouping, for example 'reminder' or 'task'."},
        },
        "required": ["title", "body"],
        "additionalProperties": False,
    },
}

LAST_SKIP_REASON = ""


def _call(ctx: Any, method: str, default: Any, *args: Any, **kwargs: Any) -> Any:
    """Call an optional ctx helper (feature-detected); any failure means *default*."""
    fn = getattr(ctx, method, None)
    if not callable(fn):
        return default
    try:
        return fn(*args, **kwargs)
    except Exception:
        logger.debug("vixi push: ctx.%s() failed", method, exc_info=True)
        return default


def viewer_is_active(ctx: Any) -> bool:
    """True when a client attached to the calling session saw input in the last minute."""
    viewers = _call(ctx, "session_viewers", [])
    if not isinstance(viewers, list):
        return False
    for viewer in viewers:
        idle = viewer.get("idle_seconds") if isinstance(viewer, dict) else None
        if isinstance(idle, (int, float)) and not isinstance(idle, bool) and idle < ACTIVE_VIEWER_IDLE_SEC:
            return True
    return False


def _in_side_agent(ctx: Any) -> bool:
    return bool(_call(ctx, "in_delegated_child", False) or _call(ctx, "fork_origin", ""))


class Notifier:
    """Hook and tool handlers bound to one push client."""

    def __init__(self, ctx: Any, client: PushClient, sender: BackgroundSender, *,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._ctx = ctx
        self.client = client
        self.sender = sender
        self._clock = clock
        self._last_sent: dict[tuple[str, str], float] = {}
        self._lock = threading.Lock()
        self.phone: Optional[PhoneApprovals] = None

    # ---- tool ---------------------------------------------------------------

    def handle_notify(self, params: dict[str, Any], **kwargs: Any) -> str:
        del kwargs
        params = params if isinstance(params, dict) else {}
        try:
            payload = self.client.build_payload(
                str(params.get("title") or ""), str(params.get("body") or ""),
                url=(str(params["url"]) if params.get("url") else None),
                category=(str(params["category"]) if params.get("category") else None))
        except PushError as exc:
            return json.dumps({"success": False, "error": str(exc)})
        return json.dumps(self.client.send(payload).as_dict())

    # ---- hooks --------------------------------------------------------------

    def on_human_input_request(self, kind: str = "", session_id: str = "", platform: str = "",
                               request_id: str = "", session_key: str = "", prompt: str = "",
                               **kwargs: Any) -> None:
        del kwargs
        try:
            if self._should_skip(platform):
                return
            if self.phone is not None and self.phone.on_request(
                    str(kind or ""), str(request_id or ""), str(session_key or ""), str(session_id or ""),
                    str(prompt or "")):
                return
            self.notify_human_input(str(kind or ""), session_id)
        except Exception:
            logger.debug("vixi push: on_human_input_request failed", exc_info=True)

    def on_human_input_resolved(self, request_id: str = "", outcome: str = "", **kwargs: Any) -> None:
        del kwargs
        if self.phone is not None:
            try:
                self.phone.on_resolved(str(request_id or ""), str(outcome or ""))
            except Exception:
                logger.debug("vixi push: on_human_input_resolved failed", exc_info=True)

    def notify_human_input(self, kind: str, session_id: str) -> None:
        """The plain "Vixi needs you" notification (no buttons)."""
        title, body = HUMAN_INPUT_COPY.get(kind, HUMAN_INPUT_FALLBACK)
        self._enqueue(title, body, category=kind or "input", session_id=session_id)

    def on_session_end(self, session_id: str = "", completed: bool = False, failed: bool = False,
                       interrupted: bool = False, platform: str = "", **kwargs: Any) -> None:
        del kwargs
        try:
            if not completed or failed or interrupted or self._should_skip(platform):
                return
            title, body = TURN_COMPLETE_COPY
            self._enqueue(title, body, category="turn_complete", session_id=session_id)
        except Exception:
            logger.debug("vixi push: on_session_end failed", exc_info=True)

    # ---- internals ----------------------------------------------------------

    def _should_skip(self, platform: str) -> bool:
        if str(platform or "").strip().lower() in MESSAGING_PLATFORMS:
            return True
        return _in_side_agent(self._ctx) or viewer_is_active(self._ctx)

    def _enqueue(self, title: str, body: str, *, category: str, session_id: str) -> bool:
        key = (category, str(session_id or ""))
        now = self._clock()
        with self._lock:
            last = self._last_sent.get(key)
            if last is not None and now - last < COOLDOWN_SEC:
                return False
            self._last_sent[key] = now
            if len(self._last_sent) > 1024:  # forget the oldest sessions
                for stale in sorted(self._last_sent, key=self._last_sent.__getitem__)[:512]:
                    self._last_sent.pop(stale, None)
        url = self.client.config.public_url or None
        try:
            payload = self.client.build_payload(title, body, url=url, category=category)
        except PushError as exc:
            logger.warning("vixi push: %s", exc)
            return False
        return self.sender.submit(payload)


def _register_push(ctx: Any) -> Optional[Notifier]:
    config = PushConfig.from_env()
    if config is None:
        logger.info("%s: push notifications off (VIXI_API_URL / VIXI_INSTANCE_TOKEN not set)", _TAG)
        return None
    client = PushClient(config)
    notifier = Notifier(ctx, client, BackgroundSender(client))
    notifier.phone = PhoneApprovals(cloud_auth(config.api_url, config.token), fallback=notifier.notify_human_input,
                                    public_url=config.public_url)
    ctx.register_tool(name="vixi_notify", toolset="vixi", schema=NOTIFY_SCHEMA, handler=notifier.handle_notify)
    ctx.register_tool(name="vixi_location_reminder", toolset="vixi", schema=reminders.SCHEMA,
                      handler=reminders.ReminderTool(client).handle)
    ctx.register_hook("on_human_input_request", notifier.on_human_input_request)
    ctx.register_hook("on_human_input_resolved", notifier.on_human_input_resolved)
    ctx.register_hook("on_session_end", notifier.on_session_end)
    logger.info("%s: push notifications and phone approvals on (%s)", _TAG, config.endpoint)
    return notifier


SHARED_COMPUTER_PROMPT = (
    "The owner can share their own computer with you from the Vixi desktop app. While they do, the browser "
    "tools drive the owner's real Chrome, signed in as them, and computer_use acts on their desktop, which they "
    "can see and stop at any moment. Act there only for what the owner asked: do not sign out, change account "
    "settings, buy, send or delete anything unless that is the task, and say what you are about to do first.")


def _register_relay(ctx: Any) -> None:
    """The owner's computer relay (``dashboard/relay_api.py``) needs nothing registered here; the model is told
    what a shared computer means, because the browser tools look the same whether they drive the owner's Chrome
    or a throwaway one."""
    from vixi.relay.owner import relay_enabled
    if not relay_enabled():
        return
    register_section = getattr(ctx, "register_system_prompt_section", None)
    if callable(register_section):
        try:
            register_section("vixi.shared-computer", SHARED_COMPUTER_PROMPT)
        except ValueError:  # already registered (a plugin reload)
            pass


class DesktopApprovals:
    """Phone approvals for a desktop-local agent signed in to Vixi: the approval hooks only (there is
    no instance token, so no ``vixi_notify`` and no "Vixi finished")."""

    def __init__(self, ctx: Any, phone: PhoneApprovals) -> None:
        self._ctx = ctx
        self.phone = phone

    def on_human_input_request(self, kind: str = "", session_id: str = "", platform: str = "",
                               request_id: str = "", session_key: str = "", prompt: str = "",
                               **kwargs: Any) -> None:
        del kwargs
        try:
            if str(platform or "").strip().lower() in MESSAGING_PLATFORMS:
                return
            if _in_side_agent(self._ctx) or viewer_is_active(self._ctx):
                return
            self.phone.on_request(str(kind or ""), str(request_id or ""), str(session_key or ""),
                                  str(session_id or ""), str(prompt or ""))
        except Exception:
            logger.debug("vixi approvals: on_human_input_request failed", exc_info=True)

    def on_human_input_resolved(self, request_id: str = "", outcome: str = "", **kwargs: Any) -> None:
        del kwargs
        try:
            self.phone.on_resolved(str(request_id or ""), str(outcome or ""))
        except Exception:
            logger.debug("vixi approvals: on_human_input_resolved failed", exc_info=True)


def _register_desktop_approvals(ctx: Any) -> Optional[DesktopApprovals]:
    """On a computer (no instance token), phone approvals ride on this profile's Vixi sign-in, read
    when a prompt opens, so signing in or out later needs no restart."""
    if (os.environ.get(ENV_INSTANCE_TOKEN) or "").strip():
        return None
    approvals = DesktopApprovals(ctx, PhoneApprovals(desktop_auth))
    ctx.register_hook("on_human_input_request", approvals.on_human_input_request)
    ctx.register_hook("on_human_input_resolved", approvals.on_human_input_resolved)
    logger.info("%s: phone approvals for this computer on (uses the Vixi sign-in)", _TAG)
    return approvals


def register(ctx: Any) -> None:
    global LAST_SKIP_REASON
    kwargs, LAST_SKIP_REASON = register_provider(ctx, logger, _TAG, VixiOwnerOIDCProvider, settings_from_env)
    if kwargs is not None:
        logger.info("%s: registered sign-in provider 'vixi' (issuer=%s, client_id=%s, owner=%s)",
                    _TAG, kwargs["issuer"], kwargs["client_id"], kwargs["owner_sub"])
    if _register_push(ctx) is None:
        _register_desktop_approvals(ctx)
    _register_relay(ctx)

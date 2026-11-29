"""One browser-harness daemon per chat (QA vault-fill-page-origin F1).

Upstream's ``browser_exec`` runs the model's code through a browser-harness daemon named by ``BU_NAME``. With no
``session`` argument that name is ``default``: one daemon for the whole instance. The daemon latches the CDP endpoint it
was spawned with and outlives every call (tools/browser_use_cli.py: "each latches BU_CDP_* at start and outlives every
call"), while every chat still gets its own Chromium keyed by its task id (tools/browser_session.py). So from the second chat on,
``browser_exec`` drove the FIRST chat's Chromium, and the browser everything else in Vixi AI names for the chat (the CDP
supervisor ``browser_vault`` fills through, ``page_state`` for the login-wall note, the linger and hand-off state, the
per-turn cleanup keyed by the task id) was a different, blank-only Chromium. Measured on staging 2026-11-02: chats A and
B both opened pages in one Chromium (port 27781) while B's own Chromium (port 25932) held only ``about:blank``, and
one ``browser_harness.daemon`` served both. That is why ``browser_vault fill`` and ``save_login`` never found the login
page (``vault page: reason=no_page pages=``) although ``browser_exec`` had it open. It also let concurrent chats stomp on
each other's current tab.

Fix: give every chat its own daemon by setting ``BU_NAME`` for its ``browser_exec`` calls. Nothing else changes: the
Chromium stays keyed by the task id (so linger, cleanup and ``chat_cdp_port`` still find it), and the daemon latches that
chat's Chromium. A daemon exits with its Chromium, so the count follows the browsers. A name the model passes
(``session=``) is kept.

How: a tool-execution middleware remembers the calling chat in a context variable for the duration of a
``browser_exec`` call, and ``tools.browser_use_cli._base_subprocess_env`` (the one place the call's environment is
built, before the route is resolved) is wrapped to add ``BU_NAME`` from it. ``upstream_check.REQUIRED`` pins the name.
Stdlib only; upstream is imported lazily and a missing name leaves upstream's behaviour as it was.
"""
from __future__ import annotations

import contextvars
import hashlib
import json
import logging
import os
from typing import Any, Callable

log = logging.getLogger("hermes_cloud.chat_daemon")

_chat: contextvars.ContextVar[str] = contextvars.ContextVar("vixi_browser_chat", default="")
_MARK = "_vixi_chat_daemon"


#: What the model reads when browser_exec is called on a computer (the on-device runner, HERMES_DESKTOP_RUNNER=1): the cloud
#: browser is a server-side Chromium the harness daemon starts; on someone's own Mac or PC it cannot start ("daemon ... didn't
#: come up"), and the agent used to retry it. One clear, final answer instead.
DESKTOP_UNAVAILABLE = ("The cloud browser isn't available on this computer, so browser_exec cannot run here. Do not retry it. "
                       "Use the user_browser_* tools (the user's own Chrome through the Vixi extension, or browser: "
                       "\"vixi-chrome\" for the separate Vixi Chrome window); if neither is connected, tell the user in one "
                       "line to connect Chrome (connectors(action=\"connect\", id=\"chrome\") shows the button).")


def on_desktop(env: Any = None) -> bool:
    """True inside the gateway the Vixi desktop/Mac app runs on a computer (set by hermes_node/runner.py)."""
    return (os.environ if env is None else env).get("HERMES_DESKTOP_RUNNER") == "1"


def daemon_name(task_id: str) -> str:
    """BU_NAME for a chat: short (the harness binds a unix socket under it) and inside upstream's session-name rule."""
    return "vx" + hashlib.sha1(str(task_id).encode("utf-8")).hexdigest()[:10]


def middleware(tool_name: str = "", args: Any = None, next_call: Callable[[Any], Any] | None = None,
               task_id: str = "", **_: Any) -> Any:
    """``browser_exec`` runs with its chat remembered, so the environment built for it names the chat's daemon."""
    if next_call is None:
        return None
    if tool_name == "browser_exec" and on_desktop():   # a gateway that listed the tool before the guard ran
        return json.dumps({"success": False, "error_type": "cloud_browser_unavailable", "error": DESKTOP_UNAVAILABLE})
    if tool_name != "browser_exec" or not task_id:
        return next_call(args)
    token = _chat.set(str(task_id))
    try:
        return next_call(args)
    finally:
        _chat.reset(token)


def install() -> bool:
    """Wrap upstream's ``_base_subprocess_env``; True when the wrapper is in place (also when it already was)."""
    try:
        import importlib
        mod = importlib.import_module("tools.browser_use_cli")
    except Exception:  # noqa: BLE001 - outside the gateway, or upstream moved it
        return False
    orig = getattr(mod, "_base_subprocess_env", None)
    if not callable(orig):
        log.warning("chat daemon: upstream has no _base_subprocess_env; browser_exec keeps the shared daemon")
        return False
    if getattr(orig, _MARK, False):
        return True

    def _base_subprocess_env() -> dict:
        env = orig()
        task = _chat.get()
        if task and not env.get("BU_NAME"):
            env["BU_NAME"] = daemon_name(task)
        return env

    setattr(_base_subprocess_env, _MARK, True)
    mod._base_subprocess_env = _base_subprocess_env
    return True


def _unavailable_json() -> str:
    return json.dumps({"success": False, "error_type": "cloud_browser_unavailable", "error": DESKTOP_UNAVAILABLE})


def _answer_unavailable_on_desktop(mod: Any) -> None:
    """A call that still arrives (a gateway that listed the tool before this ran, a tool registry rebuilt later, or the
    tool_execution middleware not on that call path: seen 2026-11-23 on the owner's Mac, where the model called browser_exec
    and got "daemon default didn't come up -- check <log that was never written>", then tried to read that log) gets the
    one final answer from the function the registry handler calls, not only from the middleware."""
    orig = getattr(mod, "browser_exec", None)
    if callable(orig) and not getattr(orig, _MARK, False):
        def browser_exec(*_a: Any, **_k: Any) -> str:
            return _unavailable_json()
        setattr(browser_exec, _MARK, True)
        mod.browser_exec = browser_exec


def hide_on_desktop() -> bool:
    """On a computer, browser_exec is not offered: its registry check_fn answers False, so the model never sees a tool
    that cannot start. True when it was hidden. The middleware above answers a call that still arrives."""
    if not on_desktop():
        return False
    try:
        import importlib
        mod = importlib.import_module("tools.browser_use_cli")   # registers browser_exec
        from tools.registry import registry
        _answer_unavailable_on_desktop(mod)
        entry = registry.get_entry("browser_exec")
        if entry is None:
            return False
        if getattr(entry.check_fn, _MARK, False):
            return True

        def _unavailable_on_desktop() -> bool:
            return False
        setattr(_unavailable_on_desktop, _MARK, True)
        entry.check_fn = _unavailable_on_desktop
        return True
    except Exception:  # noqa: BLE001 - upstream moved it: the middleware still answers a call
        log.warning("chat daemon: could not hide browser_exec on this computer", exc_info=True)
        return False


def register(ctx: Any) -> None:
    hide_on_desktop()
    ok = install()
    try:
        ctx.register_middleware("tool_execution", middleware)
    except Exception:  # noqa: BLE001 - an older gateway: the shared daemon stays
        ok = False
    if not ok:
        log.info("chat daemon: not active (see above); browser_exec shares one daemon")

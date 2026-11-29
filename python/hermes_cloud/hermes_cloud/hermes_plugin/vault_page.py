"""Which page does ``browser_vault`` fill (QA vault-fill-page-origin).

Upstream finds the login page through the task's CDP supervisor (tools/browser_vault_tool.py ``_ensure_supervisor``,
``_focus_bound_origin``), and every failure (missing or dead supervisor, wrong browser, form not rendered yet) comes out
as the same sentence. Vixi AI owns the decision instead: it knows the chat's Chromium endpoint and the saved login's
origin, so it binds (or repairs) the supervisor, focuses the tab that shows the sign-in form, and turns every failure
into a typed answer.

The chat's browser is the one ``browser_exec`` drives, and ``browser_exec`` binds the task's CDP supervisor to exactly
that Chromium on every call (tools/browser_use_cli.py ``_attach_vault_supervisor``). So the registry's supervisor is the
source of truth for "which browser"; the chat's browser session (tools/browser_session.py ``session_for_task``, whose
record carries the Chromium's ``cdp_url``) is the fallback for a chat whose supervisor never attached, and the repair
target for a supervisor bound to another Chromium (QA round 2 recheck: ``vault page: reason=no_page pages=`` while the
login tab was open). Reading the session record is side-effect free: it never launches a browser or counts as the chat
using it (browser_linger.py reads that time).

Lazy upstream imports only, fail-soft: a missing upstream gives ``Prep(False, "no_browser")``, never a crash.
Only hosts of open pages leave this module (log lines and error texts), never paths, queries or values.
"""
from __future__ import annotations

import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit
from urllib.request import urlopen

from . import client

logger = logging.getLogger(__name__)

LOGIN_PROBE = "!!document.querySelector('input[type=password]')"   # fallback when upstream's _TAB_PROBES is gone
RETRY_EVERY_S = 0.4
WAIT_S = 4.0   # how long a sign-in form may take to render


@dataclass
class Prep:
    ok: bool
    reason: str = ""                  # "" | no_browser | no_endpoint | supervisor_failed | no_page | no_form
    origin: str | None = None         # origin of the tab now focused
    hosts: list[str] = field(default_factory=list)   # hosts (no path/query) of the real http(s) pages


_LOOPBACK = ("127.0.0.1", "localhost", "::1")


def _healthy(sup: Any) -> bool:
    """Upstream's own health rule (SUPERVISOR_REGISTRY.get_or_start): thread alive and loop running. An object without
    those (a fake) is trusted."""
    thread, loop = getattr(sup, "_thread", None), getattr(sup, "_loop", None)
    if thread is None and loop is None:
        return bool(getattr(sup, "alive", True))
    try:
        return bool(thread is not None and thread.is_alive() and loop is not None and loop.is_running())
    except Exception:  # noqa: BLE001
        return False


def _supervisor(task_id: str) -> Any:
    """The chat's running CDP supervisor, as browser_exec bound it to the browser it drives; None if none or dead."""
    try:
        from tools.browser_supervisor import SUPERVISOR_REGISTRY
        sup = SUPERVISOR_REGISTRY.get(task_id)
    except Exception:  # noqa: BLE001
        return None
    return sup if sup is not None and _healthy(sup) else None


def _loopback_port(cdp_url: Any) -> int | None:
    try:
        parts = urlsplit(str(cdp_url or ""))
        return parts.port if parts.hostname in _LOOPBACK else None
    except ValueError:
        return None


def _session_keys(task_id: str) -> list[str]:
    """Where upstream keeps this chat's browser session: its browser_exec key (``session_for_task`` also finds the
    ``<task>@<home>`` key of a served profile), then the hybrid ``::local`` sidecar."""
    keys = [task_id]
    try:
        from tools.browser_use_cli import _backend_cache_key
        keys.append(_backend_cache_key(task_id, sidecar=True))
    except Exception:  # noqa: BLE001
        pass
    return keys


def _session_cdp(task_id: str) -> str:
    """CDP endpoint of the chat's browser session (a launcher Chromium's ``ws://127.0.0.1:<port>/devtools/browser/…``),
    "" when the chat has none. Reads upstream's record only: never launches a browser, never touches activity."""
    try:
        from tools.browser_session import session_for_task
        for key in _session_keys(task_id):
            cdp = str((session_for_task(key) or {}).get("cdp_url") or "")
            if cdp:
                return cdp
    except Exception:  # noqa: BLE001 - no browser the agent can name
        pass
    return ""


def _session_port(task_id: str) -> int | None:
    """Debugging port of the chat's browser session on loopback, else None (no session, or a remote browser)."""
    return _loopback_port(_session_cdp(task_id))


def chat_browser(task_id: str) -> tuple[str, int] | None:
    """(source, debugging port) of the Chromium this chat's browser_exec drives, else None. The source is
    "supervisor" when the CDP supervisor named it, else "session". Never launches a browser."""
    if not task_id:
        return None
    sup = _supervisor(task_id)
    port = _loopback_port(getattr(sup, "cdp_url", "")) if sup is not None else None
    if port:
        return "supervisor", port
    port = _session_port(task_id)
    return ("session", port) if port else None


def _targets(port: int) -> list[dict] | None:
    """Every target of the Chromium on loopback ``port`` (its /json/list), None when it does not answer."""
    try:
        with urlopen(f"http://127.0.0.1:{int(port)}/json/list", timeout=2) as res:   # noqa: S310 - loopback
            data = json.loads(res.read())
    except Exception:  # noqa: BLE001
        return None
    return [t for t in data if isinstance(t, dict)] if isinstance(data, list) else None


def real_pages(port: int) -> list[dict]:
    """Open http(s) page targets of the Chromium on loopback ``port``. This is the one rule that ignores about:blank,
    chrome://, devtools://, chrome-extension:// and data: pages."""
    return [t for t in _targets(port) or [] if t.get("type") == "page"
            and urlsplit(str(t.get("url") or "")).scheme in ("http", "https")]


def _origin(url: str) -> str:
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}" if parts.scheme and parts.netloc else ""


def _hosts(pages: list[dict]) -> list[str]:
    return list(dict.fromkeys(h for h in (urlsplit(str(p.get("url") or "")).hostname for p in pages) if h))


def _diag(task_id: str, source: str, port: int | None) -> str:
    """One line of what the lookup saw, for the log when a fill cannot find its page: which source named the browser,
    the supervisor's state, whether the chat has a browser session, and how many tabs of each kind the browser has. Hosts and counts only."""
    out = [f"source={source}", f"port={port or '-'}"]
    try:
        from tools.browser_supervisor import SUPERVISOR_REGISTRY
        sup = SUPERVISOR_REGISTRY.get(task_id)
        out.append("sup=" + ("none" if sup is None else ("ok" if _healthy(sup) else "dead")
                             + f":{_loopback_port(getattr(sup, 'cdp_url', '')) or 'remote'}"))
    except Exception:  # noqa: BLE001
        out.append("sup=n/a")
    try:
        from tools import browser_session as bs
        out.append(f"sessions={len(bs._active_sessions)}")  # noqa: SLF001
        out.append("session=" + ("yes" if _session_cdp(task_id) else "none"))
    except Exception:  # noqa: BLE001
        out.append("sessions=n/a")
    if port:
        targets = _targets(port)
        if targets is None:
            out.append("targets=unreachable")
        else:
            pages = [t for t in targets if t.get("type") == "page"]
            out.append(f"pages={len(pages)} http={len(real_pages(port))} blank={sum(1 for t in pages if not str(t.get('url') or '').strip() or t.get('url') == 'about:blank')}")
    return " ".join(out)


def _fail(task_id: str, reason: str, hosts: list[str], source: str = "-", port: int | None = None) -> Prep:
    logger.info("vault page: task=%s reason=%s pages=%s", task_id, reason, ",".join(hosts))
    logger.info("vault page detail: task=%s %s", task_id, _diag(task_id, source, port))
    return Prep(False, reason, None, hosts)


def _bind_session(task_id: str) -> tuple[Any, int, str] | str:
    """Bind the chat's supervisor to its browser session's Chromium: (supervisor, port, "session"), else the failure
    reason. ``get_or_start`` is idempotent and replaces a supervisor bound elsewhere or dead (upstream's own on-demand
    attach, browser_vault_tool._ensure_supervisor, keeps any registered supervisor, even a stale one)."""
    cdp = _session_cdp(task_id)
    port = _loopback_port(cdp)
    if not port:
        return "no_browser"
    try:
        from tools.browser_session_cdp import get_dialog_policy_config, resolve_cdp_override
        ws = resolve_cdp_override(cdp)
    except Exception as exc:  # noqa: BLE001
        logger.info("vault page: task=%s endpoint error %s", task_id, type(exc).__name__)
        ws = ""
    if not ws:
        return "no_endpoint"
    try:
        from tools.browser_supervisor import SUPERVISOR_REGISTRY
        policy, timeout_s = get_dialog_policy_config()
        sup = SUPERVISOR_REGISTRY.get_or_start(task_id=task_id, cdp_url=ws, dialog_policy=policy,
                                               dialog_timeout_s=timeout_s)
        return sup, port, "session"
    except Exception as exc:  # noqa: BLE001
        logger.info("vault page: task=%s supervisor error %s", task_id, type(exc).__name__)
        return "supervisor_failed"


def _focus(sup: Any, origins: list[str], accept: str | None) -> str | None:
    for origin in origins:
        res = sup.focus_page(origin, accept=accept) if accept else sup.focus_page(origin)
        if isinstance(res, dict) and res.get("ok"):
            return _origin(str(res.get("url") or "")) or origin or None
    return None


def _probe(kind: str) -> str | None:
    """Upstream's tab probe for this item kind (login / payment / address / otp), as browser_vault_fill picks it."""
    try:
        from tools.browser_vault_tool import _TAB_PROBES
        probe = _TAB_PROBES.get(kind)
        if probe:
            return str(probe)
    except Exception:  # noqa: BLE001 - upstream renamed it: a login still insists on a password field
        pass
    return LOGIN_PROBE if kind == "login" else None


def _find_form(sup: Any, origins: list[str], probe: str | None, wait_s: float) -> str | None:
    """Focus the tab with the form, waiting up to ``wait_s`` for it to render (the page may still be loading)."""
    deadline = time.monotonic() + wait_s
    while True:
        focused = _focus(sup, origins, probe)
        if focused or time.monotonic() >= deadline:
            return focused
        time.sleep(RETRY_EVERY_S)


def prepare(task_id: str, origins: list[str], *, kind: str = "login", wait_s: float | None = None) -> Prep:
    """Bind the supervisor to this chat's browser and focus the tab with the sign-in form for one of ``origins``
    (``[""]`` when the origin is unknown: any tab with a form of ``kind``). ``kind`` is the saved item's kind, or "otp"
    for enter_code; it picks upstream's probe, and only a login insists on a password field.

    The supervisor browser_exec bound is used as it is (it sees every tab of the browser the agent drives). A chat
    without one gets one on its browser session. If the bound supervisor's browser has no such tab, the session is
    read once as well: when it names another browser the supervisor moves there (a stale supervisor)."""
    task_id = task_id or "default"
    origins = origins or [""]
    probe = _probe(kind)
    wait = WAIT_S if wait_s is None else wait_s
    sup = _supervisor(task_id)
    if sup is not None:
        source, port = "supervisor", _loopback_port(getattr(sup, "cdp_url", ""))
    else:
        bound = _bind_session(task_id)
        if isinstance(bound, str):
            return _fail(task_id, bound, [])
        sup, port, source = bound
    for attempt in (0, 1):
        try:
            if kind == "otp":   # a code page has no password field and upstream falls back to the current page
                focused, found = _focus(sup, origins, probe), True
            else:
                focused = _find_form(sup, origins, probe, wait if attempt == 0 else 0.0)
                found = bool(focused)
        except Exception:  # noqa: BLE001
            return _fail(task_id, "supervisor_failed", _hosts(real_pages(port)) if port else [], source, port)
        pages = real_pages(port) if port else []
        if found:
            logger.info("vault page: task=%s ok source=%s focused=%s", task_id, source, focused or "-")
            return Prep(True, "", focused, _hosts(pages))
        if attempt == 0 and source == "supervisor":   # a stale supervisor? read the session once
            other = _session_port(task_id)
            if other is not None and other != port:
                bound = _bind_session(task_id)
                if not isinstance(bound, str):
                    sup, port, source = bound
                    continue
        break
    try:
        same_origin = _focus(sup, origins, None) if any(origins) else None
    except Exception:  # noqa: BLE001
        same_origin = None
    if same_origin and kind != "login":   # payment / address forms vary: upstream decides on the same-origin tab
        return Prep(True, "", same_origin, _hosts(pages))
    return _fail(task_id, "no_form" if same_origin else "no_page", _hosts(pages), source, port)


def current_origin(task_id: str, origins: list[str]) -> str | None:
    """Origin of the login page for save_login: the tab prepare() focused, as upstream reads it, else the pane's view."""
    prep = prepare(task_id, origins)
    if prep.ok:
        try:
            from tools.browser_vault_tool import _current_page_origin
            origin = _current_page_origin(task_id or "default")
            if origin:
                return origin
        except Exception:  # noqa: BLE001
            pass
        if prep.origin:
            return prep.origin
    endpoint = chat_browser(task_id or "default")
    state = client.browser_page_state(endpoint[1] if endpoint else None) or {}
    return str(state.get("origin") or "") or None


_TEXT = {
    "no_page": "No open tab shows a sign-in form for this saved login. Open pages: {hosts}. Open the site's login page "
               "in this browser and retry once, or hand the tab to the user.",
    "no_browser": "No browser is open in this chat yet. Open the site's login page with browser_exec, then call fill once "
                  "more, or hand the tab to the user with browser_handoff.",
    "no_form": "The tab for this login has no password field (yet). Wait for the page to finish loading and retry "
               "once, or hand the tab to the user.",
}
_DEFAULT_TEXT = ("Vixi AI could not attach to this chat's browser to fill the login. Do not retry; hand the tab to the "
                 "user with browser_handoff.")


def page_error(reason: str, hosts: list[str]) -> str:
    text = _TEXT.get(reason, _DEFAULT_TEXT).format(hosts=", ".join(hosts[:6]) or "none")
    return json.dumps({"success": False, "error_type": "login_page_unavailable", "reason": reason, "error": text,
                       "open_pages": hosts[:6],
                       "next": 'browser_handoff {message: "Sign in to <host> here, then tap Done"}'})

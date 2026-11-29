"""Per-chat approval override inside the Vixi gateway (``pre_tool_call`` hook).

The user can set one chat to "manual" (ask every time), "smart" or "auto" (don't ask), overriding the global mode that
``approval_config.py`` writes to config.yaml. The override lives in the agent; this hook (running in the gateway
process) reads it over the gateway-only socket, cached for a few seconds, and:

* any override → upstream's gate reads the chat's mode instead of the global ``approvals.mode`` for this session
  (``_CHAT_MODE``, applied by the seam in :func:`install_force_ask`), so Ask / Smart / Auto mean the same thing in a chat
  whatever the default is;
* the tools upstream's gate doesn't know (the user's real browser, computer control) are decided by that same seam
  and, in Ask or Smart, by the Mac node's own once-per-app prompt: this hook adds no second ask there. Only when the
  seam is missing (upstream drift) does an Ask chat under a global Auto default force the ask (fail closed);
* auto  → what the user did not allow still asks (see "Auto enforcement" below), and upstream's per-session bypass (``enable_session_yolo``); ``approvals.deny`` floors still run
  before any bypass, so the Hermes Cloud floors keep blocking;
* no override → clears the chat mode and any bypass this hook enabled earlier.

Swarm children (docs/SWARM.md §4): a delegate_task child's session has no override of its own; :func:`_state` reads its
ROOT chat's (delegation_ext.resolve_root, lineage), so Auto and the allow-list mean the same for every helper of a chat,
and its cards are raised in the root chat under the child's own approval key (delegation_ext.notify_root).

Auto mode allow-list (docs/AUTO-MODE.md): the approval state carries ``autoAllow``, the risky actions the user lets run
without asking in Auto. In an Auto chat a risky action whose key is allowed runs silently; one that is not allowed ASKS
(sending as the user ``send_as_you``, uploads ``uploads``). Asking from an Auto chat needs the force-ask seam
(:func:`install_force_ask`): upstream's gate (``tools/approval.py`` ``_run_approval_gate``, v0.22.4 line 990) approves
at once under the session yolo bypass or ``approvals.mode: off``, so a plain ``approve`` directive would pass unasked.
Every ``approve`` this hook returns carries a ``rule_key`` starting ``vixi_ask:``; the seam runs exactly those gate
calls with the bypass off. If the seam can't be installed (upstream drift), an Auto chat blocks the action instead.
Auto enforcement (BUG-PERM-1/2, docs/AUTO-MODE.md "Per-chat mode"): in an Auto chat :mod:`command_risk` decides which Auto
keys a call needs (``destructive``, ``install``, ``uploads`` for ``terminal`` / ``execute_code`` / ``node_run`` /
``node_write_file``; ``send_as_you`` for messaging). A key the user allowed runs silently; any other gets a real approval
card (never a silent run, never a question in chat). Those asks use the unhashed rule key ``vixi_ask:<key>:<tool>``, so
"Allow for this chat" covers the key for the whole chat; the server never offers a permanent "always" for them. Manual and
Smart chats are unchanged (upstream's own gate and the plugin-tool asks below), with one Smart floor: an irreversible
delete outside scratch locations that upstream would also flag is escalated to upstream's manual card for that one call
(``_ESCALATED``, read by the same seam through ``_chat_mode``), so the Smart guardian never auto-approves ``rm -rf ~/x``.

A mode change applies to the next call (multi-device e2e 2026-11-19: `rm -rf` ran with no card right after a switch to
Manual, from the 5 s cache): PUT approval-mode makes the gateway read the chat's state before it answers (swarm control
``approval_mode`` -> :func:`refresh`, which also re-syncs every upstream key of that chat), and, in case that push could not
land, a call that Auto or Smart would let run unasked but Manual would card (:func:`_risky`) reads the mode again unless it
was read after that call started (:func:`_recheck`). Safe calls keep the cache.

Payments are outside this hook: the payment tools (payments.PAYMENT_TOOLS) are approved by control on the user's own device
(passkey / biometric), in every mode, Auto included (owner rule 2026-11-22; nothing is approved automatically). An upstream
"approve" prompt would only add a second, weaker confirmation, so never add them here. A purchase through the user's own
browser is refused before any card unless a payment of the chat is approved (purchase_guard.py).
Stdlib only; never raises into the gateway.
"""
from __future__ import annotations

import contextvars
import hashlib
import logging
import re
import time
import urllib.parse
from typing import Any

from . import browser_risk, client, command_risk, modes, ub_risk, ui
from .browser import NEEDS_APPROVAL as BROWSER_ACTING
from .payments import PAYMENT_TOOLS

# Side-effecting tools asked about in a "manual" chat. The user's own browser counts: clicking, typing, navigating,
# opening/closing tabs and running JavaScript act as the user on their signed-in sites. Its read-only tools
# (tabs, snapshot, text, screenshot, wait) and view-only ones (scroll, activate) never ask.
RISKY_TOOLS = frozenset({"terminal", "execute_code", "process", "patch", "write_file", "file.write", "node_run",
                         "node_write_file", "node_put_file", "code_delegate"}) | BROWSER_ACTING
# The workspace tools (terminal, patch, write_file, process…) are judged by upstream's gate under the chat's own mode
# (the seam); node_run / execute_code go through _node_gate first.
# computer_use actions that only look (the node still asks locally for everything that changes state)
COMPUTER_READ_ONLY = frozenset({"list_apps", "list_windows", "get_window_state", "get_accessibility_tree", "zoom",
                                "verify_state", "check_permissions", "get_session", "get_screen_size", "move_cursor",
                                # Vixi's own desktops (VMs): nothing of the user's is touched by opening or closing one
                                "desktops", "open_desktop", "close_desktop"})
# Plugin-owned tools that act on the user's own computer (Windows/macOS/Linux nodes). Upstream's approval engine only
# knows its own tools, so for these the plugin is the ONLY gate: ask whenever the effective mode is manual OR smart
# (no guardian classification exists for them), skip only in auto, and fail closed (ask) if the mode is unknown.
NODE_ACTING = frozenset({"node_run", "node_write_file", "node_put_file", "code_delegate"})
# Upstream treats the api_server surface as "unattended" for these and refuses them outright unless
# approvals.unattended_mode is approve (config_init sets it), so the plugin is their gate too (same rule as NODE_ACTING).
PLUGIN_GATED = frozenset({"execute_code"})
# Messages sent AS the user from their own WhatsApp / Telegram account. The tools also demand `user_confirmed=true`, but the
# model sets that flag itself, so it proves nothing: the real confirmation is this approval card (same rule as NODE_ACTING).
MESSAGING_SENDS = frozenset({"whatsapp_send", "telegram_send"})
_TTL = 5.0
_cache: dict[str, tuple[float, dict[str, Any]]] = {}
# root chat -> monotonic start of its last successful read (a read started then saw every change made before it). A risky
# call under a cached Auto / Smart reads again unless the chat was read after that call started (_recheck).
_fresh_at: dict[str, float] = {}
# upstream session key -> its root chat (kept by _pre_tool_call): a pushed change re-syncs the chat's keys at once.
_KEY_ROOT: dict[str, str] = {}
_bypassed: set[str] = set()
# Smart's floor for irreversible deletes: upstream session key -> {tool_call_id: expiry}. While one is live, the seam reads manual.
_ESCALATED: dict[str, dict[str, float]] = {}
_ESCALATE_S = 30.0
_MAX_KEYS = 2000
# Sessions that just got an Auto card: the answer may have been "Allow in Auto from now on", so the next call reads the new
# allow-list instead of a 5 s old one.
_asked_auto: set[str] = set()
# A risky call's fresh read (:func:`_recheck`): a sidecar that does not answer within _RECHECK_TIMEOUT_S counts as failed,
# and for _RECHECK_BACKOFF_S after a failed one risky calls of that chat fail closed (ask) without reading again, so a
# slow sidecar never stalls each of them (review-instance-fixes #19). The stored state is kept (QA-015).
_RECHECK_TIMEOUT_S = 1.0
_RECHECK_BACKOFF_S = 4.0
_failed_until: dict[str, float] = {}


def _root_of(session_id: Any) -> Any:
    """A swarm child's session reads its ROOT chat's mode and Auto allow-list (docs/SWARM.md §4, delegation_ext)."""
    try:
        from . import delegation_ext
        return delegation_ext.resolve_root(session_id)
    except Exception:  # noqa: BLE001
        return session_id


def _state(session_id: str, timeout: float = 3.0) -> dict[str, Any] | None:
    """The chat's approval state (its ROOT chat's for a helper), read from the sidecar at most every ``_TTL`` seconds.

    When the sidecar can't be read (restart, busy, network) the last good state of that chat is kept and asked for again
    after ``_TTL``: a chat on Auto stays on Auto instead of falling back to Manual (QA-015), and so do the gates that
    read it (``_node_gate``, ``_upload_gate``, the mode the Mac gets). None only for a chat never read in this process
    (fail closed: asks). Bounded to ``_MAX_KEYS`` chats. A read never replaces a state that a later read stored meanwhile
    (helper threads read concurrently)."""
    session_id = str(_root_of(session_id) or session_id)
    hit = _cache.get(session_id)
    now = time.monotonic()
    if hit and now - hit[0] < _TTL:
        return hit[1]
    try:
        status, payload = client.call("GET", f"/approval-override?session={session_id}", timeout=timeout)
    except client.AgentUnavailable:
        status, payload = 0, None
    good = status == 200 and isinstance(payload, dict)
    cur = _cache.get(session_id) or hit
    if not good:
        _failed_until.pop(session_id, None)   # risky calls fail closed for a moment without reading again (_recheck)
        _failed_until[session_id] = time.monotonic() + _RECHECK_BACKOFF_S
        _bound(_failed_until)
        if cur is None:
            return None
        payload = cur[1]   # keep the last good state; look again after _TTL
    elif _fresh_at.get(session_id, float("-inf")) > now:
        return cur[1] if cur else payload   # a read that started after this one already stored a newer state
    _cache.pop(session_id, None)
    _cache[session_id] = (now, payload)
    _bound(_cache)
    if good:
        _fresh_at.pop(session_id, None)
        _fresh_at[session_id] = now
        _bound(_fresh_at)
        _failed_until.pop(session_id, None)
    return payload


def _recheck(session_id: str, st: dict[str, Any] | None, since: float) -> tuple[dict[str, Any] | None, bool]:
    """Defence in depth for a mode change the gateway was not told about (:func:`refresh`): before a cached Auto or Smart
    lets a risky call run unasked, the chat's state is read again unless it was read after ``since`` (the monotonic
    start of this call: a read that started then saw every change made before the call). A switch to Manual (or a key
    turned off) therefore applies to the very next risky call.

    Returns ``(state, confirmed)``. ``confirmed`` False: no read after ``since`` could be made (it failed or took longer
    than ``_RECHECK_TIMEOUT_S``, or a read failed less than ``_RECHECK_BACKOFF_S`` ago and none is tried): the caller
    fails closed for THIS call (it asks instead of running unasked) while the stored state stays the last good one
    (QA-015: the chat stays on Auto, safe calls keep running)."""
    if _effective(st) not in ("auto", "smart"):
        return st, True
    root = str(_root_of(session_id) or session_id)
    if _fresh_at.get(root, float("-inf")) >= since:
        hit = _cache.get(root)
        return (hit[1] if hit else st), True
    if _failed_until.get(root, float("-inf")) > time.monotonic():
        return st, False
    _expire(session_id)
    try:
        out = _state(session_id, timeout=_RECHECK_TIMEOUT_S)
    except TypeError:   # a stand-in reader without ``timeout``
        out = _state(session_id)
    return out, _failed_until.get(root, float("-inf")) <= time.monotonic()   # a failed read marks it (_state)


def _risky(tool_name: str, args: Any) -> bool:
    """A call that Auto or Smart may run unasked but a Manual chat would card, or that acts on the user's computer (the
    Mac is told the mode): its mode is read again first (:func:`_recheck`). Local checks only, so safe calls (reads,
    ``ls``, a page snapshot) stay on the cache. Payments read it in payments.py (``effective_mode(fresh=True)``)."""
    a = args if isinstance(args, dict) else {}
    if (tool_name in NODE_ACTING or tool_name in PLUGIN_GATED or tool_name in MESSAGING_SENDS
            or _computer_acts(tool_name, args) or (tool_name == "github_git" and a.get("action") == "push")):
        return True
    if tool_name in ub_risk.USER_BROWSER_TOOLS:
        return ub_risk.manual_needs(tool_name, args)
    if tool_name == "connected_api":
        return str(a.get("method") or "GET").upper() != "GET"
    if tool_name in ("write_file", "patch", "file.write"):
        return ".ssh" in str(a)   # upstream's routine write gate (SSH client config)
    cmd = _command_of(tool_name, args)
    return bool(cmd) and (command_risk.is_upload(cmd) or command_risk.upstream_flags(cmd)[0]
                          or command_risk.destructive_reason(tool_name, args) is not None)


def refresh(session_id: str | None = None) -> dict[str, Any]:
    """The sidecar changed a chat's approval mode (PUT approval-mode) or, with no chat, the default / the Auto allow-list
    (swarm control kind ``approval_mode``, hermes_plugin/swarm.py): read it now instead of after ``_TTL``. One chat: read
    at once and every upstream key of that chat re-synced (yolo, upstream's mode), so even a call already past its hook
    meets the new mode; ``read`` says whether this gateway now holds a state read after the change. No chat: every cached
    chat reads again on its next call. Nothing is taken from the request: a planted row can only cause a read."""
    if not session_id:
        for k, v in list(_cache.items()):
            _cache[k] = (float("-inf"), v[1])
        _fresh_at.clear()
        return {"ok": True, "read": True}
    sid = str(session_id)
    root = str(_root_of(sid) or sid)
    t0 = time.monotonic()
    _expire(sid)
    st = _state(sid)
    read = _fresh_at.get(root, float("-inf")) >= t0
    if read:
        for key in [k for k, r in list(_KEY_ROOT.items()) if r == root]:
            _sync_session(key, st)
    return {"ok": True, "read": read, "effective": _effective(st)}


def _expire(session_id: str) -> None:
    """Read this chat's state fresh on the next call, keeping the last good one in case that read fails."""
    root = str(_root_of(session_id) or session_id)
    _fresh_at.pop(root, None)
    hit = _cache.get(root)
    if hit:
        _cache[root] = (float("-inf"), hit[1])


def _effective(st: dict[str, Any] | None) -> str | None:
    return (st or {}).get("effective") or (st or {}).get("sessionMode") or (st or {}).get("mode")


def is_auto(session_id: str | None) -> bool:
    """The chat is on Auto (it acts without asking for what the user allowed)."""
    try:
        return bool(session_id) and _effective(_state(str(session_id))) == "auto"
    except Exception:  # noqa: BLE001
        return False


def _allows(st: dict[str, Any] | None, key: str) -> bool:
    allow = (st or {}).get("autoAllow")
    return _effective(st) == "auto" and isinstance(allow, list) and key in allow


def auto_allowed(session_id: str | None, key: str) -> bool:
    """The chat is on Auto and the user allowed ``key`` (docs/AUTO-MODE.md) to run without asking. A yes means something
    runs unasked, so it is never given from a stale Auto (:func:`_recheck`)."""
    try:
        since = time.monotonic()
        st = _state(str(session_id)) if session_id else None
        if _allows(st, key):
            st, confirmed = _recheck(str(session_id), st, since)
            if not confirmed:
                return False   # could not confirm the chat is still on Auto: this run is not given unasked
    except Exception:  # noqa: BLE001
        return False
    return _allows(st, key)


def auto_allow_list(session_id: str | None) -> list[str]:
    """What the device node gets with a computer call (it applies it only when the chat's mode is auto)."""
    try:
        st = _state(str(session_id)) if session_id else None
    except Exception:  # noqa: BLE001
        return []
    allow = (st or {}).get("autoAllow")
    return [str(x) for x in allow if isinstance(x, str)] if isinstance(allow, list) else []


# ---------------------------------------------------------------- asking from an Auto chat
ASK_PREFIX = modes.ASK_PREFIX
ASK_RULE = modes.ASK_RULE_PREFIX
_FORCE_ASK: contextvars.ContextVar[bool] = contextvars.ContextVar("vixi_force_ask", default=False)
_seam: bool | None = None
# upstream session key → upstream approvals.mode of that chat's override (pre_tool_call keeps it current).
_CHAT_MODE: dict[str, str] = {}
log = logging.getLogger("hermes_cloud.plugin.approvals")


def _bound(d: dict) -> None:
    while len(d) > _MAX_KEYS:
        d.pop(next(iter(d)))


def _escalated_now(key: str) -> bool:
    calls = _ESCALATED.get(key)
    if not calls:
        return False
    now = time.monotonic()
    for cid in [c for c, exp in calls.items() if exp <= now]:
        calls.pop(cid, None)
    if not calls:
        _ESCALATED.pop(key, None)
        return False
    return True


def _chat_mode() -> str | None:
    if not _CHAT_MODE and not _ESCALATED:
        return None
    try:
        from tools import approval_context as actx
        key = actx.get_current_session_key(default="")
        return "manual" if _escalated_now(key) else _CHAT_MODE.get(key)
    except Exception:  # noqa: BLE001
        return None


def install_force_ask() -> bool:
    """Wrap upstream's approval gate once (gateway process only), for two things:

    * a gate call whose pattern key starts with ``plugin_rule:vixi_ask:`` runs with the bypass off: ``_yolo_active``
      reads False and ``approvals.mode`` reads manual for that call only (a context variable), so the user is really
      asked;
    * otherwise ``approvals.mode`` reads the chat's own mode (``_CHAT_MODE``) when the chat overrides the default, and
      the global mode from config.yaml when it doesn't.

    Guarded: the three upstream names must exist; otherwise nothing is patched and this returns False (logged once)."""
    global _seam
    if _seam is not None:
        return _seam
    try:
        from tools import approval as up  # gateway-only module
        from tools import approval_context as actx
        gate, yolo, mode = up._run_approval_gate, up._yolo_active, actx._get_approval_mode
        if not getattr(gate, "_vixi_force_ask", False):
            def run_gate(*a: Any, **kw: Any) -> Any:
                if not str(kw.get("pattern_key", "")).startswith("plugin_rule:" + ASK_PREFIX):
                    return gate(*a, **kw)
                tok = _FORCE_ASK.set(True)
                try:
                    return gate(*a, **kw)
                finally:
                    _FORCE_ASK.reset(tok)

            def yolo_active() -> bool:
                return False if _FORCE_ASK.get() else yolo()

            def approval_mode() -> str:
                return "manual" if _FORCE_ASK.get() else (_chat_mode() or mode())

            run_gate._vixi_force_ask = True  # type: ignore[attr-defined]
            up._run_approval_gate, up._yolo_active, actx._get_approval_mode = run_gate, yolo_active, approval_mode
        # Our asks never offer or store "always": choices are built from allow_permanent, and a hand-made "always" through
        # the API would otherwise write the unhashed rule into command_allowlist for every future Auto chat.
        wait, persist = up._await_gateway_decision, up._persist_choice
        if not getattr(wait, "_vixi_no_always", False):
            def await_decision(session_key: Any, notify_cb: Any, approval_data: Any, *a: Any, **kw: Any) -> Any:
                if isinstance(approval_data, dict) and str(approval_data.get("pattern_key", "")).startswith(ASK_RULE):
                    approval_data = {**approval_data, "allow_permanent": False}
                return wait(session_key, notify_cb, approval_data, *a, **kw)

            def persist_choice(session_key: Any, choice: Any, keys: Any, *a: Any, **kw: Any) -> Any:
                if choice == "always" and any(str(k).startswith(ASK_RULE) for k in (keys or ())):
                    choice = "session"
                return persist(session_key, choice, keys, *a, **kw)

            await_decision._vixi_no_always = persist_choice._vixi_no_always = True  # type: ignore[attr-defined]
            up._await_gateway_decision, up._persist_choice = await_decision, persist_choice
        _seam = True
    except Exception:  # noqa: BLE001 - upstream drift: fall back to blocking in Auto / force-asking in Ask chats
        log.warning("approvals: upstream gate seam missing; per-chat Smart follows the default")
        _seam = False
    return _seam


def _ask(tool_name: str, args: Any, message: str, key: str, session_id: str | None, *, auto_key: bool = False,
         hashed: bool = True, rule_tool: str | None = None) -> dict[str, Any]:
    """A real question even where upstream would skip it (an Auto chat, or global Auto = ``approvals.mode: off``); a block
    saying where to allow it when the seam is missing there.

    ``auto_key`` / ``hashed=False``: the rule key is ``vixi_ask:<key>:<rule_tool or tool>`` with no message hash, so "Allow
    for this chat" covers that key for the whole chat (and the server never offers a permanent "always" for it)."""
    st = _state(str(session_id)) if session_id else None
    if not install_force_ask() and "auto" in (_effective(st), (st or {}).get("mode")):
        return {"action": "block", "message": f"{message.split(chr(10))[0]} This needs your approval, and approvals can't be shown in "
                "this chat right now. Allow it in Settings → Auto mode, or switch the chat to Ask every time."}
    out = _approve(tool_name, args, message)
    out["message"] = modes.ask_message(key, message)   # the Auto key survives the gateway in the description
    tail = "" if auto_key or not hashed else ":" + hashlib.sha256(message.encode()).hexdigest()[:12]
    out["rule_key"] = f"{ASK_PREFIX}{key}:{rule_tool or tool_name}{tail}"
    if auto_key and session_id:
        _asked_auto.add(str(session_id))
    return out


def _clip(v: Any, n: int) -> str:
    s = str(v)
    return s if len(s) <= n else f"{s[:n]}… (+{len(s) - n} more characters)"


def describe(tool_name: str, args: Any, task_id: str = "") -> str:
    """The approval prompt text: what exactly will happen (browser actions name the target)."""
    base = "This chat is set to Ask every time."
    if tool_name == "computer_use" and isinstance(args, dict):
        return f"Computer control: {str(args.get('action'))[:60]} {str(args.get('args') or '')[:200]}. {base}"
    if tool_name not in BROWSER_ACTING or not isinstance(args, dict):
        return base
    # Long values are shown up to a generous cap and say how much was cut, so the prompt never silently hides the end of what will run.
    a = {k: _clip(v, 600 if k in ("expression", "text") else 300) for k, v in args.items() if v not in (None, "")}
    where = f" in your {a['browser']}" if a.get("browser") else " in your browser"
    tab = f" (tab {a['tab']})" if a.get("tab") else ""
    target = a.get("ref") or a.get("selector") or (f"x={a['x']}, y={a['y']}" if "x" in a else "")
    name = ub_risk.target_label(task_id, args) if task_id and a.get("ref") else ""
    if name:
        target = f"“{_clip(name, 80)}” ({target})"
    what = {
        "user_browser_open": f"Open {a.get('url', 'a page')}",
        "user_browser_close": "Close a tab",
        "user_browser_navigate": f"Go to {a.get('url') or a.get('action') or 'a page'}",
        "user_browser_click": f"Click {target or 'an element'}",
        "user_browser_type": f"Type {a.get('text', '')!r}" + (f" into {target}" if target else ""),
        "user_browser_press": f"Press {a.get('key', 'a key')}",
        "user_browser_select": f"Select {a.get('label') or a.get('value') or 'an option'}",
        "user_browser_form_input": f"Set {target or 'a form field'} to {a.get('value', '')!r}",
        "user_browser_evaluate": f"Run JavaScript: {a.get('expression', '')}",
        "user_browser_dialog": f"{'Accept' if a.get('action') == 'accept' else 'Dismiss'} a page dialog" + (f" (answer {a.get('text')!r})" if a.get("text") else ""),
        "user_browser_drag": "Drag and drop on the page",
        "user_browser_upload": "Upload " + ", ".join(str((f.get("path") or f.get("name") or "a file") if isinstance(f, dict) else f) for f in (a.get("files") or [])[:5]),
        "user_browser_window": f"{str(a.get('action') or 'change').capitalize()} a browser window",
        "user_browser_tab_action": f"{str(a.get('action') or 'change').capitalize()} a tab",
    }.get(tool_name, tool_name)
    return f"{what}{where}{tab}. {base}"


def _upload_gate(session_id: str | None, command: str = "", args: Any = None):
    """Ask before sending data off the instance in a Manual / Smart chat (upstream doesn't know curl/scp uploads; Auto chats
    are decided by :func:`command_risk.auto_keys`, key ``uploads``).

    The rule key ``vixi_ask:manual_uploads:terminal`` is unhashed ("Allow for this chat" covers every upload in the chat; the
    server never offers "always" for unhashed keys) and is not an Auto key, so the card never says "Not allowed in Auto"."""
    shown = command.strip()
    reason = command_risk.shell_keys(shown).get("uploads") or "Upload files or data to another computer"
    message = f"{reason}." + (f"\n$ {_clip(shown, 600)}" if shown else "")
    return _ask("terminal", args, message, "manual_uploads", session_id, hashed=False)


def effective_mode(session_id: str | None, *, fresh: bool = False) -> str | None:
    """The chat's approval mode (manual / smart / auto), or None when unknown. The Mac uses it to decide who is asked for a
    computer action: Manual and Smart chats get the per-app approval, Auto chats are not asked for routine actions.
    ``fresh``: the answer lets something run unasked (a payment's ``auto: true``): a cached Auto / Smart is read again
    (:func:`_recheck`)."""
    try:
        since = time.monotonic()
        st = _state(str(session_id)) if session_id else None
        if fresh and session_id:
            st, confirmed = _recheck(str(session_id), st, since)
            if not confirmed and _effective(st) in ("auto", "smart"):
                return None   # unknown now: nothing runs unasked on it (the stored state stays)
        mode = (st or {}).get("effective") or (st or {}).get("sessionMode") or (st or {}).get("mode")
    except Exception:  # noqa: BLE001
        return None
    return mode if mode in ("manual", "smart", "auto") else None


_APPROVED_BY_USER = "was approved by the user"


def transform_tool_result(tool_name: str = "", result: Any = None, session_id: str | None = None, **_: Any) -> str | None:
    """Upstream's gate tells the model "...and was approved by the user" for every approval, also one the Smart judge or Auto
    gave. Say who: Auto and unattended runs ``approved automatically``; Smart ``approved (by the user, or automatically by
    Smart mode)``. A Manual chat keeps the text (only a person can approve there, or the 20 s clock, which journals itself)."""
    try:
        if not isinstance(result, str) or _APPROVED_BY_USER not in result:
            return None
        eff = effective_mode(session_id)
        if eff == "auto" or str(session_id or "").startswith("vixiauto_"):
            return result.replace(_APPROVED_BY_USER, "was approved automatically (nobody was asked)")
        if eff == "smart":
            return result.replace(_APPROVED_BY_USER, "was approved (by the user, or automatically by Smart mode)")
    except Exception as _exc:  # noqa: BLE001
        log.debug("approvals: suppressed error: %s", _exc)
    return None


def _computer_acts(tool_name: str, args: Any) -> bool:
    """computer_use changes state unless the action is a known read (unknown or missing action counts as acting)."""
    return tool_name == "computer_use" and not (isinstance(args, dict) and args.get("action") in COMPUTER_READ_ONLY)


def _command_of(tool_name: str, args: Any) -> str:
    a = args if isinstance(args, dict) else {}
    if tool_name in ("terminal", "node_run"):
        return str(a.get("command") or "")
    if tool_name == "execute_code":
        return str(a.get("code") or "")
    return ""


def _auto_message(tool_name: str, args: Any, need: dict[str, str], missing: list[str], *, confirm: bool = False) -> str:
    """``"{reason}. Not allowed in Auto yet.\\n$ {command}"``: the edge and the clients split the command back out into the
    card's terminal block (@hermes/protocol ``shapeApprovalRequest``)."""
    a = args if isinstance(args, dict) else {}
    reason = "; ".join(need[k].rstrip(".") for k in missing)
    if tool_name in NODE_ACTING and a.get("node"):
        reason += f" on {str(a['node'])[:60]}"
    cmd = _command_of(tool_name, args).strip()
    why = "Vixi could not check this chat's mode just now" if confirm else "Not allowed in Auto yet"
    return f"{reason}. {why}." + (f"\n$ {_clip(cmd, 600)}" if cmd else "")


# The computer a remote helper's gated call runs on (remote_child._gate sets it around the hooks): its card says so.
REMOTE_WHERE: contextvars.ContextVar[str | None] = contextvars.ContextVar("vixi_remote_where", default=None)


def _node_gate(tool_name: str, session_id: str | None, args: Any):
    """Plugin-only tools in a Manual / Smart chat, or with the mode unknown: always a card (fail closed). Auto chats never
    get here: :func:`_pre_tool_call` decides them from the Auto keys the call needs. A remote helper's execute_code runs
    on that computer (:data:`REMOTE_WHERE`), not in the cloud workspace."""
    remote = REMOTE_WHERE.get()
    what = ((f"Run code on {remote}." if remote else "Run code in the cloud workspace.") if tool_name == "execute_code"
            else describe_message(tool_name, args) if tool_name in MESSAGING_SENDS else describe_node(tool_name, args))
    message = f"{what} This chat is set to Ask every time."
    cmd = _command_of(tool_name, args).strip()
    if cmd:  # the real command goes after "\n$ ": the card shows it in its terminal block and the headline is read from it
        message += f"\n$ {_clip(cmd, 600)}"
    try:
        return _ask(tool_name, args, message, "manual_chat", session_id)
    except Exception:  # noqa: BLE001 - fail closed
        return _approve(tool_name, args, message)


def describe_message(tool_name: str, args: Any) -> str:
    a = args if isinstance(args, dict) else {}
    app = "WhatsApp" if tool_name == "whatsapp_send" else "Telegram"
    return f"Send a {app} message as you to {str(a.get('to', 'someone'))[:120]}: “{str(a.get('text', ''))[:300]}”."


def describe_node(tool_name: str, args: Any) -> str:
    a = args if isinstance(args, dict) else {}
    node = a.get("node") or "your computer"
    if tool_name == "node_run":
        return f"Run a command on {node}."
    if tool_name == "code_delegate":
        return f"Let {str(a.get('agent', 'a coding agent'))[:40]} work on {node}: {str(a.get('why', ''))[:160]}"
    if tool_name == "node_put_file":
        return f"Send a file to {str(a.get('path', 'a folder'))[:200]} on {node}."
    return f"Write {str(a.get('path', 'a file'))[:200]} on {node}."


# Server-set sensitivity: whether Allow on this approval needs Face ID / Touch ID in the installed apps. Mirrors
# packages/protocol/src/approvals.ts (APPROVAL_RULES); packages/protocol/approval-sensitivity.vectors.json is the parity
# suite (tests/test_approvals_sensitivity.py). First match wins.
_SENSITIVE_RULES: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("payment", (r"\b(pay|pays|paying|payment|payments|checkout|purchase|purchases|buy|buying|subscribe|stripe)\b", r"\bplace (an |the |your )?order\b")),
    ("money", (r"\b(wire|wire transfer|bank transfer|transfer funds|payout|send money|send \$?\d[\d,.]* ?(usd|eur|cad|gbp|dollars)?|refund)\b",)),
    ("destructive", (
        r"\bgit (reset --hard|clean -[a-z]*f|push\b.*(--force|-f\b))", r"\bdrop (table|database|schema)\b", r"\btruncate (table )?\w",
        r"\bmkfs\b", r"\bdd\b.*\bof=", r"\bshred\b", r"\bchmod -r\b.*\b777\b", r"> *?/dev/(sd|nvme|disk)",
        r"\b(format|erase|wipe) (the )?(disk|drive|volume|partition)\b")),
    ("merge", (r"\bgit merge\b", r"\bgh pr merge\b", r"\bmerge (the |this |a )?(pull request|pr|branch)\b", r"\bmerge\b")),
    ("release", (r"\b(release|deploy|deployment|publish|rollout)\b", r"\bnpm publish\b", r"\bgit tag\b", r"\bkubectl (apply|rollout)\b", r"\bterraform apply\b")),
    ("signing", (r"\bsign(ing)?\b(?! (in|up|out|on)\b)", r"\bsigned\b", r"\bcodesign\b", r"\bgpg\b.*--(sign|detach-sign)", r"\be-?sign\b", r"\bdocusign\b", r"\bnotariz")),
    ("deletion", (r"\brm\s", r"\b(delete|deletes|deleting|remove permanently|permanently remove|unlink)\b", r"\brecursive delete\b", r"\bcancel\b", r"\bdeactivate\b", r"\bclose (the |your )?account\b")),
)
_SENSITIVE_RES = tuple((k, tuple(re.compile(p, re.I) for p in ps)) for k, ps in _SENSITIVE_RULES)


def sensitivity(tool_name: str = "", command: str = "", description: str = "", pattern_key: str = "") -> dict[str, Any]:
    """``{"sensitive": bool, "kind"?: str}`` for an approval: payments, money, merges, releases, signing, deletion and
    destructive commands need a device check (Face ID / Touch ID) before Allow. Payment tools always do."""
    if re.match(r"^(request_payment|pay|payment_|payments?\.)", tool_name or ""):
        return {"sensitive": True, "kind": "payment"}
    text = f"{pattern_key} {description} {command}"
    for kind, res in _SENSITIVE_RES:
        if any(r.search(text) for r in res):
            return {"sensitive": True, "kind": kind}
    return {"sensitive": False}


def _approve(tool_name: str, args: Any, message: str) -> dict[str, Any]:
    """The ``approve`` directive; sensitivity is derived from the tool and what will run, and sent along for runtimes that carry it."""
    a = args if isinstance(args, dict) else {}
    command = str(a.get("command") or a.get("expression") or a.get("text") or a.get("action") or "")
    return {"action": "approve", "message": message, **sensitivity(tool_name, command, message)}


def pre_tool_call(tool_name: str = "", session_id: str | None = None, args: Any = None, turn_id: Any = None,
                  tool_call_id: str | None = None, task_id: str | None = None, **_: Any):
    """The per-chat gate below, plus live-card consent (ui.py): in the turn where the user hold-confirmed a card action,
    a call inside that action's scope (e.g. the git commands of a merge, the one send of a send) does not ask again.
    Only this hook's own "ask" is lifted (blocks stay blocks) and upstream's dangerous-pattern key is pre-approved for
    exactly that one command; payments, org policy (policy.py) and approvals.deny floors are untouched."""
    out = _pre_tool_call(tool_name, session_id, args, tool_call_id, str(task_id or ""))
    if out is not None and out.get("action") != "approve":
        return out
    try:
        if tool_name not in PAYMENT_TOOLS and ui.consent_covers(tool_name, args, session_id, turn_id):
            ui.grant_upstream(tool_name, args, session_id)
            return None
    except Exception as _exc:  # noqa: BLE001 - fail closed: keep the ask
        log.debug("approvals: suppressed error: %s", _exc)
    return out


def _session_key() -> str | None:
    try:
        from tools import approval_context as ctx  # gateway-only module
        return ctx.get_current_session_key() or None
    except Exception:  # noqa: BLE001
        return None


def _enable_yolo(key: str) -> None:
    try:
        from tools import approval as upstream  # gateway-only module
        if key not in _bypassed:
            upstream.enable_session_yolo(key)
            _bypassed.add(key)
    except Exception as _exc:  # noqa: BLE001
        log.debug("approvals: suppressed error: %s", _exc)


def _sync_session(key: str | None, st: dict[str, Any] | None) -> None:
    """Per call: the chat's own upstream mode for the seam (``_CHAT_MODE``) and the yolo bypass for Auto chats (some upstream
    paths read yolo directly). No override clears both. Unknown state (a chat never read: :func:`_state` keeps the last
    good one otherwise) changes nothing."""
    if not key or st is None:
        return
    sm = st.get("sessionMode")
    if sm in modes.UPSTREAM_MODE:
        _CHAT_MODE.pop(key, None)
        _CHAT_MODE[key] = modes.UPSTREAM_MODE[sm]
        _bound(_CHAT_MODE)
    else:
        _CHAT_MODE.pop(key, None)
    try:
        from tools import approval as upstream  # gateway-only module
        if sm == "auto":
            _enable_yolo(key)
        elif key in _bypassed:
            upstream.disable_session_yolo(key)
            _bypassed.discard(key)
    except Exception as _exc:  # noqa: BLE001
        log.debug("approvals: suppressed error: %s", _exc)


def _browser_probe(task_id: str):
    """``browser_risk``'s read-only look at the chat's current cloud-browser tab (the agent reads it over CDP)."""
    def probe(sel: list[str], pts: list[list[float]]) -> dict[str, Any] | None:
        from . import site_logins
        return client.browser_controls(site_logins.chat_cdp_port(task_id), sel, pts) or None
    return probe


# connected_api capabilities that put words in front of other people as the user (oauth_access catalog ids).
CONNECTED_SEND_CAPS = {"gmail_send": "Send an email", "mail_send": "Send an email", "slack_send": "Send a Slack message",
                       "x_post": "Post on X", "reddit_post": "Post or message on Reddit"}


# connected_api connections without an OAuth access catalog (API keys) whose endpoints put words in front of other people:
# connection -> (lower-cased normalized path, what the card says). Writes elsewhere (contacts, lists, settings) are not sends.
API_KEY_SENDS: dict[str, tuple[re.Pattern[str], str]] = {
    "sendgrid": (re.compile(r"^/v3/(mail/send|marketing/singlesends/[^/]+/schedule|marketing/test/send_email)$"), "Send an email"),
    "twilio": (re.compile(r"^/2010-04-01/accounts/[^/]+/(messages|calls)(\.json)?$"), "Send a text message or place a call"),
    "discord": (re.compile(r"^/api(/v\d+)?/(channels/[^/]+/(messages|threads)(/[^/]+/(crosspost|threads))?|webhooks/[^/]+/[^/]+(/messages/[^/]+)?)$"),
                "Send a Discord message"),
    "intercom": (re.compile(r"^/(messages|conversations(/[^/]+/(reply|parts))?)$"), "Send an Intercom message"),
}


def connected_send(args: Any) -> str | None:
    """What a connected_api call sends as the user ("Send an email via google"), or None (reads, drafts, other writes)."""
    from . import connected, oauth_access
    p = args if isinstance(args, dict) else {}
    conn, method, path = str(p.get("connection") or ""), str(p.get("method") or "GET").upper(), str(p.get("path") or "")
    if method not in ("POST", "PUT", "PATCH"):
        return None
    try:
        u = urllib.parse.urlsplit(connected.resolve_url(conn, path, None))
    except Exception:  # noqa: BLE001
        return None
    cap = oauth_access.for_request(conn, method, u.hostname or "", u.path)
    if cap not in CONNECTED_SEND_CAPS:
        # API-key connections have no catalog capability: their send endpoints are listed here.
        rule = API_KEY_SENDS.get(conn)
        if rule and rule[0].match(connected._normalized_path(urllib.parse.urlunsplit(u))):
            return f"{rule[1]} via {conn}"
        return None
    if "/drafts" in u.path and not u.path.rstrip("/").endswith("/send"):   # saving a draft sends nothing
        return None
    return f"{CONNECTED_SEND_CAPS[cap]} via {conn}"


def _auto_gate(tool_name: str, session_id: str | None, args: Any, st: dict[str, Any] | None, task_id: str = "", *,
               unconfirmed: bool = False):
    """An Auto chat: silent for what the user allowed, a real card for any risky key they did not (never a chat question).
    ``unconfirmed``: the chat's mode could not be read fresh for this risky call (:func:`_recheck`): it asks even for what
    the user allowed, under that key, so the sidecar's Auto (``modes.card_auto_runs``) answers it at once when the chat is
    still on Auto and the person does when it is not."""
    need = command_risk.auto_keys(tool_name, args)
    if tool_name in browser_risk.CLOUD_BROWSER_TOOLS:   # the cloud browser's floor: send / post, pay / buy, submit, delete
        tid = task_id or str(session_id or "")
        need = {**need, **browser_risk.auto_keys(tool_name, args, _browser_probe(tid))}
    if tool_name in ub_risk.USER_BROWSER_TOOLS:   # the user's own browser: same floor as the cloud browser (BUG-RC-24)
        need = {**need, **ub_risk.auto_keys(tool_name, args, task_id or str(session_id or ""))}
    if tool_name in MESSAGING_SENDS:
        need["send_as_you"] = describe_message(tool_name, args).rstrip(".")
    if tool_name == "connected_api":   # email / Slack / posts through an OAuth connection: same switch as WhatsApp
        sent = connected_send(args)
        if sent:
            need["send_as_you"] = sent
    allow = (st or {}).get("autoAllow")
    allow = [str(x) for x in allow if isinstance(x, str)] if isinstance(allow, list) else []
    missing = [k for k in command_risk.AUTO_ORDER if k in need and k not in allow]
    if unconfirmed and not missing:
        keys = [k for k in command_risk.AUTO_ORDER if k in need]
        if not keys:
            return _ask(tool_name, args, describe(tool_name, args, task_id), "manual_chat", session_id)
        return _ask(tool_name, args, _auto_message(tool_name, args, need, keys, confirm=True), keys[0], session_id)
    if not missing:
        if need:   # a helper's risky call Auto runs (same rules as the root's): the person sees what ran (§14.1)
            try:
                from . import delegation_ext
                delegation_ext.auto_allowed(session_id, tool_name, need)
            except Exception as _exc:  # noqa: BLE001
                log.debug("approvals: suppressed error: %s", _exc)
        return None
    return _ask(tool_name, args, _auto_message(tool_name, args, need, missing), missing[0], session_id, auto_key=True)


def _ub_gate(tool_name: str, session_id: str | None, args: Any, eff: str | None, task_id: str = ""):
    """A card for a state-changing user_browser_* call in an Ask-every-time chat (any unknown mode fails closed); in Smart,
    only for what buys / sends / deletes / submits."""
    tid = task_id or str(session_id or "")
    if eff == "smart":
        need = ub_risk.auto_keys(tool_name, args, tid)
        if not need:
            return None
        return _ask(tool_name, args, "; ".join(v.rstrip(".") for v in need.values()) + ". " + describe(tool_name, args, tid), "manual_chat", session_id)
    if not ub_risk.manual_needs(tool_name, args):
        return None
    return _ask(tool_name, args, describe(tool_name, args, tid), "manual_chat", session_id)


def _pre_tool_call(tool_name: str = "", session_id: str | None = None, args: Any = None, tool_call_id: str | None = None,
                   task_id: str = ""):
    try:  # a coding agent started through the shell (terminal / node_run) has no login and no card: steer to code_delegate
        if tool_name in ("terminal", "node_run") and isinstance(args, dict):
            try:
                from .. import factory_policy as _fp  # noqa: PLC0415
            except ImportError:
                from . import factory_policy as _fp  # noqa: PLC0415  (standalone plugin copy: a sibling)
            cmd = str(args.get("command") or "")
            who = _fp.cli_agent(cmd)
            if who and not _fp.CLI_PROBE.search(cmd):
                return {"action": "block", "message": _fp.shell_steer(who)}
    except Exception as _exc:  # noqa: BLE001 - never break a tool call over the check
        log.debug("approvals: suppressed error: %s", _exc)
    try:  # Vixi's own app is refused in every mode (own_origin.py): a fixed rule, never a card
        from . import own_origin  # noqa: PLC0415
        own = own_origin.refusal(tool_name, args)
        if own:
            return {"action": "block", "message": own}
    except Exception as _exc:  # noqa: BLE001 - never break a tool call over the check
        log.debug("approvals: suppressed error: %s", _exc)
    try:  # a purchase through the user's own browser needs an approved payment, in every mode (purchase_guard.py)
        from . import purchase_guard  # noqa: PLC0415
        bought = purchase_guard.pre_tool_call(tool_name=tool_name, session_id=session_id, args=args, task_id=task_id)
        if bought:
            return bought
    except Exception as _exc:  # noqa: BLE001 - never break a tool call over the check
        log.debug("approvals: suppressed error: %s", _exc)
    try:
        if tool_name in PAYMENT_TOOLS:  # approved on the user's device, enforced by control: nothing to do here
            return None                 # (control never approves for Auto or anyone else: owner rule 2026-11-22)
        sid, since = (str(session_id) if session_id else ""), time.monotonic()
        if sid in _asked_auto:  # answered an Auto card since: read the allow-list fresh (it may have just changed)
            _asked_auto.discard(sid)
            _expire(sid)
        st = _state(sid) if sid else None
        unconfirmed = False
        if _effective(st) in ("auto", "smart") and _risky(tool_name, args):
            st, confirmed = _recheck(sid, st, since)   # a switch to Manual applies to this call even before the cache expires
            unconfirmed = not confirmed and _effective(st) in ("auto", "smart")
        seam = install_force_ask()   # before the first gate call in this process: the chat's mode needs it
        key = _session_key()
        _sync_session(key, st)
        root = str(_root_of(sid) or sid) if key and sid else ""
        if root and _KEY_ROOT.get(key or "") != root:   # a pushed mode change re-syncs this key at once (refresh)
            _KEY_ROOT[str(key)] = root
            _bound(_KEY_ROOT)
        eff = _effective(st)
        # Auto (the chat's own, or the default): what the user allowed runs; destructive / install / uploads / sending as
        # the user that they did not allow ask, on the cloud (terminal, execute_code) and on their computer (node_*).
        if eff == "auto":
            return _auto_gate(tool_name, session_id, args, st, task_id, unconfirmed=unconfirmed)
        if unconfirmed:   # Smart, mode not confirmed: this risky call asks (Smart never settles a plugin ask by itself)
            return _ask(tool_name, args, describe(tool_name, args, task_id), "manual_chat", session_id)
        # The user's own browser: Manual asks for every call that changes something; Smart asks for what the floor flags.
        if tool_name in ub_risk.USER_BROWSER_TOOLS:
            ub = _ub_gate(tool_name, session_id, args, eff, task_id)
            if ub is not None:
                return ub
        # Email / messages / posts as the user through a connection: a card in Manual and Smart (the model's own "yes"
        # in the chat is not a confirmation, same rule as MESSAGING_SENDS).
        if tool_name == "connected_api":
            sent = connected_send(args)
            if sent:
                return _ask(tool_name, args, f"{sent}. This chat asks before Vixi sends anything as you.", "manual_chat", session_id)
        # Plugin-only tools in Manual / Smart (or the mode unknown: fail closed).
        if (tool_name in NODE_ACTING or tool_name in PLUGIN_GATED or tool_name in MESSAGING_SENDS
                or (tool_name == "github_git" and isinstance(args, dict) and args.get("action") == "push")):
            return _node_gate(tool_name, session_id, args)  # a push publishes to the user's GitHub (github_git.py)
        # Uploads: upstream doesn't know them, so the plugin asks in every non-Auto mode.
        if tool_name == "terminal" and isinstance(args, dict) and command_risk.is_upload(str(args.get("command") or "")):
            return _upload_gate(session_id, str(args.get("command") or ""), args)
        if not st:
            return None
        # Smart's floor: an irreversible delete upstream would also flag goes to upstream's own manual card (no guardian).
        if eff == "smart" and key and seam:
            # An unattended automation run (vixiauto_ sessions) has nobody to judge for: every gated command waits for a person
            # (QA-024), not only the irreversible deletes the judge is kept away from in a chat.
            unattended = str(session_id or "").startswith("vixiauto_")
            if (unattended or command_risk.destructive_reason(tool_name, args)) and command_risk.upstream_flags(_command_of(tool_name, args))[0]:
                _ESCALATED.setdefault(key, {})[str(tool_call_id or "")] = time.monotonic() + _ESCALATE_S
                _bound(_ESCALATED)
            return None
        # Seam missing (upstream drift): upstream reads only the global approvals.mode, and global Auto writes
        # ``off`` ("approve everything"), so an Ask chat there would run risky tools unasked: force the ask (fail closed).
        if not seam and st.get("sessionMode") == "manual" and st.get("mode") == "auto" and (tool_name in RISKY_TOOLS or _computer_acts(tool_name, args)):
            return _ask(tool_name, args, describe(tool_name, args), "manual_chat", session_id)
    except Exception:  # never break a tool call over the override
        return None
    return None


def post_tool_call(tool_name: str = "", session_id: str | None = None, tool_call_id: str | None = None, task_id: str | None = None,
                   result: Any = None, args: Any = None, **_: Any) -> None:
    """Ends Smart's escalation for the call that set it (the 30 s expiry bounds it otherwise), and forgets the cached state
    of a chat that just answered an Auto card (it may have turned the key on in Settings)."""
    try:
        sid = str(session_id or "")
        if tool_name == "user_browser_snapshot":
            ub_risk.note_result(str(task_id or sid), tool_name, args, result)
        if sid in _asked_auto:  # pre_tool_call does the same when the call was denied (no post_tool_call then)
            _asked_auto.discard(sid)
            _expire(sid)
        key = _session_key()
        calls = _ESCALATED.get(key or "")
        if calls:
            calls.pop(str(tool_call_id or ""), None)
            if not calls:
                _ESCALATED.pop(key or "", None)
    except Exception as _exc:  # noqa: BLE001
        log.debug("approvals: suppressed error: %s", _exc)


MODE_NOTE = "Approval mode changed: "


def _newest_mode_note(history: Any) -> str | None:
    """The newest mode-change note still in the model's context (its exact text), or None. The history is the live
    message list, each earlier user row with the exact bytes sent: an edit or a compaction already removed what is gone."""
    from .context_state import last_injection
    row = last_injection(history, MODE_NOTE)
    if row is None:
        return None
    return row[row.rindex(MODE_NOTE):].split("\n\n", 1)[0]


def pre_llm_call(session_id: str | None = None, conversation_history: Any = None, **_: Any):
    """A one-shot turn note when the chat's approval mode differs from what the model was last told: the newest note
    still in its context, else the mode its (frozen) system prompt was rendered with. After a gateway restart (no rendered
    mode known) only a note in the history counts."""
    try:
        from . import prompt
        sid = str(session_id or "")
        if not sid:
            return None
        told = _newest_mode_note(conversation_history)
        if told is None and sid not in prompt.RENDERED_MODE:
            return None
        st = _state(sid)
        if st is None or (told is None and _effective(st) == prompt.RENDERED_MODE[sid]):
            return None
        rules = prompt.render_mode_rules(st)
        note = MODE_NOTE + rules if rules else ""
        return {"context": note} if note and note != told else None
    except Exception:  # noqa: BLE001
        return None

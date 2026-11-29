"""A swarm helper whose agent loop runs on another of the person's computers (docs/handoffs/multi-device.md §4).

Upstream builds the child AIAgent here as always (registry, member row, events, approvals key, spend tags); only
``child.run_conversation`` is replaced (p08 seam ``vixi_swarm.remote_runner``) by :func:`run`, which drives the loop on
the helper host through the sidecar broker (remote_helpers.py) and makes the child look alive and accurate to upstream:

* every host progress callback is replayed on ``child.tool_progress_callback`` (subagent.tool events, step labels,
  delegation_ext progress/budget hooks all fire as for a local child);
* the activity clock / api_call_count / current_tool the heartbeat watches are copied from the host, so a busy remote
  helper is never declared stale;
* spend counters are copied (delegation_ext prices them exactly like a local helper);
* upstream steer (``child.steer``) and stop (``child.interrupt`` / ``is_interrupted``) are forwarded;
* the host's ``messages_tail`` comes back as ``messages`` (partial text on interrupt, tool trace);
* the host's streamed text (``text`` events, coalesced there ≤ 4/s) goes to upstream's ``stream_callback`` (its
  ``relay_text(delta)``: ``subagent.text`` for the screens watching this helper);
* the conversation is rebuilt from those events and kept here (``swarm_transcripts``: the helper's own chat view), since
  the host keeps no session;
* every tool call on the host first passes the Vixi gate here (``gate`` events, :func:`_gate`): the same pre_tool_call
  hooks a local helper's call meets, in this helper's thread under its approval key, card and all;
* approvals and gates run on worker threads (the loop keeps polling, so a host that vanishes mid-approval is still
  settled lost after 105 s and its card withdrawn), and the answer is re-sent until the host takes it or the helper ends.

A remote helper never delegates further: its ``delegation`` toolset is stripped and the orchestrator text removed from
its prompt (grandchildren on the host would have no member rows, no events and no approval routing).

If the host vanishes the broker settles the helper ``interrupted`` after its grace; the run's resume path takes it from
there. Placement (which members go remote) is ``delegation_ext.place``.
"""
from __future__ import annotations

import contextvars
import json
import logging
import queue
import re
import threading
import time
from typing import Any, Callable

from . import client

log = logging.getLogger("hermes_cloud.remote_child")

POLL_WAIT_S = 20.0
QUEUE_MAX_S = 1800.0      # a full host keeps the member queued (contract §2: never refused for host load)
QUEUE_POLL_S = 5.0
APPROVAL_RETRY_S = (1, 2, 5, 10, 20, 30)
APPROVAL_DELIVER_MAX_S = 3600.0   # = the host's APPROVAL_WAIT_S: past it nobody there waits for the answer
TRANSCRIPT_FLUSH_S = 2.0          # transcript writes are batched (at most one per this, plus the final one)
SIDECAR_RETRY_S = (1, 2, 5, 10, 20, 30)   # the sidecar socket unreachable while polling: retried, then the host stopped
# upstream's orchestrator block (tools/delegate_tool_progress.py _ORCHESTRATOR_BLOCK + its depth note)
_ORCHESTRATOR = re.compile(r"\n*## Subagent Spawning \(Orchestrator Role\)\n.*?[Nn]o parameter override is available\.", re.S)
NO_DELEGATION = ("You cannot start helpers of your own on this computer (delegate_task is not available here): do the work "
                 "yourself, and if part of it needs a separate helper, say so in your result.")
COUNTERS = ("session_estimated_cost_usd", "session_input_tokens", "session_output_tokens", "session_prompt_tokens",
            "session_completion_tokens", "session_cache_read_tokens", "session_cache_write_tokens", "session_api_calls")


def _sock(method: str, path: str, body: Any = None, timeout: float = 30.0) -> dict[str, Any]:
    status, payload = client.call(method, path, body, timeout=timeout)
    if status >= 400:
        err = (payload or {}).get("error") if isinstance(payload, dict) else None
        raise RemoteError(str((err or {}).get("code") or status), str((err or {}).get("message") or payload))
    return payload if isinstance(payload, dict) else {}


class RemoteError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code, self.message = code, message


def spec_for(child: Any, goal: str) -> dict[str, Any]:
    """What the host needs to run the same loop: the route the primary resolved (never the key or endpoint: the host
    gets its own from control), the child's prompt, toolsets and budget."""
    swarm_schemas: dict[str, Any] = {}
    try:
        from . import swarm as swarm_tools
        swarm_schemas = {k: v for k, v in swarm_tools.SCHEMAS.items()
                         if k in ("board_read", "board_post", "claim", "handoff", "send_to", "wait_for_message", "ask_user")}
    except Exception as _exc:  # noqa: BLE001
        log.debug("remote_child: suppressed error: %s", _exc)
    # The task was written on the primary ("on the computer named B"); the helper must know it already IS on B, or it looks
    # for node_run (not in its tools) and refuses (staging 2026-11-18). Its terminal and file tools act on this computer.
    m = getattr(child, "_vixi_member", None)
    where = str(getattr(m, "node", "") or "").strip()
    here = (f"You are running directly on the computer named \"{where}\". " if where else
            "You are running directly on the computer this task names. ") + (
        "Your terminal and file tools act on this computer itself: use them for this task. You do not need node_run or "
        "any other remote tool to reach it.")
    base = getattr(child, "ephemeral_system_prompt", None)
    # Depth stops here (instance.md §5.5): the host's fresh AIAgent is depth 0, so a `delegation` toolset would spawn
    # grandchildren ON THE HOST, invisible to the tree (no member rows, no events, no approval routing).
    if base:
        base = _ORCHESTRATOR.sub("", str(base)).rstrip()
    here = f"{here} {NO_DELEGATION}"
    toolsets = [t for t in (getattr(child, "enabled_toolsets", None) or []) if t != "delegation"]
    disabled = list(dict.fromkeys([*(getattr(child, "disabled_toolsets", None) or []), "delegation"]))
    return {
        "goal": goal, "system_prompt": f"{base}\n\n{here}" if base else here,
        "model": getattr(child, "model", None), "provider": getattr(child, "provider", None),
        "api_mode": getattr(child, "api_mode", None), "reasoning_config": getattr(child, "reasoning_config", None),
        "request_overrides": getattr(child, "request_overrides", None) or {},
        "toolsets": toolsets or None,
        "disabled_toolsets": disabled,
        "max_iterations": getattr(child, "max_iterations", 50),
        # The host asks this side's gate before every tool call (_gate); mirrored inside swarm_schemas for a node app
        # that predates the key (it forwards only the spec keys it knows).
        "pre_tool_gate": True, "swarm_schemas": {**swarm_schemas, "_pre_tool_gate": True},
        # p22: the helper's model calls carry the same spend-log tags as a local helper (kind helper, its run and chat)
        "spend_tags": getattr(child, "_vixi_spend_tags", None),
    }


def _apply_activity(child: Any, ev: dict[str, Any]) -> None:
    try:
        child._last_activity_ts = time.time()
        child._last_activity_desc = f"remote: {ev.get('current_tool') or 'thinking'}"
        if isinstance(ev.get("api_call_count"), int):
            child._api_call_count = ev["api_call_count"]
        child._current_tool = ev.get("current_tool")
        _apply_usage(child, ev.get("usage"))
    except Exception as _exc:  # noqa: BLE001
        log.debug("remote_child: suppressed error: %s", _exc)


def _apply_usage(child: Any, usage: Any) -> None:
    if not isinstance(usage, dict):
        return
    for k in COUNTERS:
        v = usage.get(k)
        if isinstance(v, (int, float)):
            try:
                setattr(child, k, v)
            except Exception as _exc:  # noqa: BLE001
                log.debug("remote_child: suppressed error: %s", _exc)


def _pending_steer(child: Any) -> str | None:
    """Take what upstream queued with child.steer() (we deliver it to the host instead of the local loop)."""
    try:
        from agent import interrupt_control as ic
        with ic._ic_lock(child, "_pending_steer_lock"):
            parts = ic._steer_parts(child)
            if not parts:
                return None
            ic._set_steer_parts(child, [])
        return "\n".join(t for _, t in parts if t)
    except Exception:  # noqa: BLE001
        text = getattr(child, "_pending_steer", None)
        if text:
            child._pending_steer = None
        return text


def _ids(child: Any, tool_call_id: str = "") -> dict[str, str]:
    return {"task_id": str(getattr(child, "_subagent_id", "") or ""), "session_id": str(getattr(child, "session_id", "") or ""),
            "tool_call_id": tool_call_id, "turn_id": str(getattr(child, "_current_turn_id", "") or "")}


def _where(m: Any) -> str:
    """The helper's computer as the person names it (the card says where the call runs), or "your computer"."""
    node = str(getattr(m, "node", "") or "").strip()
    if not node:
        return "your computer"
    try:
        from . import delegation_ext as dx
        n = dx.find_node(node) or {}
        return str(n.get("name") or node)[:60]
    except Exception:  # noqa: BLE001
        return node[:60]


def _gate(ev: dict[str, Any], child: Any = None) -> tuple[str, str]:
    """One tool call on the helper's computer meets the gate the same call meets in a local helper, here in this helper's
    thread: upstream's pre_tool_call hooks under its approval key (hermes_plugin/approvals.py reads the chat's
    Manual/Smart/Auto mode here, with the Auto allow-list, uploads, installs, execute_code, own-app refusals; org policy;
    delegation_ext's tool budget). A due card shows on every screen and this waits for the person; it names the computer
    the call runs on (``approvals.REMOTE_WHERE``: never "the cloud workspace"). ``("once", "")`` runs the call there,
    ``("deny", why)`` blocks it with upstream's own message. Fails closed."""
    tool = str(ev.get("tool") or "")
    args = dict(ev["args"]) if isinstance(ev.get("args"), dict) else {}
    try:
        from hermes_cli.plugins import _dispatch_pre_tool_call_hooks
        from . import approvals as ap
        from . import delegation_ext as dx
        m = dx.member_by_id(str(getattr(child, "_subagent_id", "") or ""))
        key = str(getattr(m, "approval_key", "") or "") if m is not None else ""
        token = actx = None
        if key:      # cards and remembered choices under this helper's own key (the child thread's own context has it too)
            from tools import approval_context as actx
            token = actx.set_current_session_key(key)
        where = ap.REMOTE_WHERE.set(_where(m))
        try:
            block, _ = _dispatch_pre_tool_call_hooks(tool, args, **_ids(child, str(ev.get("tool_call_id") or "")))
        finally:
            ap.REMOTE_WHERE.reset(where)
            if actx is not None and token is not None:
                actx.reset_current_session_key(token)
    except Exception:  # noqa: BLE001
        log.warning("remote gate for %s failed; blocked", tool, exc_info=True)
        return "deny", f"BLOCKED: the approval check for {tool} failed on the main computer, so it did not run."
    if block:
        log.info("remote gate for %s: blocked (%s)", tool, str(block)[:160])
        return "deny", str(block)
    return "once", ""


# A card that only the person answers: the answer timer and Auto never settle a plugin rule that is not a Vixi ask
# (modes._foreign_plugin_rule: they leave it to its owner, here the person). A write to an agent-instruction file gets
# upstream's own key instead (modes.PROTECTED_WRITE_KEY), so its card reads exactly like a local helper's (floor
# "instructions", never "org").
ALWAYS_ASK_KEY = "plugin_rule:protected_instruction_file"


def _not_a_command(ev: dict[str, Any]) -> bool:
    """An ask that is not a shell command: upstream's always-ask write guard for AGENTS.md / CLAUDE.md / SOUL.md /
    .cursorrules (and other ``<write to …>`` file guards). A host forwards the callback's scopes (both off for that
    guard); an older host sends only the ``<write to …>`` display."""
    if ev.get("allow_permanent") is False and ev.get("allow_session") is False:
        return True
    return str(ev.get("command") or "").lstrip().startswith("<write to ")


def _smart_floor(child: Any, command: str) -> bool:
    """Smart's floor for irreversible deletes (approvals._pre_tool_call), re-derived for this command right before the
    guard: the escalation the gate set expires after 30 s, and the host's approval may arrive later than that (a verdict
    re-sent across a short outage), when the Smart guardian would otherwise decide the delete."""
    from . import approvals as ap
    from . import command_risk
    sid = str(getattr(child, "session_id", "") or "")
    st = ap._state(sid) if sid else None
    if ap._effective(st) != "smart" or not ap.install_force_ask():
        return False
    unattended = sid.startswith("vixiauto_")     # as the gate reads it (the call's own session)
    return bool((unattended or command_risk.destructive_reason("terminal", {"command": command}))
                and command_risk.upstream_flags(command)[0])


def _ask_person(ev: dict[str, Any], m: Any, cb: Callable[..., str]) -> str:
    """A non-command ask: always a card on the helper's own queue, one operation, never judged as a shell command (no
    pattern matches ``<write to AGENTS.md>``, so the terminal guard approved it silently) and never answered by the
    answer timer or Auto (:data:`ALWAYS_ASK_KEY`; upstream's ``protected_instruction_file`` for an agent-instruction file,
    as a local helper's card has it), as upstream's own guard requires."""
    from . import modes
    command = str(ev.get("command") or "")
    key = modes.PROTECTED_WRITE_KEY if modes.protected_write(ev) else ALWAYS_ASK_KEY
    choice = cb(command, str(ev.get("description") or "")[:1000], allow_permanent=False, allow_session=False,
                pattern_key=key, pattern_keys=[key])
    ok = choice in ("once", "session", "always")
    log.info("remote ask %r: %s by the person", command[:120], "approved" if ok else "denied")
    return "once" if ok else "deny"


def _approve(ev: dict[str, Any], child: Any = None) -> str:
    """A flagged command on the helper's computer meets exactly what the same terminal call meets in a local helper, here
    in this helper's thread (it carries the root chat's session key): upstream's pre_tool_call hooks first (our per-chat
    Manual/Smart/Auto mode, the Auto allow-list, org policy, deny floors: hermes_plugin/approvals.py), then the terminal
    tool's own guard. Cards show on every screen; remembered choices apply. Fails closed. A ``gated`` ask comes from a
    host whose call already passed those hooks here (:func:`_gate`): only the guard runs (never a second card), with
    Smart's delete floor re-derived right before it (:func:`_smart_floor`). An ask that is not a shell command
    (:func:`_not_a_command`) is always the person's card (:func:`_ask_person`)."""
    command = str(ev.get("command") or "")
    floor_key, floor_id = "", ""
    try:
        from tools import approval_context as actx
        from . import delegation_ext as dx
        m = dx.member_by_id(str(getattr(child, "_subagent_id", "") or ""))
        cb = dx.approval_callback(m) if m is not None else None
        if cb is None:
            log.warning("remote approval for %r: no approval queue for this helper; denied", command[:120])
            return "deny"
        if _not_a_command(ev):
            token = actx.set_current_session_key(m.approval_key)
            try:
                return _ask_person(ev, m, cb)
            finally:
                actx.reset_current_session_key(token)
        if not ev.get("gated"):
            from hermes_cli.plugins import _dispatch_pre_tool_call_hooks
            block, _ = _dispatch_pre_tool_call_hooks("terminal", {"command": command}, **_ids(child))
            if block:
                log.info("remote approval for %r: denied by policy (%s)", command[:120], str(block)[:160])
                return "deny"
        elif _smart_floor(child, command):
            # upstream reads "manual" for this key while the entry lives: a real card, not the Smart guardian
            from . import approvals as ap
            floor_key, floor_id = str(m.approval_key), f"remote-approval:{ev.get('id') or id(ev)}"
            ap._ESCALATED.setdefault(floor_key, {})[floor_id] = time.monotonic() + ap._ESCALATE_S
            ap._bound(ap._ESCALATED)
        # the terminal tool's own guard, asking through this helper's own approval queue (swarm:<member>: the card in the
        # root chat, survives the root turn ending), under that key so remembered "session" choices apply, as locally
        from tools.approval import check_all_command_guards
        token = actx.set_current_session_key(m.approval_key)
        try:
            res = check_all_command_guards(command, "local", approval_callback=cb)
        finally:
            actx.reset_current_session_key(token)
    except Exception:  # noqa: BLE001
        log.warning("remote approval gate failed", exc_info=True)
        return "deny"
    finally:
        if floor_key:
            from . import approvals as ap
            calls = ap._ESCALATED.get(floor_key)
            if calls is not None:
                calls.pop(floor_id, None)
                if not calls:
                    ap._ESCALATED.pop(floor_key, None)
    ok = isinstance(res, dict) and bool(res.get("approved"))
    log.info("remote approval for %r: %s (%s)", command[:120], "approved" if ok else "denied",
             str((res or {}).get("message") or "")[:160] if isinstance(res, dict) else "")
    return "once" if ok else "deny"   # a "session"/"always" choice is remembered here, on the primary


class _Approvals:
    """This helper's asks, one at a time per kind on a worker thread (``gate``: the Vixi gate before each tool call;
    ``approval``: the dangerous-command guard while a terminal call runs, so a card there never holds up the next call's
    gate): the run loop keeps polling the broker meanwhile, so a host that goes away during the wait is still settled
    lost after 105 s (relay.md §5 item 3) and the card withdrawn. Each answer is re-sent with backoff until the host
    takes it or the helper ends (a lost ``helper.approval`` used to leave the host waiting an hour)."""

    KINDS = ("approval", "gate")

    def __init__(self, child: Any, mid: str, sock: Callable[..., dict[str, Any]],
                 approve: Callable[..., str] | None = None, retry_s: tuple[float, ...] = APPROVAL_RETRY_S,
                 gate: Callable[..., tuple[str, str]] | None = None) -> None:
        self.child, self.mid, self.sock = child, mid, sock
        self.approve = approve or _approve
        self.gate = gate or _gate
        self.retry_s = retry_s
        self.qs: dict[str, queue.Queue[dict[str, Any] | None]] = {k: queue.Queue() for k in self.KINDS}
        self.threads: dict[str, threading.Thread] = {}
        self.ended = threading.Event()
        self.lock = threading.Lock()
        self.ctx = contextvars.copy_context()      # the child thread's context (its approval session key, as before)

    def put(self, ev: dict[str, Any]) -> None:
        if self.ended.is_set():
            return
        kind = "gate" if ev.get("kind") == "gate" else "approval"
        with self.lock:
            t = self.threads.get(kind)
            if t is None or not t.is_alive():   # first ask, or a worker that died: (re)start it
                t = self.threads[kind] = threading.Thread(target=self.ctx.copy().run, args=(self._work, kind),
                                                          daemon=True, name=f"remote-{kind}-{self.mid}")
                t.start()
        self.qs[kind].put(ev)

    def _decide(self, kind: str, ev: dict[str, Any]) -> tuple[str, str]:
        if kind == "gate":
            choice, message = self.gate(ev, self.child)
            return str(choice), str(message or "")
        return str(self.approve(ev, self.child)), ""

    def _work(self, kind: str) -> None:
        q = self.qs[kind]
        while True:
            ev = q.get()
            if ev is None or self.ended.is_set():
                return
            rid = str(ev.get("id") or "")
            try:
                choice, message = self._decide(kind, ev)   # until the person answers (or the card is withdrawn)
            except Exception:  # noqa: BLE001 - one broken ask never takes the worker (and every later card) down
                log.warning("remote helper %s: %s %s failed; denied", self.mid, kind, rid, exc_info=True)
                choice, message = "deny", ""
            try:
                self.child._last_activity_ts = time.time()
            except Exception as _exc:  # noqa: BLE001
                log.debug("remote_child: suppressed error: %s", _exc)
            try:
                self.deliver(rid, choice, message)
            except Exception:  # noqa: BLE001
                log.warning("remote helper %s: %s %s answer not delivered", self.mid, kind, rid, exc_info=True)

    def deliver(self, rid: str, choice: str, message: str = "") -> bool:
        """True once the host took the answer; False when nobody waits for it any more (the helper ended)."""
        give_up = time.monotonic() + APPROVAL_DELIVER_MAX_S
        body: dict[str, Any] = {"member_id": self.mid, "id": rid, "choice": choice}
        if message:
            body["message"] = message[:4000]      # why a gate blocked the call (the model reads upstream's own words)
        i = 0
        while not self.ended.is_set():
            try:
                res = self.sock("POST", "/swarm/remote/approval", body, timeout=20)
                if not res.get("ok"):
                    log.info("remote helper %s: approval %s not taken (the helper ended)", self.mid, rid)
                return bool(res.get("ok"))
            except Exception as e:  # noqa: BLE001 - the computer is unreachable (RemoteError) or the sidecar socket
                # failed (client.AgentUnavailable: refused, backlog full, read timeout): keep trying while the helper lives
                wait = self.retry_s[min(i, len(self.retry_s) - 1)]
                i += 1
                if time.monotonic() + wait > give_up:
                    break   # past the host's own wait: it denied that ask (fail closed)
                log.info("remote helper %s: approval answer not delivered (%s); retrying in %ss", self.mid,
                         getattr(e, "code", type(e).__name__), wait)
                self.ended.wait(wait)
        return False

    def close(self, reason: str) -> None:
        """The helper ended: withdraw an ask still waiting here (every screen's card says so) and stop the workers."""
        self.ended.set()
        with self.lock:
            threads = list(self.threads.values())
        if not threads:
            return
        for q in self.qs.values():
            q.put(None)
        for _ in range(5):        # an ask a worker was about to queue lands after the first withdraw: sweep again
            self._withdraw(reason)
            for t in threads:
                t.join(1.0 / len(threads))
            if not any(t.is_alive() for t in threads):
                return

    def _withdraw(self, reason: str) -> None:
        try:
            from tools import approval as up
            from . import delegation_ext as dx
            m = dx.member_by_id(self.mid)
            key = (getattr(m, "approval_key", "") or "") if m is not None else ""
            key = key or f"swarm:{self.mid}"
            for d in up.list_gateway_approvals(key):
                if d.get("request_id"):
                    up.withdraw_gateway_approval(key, str(d["request_id"]), reason)
        except Exception as _exc:  # noqa: BLE001 - outside the gateway / an older upstream: the ask times out (deny) as before
            log.debug("remote_child: suppressed error: %s", _exc)


_OOB = re.compile(r"^\[OUT-OF-BAND USER MESSAGE[^\]]*\]\s*(.*?)\s*\[/OUT-OF-BAND USER MESSAGE\]\s*$", re.S)


def _norm(content: Any) -> str:
    if isinstance(content, list):
        content = "".join(str(p.get("text") or "") for p in content if isinstance(p, dict))
    text = str(content or "").strip()
    mm = _OOB.match(text)
    return " ".join((mm.group(1) if mm else text).split())


class _Transcript:
    """The helper's conversation as the primary sees it (the goal, streamed text, tool calls and results, steers, then
    the host's final messages without duplicates), kept by ``swarm_transcripts`` for the helper's own chat view: the
    host keeps no session. Batched: at most one write per ``TRANSCRIPT_FLUSH_S`` plus the last; a turn's streamed text
    is one assistant message written when the turn's text ends, never a write per delta. Thread-safe (steers arrive
    from other threads)."""

    def __init__(self, child: Any, mid: str, goal: str, *, home: Any = None) -> None:
        self.child, self.mid, self.home = child, mid, home
        self.run_id: str | None = None
        self.lock = threading.Lock()
        self.batch: list[dict[str, Any]] = [{"role": "user", "content": goal, "timestamp": time.time()}]
        self.text: list[str] = []                 # this turn's streamed text, not written yet
        self.open: dict[str, Any] | None = None   # this turn's assistant tool-call message, not written yet
        self.calls: set[str] = set()
        self.results: set[str] = set()
        self.pending: dict[str, list[str]] = {}   # tool name -> call ids without a result (events without ids)
        self.texts: list[str] = []
        self.users: set[str] = {_norm(goal)}
        self.steers: list[dict[str, Any]] = []    # steers that land at the next tool boundary, not written yet
        self.n = 0
        self.last = time.monotonic()

    # ---- events
    def on_text(self, delta: str) -> None:
        with self.lock:
            if self.open is not None:        # text after tool calls: the next model call has started
                self._close_open()
                self._write_steers()
            self.text.append(delta)

    def on_progress(self, args: list[Any], kw: dict[str, Any]) -> None:
        et = args[0] if args else None
        name = str(args[1]) if len(args) > 1 and args[1] is not None else ""
        with self.lock:
            if et == "tool.started":
                self.n += 1
                cid = str(kw.get("tool_call_id") or f"rc{self.n}")
                if self.open is None:
                    self.open = {"role": "assistant", "content": "".join(self.text), "tool_calls": [],
                                 "timestamp": time.time()}
                    self.text = []
                tool_args = args[3] if len(args) > 3 and isinstance(args[3], dict) else {}
                self.open["tool_calls"].append({"id": cid, "type": "function",
                                                "function": {"name": name, "arguments": tool_args}})
                self.pending.setdefault(name, []).append(cid)
            elif et == "tool.completed":
                cid = str(kw.get("tool_call_id") or "")
                waiting = self.pending.get(name) or []
                if not cid and waiting:
                    cid = waiting[0]
                if cid in waiting:
                    waiting.remove(cid)
                self._close_open()
                res = kw.get("result")
                if not isinstance(res, str):
                    res = json.dumps(res, ensure_ascii=False, default=str) if res is not None else ""
                self.batch.append({"role": "tool", "tool_call_id": cid, "name": name, "content": res,
                                   "timestamp": time.time()})
                if cid:
                    self.results.add(cid)
                if not any(self.pending.values()):
                    self._write_steers()     # where the helper's model reads them: after this tool's result

    def on_steer(self, text: str) -> None:
        """A steer reaches the helper's model at its next tool boundary: while a tool runs or its reply streams, the row
        waits for that tool's result (or for the end, where a steer the helper never saw, ``missed``, is dropped);
        the streamed text is never cut in two around it."""
        row = {"role": "user", "content": text, "timestamp": time.time()}
        with self.lock:
            self.users.add(_norm(text))
            if self.open is not None or self.text or any(self.pending.values()):
                self.steers.append(row)
            else:
                self.batch.append(row)

    def _write_steers(self) -> None:
        self.batch.extend(self.steers)
        self.steers = []

    # ---- turns
    def _close_open(self) -> None:
        if self.open is not None:
            self.batch.append(self.open)
            self.calls.update(tc["id"] for tc in self.open["tool_calls"])
            if self.open.get("content"):
                self.texts.append(_norm(self.open["content"]))
            self.open = None

    def _close_text(self) -> bool:
        """This turn's streamed text becomes an assistant row; True when one was written."""
        if self.text:
            content = "".join(self.text)
            self.text = []
            if content.strip():
                self.batch.append({"role": "assistant", "content": content, "timestamp": time.time()})
                self.texts.append(_norm(content))
                return True
        return False

    def _seen_text(self, text: str) -> bool:
        return not text or any(text == t or text in t for t in self.texts)

    def finish(self, tail: Any, final: str, missed: str = "") -> None:
        """The helper ended: its last text, then what the host's ``messages_tail`` has that the events did not show.
        ``missed``: the result's ``pending_steer`` (steers its model never saw: not shown as delivered)."""
        with self.lock:
            gone = _norm(missed)
            if gone:
                self.steers = [m for m in self.steers if _norm(m["content"]) not in gone]
            self._close_text()
            self._close_open()
            self._write_steers()
            for m in tail if isinstance(tail, list) else []:
                if not isinstance(m, dict):
                    continue
                role = m.get("role")
                if role == "tool":
                    if str(m.get("tool_call_id") or "") in self.results:
                        continue
                    self.results.add(str(m.get("tool_call_id") or ""))
                elif role == "assistant":
                    ids = [str(tc.get("id") or "") for tc in m.get("tool_calls") or [] if isinstance(tc, dict)]
                    if ids and all(i in self.calls for i in ids):
                        continue
                    if not ids and self._seen_text(_norm(m.get("content"))):
                        continue
                    self.calls.update(ids)
                    self.texts.append(_norm(m.get("content")))
                elif role == "user":
                    if _norm(m.get("content")) in self.users:
                        continue
                    self.users.add(_norm(m.get("content")))
                else:
                    continue
                self.batch.append(m)
            if final and not self._seen_text(_norm(final)):
                self.batch.append({"role": "assistant", "content": final, "timestamp": time.time()})
                self.texts.append(_norm(final))
        self.flush(force=True)

    # ---- writes
    def _resolve_run(self) -> str | None:
        if self.run_id:
            return self.run_id
        rid = getattr(getattr(getattr(self.child, "_vixi_member", None), "run", None), "run_id", None)
        if not rid:
            try:
                from . import delegation_ext as dx
                m = dx.member_by_id(self.mid)
                rid = getattr(getattr(m, "run", None), "run_id", None)
            except Exception:  # noqa: BLE001
                rid = None
        if not rid:
            try:
                from . import swarm_store
                rid = (swarm_store.default().find_member(self.mid) or {}).get("run_id")
            except Exception:  # noqa: BLE001
                rid = None
        self.run_id = str(rid) if rid else None
        return self.run_id

    def flush(self, force: bool = False) -> None:
        with self.lock:
            if not force and time.monotonic() - self.last < TRANSCRIPT_FLUSH_S:
                return
            if not force:
                self._close_open()     # a long tool shows in the chat while it runs
            if not self.batch:
                return
            run_id = self._resolve_run()
            if not run_id:
                del self.batch[: max(0, len(self.batch) - 500)]
                return
            batch, self.batch = self.batch, []
            self.last = time.monotonic()
        try:
            from . import swarm_transcripts
            swarm_transcripts.append(run_id, self.mid, batch, home=self.home)
        except Exception:  # noqa: BLE001 - the transcript never breaks the helper
            log.debug("remote transcript write failed", exc_info=True)


NO_GATE = "no_gate"     # remote_helpers.start: the host did not confirm it asks this side before each tool call


def _run_here(child: Any, own: dict[str, Any], why: str, **call: Any) -> dict[str, Any]:
    """The host cannot ask before each tool call (an older runtime pack or Vixi app): the helper runs in this loop instead,
    as one placed on an ineligible computer does (delegation_ext.place: the device's tools stay bound through ``node``),
    never ungated on that computer. Upstream's own steer / interrupt / run_conversation take over again."""
    log.warning("remote helper %s: %s; running it here", getattr(child, "_subagent_id", ""), why)
    for name in ("steer", "interrupt"):
        try:
            if name in own:
                setattr(child, name, own[name])
            else:
                child.__dict__.pop(name, None)
        except Exception as _exc:  # noqa: BLE001
            log.debug("remote_child: suppressed error: %s", _exc)
    m = getattr(child, "_vixi_member", None)
    try:
        from . import delegation_ext as dx
        if m is not None:
            m.remote = None                        # is_remote(child) and the result's ran_on follow
            dx.wait_for_slot(m, child, getattr(getattr(m, "run", None), "run_id", None))   # a cloud slot, as at a local start
    except Exception:  # noqa: BLE001
        log.debug("local fallback: slot wait failed", exc_info=True)
    return child.run_conversation(**call)


def run(child: Any, device: str, *, sock: Callable[..., dict[str, Any]] = _sock, poll_wait: float = POLL_WAIT_S,
        approve: Callable[..., str] | None = None, retry_s: tuple[float, ...] = APPROVAL_RETRY_S,
        transcript_home: Any = None, gate: Callable[..., tuple[str, str]] | None = None) -> Callable[..., dict[str, Any]]:
    """The replacement for ``child.run_conversation`` (same keyword arguments, same result keys)."""
    def run_conversation(user_message: Any = None, task_id: Any = None, stream_callback: Any = None, **kw: Any) -> dict[str, Any]:
        mid = str(getattr(child, "_subagent_id", "") or task_id or "")
        own = {k: child.__dict__[k] for k in ("steer", "interrupt") if k in getattr(child, "__dict__", {})}
        goal = user_message if isinstance(user_message, str) else json.dumps(user_message, default=str)
        spec = spec_for(child, goal)
        queued_until = time.monotonic() + QUEUE_MAX_S
        tr = _Transcript(child, mid, goal, home=transcript_home)

        # The registry's steer (any screen: run card, phone, another computer) calls child.steer(); upstream's own refuses
        # because this object never runs its loop here. Forward it to the computer running the loop, answer truthfully.
        def steer(text: str) -> bool:
            if not text or not str(text).strip():
                return False
            try:
                ok = bool(sock("POST", "/swarm/remote/steer", {"member_id": mid, "text": str(text)[:20000]}, timeout=20).get("ok"))
            except (RemoteError, client.AgentUnavailable):
                return False
            if ok:
                tr.on_steer(str(text)[:20000])
            return ok
        try:
            child.steer = steer
        except Exception as _exc:  # noqa: BLE001
            log.debug("remote_child: suppressed error: %s", _exc)

        # Stop from any screen: upstream's interrupt sets the flag this loop polls; also tell the host right away so the
        # other computer stops within seconds, not after the next long-poll returns.
        orig_interrupt = getattr(child, "interrupt", None)

        def interrupt(*a: Any, **k: Any) -> Any:
            out = orig_interrupt(*a, **k) if callable(orig_interrupt) else None
            try:
                sock("POST", "/swarm/remote/stop", {"member_id": mid, "reason": "Stopped from the main chat."}, timeout=20)
            except RemoteError:
                pass
            return out
        try:
            child.interrupt = interrupt
        except Exception as _exc:  # noqa: BLE001
            log.debug("remote_child: suppressed error: %s", _exc)
        while True:
            try:
                sock("POST", "/swarm/remote/start", {"member_id": mid, "device": device, "session_id": getattr(child, "session_id", "") or "",
                                                     "spec": spec}, timeout=75)
                break
            except RemoteError as e:
                if e.code == "busy" and time.monotonic() < queued_until and not getattr(child, "is_interrupted", False):
                    child._last_activity_ts = time.time()      # queued, not stuck
                    child._last_activity_desc = "waiting for a free slot on the other computer"
                    time.sleep(QUEUE_POLL_S)
                    continue
                if e.code == NO_GATE:
                    return _run_here(child, own, e.message, user_message=user_message, task_id=task_id,
                                     stream_callback=stream_callback, **kw)
                return {"failed": True, "error": f"Could not start this helper on the other computer ({e.code}): {e.message}",
                        "final_response": "", "messages": [], "completed": False, "api_calls": 0}
        approvals = _Approvals(child, mid, sock, approve=approve, retry_s=retry_s, gate=gate)
        try:
            return _drive(child, mid, sock, poll_wait, stream_callback, approvals, tr)
        finally:
            approvals.close("The helper ended before this was answered.")
    return run_conversation


def _drive(child: Any, mid: str, sock: Callable[..., dict[str, Any]], poll_wait: float, stream_callback: Any,
           approvals: _Approvals, tr: _Transcript) -> dict[str, Any]:
    """Poll the broker until the helper ends: replay its events here, keep its transcript."""
    cb = getattr(child, "tool_progress_callback", None)
    after, stopped, unavailable = 0, False, 0

    def stop_host(reason: str) -> None:
        try:
            sock("POST", "/swarm/remote/stop", {"member_id": mid, "reason": reason}, timeout=20)
        except (RemoteError, client.AgentUnavailable):
            pass
    while True:
        if not stopped and getattr(child, "is_interrupted", False):
            stopped = True
            stop_host("Stopped from the main chat.")
        text = _pending_steer(child)
        if text:
            try:
                if sock("POST", "/swarm/remote/steer", {"member_id": mid, "text": text}, timeout=20).get("ok"):
                    tr.on_steer(text)
            except (RemoteError, client.AgentUnavailable):
                log.info("remote steer for %s failed", mid)
        try:
            got = sock("GET", f"/swarm/remote/next?member={mid}&after={after}&wait={poll_wait}", timeout=poll_wait + 15)
            unavailable = 0
        except client.AgentUnavailable:
            # The sidecar socket is briefly away (a restart, a busy moment): the broker still holds the helper. Retried;
            # past that, the host is told to stop (nobody here would drive it: its gate asks would wait an hour each).
            if unavailable < len(SIDECAR_RETRY_S):
                time.sleep(SIDECAR_RETRY_S[unavailable])
                unavailable += 1
                continue
            stop_host("The main chat lost this helper.")
            tr.flush(force=True)
            return {"failed": True, "error": "Lost the helper on the other computer (agent_unavailable).",
                    "final_response": "", "messages": [], "completed": False}
        except RemoteError as e:
            stop_host("The main chat lost this helper.")
            tr.flush(force=True)
            return {"failed": True, "error": f"Lost the helper on the other computer ({e.code}).", "final_response": "",
                    "messages": [], "completed": False}
        for ev in got.get("events") or []:
            after = max(after, int(ev.get("seq") or 0))
            kind = ev.get("kind")
            if kind == "progress":
                args, kw = list(ev.get("args") or []), dict(ev.get("kwargs") or {})
                if cb is not None:
                    try:
                        cb(*args, **kw)
                    except Exception:  # noqa: BLE001
                        log.debug("replayed progress failed", exc_info=True)
                tr.on_progress(args, kw)
                child._last_activity_ts = time.time()
            elif kind == "activity":
                _apply_activity(child, ev)
            elif kind == "steer":
                # the person's steer from the helper's own chat (the sidecar sent it straight to the host): kept here
                # where it landed; the host's tail copy of it is dropped at the end (_Transcript.finish: users)
                text = ev.get("text")
                if isinstance(text, str) and text.strip():
                    tr.on_steer(text)
            elif kind in ("approval", "gate"):
                # on a worker: this loop keeps polling (lost-host check, activity) while the person decides
                approvals.put(ev)
                child._last_activity_ts = time.time()
            elif kind == "text":
                delta = ev.get("text")
                if isinstance(delta, str) and delta:
                    if stream_callback is not None:
                        try:
                            stream_callback(delta)          # upstream's relay_text(delta): subagent.text
                        except Exception as _exc:  # noqa: BLE001
                            log.debug("remote_child: suppressed error: %s", _exc)
                    tr.on_text(delta)
        done = got.get("done")
        if isinstance(done, dict):
            _apply_usage(child, done.get("usage"))
            # pending_steer: a steer the helper never saw (it landed during its final answer): upstream's child_run turns
            # it into missed_steer and delegation_ext tells the person, as for a local helper
            res = {k: done.get(k) for k in ("final_response", "completed", "interrupted", "failed", "error", "api_calls",
                                            "pending_steer")}
            res["final_response"] = res.get("final_response") or ""
            res["messages"] = done.get("messages_tail") or []
            if done.get("host_lost"):
                res["interrupted"] = True
            tr.finish(res["messages"], res["final_response"], missed=str(res.get("pending_steer") or ""))
            return {k: v for k, v in res.items() if v is not None}
        tr.flush()

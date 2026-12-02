"""One swarm helper's agent loop on a helper-host computer (docs/handoffs/multi-device.md §1, §4).

Started by the node (hermes_node/helper_host.py) with the runtime pack's agent Python, inside the computer's sandbox
(Seatbelt / Landlock / AppContainer), cwd = the helper's work folder. It owns no state: no session DB, no memory, no
context files. Upstream's AIAgent runs the conversation with the route the primary resolved (model, provider, api_mode,
reasoning) and the model endpoint + key the node fetched for this computer (control `/v1/runner/helper-env`).

stdio protocol (JSON lines):
  stdin  1st line: spec {member_id, goal, system_prompt, model, provider, api_mode, reasoning_config, request_overrides,
                         toolsets[], disabled_toolsets[], max_iterations, base_url, api_key, pre_tool_gate?}
         then      {"op":"steer","text"} | {"op":"stop","reason"} | {"op":"swarm_result","id","result"}
                   | {"op":"approval_result","id","choice","message"?}
  stdout {"t":"ready","pid","gate"} | {"t":"event","event":{kind,...}} | {"t":"swarm","id","tool","args"} | {"t":"done","result":{...}}
Everything else (logs) goes to stderr.

Events: progress (upstream's tool_progress_callback, verbatim), activity (every 5 s), approval, gate, text (the model's
streamed reply, coalesced to at most 4 per second and flushed before each tool event and at the end), swarm_ack /
swarm_gave_up (see below).

The gate (spec ``pre_tool_gate``): this computer decides nothing about what a tool call may do. Every tool call (except the
swarm proxies, which the primary runs as this member) first asks the primary (``gate`` event {id, tool, args,
tool_call_id}), whose helper thread runs the same pre_tool_call hooks a local helper's call meets: the person's mode for
this chat read there, uploads, installs, Auto-excluded keys, execute_code, own-app refusals, org policy, the helper's tool
budget. A card shows there when one is due; the answer (``approval_result`` with an optional block ``message``) runs or
blocks the call. No answer, a stop, or the node going away blocks it (fail closed). Approval events then carry
``gated``: the primary already ran those hooks for that call, so the dangerous-command card is never asked twice.

Swarm tools (board/mail/ask_user) are proxies: the primary executes them as this member (remote_helpers.py). The blocking
pair waits as long as the primary does plus PROXY_MARGIN_S (the tool's own default when the model gave none: an until
wait gets the until default, 600 s or until.at, capped at 3600 s) and carries
an explicit timeout_s, so the node's request (timeout_s + 90) outlives it too. Upstream's tool deadline is raised to
match (execution_timeout). A wait (or a board_read with include_messages) carries this side's id (`_call_id`); its result
with mail, a steer or an answer is acked (`swarm_ack`); a call this side stopped waiting for is reported
(`swarm_gave_up`), and the primary sends what it took after that as a steer (it is marked read there).
"""
from __future__ import annotations

import contextlib
import json
import os
import sys
import threading
import time
import uuid
from typing import Any

OUT_LOCK = threading.Lock()
_REAL_STDOUT = sys.stdout
APPROVAL_WAIT_S = 3600.0   # a person may answer from their phone much later; the helper waits like a local one
SWARM_PROXY = ("board_read", "board_post", "claim", "handoff", "send_to", "wait_for_message", "ask_user")
MESSAGES_TAIL = 40
RESULT_KEYS = ("final_response", "completed", "interrupted", "failed", "error", "api_calls", "pending_steer")
# The primary's own limits (hermes_plugin/swarm_store.py WAIT_DEFAULT_S / WAIT_MAX_S / UNTIL_MAX_S, swarm.py
# UNTIL_DEFAULT_S and ASK_*, swarm_store.ASK_DEFAULT_S; a test keeps them equal). This file runs from the runtime pack and
# cannot import them.
WAIT_DEFAULT_S, WAIT_MAX_S = 120.0, 600.0
UNTIL_DEFAULT_S, UNTIL_MAX_S = 600.0, 3600.0   # wait_for_message with `until` conditions
UNTIL_AT_MARGIN_S = 30.0   # until.at: the primary returns at that time; our explicit timeout sits past it (clock skew)
ASK_DEFAULT_S, ASK_MIN_S, ASK_MAX_S = 900.0, 30.0, 3600.0
PROXY_MARGIN_S = 60.0      # the reply's way back through the node and the edge
QUICK_PROXY_S = 60.0       # board / mail writes
DEADLINE_MARGIN_S = 30.0   # upstream's tool deadline sits past the proxy's own wait
WAIT_TOOLS = ("wait_for_message", "ask_user")
TEXT_EVERY_S = 0.25        # streamed text: at most 4 events per second
GATE_ARGS_MAX = 256_000    # bytes of a gate ask's args (the node drops frames over 1 MB)
GATE_KEEP = ("command", "code", "url", "expression", "script")   # what the gate judges: never clipped
CLIP_AT = 2000
ALLOWED = ("once", "session", "always")
RESULT_MAX = 16000         # a tool result inside a progress event (the screens show a 1 KB preview; the primary keeps 8 KB)
# Spend counters the primary copies onto its child (delegation_ext prices from these, same as a local helper).
COUNTERS = ("session_estimated_cost_usd", "session_input_tokens", "session_output_tokens", "session_prompt_tokens",
            "session_completion_tokens", "session_cache_read_tokens", "session_cache_write_tokens", "session_api_calls")


def usage(agent: Any) -> dict[str, Any]:
    out = {k: getattr(agent, k, 0) or 0 for k in COUNTERS}
    out["model"] = getattr(agent, "model", None)
    return out


def emit(obj: dict[str, Any]) -> None:
    line = json.dumps(obj, default=str, separators=(",", ":"))
    with OUT_LOCK:
        _REAL_STDOUT.write(line + "\n")
        _REAL_STDOUT.flush()


def _epoch(v: Any) -> float | None:
    """until.at as epoch seconds, read like the primary (swarm._epoch: seconds, milliseconds or ISO 8601); None when
    unreadable (the primary refuses it at once)."""
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v) / 1000.0 if v > 1e11 else float(v)
    text = str(v or "").strip()
    try:
        return _epoch(float(text))
    except ValueError:
        pass
    from datetime import datetime, timezone
    try:
        d = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).timestamp()


def wait_limits(tool: str, args: dict[str, Any]) -> tuple[float, float]:
    """``(timeout_s the primary will use, how long this side waits for its answer)`` for one proxied call. Always an
    explicit timeout (the node's request lives timeout_s + 90), computed like the primary's own default: a
    wait_for_message with any `until` condition defaults to UNTIL_DEFAULT_S (until.at: that time, plus a margin) and is
    capped at UNTIL_MAX_S."""
    def num(v: Any, default: float) -> float:
        try:
            return float(v) if v else default
        except (TypeError, ValueError):
            return default
    if tool == "wait_for_message":
        until = args.get("until")
        if isinstance(until, dict) and until:
            default = UNTIL_DEFAULT_S
            at = _epoch(until["at"]) if until.get("at") not in (None, "") else None
            if at is not None:
                default = max(1.0, at - time.time() + UNTIL_AT_MARGIN_S)
            t = max(0.0, min(num(args.get("timeout_s"), default), UNTIL_MAX_S))
        else:
            t = max(0.0, min(num(args.get("timeout_s"), WAIT_DEFAULT_S), WAIT_MAX_S))
    elif tool == "ask_user":
        t = max(ASK_MIN_S, min(num(args.get("timeout_s"), ASK_DEFAULT_S), ASK_MAX_S))
    else:
        return 0.0, QUICK_PROXY_S
    return t, t + PROXY_MARGIN_S


def has_content(tool: str, res: Any) -> bool:
    """The result carries something the primary marked read (mail, a steer, an answer): ack it (the primary holds it
    until then; remote_helpers._has_content is the same rule)."""
    if not isinstance(res, dict):
        return False
    return bool(res.get("messages")) or (tool == "ask_user" and bool(res.get("answered")))


def result_of(res: dict[str, Any], never_live: list[str] | None = None) -> dict[str, Any]:
    """The ``done`` result for the primary: upstream's own keys (``pending_steer``: steers that landed while the final
    answer was being generated, so the helper never saw them; upstream's missed_steer path tells the person) and the
    last MESSAGES_TAIL messages. Steers still held because the turn never got under way count as missed too."""
    out = {k: res.get(k) for k in RESULT_KEYS if k in res}
    missed = [t for t in [res.get("pending_steer"), *(never_live or [])] if isinstance(t, str) and t.strip()]
    if missed:
        out["pending_steer"] = "\n".join(missed)
    else:
        out.pop("pending_steer", None)
    msgs = res.get("messages") or []
    out["messages_tail"] = msgs[-MESSAGES_TAIL:]
    return out


def gate_args(args: Any) -> dict[str, Any] | None:
    """A tool call's arguments as the primary's gate gets them: JSON-safe, with long values it does not judge clipped
    (a file's content); None when what it judges is itself too big to send (the call is blocked)."""
    try:
        a = json.loads(json.dumps(args if isinstance(args, dict) else {}, default=str))
    except (TypeError, ValueError):
        return None
    if len(json.dumps(a)) <= GATE_ARGS_MAX:
        return a
    for k, v in list(a.items()):
        if k in GATE_KEEP:
            continue
        if isinstance(v, str) and len(v) > CLIP_AT:
            a[k] = v[:CLIP_AT] + "\u2026"
        elif isinstance(v, (dict, list)) and len(json.dumps(v)) > CLIP_AT:
            a[k] = "[too large to show]"
    return a if len(json.dumps(a)) <= GATE_ARGS_MAX else None


def choice_of(res: Any) -> tuple[str, str]:
    """``(choice, message)`` from an approval_result answer (a dict; a bare choice string from an older reader)."""
    if isinstance(res, dict):
        choice, message = str(res.get("choice") or "deny"), str(res.get("message") or "")
    else:
        choice, message = str(res or "deny"), ""
    return (choice if choice in (*ALLOWED, "deny") else "deny"), message


def route_gate(ask: Any) -> bool:
    """Every tool call this helper makes passes the primary's own pre_tool_call gate first (``ask(tool, args,
    tool_call_id) -> (choice, message)``), then this computer's own hooks. Upstream imports the dispatcher at call time in
    each caller, so replacing the module attribute covers them all. Never raises: upstream's callers run the tool when
    the dispatcher raises, so a failure here is a block. False when it cannot be installed; the caller then refuses to
    run the helper at all."""
    try:
        import hermes_cli.plugins as hp
        orig = hp._dispatch_pre_tool_call_hooks
        if getattr(orig, "_vixi_remote_gate", False):
            return True

        def dispatch(tool_name: str, args: Any, **kw: Any) -> Any:
            try:
                if tool_name not in SWARM_PROXY:     # those run on the primary as this member already
                    choice, message = ask(str(tool_name), args, str(kw.get("tool_call_id") or ""))
                    if choice not in ALLOWED:
                        return (message or f"BLOCKED: {tool_name} was not approved."), None
                return orig(tool_name, args, **kw)
            except Exception as e:  # noqa: BLE001 - fail closed
                print(f"approval check failed for {tool_name}: {type(e).__name__}: {e}", file=sys.stderr)
                return f"BLOCKED: the approval check for {tool_name} failed, so it did not run.", None
        dispatch._vixi_remote_gate = True  # type: ignore[attr-defined]
        hp._dispatch_pre_tool_call_hooks = dispatch
        return True
    except Exception as e:  # noqa: BLE001
        print(f"tool gate could not be routed: {e}", file=sys.stderr)
        return False


class SwarmProxy:
    """Blocking calls to the primary through the node (stdout request, stdin answer)."""

    def __init__(self) -> None:
        self.waiting: dict[str, tuple[threading.Event, list[Any]]] = {}
        # Whether the agent still holds a live steer (it lands right after the current tool). A wait / ask_user says so
        # (`_steer_buffered`): the primary ends it at once then, and never for a steer the model already read.
        self.steer_buffered: Any = None

    def call(self, tool: str, args: dict[str, Any], timeout: float | None = None) -> Any:
        rid = uuid.uuid4().hex[:12]
        ev, box = threading.Event(), []
        self.waiting[rid] = (ev, box)
        # Calls that may take mail the primary marks read carry our id (acks / gave-up name it): the waits, and a
        # board_read that includes messages.
        acked = tool in WAIT_TOOLS or (tool == "board_read" and bool(args.get("include_messages")))
        t, wait = wait_limits(tool, args)
        if timeout is not None:
            wait = timeout
        if tool in WAIT_TOOLS:   # explicit timeout: the node waits timeout_s + 90
            args = {**args, "timeout_s": t}
            if self.steer_buffered is not None:
                try:
                    args["_steer_buffered"] = bool(self.steer_buffered())
                except Exception:  # noqa: BLE001 - not said: the primary's lookback, as before
                    pass
        if acked:
            args = {**args, "_call_id": rid}
        emit({"t": "swarm", "id": rid, "tool": tool, "args": args})
        try:
            got = ev.wait(wait)
        finally:
            self.waiting.pop(rid, None)
        res = box[0] if box else None
        unreachable = isinstance(res, dict) and (res.get("error") or {}).get("code") == "unreachable"
        if acked and (not got or unreachable):
            # the primary may still take mail / an answer for this call: it sends that as a steer instead
            emit({"t": "event", "event": {"kind": "swarm_gave_up", "id": rid, "tool": tool}})
        if not got:
            return {"ok": False, "error": {"code": "timeout", "message": "The main chat did not answer in time."}}
        if acked and has_content(tool, res):
            emit({"t": "event", "event": {"kind": "swarm_ack", "id": rid}})
        return res

    def answer(self, rid: str, result: Any) -> None:
        """An answer for a call still waiting; a duplicate (an approval re-sent by the primary) or a late one is ignored."""
        w = self.waiting.get(rid)
        if w and not w[0].is_set():
            w[1].append(result)
            w[0].set()


class TextStream:
    """The model's streamed reply as ``text`` events: coalesced to at most one per ``every`` seconds. A flusher thread
    sleeps on a condition while nothing is pending (no wake-ups when idle)."""

    def __init__(self, send: Any = None, every: float = TEXT_EVERY_S) -> None:
        self.send = send or (lambda text: emit({"t": "event", "event": {"kind": "text", "text": text}}))
        self.every = every
        self.buf: list[str] = []
        self.last = 0.0
        self.cond = threading.Condition()
        self.closed = False
        self.thread: threading.Thread | None = None

    def __call__(self, delta: Any) -> None:     # upstream's stream_callback(text)
        if not isinstance(delta, str) or not delta:
            return
        with self.cond:
            self.buf.append(delta)
            if self.thread is None:
                self.thread = threading.Thread(target=self._loop, daemon=True)
                self.thread.start()
            self.cond.notify()

    def _loop(self) -> None:
        with self.cond:
            while not self.closed:
                if not self.buf:
                    self.cond.wait()
                    continue
                due = self.last + self.every - time.monotonic()
                if due > 0:
                    self.cond.wait(due)
                    continue
                self._flush_locked()

    def _flush_locked(self) -> None:
        if self.buf:
            text, self.buf = "".join(self.buf), []
            self.last = time.monotonic()
            self.send(text)

    def flush(self) -> None:
        """Before a tool event and at the end: the text goes out first, in order."""
        with self.cond:
            self._flush_locked()

    def close(self) -> None:
        with self.cond:
            self._flush_locked()
            self.closed = True
            self.cond.notify()


def route_approvals(callback: Any) -> bool:
    """Every flagged command in this helper asks the person (through ``callback`` -> the primary's normal gate).

    Upstream AUTO-APPROVES a flagged command when it sees no interactive user and no gateway (a non-interactive
    context), and the agent's own context variable outranks HERMES_INTERACTIVE. A helper on another computer is exactly
    that context, so the gate's presence check is pinned here: always "a person is present, ask through this callback".
    The helper's own approval mode is pinned to manual (upstream defaults to Smart, whose model approved a
    `rm -rf` on the helper's computer without asking, staging 2026-11-18): the person's mode applies on the primary.
    Returns False when the gate cannot be pinned; the caller then refuses to run the helper at all."""
    try:
        import tools.approval as ap
        from tools.terminal_tool import set_approval_callback
        os.environ["HERMES_INTERACTIVE"] = "1"
        set_approval_callback(callback)
        ap._presence = lambda approval_callback=None: (callback, True, False, False)
        # Decide nothing here: no local Smart (model) verdict, no yolo, no "off". Every flagged command goes to the
        # primary, where the person's own mode for this chat (Auto/Smart/Manual, remembered choices) decides.
        ap._yolo_active = lambda *a, **k: False
        from tools import approval_context as actx
        actx._get_approval_mode = lambda *a, **k: "manual"
        return True
    except Exception as e:  # noqa: BLE001
        print(f"approval gate could not be routed: {e}", file=sys.stderr)
        return False


def register_swarm_proxies(proxy: SwarmProxy, schemas: dict[str, dict[str, Any]]) -> None:
    from tools.registry import registry
    for name in SWARM_PROXY:
        schema = schemas.get(name)
        if not schema:
            continue

        def handler(params: Any = None, _name: str = name, **_kw: Any) -> str:
            p = params if isinstance(params, dict) else {}
            return json.dumps(proxy.call(_name, p))
        kw: dict[str, Any] = dict(name=name, toolset="hermes_cloud_swarm", schema=schema, handler=handler, override=True)
        if name in WAIT_TOOLS:      # upstream cuts a tool at ~420 s unless its entry asks for more
            top = UNTIL_MAX_S if name == "wait_for_message" else ASK_MAX_S
            kw["execution_timeout"] = top + PROXY_MARGIN_S + DEADLINE_MARGIN_S
        try:
            registry.register(**kw)
        except TypeError:           # an upstream without execution_timeout
            kw.pop("execution_timeout", None)
            registry.register(**kw)


def _seed_helper_config(spec: dict[str, Any]) -> None:
    """Write Vixi's compression & prompt-caching defaults into the helper's fresh HERMES_HOME/config.yaml so remote
    helpers get the same prepare_ahead, proactive_prune, 250K threshold, and cache policy as local subagents."""
    home = os.environ.get("HERMES_HOME")
    if not home:
        return
    cfg_path = os.path.join(home, "config.yaml")
    if os.path.exists(cfg_path):
        return
    try:
        import model_config  # sibling in /opt/hermes-cloud (or runtime pack cloud_root)
        thresholds = {m: 250_000 for m in model_config.MODEL_CONTEXT_LENGTHS}
        ctx_lengths = dict(model_config.MODEL_CONTEXT_LENGTHS)
    except Exception:  # noqa: BLE001
        thresholds = {}
        ctx_lengths = {}
    model = str(spec.get("model") or "")
    if model and model not in thresholds and ("gemini" in model.lower() or model.startswith("claude-")):
        thresholds[model] = 250_000
        ctx_lengths.setdefault(model, 1_048_576)
    cfg: dict[str, Any] = {
        "compression": {
            "enabled": True,
            "prepare_ahead": True,
            "threshold_tokens": 250_000,
            "max_attempts": 10,
            "protect_last_n": 12,
            "target_ratio": 0.15,
            "proactive_prune_tokens": 120_000,
            "proactive_prune_min_result_chars": 8_000,
            "proactive_prune_min_reclaim_tokens": 10_000,
            "vixi_model_threshold_tokens": thresholds,
        },
        # Remote helpers run as platform="subagent" (machine-paced -> 5m tier under auto). Gemini uses implicit
        # caching and rejects Anthropic cache_control headers (stripped by model-proxy too); Claude models cache with them.
        "prompt_caching": {"cache_ttl": "auto"},
    }
    if model and ctx_lengths.get(model):
        cfg["providers"] = {
            "hermes-cloud": {
                "base_url": spec.get("base_url") or "",
                "context_length": 200_000,
                "models": {
                    m: {"prompt_caching": m.startswith("claude-"), "supports_vision": True, "context_length": cl}
                    for m, cl in ctx_lengths.items()
                },
            }
        }
    try:
        os.makedirs(home, exist_ok=True)
        # Valid JSON is valid YAML 1.2 (zero PyYAML dependency, safe in minimal pack envs).
        with open(cfg_path, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2)
    except Exception as e:  # noqa: BLE001
        print(f"helper config seed skipped: {e}", file=sys.stderr)


def main() -> int:
    spec = json.loads(sys.stdin.readline())
    sys.stdout = sys.stderr          # nothing from the agent may corrupt the protocol stream
    _seed_helper_config(spec)
    proxy = SwarmProxy()
    try:
        register_swarm_proxies(proxy, spec.get("swarm_schemas") or {})
    except Exception as e:  # noqa: BLE001 - the helper still works without board/mail
        print(f"swarm proxies unavailable: {e}", file=sys.stderr)

    last = {"t": 0.0}

    # A steer that arrives before the turn is under way (upstream's imports take seconds) is held and delivered at the
    # first tool event or after the first model call: queued that early it could reach the model in place of the task
    # (staging 2026-11-18: the helper reported "no task was included").
    held: list[str] = []
    held_lock = threading.Lock()
    turn_live = threading.Event()

    def go_live() -> None:
        if turn_live.is_set():
            return
        with held_lock:
            turn_live.set()
            pending, held[:] = list(held), []
        for text in pending:
            agent.steer(text)

    def steer_or_hold(text: str) -> None:
        with held_lock:
            if not turn_live.is_set():
                held.append(text)
                return
        agent.steer(text)

    text_stream = TextStream()

    def progress(*args: Any, **kwargs: Any) -> None:
        # Upstream's tool_progress_callback(event_type, tool_name, preview, args, **kw): replayed verbatim on the primary.
        safe_kw = {k: v for k, v in kwargs.items() if not k.startswith("_")}
        if isinstance(safe_kw.get("result"), str) and len(safe_kw["result"]) > RESULT_MAX:
            safe_kw["result"] = safe_kw["result"][:RESULT_MAX] + "\u2026"
        text_stream.flush()          # the reply text before this tool, in order
        emit({"t": "event", "event": {"kind": "progress", "args": list(args), "kwargs": safe_kw}})
        go_live()

    from run_agent import AIAgent
    kwargs: dict[str, Any] = dict(
        base_url=spec["base_url"], api_key=spec["api_key"], model=spec.get("model"), provider=spec.get("provider"),
        api_mode=spec.get("api_mode"), reasoning_config=spec.get("reasoning_config"),
        max_iterations=int(spec.get("max_iterations") or 50), enabled_toolsets=spec.get("toolsets") or None,
        disabled_toolsets=spec.get("disabled_toolsets") or None, quiet_mode=True,
        ephemeral_system_prompt=spec.get("system_prompt") or None, log_prefix="[helper]", platform="subagent",
        side_agent=True, skip_context_files=True, skip_memory=True, clarify_callback=None,
        request_overrides=spec.get("request_overrides") or {}, tool_progress_callback=progress, iteration_budget=None,
    )
    agent = AIAgent(**{k: v for k, v in kwargs.items() if v is not None or k in ("clarify_callback", "iteration_budget")})
    proxy.steer_buffered = lambda: bool(getattr(agent, "_pending_steer", None)) or bool(held)
    stop_reason: list[str] = []
    if isinstance(spec.get("spend_tags"), dict):
        agent._vixi_spend_tags = {**spec["spend_tags"], "host": "remote"}   # p22 spend-log metadata, as on the primary

    asks: set[str] = set()      # gate / approval asks waiting for the primary (a stop or the node going away denies them)

    def deny_asks(why: str) -> None:
        for rid in list(asks):
            proxy.answer(rid, {"choice": "deny", "message": f"BLOCKED: {why}"})

    def reader() -> None:
        for line in sys.stdin:
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            op = msg.get("op")
            if op == "steer" and msg.get("text"):
                steer_or_hold(str(msg["text"]))
            elif op == "stop":
                stop_reason.append(str(msg.get("reason") or "stopped"))
                deny_asks("this helper was stopped.")
                agent.interrupt(str(msg.get("reason") or "Stopped from the main chat."))
            elif op == "approval_result":    # idempotent: a re-sent answer for a settled ask is ignored
                proxy.answer(str(msg.get("id")), {"choice": str(msg.get("choice") or "deny"),
                                                  "message": str(msg.get("message") or "")[:4000]})
            elif op == "swarm_result":
                proxy.answer(str(msg.get("id")), msg.get("result"))
        # stdin closed: the node is gone; stop instead of running unsupervised
        stop_reason.append("node gone")
        deny_asks("the computer's Vixi app stopped.")
        try:
            agent.interrupt("The computer's Vixi app stopped.")
        except Exception:  # noqa: BLE001
            pass

    def activity() -> None:
        while True:
            time.sleep(5)
            try:
                s = agent.get_activity_summary() or {}
            except Exception:  # noqa: BLE001
                s = {}
            if (s.get("api_call_count") or 0) >= 1:
                go_live()
            emit({"t": "event", "event": {"kind": "activity", "api_call_count": s.get("api_call_count"),
                                          "current_tool": s.get("current_tool"), "last_activity_ts": s.get("last_activity_ts"),
                                          "usage": usage(agent)}})

    @contextlib.contextmanager
    def human_wait() -> Any:
        """Upstream's tool deadlines exclude time a person decides (approval.human_wait); its bookkeeping failing
        never turns an answer into a block."""
        cm = None
        try:
            from approval.human_wait import human_wait_window  # tools.approval_human_wait before v0.23.6
            cm = human_wait_window()
            cm.__enter__()
        except Exception:  # noqa: BLE001 - an upstream without it
            cm = None
        try:
            yield
        finally:
            if cm is not None:
                with contextlib.suppress(Exception):
                    cm.__exit__(None, None, None)

    def ask_primary(event: dict[str, Any]) -> Any:
        """Send an ask to the primary and wait for its answer (None: none came, or the helper is stopping)."""
        rid = uuid.uuid4().hex
        ev = threading.Event()
        box: list[Any] = []
        proxy.waiting[rid] = (ev, box)
        asks.add(rid)              # before the stop check: a stop from now on answers it
        try:
            if stop_reason:
                return None
            emit({"t": "event", "event": {**event, "id": rid}})
            with human_wait():
                got = ev.wait(APPROVAL_WAIT_S)
            return box[0] if got and box else None
        finally:
            proxy.waiting.pop(rid, None)
            asks.discard(rid)

    gated = bool(spec.get("pre_tool_gate") or (spec.get("swarm_schemas") or {}).get("_pre_tool_gate"))

    # Dangerous-command approvals stay with the person: the request travels to the primary, whose helper thread runs the
    # normal gate there (card on every screen, the person's Auto/Smart/Manual mode applies) and sends the choice back.
    # The scopes upstream offers go along: both off is an ask that is not a shell command (its always-ask guard for
    # AGENTS.md / CLAUDE.md / SOUL.md / .cursorrules writes), which the primary always shows as a card.
    def approval(command: str, description: str, **kw: Any) -> str:
        ask = {"kind": "approval", "command": str(command)[:4000], "description": str(description)[:1000],
               "allow_permanent": bool(kw.get("allow_permanent", True)), "allow_session": bool(kw.get("allow_session", True))}
        return choice_of(ask_primary({**ask, "gated": True} if gated else ask))[0]

    def gate(tool: str, args: Any, tool_call_id: str) -> tuple[str, str]:
        a = gate_args(args)
        if a is None:
            return "deny", f"BLOCKED: this {tool} call is too large to check for approval from this computer."
        res = ask_primary({"kind": "gate", "tool": tool, "args": a, "tool_call_id": tool_call_id})
        if res is None:
            return "deny", ("BLOCKED: this helper was stopped." if stop_reason else
                            f"BLOCKED: the main chat did not answer the approval check for {tool}, so it did not run.")
        return choice_of(res)

    if not route_approvals(approval):
        return 3            # never run a helper whose dangerous commands could pass unasked
    if gated and not route_gate(gate):
        return 3            # nor one whose uploads / installs / code could skip the person's own gate

    threading.Thread(target=reader, daemon=True).start()
    threading.Thread(target=activity, daemon=True).start()
    # `gate`: this host asks the primary before every tool call (the node relays it in its helper.start answer; a
    # primary that asked for the gate refuses a host that does not confirm it)
    emit({"t": "ready", "pid": os.getpid(), "gate": gated})
    t0 = time.time()
    try:
        try:
            res = agent.run_conversation(user_message=spec["goal"], task_id=spec.get("member_id"), stream_callback=text_stream)
        finally:
            text_stream.close()
        with held_lock:
            never_live = list(held)
        out = result_of(res, never_live)
    except Exception as e:  # noqa: BLE001
        out = {"failed": True, "error": f"{type(e).__name__}: {e}"[:2000]}
    if stop_reason and not out.get("interrupted"):
        out["interrupted"] = True
    out["usage"] = usage(agent)
    out["duration_s"] = round(time.time() - t0, 2)
    emit({"t": "done", "result": out})
    try:
        agent.close()
    except Exception:  # noqa: BLE001
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

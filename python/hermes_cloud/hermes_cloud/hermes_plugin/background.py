"""Background processes in Vixi chats, the Claude Code way (docs/BACKGROUND.md; image patch p15, ``tools/vixi_bg.py``).

A process a chat starts with ``terminal(background=true, notify=...)`` (or a foreground command still running at its
timeout, or one the user interrupted) is *claimed* here: upstream's gateway drain hands its events (exit, a watched line,
a heartbeat) to :func:`take` instead of dropping them, and this module delivers each one to the chat that started it:

1. while that chat's turn is still running, appended to its next tool result (``transform_tool_result``), so the agent
   reacts mid-turn, as Claude Code attaches a finished task to the next tool result;
2. a turn that starts meanwhile (the user typed) gets it as turn context (``pre_llm_call``);
3. otherwise, after a short grace, as a new hidden turn: ``POST /background/notice`` on the hermes-cloud-agent socket
   starts it through the sidecar's normal send path (every device's live view, push), with ``vixi_bg.BANNER`` so the
   clients show no user bubble. A chat that is busy answers 409 and the notice waits for the turn to end: never lost.
   The user's own Stop is the exception: like Claude Code it is told on the next turn (1 or 2), never as a turn of its own.

A completion the agent already consumed (``process_manage wait``/``log`` after the exit, or its own ``kill``) is not
delivered. The user's Stop in the app (sidecar ``POST /hermes-cloud/background/<id>/stop``) drops a request file that
the delivery thread turns into ``process_registry.kill_process``; the agent hears "stopped by the user" on its next turn.
Finished processes are listed for a few minutes in ``.hermes-cloud/bg-finished.json`` (the chip's "finished" state),
with who stopped them: ``user`` (a Stop in the app) or ``vixi`` (the agent's own ``process_manage kill``).

The app's Stop on a whole turn closes every cloud process the chat started: the sidecar drops
``.hermes-cloud/bg-stop-chat/<chat>`` and :func:`stop_chat` kills them as stopped by the user (no notice turn).
An edit of an earlier message (rewind) supersedes what the cut turns started: the sidecar drops
``.hermes-cloud/bg-rewind/<chat>`` (``{"since": <epoch>}``) and :func:`rewind_chat` stops the background turns and cloud
processes started at or after it, and drops their notices (the agent never hears of work from turns no longer in the chat).

Notices not delivered yet survive a restart (``.hermes-cloud/bg-notices.json``, context DESIGN CON-1). A Send-now turn's
notice whose result was also written into the chat's own history (``inHistory``) is dropped after a restart: every turn
of the new process reads that history.
Commands on the person's laptop (``node_run`` jobs, run by the sidecar over the node connection) are never closed by
it (the sidecar stops the one that was the turn's step itself, ``NodeJobs.stop_chat``): they are claimed here with :func:`claim_node`, and the sidecar reports their end as a file in
``.hermes-cloud/bg-events/`` that :func:`take` handles like any other completion.
Stdlib only at import; upstream modules are imported lazily inside the gateway. Fail-soft everywhere.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from . import client, fsgate

log = logging.getLogger("hermes_cloud.background")

LOST = "lost_on_restart"
RECONCILE_AFTER_S = 20.0  # upstream re-adopts the live processes from its checkpoint while the gateway starts
GRACE_S = 1.5            # a running turn may still pick the notice up at its next tool result
TICK_S = 0.5
BUSY_RETRY_S = 2.0       # the chat is mid-turn: try again shortly (the turn may also take it)
ERROR_BACKOFF_S = (3.0, 10.0, 30.0, 60.0)
GIVE_UP_S = 6 * 3600.0
OUTPUT_TAIL = 1500
FINISHED_KEEP_S = 15 * 60.0
FINISHED_MAX = 50
COMMAND_MAX = 300
NOTICE_FOOTER = ("This notice is automatic, not a message from the user. Carry on with the task it belongs to: tell "
                 "the user the outcome with the evidence (exit code, what it produced), or take the next step. Do not "
                 "start it again.")
STOPPED_FOOTER = ("This notice is automatic, not a message from the user. The user stopped it from the app: say so in "
                  "one line and do not start it again unless they ask.")


def _home() -> Path:
    return Path(os.environ.get("HERMES_HOME") or "/opt/data")


def _state_dir() -> Path:
    return _home() / ".hermes-cloud"


def stop_dir() -> Path:
    return _state_dir() / "bg-stop"


def stop_chat_dir() -> Path:
    return _state_dir() / "bg-stop-chat"


def events_dir() -> Path:
    return _state_dir() / "bg-events"


def finished_file() -> Path:
    return _state_dir() / "bg-finished.json"


def claims_file() -> Path:
    return _state_dir() / "bg-claims.json"


def notices_file() -> Path:
    return _state_dir() / "bg-notices.json"


def rewind_dir() -> Path:
    return _state_dir() / "bg-rewind"


@dataclass
class Notice:
    proc: str
    kind: str                 # completion | watch_match | heartbeat | watch_disabled | turn
    body: str
    at: float = field(default_factory=time.monotonic)
    next_try: float = 0.0
    tries: int = 0
    inflight: bool = False
    passive: bool = False     # never starts a turn of its own (the user's Stop): waits for the next turn or tool result
    wall: float = field(default_factory=time.time)   # when it was queued (``at`` is monotonic: not kept over a restart)
    in_history: bool = False  # its content is also in the chat's own history (a Send-now turn's result, CON-1)
    started: float | None = None   # when the process / turn it reports started (an edit drops later ones)


_lock = threading.RLock()
_claims: dict[str, dict[str, Any]] = {}        # proc id -> {chat, command, startedAt, stoppedBy?}
_pending: dict[str, list[Notice]] = {}          # chat -> notices not yet delivered
_thread: threading.Thread | None = None
_loaded = False
_notices_loaded = False


# ------------------------------------------------------------------ persistence (best effort)
def _write_json(path: Path, data: Any) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_text(json.dumps(data), encoding="utf-8")
        os.replace(tmp, path)
    except OSError:
        log.debug("background: could not write %s", path, exc_info=True)


def _read_json(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def _load_claims() -> None:
    """Claims survive a plugin reload / gateway restart (upstream recovers live processes from its checkpoint)."""
    global _loaded
    if _loaded:
        return
    _loaded = True
    data = _read_json(claims_file(), {})
    if isinstance(data, dict):
        for k, v in data.items():
            if isinstance(v, dict) and v.get("chat"):
                _claims.setdefault(str(k), v)


def _save_claims() -> None:
    _write_json(claims_file(), dict(list(_claims.items())[-200:]))


NOTICE_KEYS = ("proc", "kind", "body", "passive", "wall", "in_history", "started", "tries")


def _load_notices() -> None:
    """Notices not delivered when the previous gateway process ended (restart, sleep): queued again, with their age. A
    turn notice already in the chat's history is dropped (every turn of this process reads that history)."""
    global _notices_loaded
    with _lock:
        if _notices_loaded:
            return
        _notices_loaded = True
        data = _read_json(notices_file(), {})
        if not isinstance(data, dict):
            return
        now_m, now_w = time.monotonic(), time.time()
        for chat, items in data.items():
            for d in items if isinstance(items, list) else []:
                if not isinstance(d, dict) or not d.get("body") or d.get("in_history"):
                    continue
                wall = float(d.get("wall") or now_w)
                if now_w - wall > GIVE_UP_S:
                    continue
                n = Notice(**{k: d[k] for k in NOTICE_KEYS if k in d})
                n.at = now_m - max(0.0, now_w - wall)
                if not any(x.proc == n.proc and x.kind == n.kind and x.body == n.body for x in _pending.get(chat, [])):
                    _pending.setdefault(str(chat), []).append(n)
        _save_notices()


def _save_notices() -> None:
    """Every undelivered notice on disk (called under ``_lock`` whenever the queue changes)."""
    with _lock:
        data = {chat: [{k: getattr(n, k) for k in NOTICE_KEYS} for n in items] for chat, items in _pending.items() if items}
    _write_json(notices_file(), data)


def _record_finished(proc: str, claim: dict[str, Any], evt: dict) -> None:
    now = time.time()
    rows = _read_json(finished_file(), [])
    rows = [r for r in rows if isinstance(r, dict) and now - float(r.get("endedAt") or 0) < FINISHED_KEEP_S and r.get("id") != proc]
    code = evt.get("exit_code")
    if claim.get("stoppedBy") and code in (0, "0"):
        code = None   # QA-100: a process somebody stopped did not finish "successfully"; clients read exitCode first
    row = {"id": proc, "sessionId": claim.get("chat"), "command": _short(claim.get("command") or evt.get("command") or ""),
           "exitCode": code, "stoppedBy": claim.get("stoppedBy"),
           "startedAt": claim.get("startedAt") or evt.get("started_at"), "endedAt": now}
    if claim.get("where") == "computer":
        row["where"], row["node"] = "computer", claim.get("node")
    rows.append(row)
    _write_json(finished_file(), rows[-FINISHED_MAX:])


# ------------------------------------------------------------------ formatting
def _short(cmd: str, n: int = COMMAND_MAX) -> str:
    cmd = " ".join(str(cmd or "").split())
    return cmd[: n - 1] + "…" if len(cmd) > n else cmd


def _tail(text: Any, limit: int = OUTPUT_TAIL) -> str:
    text = str(text or "").rstrip()
    if len(text) <= limit:
        return text
    cut = text[-limit:]
    nl = cut.find("\n")
    return "[… earlier output cut]\n" + (cut[nl + 1:] if 0 <= nl < 200 else cut)


def _duration(seconds: float | None) -> str:
    if seconds is None or seconds < 0:
        return ""
    s = int(round(seconds))
    if s < 60:
        return f"{s}s"
    m, s = divmod(s, 60)
    if m < 60:
        return f"{m}m {s:02d}s"
    h, m = divmod(m, 60)
    return f"{h}h {m:02d}m"


def _status(evt: dict, claim: dict[str, Any]) -> str:
    code = evt.get("exit_code")
    if claim.get("stoppedBy") == "user":
        return "stopped by the user (Stop in the app)"
    if claim.get("stoppedBy") == "vixi":
        return "stopped by you (kill)"
    if code in (0, "0"):
        return "finished: exit code 0 (success)"
    if code in (-15, 143, -9, 137, "-15", "143", "-9", "137"):
        return f"was stopped (signal, exit code {code})"
    if evt.get("completion_reason") == LOST and claim.get("where") == "computer":
        return ("was lost: Vixi restarted while it was running, so its result is unknown (no exit code). It may still be "
                "running on that computer or may have finished there: check before starting it again")
    if evt.get("completion_reason") == LOST:
        return "was lost: Vixi restarted and the process no longer exists (it did not finish, no exit code)"
    if code is None:
        reason = evt.get("completion_reason") or "ended"
        return f"ended ({reason}, no exit code)"
    return f"FAILED: exit code {code}"


def format_notice(evt: dict, claim: dict[str, Any]) -> str:
    """The model-facing text of one event (no banner: that is added for a notice turn only)."""
    kind = evt.get("type", "completion")
    proc = str(evt.get("session_id") or "")
    cmd = _short(evt.get("command") or claim.get("command") or "")
    if kind == "watch_match":
        sup = evt.get("suppressed") or 0
        return (f"Background process {proc} printed a line you asked to watch for (pattern {evt.get('pattern')!r}); "
                f"it is still running.\nCommand: {cmd}\nMatched output:\n{_tail(evt.get('output'), 1000)}"
                + (f"\n({sup} more matches were rate-limited)" if sup else "")
                + "\nThis notice is automatic, not a message from the user. Continue the step that was waiting for it.")
    if kind == "heartbeat":
        return (f"Background process {proc} is still running ({_duration(float(evt.get('elapsed') or 0))}).\n"
                f"Command: {cmd}\nNew output:\n{_tail(evt.get('output'), 1000)}\n"
                "This notice is automatic; act on it only if the output needs a reaction.")
    if kind == "watch_disabled":
        return f"Background process {proc}: {evt.get('message') or 'watch patterns turned off'} Command: {cmd}"
    started = evt.get("started_at") or claim.get("startedAt")
    try:
        ran = _duration(time.time() - float(started)) if started else ""
    except (TypeError, ValueError):
        ran = ""
    out = _tail(evt.get("output"))
    stopped = claim.get("stoppedBy") == "user"
    where = f" on the user's computer {claim.get('node') or ''}".rstrip() if claim.get("where") == "computer" else ""
    lines = [f"Background process {proc}{where} {_status(evt, claim)}.", f"Command: {cmd}"]
    if ran:
        lines.append(f"Ran for: {ran}")
    lines.append("Last output:\n" + out if out else "It printed no output.")
    if claim.get("where") != "computer" and (evt.get("output_cut") or len(str(evt.get("output") or "")) > OUTPUT_TAIL):
        lines.append(f'Full output: process_manage(action="log", session_id="{proc}").')
    lines.append(STOPPED_FOOTER if stopped else NOTICE_FOOTER)
    return "\n".join(lines)


def notice_text(bodies: list[str]) -> str:
    from tools.vixi_bg import BANNER
    head = "A background process you started needs your attention." if len(bodies) == 1 else \
        f"{len(bodies)} background processes you started need your attention."
    return f"{BANNER} {head}\n\n" + "\n\n---\n\n".join(bodies)


# ------------------------------------------------------------------ the vixi_bg implementation (called from upstream seams)
def _consumed(proc: str) -> bool:
    try:
        from tools.process_registry import process_registry
        return bool(process_registry.is_completion_consumed(proc))
    except Exception:  # noqa: BLE001
        return False


def claim(session: Any, chat: str) -> bool:
    with _lock:
        _load_claims()
        proc = str(getattr(session, "id", "") or "")
        if not proc:
            return False
        prev = _claims.get(proc) or {}
        _claims[proc] = {**prev, "chat": chat, "command": _short(getattr(session, "command", "") or ""),
                         "startedAt": getattr(session, "started_at", None) or time.time()}
        _save_claims()
    _ensure_thread()
    return True


def _killed_by_agent(proc: str, evt: dict) -> bool:
    """``process_manage kill`` (source ``process.kill``). The reader thread may publish the exit before the kill path
    stamps it, so the live session is read too."""
    if evt.get("termination_source") == "process.kill":
        return True
    try:
        from tools.process_registry import process_registry
        s = process_registry.get(proc)
        return s is not None and getattr(s, "termination_source", "") == "process.kill"
    except Exception:  # noqa: BLE001
        return False


def claim_node(job: str, chat: str, command: str, node: str = "", started_at: float | None = None) -> bool:
    """A command on the person's laptop moved to the background (``node_run``): listed, and its end is delivered to
    ``chat`` like a cloud process's. Only the person or Vixi end it; the turn's Stop does not."""
    if not job or not chat:
        return False
    with _lock:
        _load_claims()
        _claims[job] = {"chat": chat, "command": _short(command), "startedAt": started_at or time.time(),
                        "where": "computer", "node": node or ""}
        _save_claims()
    _ensure_thread()
    return True


def mark_stopped(proc: str, by: str) -> None:
    with _lock:
        _load_claims()
        if proc in _claims:
            _claims[proc]["stoppedBy"] = by
            _save_claims()


def mark_read(proc: str) -> None:
    """The agent read this laptop command's end itself (``node_process wait``/``status``): no notice for it."""
    with _lock:
        _load_claims()
        if proc in _claims:
            _claims[proc]["read"] = True
            _save_claims()


def unclaim(proc: str) -> None:
    with _lock:
        _load_claims()
        if _claims.pop(proc, None) is not None:
            _save_claims()


def take(evt: dict) -> bool:
    proc = str(evt.get("session_id") or "")
    with _lock:
        _load_claims()
        _load_notices()
        c = _claims.get(proc)
        if c is None:
            return False
        kind = evt.get("type", "completion")
        if kind == "completion":
            if not c.get("stoppedBy"):
                if evt.get("stopped_by") in ("user", "vixi"):
                    c["stoppedBy"] = evt["stopped_by"]
                elif _killed_by_agent(proc, evt):
                    c["stoppedBy"] = "vixi"   # the agent's own process_manage kill
            _claims.pop(proc, None)
            _save_claims()
            _record_finished(proc, c, evt)
            if _consumed(proc) or c.get("stoppedBy") == "vixi" or c.get("read"):
                log.info("background: %s finished, result already read by the agent", proc)
                return True
        if c.get("superseded"):   # started by a turn an edit cut out of the chat: the agent never hears of it
            return True
        body = format_notice(evt, c)
        passive = kind == "completion" and c.get("stoppedBy") == "user"
        _pending.setdefault(str(c["chat"]), []).append(Notice(proc=proc, kind=kind, body=body, passive=passive,
                                                              started=_num(c.get("startedAt"))))
        _save_notices()
        log.info("background: %s %s queued for chat %s", proc, kind, c["chat"])
    _ensure_thread()
    return True


def reconcile_lost() -> list[str]:
    """QA-096: claims survive a gateway restart (claims file) but a process the restart killed does not, and nothing
    would ever end its claim: no finished row, no notice, and the person who asked to be told never hears. Called once
    shortly after the gateway started (upstream has re-adopted the live processes by then): every cloud claim whose
    process is no longer in the registry ends as a completion with no exit code, ``completion_reason=lost_on_restart``,
    through :func:`take` (finished list + one notice turn per chat). Laptop jobs (``where: computer``) are the
    sidecar's. Returns the lost process ids."""
    with _lock:
        _load_claims()
        cloud = [k for k, v in _claims.items() if v.get("where") != "computer"]
    if not cloud:
        return []
    try:
        from tools.process_registry import process_registry
    except Exception:  # noqa: BLE001 - no registry (older image): nothing can be judged
        return []
    lost = []
    for proc in cloud:
        try:
            gone = process_registry.get(proc) is None
        except Exception:  # noqa: BLE001
            continue
        if gone and take({"type": "completion", "session_id": proc, "exit_code": None, "completion_reason": LOST}):
            lost.append(proc)
    if lost:
        log.info("background: %d process(es) lost in the restart: %s", len(lost), ", ".join(lost))
    return lost


def auto_background() -> bool:
    return os.environ.get("VIXI_BG_AUTO", "1") != "0"


def _num(v: Any) -> float | None:
    try:
        return float(v) if v is not None else None
    except (TypeError, ValueError):
        return None


def _pop(chat: str) -> list[Notice]:
    """Every notice for ``chat`` not being delivered right now, minus completions the agent already consumed."""
    with _lock:
        _load_notices()
        items = _pending.get(chat) or []
        take_now = [n for n in items if not n.inflight]
        rest = [n for n in items if n.inflight]
        if rest:
            _pending[chat] = rest
        else:
            _pending.pop(chat, None)
        if take_now:
            _save_notices()
    return [n for n in take_now if not (n.kind == "completion" and _consumed(n.proc))]


def _detach_mod() -> Any:
    """``gateway.platforms.vixi_detach`` (image patch p19: Send now's background turns), or None on older images."""
    try:
        from gateway.platforms import vixi_detach
        return vixi_detach
    except Exception:  # noqa: BLE001
        return None


TURN_FOOTER = ("This notice is automatic, not a message from the user. That answer is already shown to the user in its "
               "own place in the chat: do not repeat it. Use it if the current conversation needs it.")
RESTART_FOOTER = ("This notice is automatic, not a message from the user. The user sees it as stopped in its place in the "
                  "chat. If what they asked is still needed, tell them it was cut off and offer to finish it (check what "
                  "its steps already did before redoing them); do not start it again on your own.")


def turn_finished(info: dict) -> None:
    """A turn Send now moved to the background ended (p19 ``vixi_detach``): listed as finished, and the agent hears it
    in its next tool result or turn (passive: the person already sees the answer in place, so no turn of its own)."""
    bt, chat = str(info.get("id") or ""), str(info.get("chat") or "")
    if not bt or not chat:
        return
    status = info.get("status")
    stopped = info.get("stoppedBy") if status == "stopped" else None
    restart = stopped == "restart"
    with _lock:
        _load_notices()
        now = time.time()
        rows = _read_json(finished_file(), [])
        rows = [r for r in rows if isinstance(r, dict) and now - float(r.get("endedAt") or 0) < FINISHED_KEEP_S and r.get("id") != bt]
        rows.append({"id": bt, "kind": "turn", "sessionId": chat, "command": _short(str(info.get("userText") or "")),
                     "exitCode": 0 if status == "done" else None if status == "stopped" else 1,
                     # a restart is Vixi's own doing (the clients know "user" and "vixi")
                     "stoppedBy": "vixi" if restart else stopped or ("user" if status == "stopped" else None),
                     "startedAt": info.get("startedAt"), "endedAt": now})
        _write_json(finished_file(), rows[-FINISHED_MAX:])
        what = {"done": "finished", "stopped": "was stopped by the user", "failed": "failed"}.get(str(status), "ended")
        if restart:
            what = ("was stopped by a restart of Vixi before it finished: it is not running any more and its result is "
                    "unknown")
        body = [f"The earlier turn {bt} that the user moved to the background with Send now {what}.",
                f"The user had asked: {_short(str(info.get('userText') or ''), 500)!r}"]
        if info.get("tools"):
            body.append("It used: " + ", ".join(dict.fromkeys(info["tools"]))[:300])
        if status != "done" and info.get("lastTool"):
            body.append(f"Its last step was {info['lastTool']}; do not assume that step or anything after it happened.")
        if info.get("final"):
            body.append("Its final answer:\n" + _tail(info.get("final"), 2000))
        if info.get("inHistory"):
            body.append("Its result is also recorded in its own place in this chat's history.")
        body.append(RESTART_FOOTER if restart else TURN_FOOTER)
        _pending.setdefault(chat, []).append(Notice(proc=bt, kind="turn", body="\n".join(body), passive=True,
                                                    in_history=bool(info.get("inHistory")),
                                                    started=_num(info.get("startedAt"))))
        _save_notices()
    log.info("background: turn %s of chat %s %s", bt, chat, "stopped by a restart" if restart else status)
    _ensure_thread()


def pending_for(chat: str) -> int:
    with _lock:
        _load_notices()
        return len(_pending.get(chat) or [])


# ------------------------------------------------------------------ hooks
def transform_tool_result(tool_name: str = "", result: Any = None, session_id: str = "", **_kw: Any) -> str | None:
    """Mid-turn delivery: attach the chat's pending notices to this tool result (JSON stays valid)."""
    if not session_id or not isinstance(result, str):
        return None
    with _lock:
        _load_notices()
        if not _pending.get(session_id):
            return None
    items = _pop(session_id)
    if not items:
        return None
    text = "\n\n".join(n.body for n in items)
    log.info("background: %d notice(s) attached to %s result in chat %s", len(items), tool_name, session_id)
    try:
        data = json.loads(result)
    except (TypeError, ValueError):
        data = None
    if isinstance(data, dict):
        data["background_notice"] = text
        return json.dumps(data, ensure_ascii=False)
    return f"{result}\n\n[Background notice]\n{text}"


def pre_llm_call(session_id: str = "", user_message: Any = None, **_kw: Any) -> dict | None:
    """A turn that starts while notices wait (the user typed first) carries them as context."""
    if not session_id:
        return None
    try:
        from tools.vixi_bg import is_notice
        if is_notice(user_message if isinstance(user_message, str) else ""):
            return None
    except Exception:  # noqa: BLE001
        pass
    parts = []
    mod = _detach_mod()
    if mod is not None:
        try:
            note = mod.context_for(session_id)   # earlier turns still running in the background (Send now)
        except Exception:  # noqa: BLE001
            note = None
        if note:
            parts.append(note)
    with _lock:
        _load_notices()
        waiting = bool(_pending.get(session_id))
    items = _pop(session_id) if waiting else []
    if items:
        parts.append("Background processes reported while the user was writing (automatic, not the user's words):\n\n"
                     + "\n\n".join(n.body for n in items))
    return {"context": "\n\n".join(parts)} if parts else None


# ------------------------------------------------------------------ delivery thread
_wake = threading.Event()   # set whenever something is queued (every queue point calls _ensure_thread)


def _ensure_thread() -> None:
    global _thread
    _wake.set()
    fsgate.poke()
    with _lock:
        if _thread is not None and _thread.is_alive():
            return
        _thread = threading.Thread(target=_loop, name="vixi-background", daemon=True)
        _thread.start()


_started_at = time.monotonic()
_reconciled = False


def _loop() -> None:
    global _reconciled
    # Idle cost (perf 2026-11-15): with nothing pending, wait for a request file in the three dirs (inotify) instead of
    # waking every TICK_S; FileGate falls back to TICK_S without inotify.
    gate = fsgate.FileGate(dirs=(stop_dir(), stop_chat_dir(), events_dir(), rewind_dir()), max_quiet_s=30.0, hot_s=2.0)
    while True:
        with _lock:
            busy = bool(_pending) or not _reconciled
        gate.sleep_sync(TICK_S, busy=busy, stop=_wake)
        _wake.clear()
        try:
            if not _reconciled and time.monotonic() - _started_at >= RECONCILE_AFTER_S:
                _reconciled = True
                reconcile_lost()
            _check_stops()
            deliver_due()
        except Exception:  # noqa: BLE001 - never die
            log.warning("background: delivery tick failed", exc_info=True)


def deliver_due(now: float | None = None, post: Any = None) -> int:
    """One pass: start a notice turn for every chat with notices past their grace. Returns how many were delivered."""
    now = time.monotonic() if now is None else now
    post = post or (lambda chat, text: client.call("POST", "/background/notice", {"session": chat, "text": text}, timeout=75))
    with _lock:
        _load_notices()
        batches = {}
        dropped = False
        for chat, items in list(_pending.items()):
            due = [n for n in items if not n.inflight and not n.passive and now - n.at >= GRACE_S and n.next_try <= now]
            for n in [n for n in items if n.passive and now - n.at > GIVE_UP_S]:
                items.remove(n)
                dropped = True
            for n in [n for n in due if now - n.at > GIVE_UP_S]:
                log.warning("background: gave up delivering %s %s to %s", n.proc, n.kind, chat)
                items.remove(n)
                dropped = True
            due = [n for n in due if n in items]
            if due:
                for n in due:
                    n.inflight = True
                batches[chat] = due
        if dropped:
            _save_notices()
    delivered = 0
    for chat, due in batches.items():
        live = [n for n in due if not (n.kind == "completion" and _consumed(n.proc))]
        status: Any = 0
        if live:
            try:
                status, payload = post(chat, notice_text([n.body for n in live]))
            except client.AgentUnavailable as exc:
                status, payload = 0, str(exc)
            except Exception as exc:  # noqa: BLE001
                status, payload = 0, repr(exc)
        with _lock:
            items = _pending.get(chat) or []
            if not live or status == 202:
                for n in due:
                    if n in items:
                        items.remove(n)
                delivered += len(live)
                if live:
                    log.info("background: notice turn started in chat %s (%d notice(s))", chat, len(live))
            else:
                for n in due:
                    n.inflight = False
                    n.tries += 1
                    n.next_try = now + (BUSY_RETRY_S if status == 409 else ERROR_BACKOFF_S[min(n.tries, len(ERROR_BACKOFF_S)) - 1])
                if status != 409:
                    log.warning("background: notice for chat %s not started (%s %s)", chat, status, str(payload)[:200])
            if not items:
                _pending.pop(chat, None)
            _save_notices()
    return delivered


def _take_files(d: Path) -> list[tuple[str, str]]:
    try:
        paths = list(d.iterdir()) if d.is_dir() else []
    except OSError:
        return []
    out = []
    for p in paths:
        if p.name.endswith(".tmp"):
            continue
        try:
            text = p.read_text(encoding="utf-8")
            p.unlink()
        except OSError:
            continue
        out.append((p.name, text))
    return out


def _check_stops() -> None:
    for name, _ in _take_files(stop_dir()):
        stop(name, by="user")
    for chat, text in _take_files(stop_chat_dir()):
        since = until = None
        try:   # Send now writes {"since": <turn start>}: only what that turn started (a Stop writes the run id)
            d = json.loads(text) or {}
            since = float(d.get("since"))
            until = float(d["until"]) if d.get("until") is not None else None
        except (ValueError, TypeError, AttributeError):
            pass
        stop_chat(chat, since=since, until=until)
    for chat, text in _take_files(rewind_dir()):
        try:
            since = float((json.loads(text) or {}).get("since"))
        except (ValueError, TypeError, AttributeError):
            continue
        rewind_chat(chat, since)
    for _name, text in _take_files(events_dir()):
        try:
            evt = json.loads(text)
        except ValueError:
            continue
        if isinstance(evt, dict) and not take(evt):
            log.info("background: event for unknown process %s dropped", evt.get("session_id"))


def stop(proc: str, by: str = "user") -> dict:
    """Stop a process for the user (the app's Stop): the agent then hears it was stopped by the user. A process no chat
    claimed (started without notify) is listed as stopped right here: no completion event reaches :func:`take` for it.
    A background turn (``bt_…``, Send now) is interrupted; it reports its own end."""
    if proc.startswith("bt_"):
        mod = _detach_mod()
        ok = bool(mod is not None and mod.stop(proc, by))
        return {"status": "stopping" if ok else "not_found", "session_id": proc}
    from tools.process_registry import process_registry
    with _lock:
        _load_claims()
        claim = _claims.get(proc)
        if claim is not None:
            claim["stoppedBy"] = by
            _save_claims()
    session = process_registry.get(proc)
    res = process_registry.kill_process(proc, source="vixi_user_stop", consume_output=False)
    log.info("background: %s stopped by %s (%s)", proc, by, (res or {}).get("status"))
    if claim is None and session is not None and (res or {}).get("status") == "killed":
        chat = str(getattr(session, "parent_session_id", "") or "")
        if chat:
            _record_finished(proc, {"chat": chat, "command": getattr(session, "command", ""), "stoppedBy": by,
                                    "startedAt": getattr(session, "started_at", None)}, {"exit_code": res.get("exit_code")})
    return res


def chat_processes(chat: str) -> list[str]:
    """Live cloud processes (process registry) a chat started: its claims, or upstream's ``parent_session_id`` stamp."""
    from tools.process_registry import process_registry
    with _lock:
        _load_claims()
        claimed = {k for k, v in _claims.items() if v.get("chat") == chat and v.get("where") != "computer"}
    with process_registry._lock:
        running = list(process_registry._running.values())
    return [str(s.id) for s in running
            if not getattr(s, "exited", False)
            and (str(s.id) in claimed or str(getattr(s, "parent_session_id", "") or "") == chat)]


def stop_chat(chat: str, since: float | None = None, until: float | None = None) -> list[str]:
    """The app's Stop on a turn: close every cloud background process this chat started, as stopped by the user (no
    notice turn; the agent hears it on its next turn). Laptop commands (``where: computer``) are not touched."""
    mod = _detach_mod()
    if mod is not None:
        try:
            turns = mod.stop_chat(chat)   # Stop = stop everything, the chat's background turns too
            if turns:
                log.info("background: Stop in chat %s stopped %d background turn(s)", chat, len(turns))
        except Exception:  # noqa: BLE001
            log.warning("background: stopping the background turns of chat %s failed", chat, exc_info=True)
    procs = chat_processes(chat)
    if since is not None:   # Send now: the cut turn's commands only (a steer had already moved them to the background list)
        from tools.process_registry import process_registry
        procs = [p for p in procs if since <= (getattr(process_registry.get(p), "started_at", None) or 0) <= (until or time.time() + 1)]
    for proc in procs:
        try:
            stop(proc, by="user")
        except Exception:  # noqa: BLE001 - one stubborn process must not keep the others alive
            log.warning("background: stopping %s for chat %s failed", proc, chat, exc_info=True)
    if procs:
        log.info("background: Stop in chat %s closed %d background process(es)", chat, len(procs))
    return procs


def rewind_chat(chat: str, since: float) -> dict[str, list[str]]:
    """The person edited an earlier message of ``chat`` (the sidecar's rewind, ``session_edit``): what the cut turns
    started (``since`` = when the edited message was stored, minus a small lead) is no longer part of the chat. Its
    background turns and cloud processes are stopped (laptop commands are the sidecar's: they are only silenced), and
    none of them, nor any notice of theirs still waiting, reaches the agent. Earlier work is untouched."""
    turns: list[str] = []
    mod = _detach_mod()
    if mod is not None:
        try:
            turns = list(mod.supersede(chat, since) or [])
        except Exception:  # noqa: BLE001
            log.warning("background: superseding the background turns of chat %s failed", chat, exc_info=True)
    procs: list[str] = []
    with _lock:
        _load_claims()
        _load_notices()
        for proc, c in _claims.items():
            if c.get("chat") == chat and (_num(c.get("startedAt")) or 0) >= since:
                c["superseded"] = True
                if c.get("where") != "computer":
                    procs.append(proc)
        _save_claims()
        items = _pending.get(chat) or []
        keep = [n for n in items if n.inflight or n.started is None or n.started < since]
        if len(keep) != len(items):
            if keep:
                _pending[chat] = keep
            else:
                _pending.pop(chat, None)
            _save_notices()
    stopped = []
    for proc in procs:
        try:
            if (stop(proc, by="user") or {}).get("status") in ("killed", "already_exited", "not_found"):
                stopped.append(proc)
        except Exception:  # noqa: BLE001
            log.warning("background: stopping %s after an edit of chat %s failed", proc, chat, exc_info=True)
    if turns or procs:
        log.info("background: edit of chat %s superseded %d background turn(s), %d process(es)", chat, len(turns), len(procs))
    return {"turns": turns, "processes": stopped}


def register(ctx: Any) -> None:
    try:
        import sys
        vb = sys.modules.get("tools.vixi_bg")
        if vb is None:
            from tools import vixi_bg as vb  # type: ignore[no-redef]
        vb.install(sys.modules[__name__])
    except Exception:  # noqa: BLE001 - an image without p15: upstream's behaviour stays
        log.info("background: tools.vixi_bg not available; upstream background behaviour")
        return
    _load_notices()   # what the previous gateway process had not delivered yet
    for hook, fn in (("transform_tool_result", transform_tool_result), ("pre_llm_call", pre_llm_call)):
        try:
            ctx.register_hook(hook, fn)
        except Exception:  # noqa: BLE001
            pass
    _ensure_thread()   # stop requests and laptop-command ends arrive as files, also while nothing is claimed yet

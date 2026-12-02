"""Send now: the running turn moves to the background and the new message is answered at once (QA-019, patch p19).

RETIRED 2026-11-22 (owner incident): the detach is off for every interactive turn (``enabled()`` is False unless
``VIXI_SEND_NOW_DETACH=1``). A detached turn kept executing tool calls (browser clicks through a purchase) after the person
had started talking to a new turn, and wrote placeholder assistant rows into the model's history. Send now now ends the
turn at the next step boundary (``gateway/platforms/vixi_interrupt.py``). What follows describes the old design; the code
stays only for the background-turn rows older chats still hold (history splice, ``reconcile_dead``) and for its tests.

Installed at ``gateway/platforms/vixi_detach.py``. Owner rule (2026-11-09): when the person presses Send now, whatever
the turn is doing (a command, a tool call, the answer still being written) keeps running in the background. Nothing is
cancelled. The new message is admitted right away. In the chat the earlier turn keeps its place: its output finishes
ABOVE the Send-now message, ordered by when each item started, the same on every device and after a reload.

Upstream runs one admission per session at a time (the durable FIFO), so two turns cannot share the session. Instead the
earlier turn is *detached* from it:

1. ``run_conversation`` (p19 wraps TurnRunner's ``agent.run_conversation``) runs the turn on its own thread and waits
   for it to end OR for a detach request. Without one it behaves exactly like the direct call (same result, same
   exceptions, Stop still interrupts the same agent).
2. ``request`` (the ``/v1/runs/{id}/interrupt`` route, p16) asks to detach. Under the agent's persist lock, :meth:`Turn.detach`
   writes what the turn produced so far plus a placeholder for every open step (a tool result naming the background
   turn, or the partial answer) to the transcript, turns the agent's own transcript writes off (``_persist_disabled``,
   upstream's flag for persistence-isolated agents), takes back steers it has not read, moves its live callbacks to
   this module, drops it from the agent cache (never torn down mid-turn) and returns a result to the FIFO at once. The
   admission settles, the session is free, and the queued message runs as the next turn.
3. The agent keeps running on its thread. Its events keep going to the session journal under the ORIGINAL run id and
   message id (:func:`adopt_stream` hands it the run's own sinks), so every device that follows the chat sees it
   finish in place. Its transcript rows go to ``.hermes-cloud/bg-turns/<session>.json`` instead of the session store.
4. When it ends: ``assistant.completed`` + ``run.completed`` (or ``run.cancelled`` / ``run.failed``) for the original
   run, the record is kept, and the hermes-cloud plugin gets a passive notice for the chat (the agent reads it in its
   next tool result or turn; the person already sees the answer in its place).
5. ``GET /api/sessions/{id}/messages`` calls :func:`splice`: the placeholders are replaced by the turn's real rows, in
   the turn's place, so history reads in start order on every client. A turn still running shows what it produced so
   far (``vixi_background_turn`` on its last row says where to follow it live from).

Durable history (context DESIGN CON-1): the model's own transcript must not say "still running" forever. When the turn
ends, each placeholder row in state.db is rewritten in place (upstream's ``SessionDB.rewrite_pruned_rows``: same row id
and order, an archived twin keeps the placeholder, no new rows, so alternation and every later row stay as they were)
to what happened: the moved step's own result, the later steps, and the final answer (bounded, :func:`result_pairs`).
Every later turn, compaction and device then reads the result from the chat itself, also after a restart. While it runs,
the turn so far is checkpointed to ``bg-turns/running/<bt>.json``; a gateway that starts finds the turns an earlier
process left there (they died with it) and closes each one honestly (:func:`reconcile_dead`, patch p33): its placeholders
say "stopped by a restart" with what it had done, its run ends in the journal, and the agent hears it on its next turn.

Stop (the app's Stop on the chat) stops these turns too (:func:`stop_chat`); the background list shows each one
(``kind: "turn"``) with its own Stop (:func:`stop`).
"""
from __future__ import annotations

import contextvars
import json
import logging
import os
import secrets
import threading
import time
from pathlib import Path
from typing import Any, Callable, Optional

log = logging.getLogger("gateway.vixi_detach")

#: How long the interrupt route waits for the turn's thread to take the request (it only takes a lock and writes rows).
DETACH_WAIT_S = 3.0
#: Finished background turns kept for splicing (per chat).
KEEP_PER_CHAT = 50
TAIL_MAX = 400
TOOL_NOTE = ("Moved to the background with the rest of the earlier turn (background turn {bt}) when the user pressed "
             "Send now. It is still running and was not stopped: its result will appear in its place in the chat and "
             "you will get a notice when it ends. Answer the user's new message now; do not start this again.")
TEXT_NOTE = ("[This answer is still being written in the background (background turn {bt}) because the user pressed "
             "Send now. It will appear in full in its place; answer the user's new message now.]")
_SAFE_KEYS = ("role", "content", "tool_calls", "tool_call_id", "tool_name", "name", "reasoning", "reasoning_content",
              "finish_reason", "timestamp")
#: What a placeholder row says once its background turn is over (CON-1): bounded, so a long background turn costs the
#: chat's context about a thousand tokens, not its whole transcript (the full rows stay in the bg-turns store).
RESULT_HEAD = 500       # the moved step's own result
STEP_RESULT_MAX = 300   # each later step's result
STEPS_LISTED = 4        # the newest later steps listed
FINAL_MAX = 2000        # the final answer
TAIL_KEEP = 600         # the text being written, kept in the running checkpoint
ENDED = {"done": "finished", "stopped": "was stopped by the user before it finished", "failed": "failed before it finished",
         "restart": "was stopped by a restart of Vixi before it finished"}

_lock = threading.RLock()
_turns: dict[str, "Turn"] = {}          # bt id -> live turn (running or detached, until it ends)
_by_agent: dict[int, "Turn"] = {}       # id(agent) -> the wrapped run that agent is in now
_by_run: dict[str, "Turn"] = {}         # API run id -> detached turn


def enabled() -> bool:
    """RETIRED for interactive turns (owner incident 2026-11-22): a turn moved to the background kept clicking through a
    purchase while the person was talking to a new turn. Send now now ends the turn (``vixi_interrupt``); nothing detaches
    unless ``VIXI_SEND_NOW_DETACH=1`` is set (tests of this module only). The rest of the module stays to read, splice and
    close the background-turn rows that chats written before the change still hold."""
    if os.environ.get("VIXI_SEND_NOW_DETACH", "0") != "1":
        return False
    try:
        from gateway.session_api_turn import api_execution
        return api_execution.get() is not None   # an API (Vixi chat) admission; messaging platforms keep upstream
    except Exception:  # noqa: BLE001
        return False


def _home() -> Path:
    return Path(os.environ.get("HERMES_HOME") or "/opt/data")


def store_dir() -> Path:
    return _home() / ".hermes-cloud" / "bg-turns"


def running_file() -> Path:
    return _home() / ".hermes-cloud" / "bg-turns-running.json"


def running_dir() -> Path:
    """One checkpoint per background turn still running (``<bt>.json``): what a restart would otherwise lose."""
    return store_dir() / "running"


def _write_json(path: Path, data: Any) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(path.suffix + f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, default=str), encoding="utf-8")
        tmp.replace(path)
    except OSError:
        log.warning("vixi_detach: could not write %s", path, exc_info=True)


def _read_json(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def _persist_lock(agent: Any) -> Any:
    lock = getattr(agent, "_session_persist_lock", None)
    if lock is None:
        import contextlib
        return contextlib.nullcontext()
    return lock


def release_turn_lease(agent: Any) -> bool:
    """Hand the session's durable turn lease back so the next message is admitted now.

    Upstream's ``TurnFacadeMixin.run_conversation`` holds a ``session_turn_leases`` row in state.db for the whole turn
    (``agent/turn_facade_lease.py``), and every new turn of the session waits in ``acquire_session_turn_lease`` until it
    is released. A detached turn keeps running, so without this the Send-now message sat behind it until the moved
    command ended (smoke ``sendnow``: the next reply took ~60 s, by then the loop was over). p19 keeps the admitted
    lease on the agent (``_vixi_turn_lease``). Its refresher is stopped first (a renewal after the release would find the
    row gone and hard-interrupt the background turn as "lease lost"), then the row is deleted (holder-qualified).
    The agent keeps its holder attr, so a stray lease-fenced write of the background turn fails instead of interleaving
    with the next turn (its transcript rows already go elsewhere: ``_persist_disabled``). The façade's own release at
    the end is then a no-op. False: no lease held by this turn (none admitted yet, or an upstream without it)."""
    lease = getattr(agent, "_vixi_turn_lease", None)
    holder = getattr(lease, "holder", None)
    if lease is None or not holder or getattr(agent, "_active_session_turn_lease_holder", None) != holder:
        return False
    try:
        lease.stop_refresher()
        lease.db.release_session_turn_lease(lease.session_id, holder)
    except Exception:  # noqa: BLE001 - the turn still detaches; the next message then waits as before
        log.warning("vixi_detach: releasing the session turn lease failed", exc_info=True)
        return False
    return True


def _text_of(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(str(p.get("text") or "") for p in content if isinstance(p, dict))
    return "" if content is None else str(content)


def _clean(msg: Any) -> Optional[dict]:
    """A transcript row as the store keeps it (no private ``_`` markers, no recovery scaffolding)."""
    if not isinstance(msg, dict) or msg.get("role") not in ("assistant", "tool"):
        return None
    if any(k.startswith("_") and msg.get(k) is True and ("synthetic" in k or "sentinel" in k or "prefill" in k
                                                          or "nudge" in k) for k in msg):
        return None
    return {k: msg[k] for k in _SAFE_KEYS if k in msg and msg[k] is not None}


def open_tool_calls(messages: list) -> list[str]:
    """Ids of the last assistant message's tool calls that have no tool result after it (the steps running now)."""
    for i in range(len(messages) - 1, -1, -1):
        m = messages[i]
        if not isinstance(m, dict):
            continue
        if m.get("role") == "assistant" and m.get("tool_calls"):
            ids = []
            for tc in m.get("tool_calls") or []:
                tid = tc.get("id") if isinstance(tc, dict) else getattr(tc, "id", None)
                if tid:
                    ids.append(str(tid))
            done = {str(x.get("tool_call_id")) for x in messages[i + 1:] if isinstance(x, dict) and x.get("role") == "tool"}
            return [t for t in ids if t not in done]
        if m.get("role") in ("user", "assistant"):
            return []
    return []


class Turn:
    """One wrapped ``run_conversation`` (a Vixi chat turn)."""

    def __init__(self, agent: Any, session_id: str, session_key: str, runner: Any, user_text: str,
                 history: Optional[list]) -> None:
        self.id = "bt_" + secrets.token_hex(6)
        self.agent, self.session_id, self.session_key, self.runner = agent, session_id, session_key, runner
        self.user_text = user_text
        self.history = history
        self.started_at = time.time()
        self.run_id: Optional[str] = None
        self.message_id: Optional[str] = None
        self.wake = threading.Event()
        self.done = threading.Event()
        self.detach_req = threading.Event()
        self.detached = threading.Event()
        self.lock = threading.RLock()
        self.result: Any = None
        self.error: Optional[BaseException] = None
        self.snapshot_len = 0
        self.last_obj: Any = None
        self.placeholders: list[dict] = []
        self.sinks: Optional[dict[str, Callable]] = None
        self.buffer: list[tuple[str, tuple, dict]] = []
        self.events: Any = None
        self.live_text = ""        # the answer being written now (since its last tool step)
        self.last_tool = ""
        self.stop_by: Optional[str] = None
        self.pending_steer: Optional[str] = None
        self.ended_at: Optional[float] = None
        self.final = ""
        self.status = "running"
        self.db_session: Optional[str] = None   # the state.db session its placeholder rows were written to
        self.in_history = False                 # its result replaced the placeholders in the chat's own transcript
        self.superseded = False                 # an edit of an earlier message cut the turn out of the chat
        self._ckpt_len = -1

    # ---------------------------------------------------------------- the turn's thread
    def body(self, message: Any, kwargs: dict) -> None:
        try:
            self.result = self.agent.run_conversation(message, **kwargs)
        except BaseException as exc:  # noqa: BLE001 - handed back to the FIFO thread (or logged when detached)
            self.error = exc
        finally:
            self.done.set()
            self.wake.set()
            if self.detached.is_set():
                try:
                    self.finish()
                except Exception:  # noqa: BLE001
                    log.warning("vixi_detach: finishing %s failed", self.id, exc_info=True)

    # ---------------------------------------------------------------- detach (FIFO thread, on request)
    def detach(self) -> Optional[dict]:
        """Write the turn so far to the transcript and return the FIFO's result. None: it ended meanwhile."""
        agent = self.agent
        with self.lock, _persist_lock(agent):
            if self.done.is_set():
                return None
            live = getattr(agent, "_session_messages", None)
            snapshot = list(live) if isinstance(live, list) else []
            partial = "".join(getattr(agent, "_streamed_assistant_text_parts", None) or [])
            open_ids = open_tool_calls(snapshot)
            rows: list[dict] = []
            if open_ids:
                for tid in open_ids:
                    rows.append({"role": "tool", "tool_call_id": tid, "content": TOOL_NOTE.format(bt=self.id)})
            else:
                note = TEXT_NOTE.format(bt=self.id)
                rows.append({"role": "assistant", "content": f"{partial.rstrip()}\n\n{note}" if partial.strip() else note})
            flush = getattr(agent, "_flush_messages_to_session_db_unlocked", None)
            if callable(flush) and not getattr(agent, "_persist_disabled", False):
                try:
                    flush(snapshot + rows, self.history)
                except Exception:  # noqa: BLE001 - the session must not stay locked on a write error
                    log.warning("vixi_detach: transcript write for %s failed", self.id, exc_info=True)
            agent._persist_disabled = True   # its later rows go to the background-turn store, not the session
            release_turn_lease(agent)        # ...and the session is free for the next message now, not when it ends
            self.placeholders = rows
            self.db_session = str(getattr(agent, "session_id", "") or "") or self.session_id
            self.snapshot_len = len(snapshot)
            self.last_obj = snapshot[-1] if snapshot else None
            self.live_text = partial
            drain = getattr(agent, "_drain_pending_steer", None)
            if callable(drain):
                try:
                    self.pending_steer = drain() or None   # unread steers go back to the app's queue
                except Exception:  # noqa: BLE001
                    pass
            self._take_callbacks()
            self.detached.set()
        with _lock:
            if self.run_id:
                _by_run[self.run_id] = self
        evict = getattr(self.runner, "_evict_cached_agent", None)
        if callable(evict) and self.session_key:
            try:
                evict(self.session_key)   # the next turn builds its own agent; this one is mid-turn, so not torn down
            except Exception:  # noqa: BLE001
                log.debug("vixi_detach: evict failed", exc_info=True)
        _save_running()
        self.checkpoint(force=True)
        log.info("[vixi] turn %s of chat %s moved to the background (Send now, run %s, %d open step(s))",
                 self.id, self.session_id, self.run_id, len(open_ids))
        return {"final_response": partial, "messages": snapshot + rows, "completed": True, "interrupted": False,
                "api_calls": getattr(agent, "_api_call_count", 0) or 0, "vixi_background_turn": self.id}

    def _take_callbacks(self) -> None:
        """From now on the agent's live output goes to this turn's sinks (the run's own stream), never to the admission
        observers (they are fenced to the settled generation and would drop it)."""
        a = self.agent
        a.stream_delta_callback = lambda text, *ar, **kw: self._emit("delta", text)
        a._stream_callback = None
        a.reasoning_callback = lambda text, *ar, **kw: self._emit("reasoning", text)
        a.interim_assistant_callback = lambda text, *ar, already_streamed=False, **kw: self._emit(
            "commentary", text, already_streamed=already_streamed)
        a.tool_progress_callback = lambda *ar, **kw: self._emit("tool_progress", *ar, **kw)
        for name in ("status_callback", "tool_start_callback", "tool_complete_callback", "step_callback",
                     "notice_callback", "notice_clear_callback"):
            if hasattr(a, name):
                setattr(a, name, None)

    def _emit(self, kind: str, *args: Any, **kwargs: Any) -> None:
        # One lock for the text so far and its journal write: a reload's splice (text + seq) never doubles or drops a delta.
        with self.lock:
            if kind == "delta" and args:
                self.live_text += str(args[0] or "")
            elif kind == "tool_progress" and args and args[0] == "tool.started":
                self.live_text = ""
                self.last_tool = str(args[1] if len(args) > 1 else kwargs.get("tool_name") or "")
            sinks = self.sinks
            fn = sinks.get(kind) if sinks is not None else None
            if sinks is None:
                self.buffer.append((kind, args, kwargs))
            elif fn is not None:
                try:
                    fn(*args, **kwargs)
                except Exception:  # noqa: BLE001
                    log.debug("vixi_detach: sink %s failed", kind, exc_info=True)
        if kind == "tool_progress" and args and args[0] in ("tool.started", "tool.completed", "tool.failed"):
            self.checkpoint()

    def checkpoint(self, force: bool = False) -> None:
        """The turn so far on disk (``running/<bt>.json``) whenever it gained a row, so a restart that kills it can still
        close it honestly with what it had done (:func:`reconcile_dead`). Fail-soft: it is only a safety net."""
        if self.done.is_set():
            return
        try:
            with self.lock:
                rows = self.continuation()
                if not force and len(rows) == self._ckpt_len:
                    return
                self._ckpt_len = len(rows)
                rec = {"id": self.id, "chat": self.session_id, "dbSession": self.db_session or self.session_id,
                       "runId": self.run_id, "messageId": self.message_id, "pid": os.getpid(),
                       "startedAt": self.started_at, "userText": str(self.user_text or "")[:2000],
                       "placeholders": [r for r in (_clean(p) for p in self.placeholders) if r is not None],
                       "messages": rows, "lastTool": self.last_tool, "tail": self.live_text[-TAIL_KEEP:],
                       "at": time.time()}
            _write_json(running_dir() / f"{self.id}.json", rec)
        except Exception:  # noqa: BLE001
            log.debug("vixi_detach: checkpoint of %s failed", self.id, exc_info=True)

    # ---------------------------------------------------------------- end (the turn's thread)
    def continuation(self) -> list[dict]:
        res = self.result if isinstance(self.result, dict) else {}
        msgs = res.get("messages")
        if not isinstance(msgs, list):
            msgs = getattr(self.agent, "_session_messages", None) or []
        start = None
        if self.last_obj is not None:
            for i in range(len(msgs) - 1, -1, -1):
                if msgs[i] is self.last_obj:
                    start = i + 1
                    break
        if start is None:
            start = min(self.snapshot_len, len(msgs))
        return [r for r in (_clean(m) for m in msgs[start:]) if r is not None]

    def finish(self) -> None:
        res = self.result if isinstance(self.result, dict) else {}
        if self.error is not None or res.get("failed"):
            self.status = "failed"
        elif res.get("interrupted") or self.stop_by:
            self.status = "stopped"
        else:
            self.status = "done"
        self.ended_at = time.time()
        rows = self.continuation()
        final = str(res.get("final_response") or "") if self.status == "done" else ""
        if not self.superseded:   # an edit cut it out of the chat: its placeholders are no longer in the history
            pairs = result_pairs(self.id, self.session_id, self.status, self.placeholders, rows, final,
                                 ended_at=self.ended_at, last_tool=self.last_tool, tail=self.live_text)
            self.in_history = write_history(getattr(self.agent, "_session_db", None),
                                            self.db_session or self.session_id, pairs)
        _store_finished(self, rows)
        _drop_checkpoint(self.id)
        with self.lock:
            self.final = final
            sinks = self.sinks
            if sinks is not None:
                with _lock:
                    if self.run_id:
                        _by_run.pop(self.run_id, None)
            elif self.run_id:   # the stream has not taken it yet: adopt_stream replays it and ends the run
                rid = self.run_id
                t = threading.Timer(120.0, lambda: _by_run.pop(rid, None) if _by_run.get(rid) is self else None)
                t.daemon = True
                t.start()
        if sinks is not None and sinks.get("terminal") is not None:
            try:
                sinks["terminal"](self.status, final, self.id)
            except Exception:  # noqa: BLE001
                log.warning("vixi_detach: terminal event for %s failed", self.id, exc_info=True)
        with _lock:
            _turns.pop(self.id, None)
        _save_running()
        if not self.superseded:
            _notify_plugin(self, final, rows)
        release = getattr(self.runner, "_release_evicted_agent_soft", None)
        if callable(release):
            try:
                release(self.agent)
            except Exception:  # noqa: BLE001
                pass
        log.info("[vixi] background turn %s of chat %s ended: %s", self.id, self.session_id, self.status)

    def info(self) -> dict:
        tail = self.live_text.strip()[-TAIL_MAX:] or (f"Running {self.last_tool}" if self.last_tool else "")
        return {"id": self.id, "kind": "turn", "sessionId": self.session_id, "runId": self.run_id,
                "command": " ".join(str(self.user_text or "").split())[:200], "startedAt": self.started_at,
                "tail": tail, "pid": os.getpid()}


# -------------------------------------------------------------------- the p19 seam (TurnRunner)
def run_conversation(agent: Any, message: Any, kwargs: dict, *, session_id: str = "", session_key: str = "",
                     runner: Any = None) -> Any:
    """``agent.run_conversation(message, **kwargs)`` that a Send now can move to the background (see module doc)."""
    if not enabled():
        return agent.run_conversation(message, **kwargs)
    turn = Turn(agent, session_id or "", session_key or "", runner, _text_of(message),
                kwargs.get("conversation_history"))
    with _lock:
        _turns[turn.id] = turn
        _by_agent[id(agent)] = turn
    ctx = contextvars.copy_context()   # session, approval and profile scope follow the turn onto its thread
    th = threading.Thread(target=ctx.run, args=(turn.body, message, kwargs), daemon=True, name=f"vixi-turn-{turn.id}")
    try:
        th.start()
        while True:
            turn.wake.wait()
            turn.wake.clear()
            if turn.done.is_set():
                break
            if turn.detach_req.is_set():
                res = turn.detach()
                if res is not None:
                    return res
                break   # it ended while the request came in: an ordinary end
    finally:
        with _lock:
            if _by_agent.get(id(agent)) is turn:
                _by_agent.pop(id(agent), None)
            if not turn.detached.is_set():
                _turns.pop(turn.id, None)
    if turn.error is not None:
        raise turn.error
    return turn.result


# -------------------------------------------------------------------- the interrupt route (p16)
def request(agent: Any, run_id: str) -> Optional[Turn]:
    """Ask ``agent``'s running turn to move to the background. None: it is not a wrapped turn (or it already ended)."""
    with _lock:
        turn = _by_agent.get(id(agent)) if agent is not None else None
    if turn is None or turn.done.is_set():
        return None
    turn.run_id = turn.run_id or run_id
    turn.detach_req.set()
    turn.wake.set()
    return turn


def wait_detached(turn: Turn, timeout: float = DETACH_WAIT_S) -> bool:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if turn.detached.is_set():
            return True
        if turn.done.is_set() and not turn.detached.is_set():
            return False
        time.sleep(0.01)
    return turn.detached.is_set()


# -------------------------------------------------------------------- the session stream (p19 in api_server)
def detached_run(run_id: str) -> Optional[Turn]:
    with _lock:
        return _by_run.get(run_id)


def adopt_stream(run_id: str, message_id: str, sinks: dict[str, Callable], events: Any = None) -> Optional[Turn]:
    """The run's own stream sinks (``_delta``, ``_reasoning``, ``_tool_progress``, ``_commentary`` and ``terminal``)
    take the background turn's output from here on; what it produced since the detach is replayed first."""
    turn = detached_run(run_id)
    if turn is None:
        return None
    with turn.lock:
        turn.message_id = message_id
        turn.events = events
        buffered, turn.buffer = turn.buffer, []
        for kind, args, kwargs in buffered:
            fn = sinks.get(kind)
            if fn is not None:
                try:
                    fn(*args, **kwargs)
                except Exception:  # noqa: BLE001
                    pass
        turn.sinks = sinks
        ended = turn.ended_at is not None
        if ended:
            with _lock:
                _by_run.pop(run_id, None)
    if ended and sinks.get("terminal") is not None:   # it finished before the stream took it
        sinks["terminal"](turn.status, turn.final, turn.id)
    return turn


# -------------------------------------------------------------------- stop
def stop(bt: str, by: str = "user") -> bool:
    with _lock:
        turn = _turns.get(bt)
    if turn is None or not turn.detached.is_set() or turn.done.is_set():
        return False
    turn.stop_by = by
    try:
        turn.agent.interrupt(hard_cancel=True)
    except TypeError:
        turn.agent.interrupt()
    except Exception:  # noqa: BLE001
        log.warning("vixi_detach: stop %s failed", bt, exc_info=True)
        return False
    log.info("[vixi] background turn %s stopped by %s", bt, by)
    return True


def stop_chat(chat: str) -> list[str]:
    """The app's Stop on the chat stops its background turns too (owner: Stop = stop everything)."""
    with _lock:
        ids = [t.id for t in _turns.values() if t.session_id == chat and t.detached.is_set() and not t.done.is_set()]
    return [bt for bt in ids if stop(bt, "user")]


def supersede(chat: str, since: float) -> list[str]:
    """The person edited an earlier message of ``chat`` (rewind): background turns that began at or after it belong to
    turns that are no longer in the chat. They are stopped, and their end reaches neither the history nor the agent."""
    with _lock:
        turns = [t for t in _turns.values() if t.session_id == chat and t.detached.is_set() and not t.done.is_set()
                 and t.started_at >= since]
    out = []
    for t in turns:
        t.superseded = True
        if stop(t.id, "user"):
            out.append(t.id)
    return out


def running(chat: Optional[str] = None) -> list[dict]:
    with _lock:
        turns = [t for t in _turns.values() if t.detached.is_set() and not t.done.is_set()]
    return [t.info() for t in turns if chat is None or t.session_id == chat]


def _save_running() -> None:
    _write_json(running_file(), running())


def context_for(chat: str) -> Optional[str]:
    """Turn context for a new turn of ``chat`` while earlier turns still run in the background."""
    items = running(chat)
    if not items:
        return None
    parts = []
    for it in items:
        so_far = f" So far: {it['tail']!r}." if it.get("tail") else ""
        parts.append(f"- Background turn {it['id']}: the user had asked {it['command']!r}. It is still running.{so_far}")
    return ("Earlier turns of this chat are still running in the background because the user pressed Send now "
            "(automatic note, not the user's words):\n" + "\n".join(parts) +
            "\nTheir answers appear in their own place in the chat and you get a notice when each ends. Answer the "
            "user's new message now; do not redo that work.")


# -------------------------------------------------------------------- store + splice
def _store_path(chat: str) -> Path:
    safe = "".join(c for c in chat if c.isalnum() or c in "-_.")[:120] or "_"
    return store_dir() / f"{safe}.json"


def _put_record(chat: str, rec: dict) -> None:
    with _lock:
        path = _store_path(chat)
        data = _read_json(path, {})
        if not isinstance(data, dict):
            data = {}
        data[str(rec["id"])] = rec
        if len(data) > KEEP_PER_CHAT:
            for k in sorted(data, key=lambda k: data[k].get("endedAt") or 0)[: len(data) - KEEP_PER_CHAT]:
                data.pop(k, None)
        _write_json(path, data)


def _store_finished(turn: Turn, rows: list[dict]) -> None:
    _put_record(turn.session_id, {
        "id": turn.id, "runId": turn.run_id, "status": turn.status, "startedAt": turn.started_at,
        "endedAt": turn.ended_at, "userText": turn.user_text[:2000], "messages": rows, "inHistory": turn.in_history,
        **({"superseded": True} if turn.superseded else {})})


def _dead_checkpoints(chat: Optional[str] = None) -> list[dict]:
    """Checkpoints of background turns that are not running in this process: an earlier gateway process left them
    (it died with them) and :func:`reconcile_dead` has not closed them yet."""
    try:
        paths = sorted(running_dir().glob("bt_*.json"))
    except OSError:
        return []
    with _lock:
        live = set(_turns)
    out = []
    for p in paths:
        rec = _read_json(p, None)
        if isinstance(rec, dict) and rec.get("id") and rec["id"] not in live and (chat is None or rec.get("chat") == chat):
            out.append(rec)
    return out


def _records(chat: str) -> list[dict]:
    """Every background turn of ``chat``: finished ones from the store, running ones live, dead ones as stopped."""
    with _lock:
        data = _read_json(_store_path(chat), {})
        live = [t for t in _turns.values() if t.session_id == chat and t.detached.is_set() and not t.done.is_set()]
    out = [v for v in (data.values() if isinstance(data, dict) else []) if isinstance(v, dict)]
    known = {str(v.get("id")) for v in out}
    for rec in _dead_checkpoints(chat):   # reconcile_dead has not run yet: never show a dead turn as running
        if rec["id"] not in known:
            out.append({"id": rec["id"], "runId": rec.get("runId"), "status": "stopped", "stoppedBy": "restart",
                        "messages": _shown_rows(rec)})
    for t in live:
        with t.lock:
            rows = t.continuation()
            text = t.live_text
            ev = t.events
            last_seq = getattr(ev, "seq", None) if ev is not None else None
        if last_seq is None:   # the stream has not taken it yet (milliseconds after Send now): the journal's cursor now
            try:
                from gateway.platforms.vixi_events import Journal
                j = Journal(chat)
                last_seq = j.last_seq
                j.close()
            except Exception:  # noqa: BLE001
                last_seq = None
        last = rows[-1] if rows else None
        written = _text_of(last.get("content")) if last and last.get("role") == "assistant" else ""
        if text.strip() and not (written and written.rstrip().endswith(text.strip())):
            rows.append({"role": "assistant", "content": text})   # the answer being written right now
        out.append({"id": t.id, "runId": t.run_id, "status": "running", "startedAt": t.started_at, "messages": rows,
                    "seq": last_seq})
    return out


def _mentions(row: dict, bt: str) -> bool:
    return bt in _text_of(row.get("content"))


def splice(chat: str, messages: list) -> list:
    """The session's rows with every background turn's placeholders replaced by its real rows, in the turn's place."""
    try:
        records = _records(chat)
    except Exception:  # noqa: BLE001 - history must load even if the store is unreadable
        log.warning("vixi_detach: splice of %s failed", chat, exc_info=True)
        return messages
    if not records or not isinstance(messages, list):
        return messages
    out = list(messages)
    for rec in records:
        bt = str(rec.get("id") or "")
        idxs = [i for i, m in enumerate(out) if isinstance(m, dict) and m.get("role") in ("tool", "assistant")
                and _mentions(m, bt)]
        if not idxs:
            continue
        rows = [dict(r) for r in rec.get("messages") or [] if isinstance(r, dict)]
        by_call = {str(r.get("tool_call_id")): r for r in rows if r.get("role") == "tool" and r.get("tool_call_id")}
        used: set[int] = set()
        base = out[idxs[0]]
        for i in idxs:
            m = out[i]
            if m.get("role") == "tool":
                real = by_call.get(str(m.get("tool_call_id")))
                if real is not None:
                    out[i] = {**m, "content": real.get("content")}
                    used.add(id(real))
                elif rec.get("status") == "running":
                    out[i] = {**m, "content": "", "vixi_running": True}
                elif _text_of(m.get("content")).startswith(TOOL_NOTE.split("{bt}")[0]):
                    out[i] = {**m, "content": _ended_note(rec)}   # never "still running" for a turn that is over
        drop_text = [i for i in idxs if out[i].get("role") == "assistant"]
        rest = [r for r in rows if id(r) not in used]
        stamp = {"id": bt, "run_id": rec.get("runId"), "status": rec.get("status")}
        if rec.get("seq") is not None:
            stamp["seq"] = rec.get("seq")
        if not rest and drop_text and rec.get("status") == "running":
            rest = [{"role": "assistant", "content": ""}]   # nothing written yet: its place still shows it working
        new = []
        for n, r in enumerate(rest):
            new.append({"id": f"{bt}:{n}", "session_id": base.get("session_id"), "timestamp": base.get("timestamp"),
                        **r})
        if drop_text:
            at = drop_text[0]
            for i in reversed(drop_text):
                out.pop(i)
        else:
            at = idxs[-1] + 1
        if new:
            new[-1]["vixi_background_turn"] = stamp
        elif at > 0:
            out[at - 1] = {**out[at - 1], "vixi_background_turn": stamp}
        out[at:at] = new
    return out


# -------------------------------------------------------------------- durable history (CON-1)
def _clip(text: Any, n: int) -> str:
    s = str(text or "").strip()
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def _utc(ts: Any) -> str:
    try:
        return time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(float(ts)))
    except (TypeError, ValueError, OverflowError):
        return ""


def _call_name(tc: Any) -> str:
    fn = tc.get("function") if isinstance(tc, dict) else None
    return str((fn or {}).get("name") or (tc.get("name") if isinstance(tc, dict) else "") or "tool")


def _ended_note(rec: dict) -> str:
    key = "restart" if rec.get("stoppedBy") == "restart" else str(rec.get("status") or "")
    return f"This step did not finish: the background turn {ENDED.get(key, 'ended')}."


def result_pairs(bt: str, chat: str, status: str, placeholders: list, rows: list, final: str = "", *,
                 ended_at: Any = None, last_tool: str = "", tail: str = "") -> list[tuple[dict, dict]]:
    """``(placeholder, replacement)`` for each placeholder row a background turn left in the chat's history, saying what
    happened instead of "still running": a moved step gets its own result (≤ ``RESULT_HEAD``); the last placeholder also
    gets the turn's later steps (the newest ``STEPS_LISTED``, each ≤ ``STEP_RESULT_MAX``) and its final answer
    (≤ ``FINAL_MAX``) or, when it did not finish, that it did not and its last step. A text placeholder (Send now while
    the answer was being written) becomes the answer. Every replacement keeps naming ``bt`` (:func:`splice` finds the
    turn's place by it). ``status``: done / stopped / failed / restart."""
    holders = [p for p in placeholders or [] if isinstance(p, dict) and p.get("role") in ("tool", "assistant")]
    if not holders:
        return []
    rows = [r for r in rows or [] if isinstance(r, dict)]
    by_call = {str(r.get("tool_call_id")): r for r in rows if r.get("role") == "tool" and r.get("tool_call_id")}
    steps = [(_call_name(tc), by_call.get(str(tc.get("id") or ""))) for r in rows if r.get("role") == "assistant"
             for tc in (r.get("tool_calls") or []) if isinstance(tc, dict)]
    shown, skipped = steps[-STEPS_LISTED:], max(0, len(steps) - STEPS_LISTED)
    when = f" at {_utc(ended_at)}" if ended_at else ""
    head = (f"[Background turn {bt}: the user pressed Send now, so this turn went on in the background; it "
            f"{ENDED.get(status, 'ended')}{when}.")
    later = ""
    if shown:
        later = (f" Its later steps{f' (last {len(shown)} of {len(steps)})' if skipped else ''}: " + "; ".join(
            f"{name} -> {_clip(_text_of(res.get('content')), STEP_RESULT_MAX) if res else '(no result)'}"
            for name, res in shown) + ".")
    unfinished = ""
    if status != "done":
        unfinished = " It did not finish: do not assume its result" + (f"; its last step was {last_tool}" if last_tool else "")
        unfinished += "."
    record = f" Full record: .hermes-cloud/bg-turns/{_store_path(chat).name}.]"
    out: list[tuple[dict, dict]] = []
    last = len(holders) - 1
    for i, ph in enumerate(holders):
        if ph.get("role") == "tool":
            own = by_call.get(str(ph.get("tool_call_id")))
            body = _clip(_text_of(own.get("content")), RESULT_HEAD) if own else "(no result: this step did not finish)"
            if i < last:
                note = f"[Background turn {bt}: this step ran in the background; how the turn ended is noted at its last step.]"
            else:
                answer = f" Its final answer, already shown to the user in its place:\n{_clip(final, FINAL_MAX)}" if final else ""
                text = _clip(tail, 400) if status != "done" and tail.strip() and not final else ""
                so_far = f" It had written so far: {text!r}." if text else ""
                note = head + later + unfinished + so_far + answer + ("\n" if answer else "") + record
            new = f"{body}\n\n{note}"
        else:
            written = _text_of(ph.get("content"))
            partial = "" if written.startswith(TEXT_NOTE.split("{bt}")[0]) else written.split("\n\n[This answer is still")[0]
            answer = final or (tail if tail.strip().startswith(partial.strip()[:40]) else partial) or partial
            new = f"{_clip(answer, FINAL_MAX)}\n\n{head}{later}{unfinished}{record}" if answer.strip() else \
                f"{head}{later}{unfinished}{record}"
        out.append((ph, {**{k: v for k, v in ph.items() if not str(k).startswith("_")}, "content": new}))
    return out


def write_history(db: Any, session_id: str, pairs: list[tuple[dict, dict]]) -> bool:
    """Rewrite the placeholder rows in place in state.db (upstream ``rewrite_pruned_rows``: the row keeps its id,
    role, call id and slot; an archived twin keeps the placeholder; FTS and display order stay consistent; a row another
    writer changed, or one a compaction or an edit took out of the live transcript, is refused before anything is written).
    False when nothing was written (the agent then hears the result as a notice only)."""
    if db is None or not pairs or not session_id:
        return False
    try:
        if not callable(getattr(db, "rewrite_pruned_rows", None)):   # a storage handle (v0.23.6): its old-verb view
            from gateway.platforms.vixi_events import legacy_db
            db = legacy_db(db)
        db.rewrite_pruned_rows(session_id, [(dict(old), dict(new)) for old, new in pairs])
        return True
    except Exception as exc:  # noqa: BLE001 - the background turn's end must never fail on this
        log.info("vixi_detach: placeholders of chat %s not rewritten (%s: %s)", session_id, type(exc).__name__, exc)
        return False


def _drop_checkpoint(bt: str) -> None:
    try:
        (running_dir() / f"{bt}.json").unlink()
    except OSError:
        pass


def _shown_rows(rec: dict) -> list[dict]:
    """A dead turn's rows for the chat: what it had done, plus the answer it was writing when it died."""
    rows = [dict(r) for r in rec.get("messages") or [] if isinstance(r, dict)]
    tail = str(rec.get("tail") or "")
    last = rows[-1] if rows else None
    written = _text_of(last.get("content")) if last and last.get("role") == "assistant" else ""
    if tail.strip() and not (written and written.rstrip().endswith(tail.strip())):
        rows.append({"role": "assistant", "content": tail})
    return rows


def _journal_end(chat: str, run_id: Any, message_id: Any, bt: str, content: str) -> bool:
    """End a dead background turn's run in the session journal, as its own end would have (``assistant.completed`` +
    ``run.cancelled``), so every device following it live sees it stop. Never a second terminal event for the run."""
    if not run_id:
        return False
    try:
        from gateway.platforms.vixi_events import TERMINAL_EVENTS, Journal
    except Exception:  # noqa: BLE001
        return False
    j = Journal(chat)
    try:
        marks = ",".join("?" * len(TERMINAL_EVENTS))
        if j.db.execute(f"SELECT 1 FROM events WHERE session=? AND name IN ({marks}) AND "
                        "json_extract(payload, '$.run_id')=? LIMIT 1", (chat, *TERMINAL_EVENTS, run_id)).fetchone():
            return False
        now = time.time()
        base = {"session_id": chat, "run_id": run_id, "background_turn": bt, "ts": now,
                **({"message_id": message_id} if message_id else {})}
        j.append("assistant.completed", {**base, "content": content, "seq": j.last_seq + 1})
        j.append("run.cancelled", {**base, "stopped_by": "restart", "seq": j.last_seq + 1})
        return True
    finally:
        j.close()


def reconcile_dead(db: Any = None) -> list[str]:
    """Gateway start (patch p33): every background turn an earlier gateway process left running died with it. Each one
    is closed honestly instead of staying "still running" forever: its placeholders in the chat's history say it was
    stopped by a restart (with what it had done), its partial rows are kept for the chat, its run ends in the journal,
    the background list shows it ended, and the agent hears it on its next turn. ``db``: the SessionDB (or a callable
    returning it). Returns the closed turn ids."""
    closed = []
    dead = _dead_checkpoints()
    if dead:
        _plugin_ready()
    for rec in dead:
        bt, chat = str(rec["id"]), str(rec.get("chat") or "")
        ended = (_read_json(_store_path(chat), {}) or {}).get(bt) if chat else None
        try:
            if chat and not (isinstance(ended, dict) and ended.get("status") != "running"):   # not if it had ended
                _close_dead(rec, db() if callable(db) else db)
                closed.append(bt)
        except Exception:  # noqa: BLE001 - one bad record must not keep the others open
            log.warning("vixi_detach: closing dead background turn %s failed", bt, exc_info=True)
        _drop_checkpoint(bt)
    _save_running()
    if closed:
        log.info("[vixi] %d background turn(s) a restart stopped were closed: %s", len(closed), ", ".join(closed))
    return closed


#: How long the start-up reconcile waits for the hermes-cloud plugin (it is discovered on a background thread at gateway
#: start, possibly after the adapter started): its notice and finished-list entry go through the plugin.
PLUGIN_WAIT_S = 90.0


def _plugin_ready(wait_s: float = PLUGIN_WAIT_S) -> bool:
    try:
        from tools import vixi_bg
    except Exception:  # noqa: BLE001
        return False
    end = time.monotonic() + wait_s
    while getattr(vixi_bg, "_IMPL", True) is None and time.monotonic() < end:
        time.sleep(0.5)
    return getattr(vixi_bg, "_IMPL", True) is not None


def _close_dead(rec: dict, db: Any) -> None:
    bt, chat, now = str(rec["id"]), str(rec["chat"]), time.time()
    rows = [r for r in rec.get("messages") or [] if isinstance(r, dict)]
    tail = str(rec.get("tail") or "")
    pairs = result_pairs(bt, chat, "restart", rec.get("placeholders") or [], rows, "", ended_at=now,
                         last_tool=str(rec.get("lastTool") or ""), tail=tail)
    in_history = write_history(db, str(rec.get("dbSession") or chat), pairs)
    shown = _shown_rows(rec)
    _put_record(chat, {"id": bt, "runId": rec.get("runId"), "status": "stopped", "stoppedBy": "restart",
                       "startedAt": rec.get("startedAt"), "endedAt": now, "userText": str(rec.get("userText") or ""),
                       "messages": shown, "inHistory": in_history})
    _journal_end(chat, rec.get("runId"), rec.get("messageId"), bt, tail)
    try:
        from tools import vixi_bg
    except Exception:  # noqa: BLE001
        return
    vixi_bg._call("turn_finished", {"id": bt, "chat": chat, "status": "stopped", "stoppedBy": "restart",
                                     "userText": str(rec.get("userText") or ""), "final": "",
                                     "tools": _tools_used(rows), "lastTool": str(rec.get("lastTool") or ""),
                                     "startedAt": rec.get("startedAt"), "endedAt": now, "inHistory": in_history})


def _tools_used(rows: list[dict]) -> list[str]:
    return [n for n in (str((tc.get("function") or {}).get("name") or "") for r in rows if r.get("role") == "assistant"
                        for tc in (r.get("tool_calls") or []) if isinstance(tc, dict)) if n]


def _notify_plugin(turn: Turn, final: str, rows: list[dict]) -> None:
    """The agent hears that its background turn ended (passive: next tool result or next turn), and the background
    list shows it as finished for a while."""
    try:
        from tools import vixi_bg
    except Exception:  # noqa: BLE001
        return
    vixi_bg._call("turn_finished", {"id": turn.id, "chat": turn.session_id, "status": turn.status,
                                     "userText": turn.user_text, "final": final, "tools": _tools_used(rows),
                                     "startedAt": turn.started_at, "endedAt": turn.ended_at, "stoppedBy": turn.stop_by,
                                     "lastTool": turn.last_tool, "inHistory": turn.in_history})


# -------------------------------------------------------------------- api_server helpers (p19)
def terminal_sink(events: Any, session_id: str, message_id: str) -> Callable[[str, str, str], None]:
    """Ends the original run in the session journal once its background turn is over. The journal connection is left
    to the garbage collector with the turn: the stream's own ``finally`` may still be writing to it."""
    def emit(status: str, final: str, bt: str) -> None:
        name = {"done": "run.completed", "stopped": "run.cancelled"}.get(status, "run.failed")
        events.enqueue("assistant.completed", {"session_id": session_id, "message_id": message_id,
                                               "content": final, "background_turn": bt})
        extra = {"code": "agent_error", "error": "Something went wrong.", "retryable": False} if name == "run.failed" else {}
        events.enqueue(name, {"session_id": session_id, "message_id": message_id, "background_turn": bt, **extra})
    return emit


def response_rows(project: Callable[[dict], dict], chat: str, messages: list) -> list[dict]:
    """``GET /api/sessions/{id}/messages`` rows: spliced (see :func:`splice`), each projected by upstream's
    ``_message_response`` plus the two Vixi keys it does not know."""
    out = []
    for m in splice(chat, messages):
        row = project(m)
        if isinstance(m, dict):
            for k in ("vixi_background_turn", "vixi_running"):
                if k in m:
                    row[k] = m[k]
        out.append(row)
    return out

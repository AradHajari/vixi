"""Remote helpers, primary side broker (docs/handoffs/multi-device.md §4).

A swarm member the gateway placed on another computer (a *helper host*) runs its agent loop there. The gateway's child
thread (hermes_plugin/remote_child.py) cannot reach the tunnel; it talks to this broker over the sidecar socket:

  POST /swarm/remote/start  {member_id, device, spec}      -> {ok}            (hands `helper.start` to the host)
  GET  /swarm/remote/next?member=&after=&wait=             -> {events[], done?, lost?}
  POST /swarm/remote/steer  {member_id, text}              -> {ok}
  POST /swarm/remote/stop   {member_id, reason}            -> {ok}

The host's node sends `helper.event` (notifications, with seq), `helper.done` (a request it retries until answered) and
`swarm.tool` (requests executed here as that member). A device may only speak for members placed on it (`members.node`
is its id) — it cannot read or write another member's mail or board as someone else.

Host gone: while the device is offline the helper is held; past `lost_after_s` the broker settles it `interrupted` (the
run's resume path re-dispatches it on the primary), so a laptop that sleeps mid-swarm never leaves a helper spinning.

Proxied swarm tools run on threads of their own (`WAIT_THREADS` for the blocking `wait_for_message` / `ask_user`, which
hold one for up to 3600 s, `QUICK_THREADS` for the rest), never on asyncio's default executor, which every swarm
HTTP route (GET runs, steer, stop, approvals) shares. A result that carries mail, a steer or an answer (the waits, and a
`board_read` with `include_messages`: the host gives those calls an id) is kept until the host acks it (`swarm_ack`
event); if the host gave up on that call first (`swarm_gave_up`), the content goes to the helper as a steer instead, so a
message marked read on the primary is never lost.

Events: the host numbers them (`seq`, kept and re-sent after a reconnect). The broker accepts every seq it has not seen
(contiguous watermark + the few seen above it), so a fresh event that beats the replay no longer hides the replayed ones
(an `approval` among them hung the host for an hour). `node.register` answers `helper_seq` = the watermark per helper, so
the host replays only from there. The gateway's cursor is the broker's own arrival order (`seq` on `next` events).
"""
from __future__ import annotations

import asyncio
import functools
import json
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any, Callable

from .hands import HandsError, HandsRouter

log = logging.getLogger("hermes_cloud.remote_helpers")

EVENTS_MAX = 2000
LOST_AFTER_S = 105.0      # RECONNECT_GRACE_S (45) + 60
NEXT_WAIT_MAX_S = 25.0
DONE_KEEP_S = 600.0       # a finished helper's entry (and its events) is dropped this long after it settled
LOST_REASON = "the computer was offline too long; the helper was moved"
SWARM_TOOLS = frozenset({"board_read", "board_post", "claim", "handoff", "send_to", "wait_for_message", "ask_user"})
WAIT_TOOLS = frozenset({"wait_for_message", "ask_user"})
WAIT_THREADS = 32         # one per remote helper blocked in a wait (MAX_LIVE_HELPERS is 20): a full pool queues, never fails
QUICK_THREADS = 4         # board/mail writes and member-row reads (milliseconds each)
SEEN_ABOVE_MAX = 1000     # host seqs held above the watermark; past it a gap the host no longer keeps (500) is given up
UNDELIVERED_MAX = 32      # per helper: wait results with content the host has not acked yet
GAVE_UP_MAX = 64
LATE_TEXT_MAX = 16000
LOST_MAX = 1000
ORPHAN_REASON = "the main chat no longer runs this helper"
# A steer the node may have written to the host before its answer was lost: delivered or not, never stored a second time
STEER_SENT_UNKNOWN = frozenset({"node_timeout", "node_dropped"})


@dataclass
class _Remote:
    member_id: str
    device: str
    session_id: str
    started: float
    events: list[dict[str, Any]] = field(default_factory=list)
    seq: int = 0                       # the broker's own arrival order of `events` (the gateway's `after` cursor)
    seen_seq: int = 0                  # every host seq up to this one was seen
    seen_above: set[int] = field(default_factory=set)   # host seqs seen above the watermark (out of order)
    undelivered: dict[str, dict[str, Any]] = field(default_factory=dict)   # wait call id -> result not acked by the host
    gave_up: dict[str, float] = field(default_factory=dict)                # wait call ids the host stopped waiting for
    redeliver: list[str] = field(default_factory=list)                     # late-content steers not delivered yet
    redelivering: bool = False
    waits: int = 0                     # proxied wait_for_message / ask_user calls of this helper running here now
    done: dict[str, Any] | None = None
    done_at: float | None = None
    offline_since: float | None = None
    cond: asyncio.Condition = field(default_factory=asyncio.Condition)


class _HelperStore:
    """The run store as one remote helper's proxied wait sees it: ``Store.wait`` also ends (``stopped``) once the broker
    settled that helper here (host lost, stopped, its process ended). Nobody would take what the wait finds then, and
    ask_user expires its card with its usual note instead of leaving it answerable. Not the member's stop flag: that
    would record a lost helper ``stopped`` and its resume would never run.

    ``steer_buffered`` (the host's ``_steer_buffered`` on this call: its agent still holds a live steer, which lands
    right after this result): the wait's ``steer_pending``, and only live steers recorded after the call ``arrived``
    here count, not the STEER_LOOKBACK_S guess (one the host's model already read at an earlier tool boundary would
    end the wait for nothing). None (an older host): the lookback, as before. Everything else is the store itself."""

    __slots__ = ("_store", "_settled", "_buffered", "_arrived")

    def __init__(self, store: Any, settled: Callable[[], bool], steer_buffered: bool | None = None,
                 arrived: float | None = None) -> None:
        self._store, self._settled = store, settled
        self._buffered, self._arrived = steer_buffered, arrived

    def __getattr__(self, name: str) -> Any:
        return getattr(self._store, name)

    def wait(self, *a: Any, should_abort: Callable[[], bool] | None = None, **kw: Any) -> Any:
        settled = self._settled
        abort = settled if should_abort is None else (lambda: settled() or bool(should_abort()))
        if self._buffered is not None and kw.get("steer_pending") is None:
            buffered = self._buffered
            kw["steer_pending"], kw["steer_since"] = (lambda: buffered), self._arrived
        return self._store.wait(*a, should_abort=abort, **kw)


class RemoteHelpers:
    def __init__(self, hands: HandsRouter, store: Callable[[], Any], *, clock: Callable[[], float] = time.time,
                 swarm_call: Callable[..., dict[str, Any]] | None = None) -> None:
        self.hands = hands
        self.store = store                  # -> hermes_plugin.swarm_store.Store (opened lazily by the sidecar)
        self.clock = clock
        self.lost_after_s = LOST_AFTER_S
        self._swarm_call = swarm_call
        self.remotes: dict[str, _Remote] = {}
        # Helpers settled host-lost whose host has not confirmed a helper.stop yet (member -> device). The host may come
        # back (a laptop waking) and keep running the helper while the resume turn re-runs it here: anything the host
        # sends for one of these re-sends the stop, until one is answered.
        self._lost: dict[str, str] = {}
        self._stopping: set[tuple[str, str]] = set()
        self._bg: set[asyncio.Task] = set()
        self._pools: dict[str, ThreadPoolExecutor] = {}
        hands.methods.update({"helper.event": self._on_event, "helper.done": self._on_done, "swarm.tool": self._on_swarm_tool})
        extras = getattr(hands, "register_extras", None)
        if isinstance(extras, list):     # node.register answers what we hold, so the host replays only the rest
            extras.append(lambda device: {"helper_seq": self.helper_seq(device)})

    def helper_seq(self, device: str) -> dict[str, int]:
        """Per helper placed on ``device``: the host seq up to which every event reached us (the host replays the rest)."""
        return {mid: r.seen_seq for mid, r in self.remotes.items() if r.device == device}

    # ------------------------------------------------------------------ threads (never asyncio's default executor)
    def _pool(self, kind: str) -> ThreadPoolExecutor:
        p = self._pools.get(kind)
        if p is None:   # threads start on demand and idle blocked on the queue (no wake-ups)
            n, name = (WAIT_THREADS, "swarm-remote-wait") if kind == "wait" else (QUICK_THREADS, "swarm-remote")
            p = self._pools[kind] = ThreadPoolExecutor(max_workers=n, thread_name_prefix=name)
        return p

    async def _in(self, kind: str, fn: Callable[..., Any], *a: Any, **kw: Any) -> Any:
        return await asyncio.get_running_loop().run_in_executor(self._pool(kind), functools.partial(fn, *a, **kw))

    def close(self) -> None:
        for p in self._pools.values():
            p.shutdown(wait=False, cancel_futures=True)
        self._pools.clear()

    # ------------------------------------------------------------------ gateway side (socket routes)
    async def start(self, member_id: str, device: str, spec: dict[str, Any], session_id: str = "") -> dict[str, Any]:
        n = self.hands.nodes.get(device)
        if n is None or not n.online(self.clock()):
            raise HandsError("node_offline", "That computer is not online.")
        self._sweep()
        r = self.remotes.get(member_id)
        if r is None or r.done is not None:
            r = self.remotes[member_id] = _Remote(member_id, device, session_id, self.clock())
        self._lost.pop(member_id, None)
        try:
            res = await self.hands.call(device, "helper.start", {**spec, "member_id": member_id}, timeout=60)
        except HandsError:
            # No answer (timeout, host went away mid-call): the host may still start it late. Forget it here, so a late
            # host's events / tools are refused, and tell the host to stop it (idempotent there) without waiting.
            if self.remotes.get(member_id) is r:
                self.remotes.pop(member_id, None)
            self._stop_later(device, member_id, "the start did not complete")
            raise
        if not isinstance(res, dict) or not res.get("ok"):
            self.remotes.pop(member_id, None)
            err = (res or {}).get("error") if isinstance(res, dict) else None
            raise HandsError(str((err or {}).get("code") or "helper_refused"), str((err or {}).get("message") or "The computer refused the helper."))
        gated = bool(spec.get("pre_tool_gate") or (spec.get("swarm_schemas") or {}).get("_pre_tool_gate"))
        if gated and res.get("gate") is not True:
            # The pack's helper_host says it installed the gate on its ready line and the node relays it (`gate`). An older
            # pack or node says nothing: its tool calls would run there without the person's gate. Refused; the gateway runs
            # the helper in its own loop instead (remote_child: no_gate).
            if self.remotes.get(member_id) is r:
                self.remotes.pop(member_id, None)
            self._stop_later(device, member_id, "this computer cannot ask before each step")
            log.warning("remote helper %s: %s did not confirm the tool gate; not placed there", member_id, device)
            raise HandsError("no_gate", "That computer's Vixi app or runtime is too old to ask before each step.")
        log.info("remote helper %s started on %s", member_id, device)
        return {"ok": True, "pid": res.get("pid"), "gate": res.get("gate") is True}

    async def next(self, member_id: str, after: int, wait: float) -> dict[str, Any]:
        r = self.remotes.get(member_id)
        if r is None:
            return {"events": [], "done": {"failed": True, "error": "unknown helper"}}
        deadline = time.monotonic() + min(max(wait, 0.0), NEXT_WAIT_MAX_S)
        async with r.cond:
            while True:
                evs = [e for e in r.events if e["seq"] > after]
                self._check_lost(r)
                if evs or r.done is not None or time.monotonic() >= deadline:
                    out: dict[str, Any] = {"events": evs}
                    if r.done is not None:
                        out["done"] = r.done
                    n = self.hands.nodes.get(r.device)
                    out["host_online"] = bool(n and n.online(self.clock()))
                    return out
                try:
                    await asyncio.wait_for(r.cond.wait(), timeout=min(5.0, max(0.05, deadline - time.monotonic())))
                except asyncio.TimeoutError:
                    pass

    async def steer(self, member_id: str, text: str) -> dict[str, Any]:
        r = self.remotes.get(member_id)
        if r is None or r.done is not None:
            return {"ok": False}
        res = await self.hands.call(r.device, "helper.steer", {"member_id": member_id, "text": text[:20000]}, timeout=15)
        out: dict[str, Any] = {"ok": bool((res or {}).get("ok")) if isinstance(res, dict) else False}
        if not out["ok"] and isinstance(res, dict) and isinstance(res.get("error"), dict):
            out["code"] = str(res["error"].get("code") or "")    # the node's not_running: it no longer runs it
        return out

    async def steer_if_remote(self, member_id: str, text: str) -> bool | str | None:
        """For the public steer route: None when this helper does not run on another computer (the gateway steers it);
        True: the host took it; ``"pending"``: sent, but the node's answer was lost (it may already be in the helper:
        recorded as delivered live, never as an unread second copy, §14.4 #19); ``"finished"``: the host no longer runs
        it (its process ended; its result is on the way): 409, nothing stored (#18); False: not delivered."""
        r = self.remotes.get(member_id)
        if r is None or r.done is not None:
            return None
        outcome: bool | str
        try:
            res = await self.steer(member_id, text)
        except HandsError as e:
            log.warning("remote steer %s: %s", member_id, e.code)
            if e.code not in STEER_SENT_UNKNOWN:
                return False
            outcome = "pending"
        except Exception:  # noqa: BLE001
            log.warning("remote steer %s failed", member_id, exc_info=True)
            return False
        else:
            if not res.get("ok"):
                # The host ran here (it sent events) and its node says it is gone, or it settled meanwhile: finished.
                # A host that never got under way (a start still in flight) keeps the old answer (stored unread).
                ran = r.seen_seq > 0 or bool(r.seen_above)
                return "finished" if r.done is not None or (res.get("code") == "not_running" and ran) else False
            outcome = True
        # The person's words, in the transcript the primary keeps for this helper where they landed (the gateway's
        # remote child writes it, the only writer: a `steer` event among the host's, in arrival order).
        async with r.cond:
            r.seq += 1
            r.events.append({"kind": "steer", "text": text[:20000], "seq": r.seq, "hseq": 0})
            if len(r.events) > EVENTS_MAX:
                del r.events[: len(r.events) - EVENTS_MAX]
            r.cond.notify_all()
        return outcome

    async def approval(self, member_id: str, rid: str, choice: str, message: str = "") -> dict[str, Any]:
        """The person's answer to a helper's approval request (or the primary's gate verdict for one tool call, with the
        block ``message`` the helper's model reads), back to the computer running it. ``ended``: nobody is waiting for it
        any more (the helper settled here, or its host no longer runs it), so the gateway stops retrying; a transport
        failure raises (HandsError) and the gateway retries."""
        r = self.remotes.get(member_id)
        if r is None or r.done is not None:
            return {"ok": False, "ended": True}
        choice = choice if choice in ("once", "session", "always", "deny") else "deny"
        params: dict[str, Any] = {"member_id": member_id, "id": rid[:64], "choice": choice}
        if message:
            params["message"] = str(message)[:4000]
        res = await self.hands.call(r.device, "helper.approval", params, timeout=15)
        ok = bool((res or {}).get("ok")) if isinstance(res, dict) else False
        return {"ok": True} if ok else {"ok": False, "ended": True}

    async def stop(self, member_id: str, reason: str = "") -> dict[str, Any]:
        r = self.remotes.get(member_id)
        if r is None:
            # Not driven from here (this process restarted, or it ran here): if its row names a computer, tell that
            # computer (a no-op there when it runs no such helper), so a host the primary no longer drives never sits
            # on a gate ask for an hour holding a slot. Until a stop is answered, its next event re-sends it.
            row = await self._in("quick", self._member_row, member_id) if member_id else None
            device = str((row or {}).get("node") or "")
            if device and device in self.hands.nodes:
                self._mark_lost(member_id, device)
                self._stop_later(device, member_id, reason or ORPHAN_REASON)
            return {"ok": True}
        if r.done is not None:
            return {"ok": True}
        try:
            res = await self.hands.call(r.device, "helper.stop", {"member_id": member_id, "reason": reason[:200]}, timeout=15)
            return {"ok": bool((res or {}).get("ok"))}
        except HandsError as e:
            # Host unreachable: the helper is cut off from us either way; settle it so the parent can move on. The stop
            # is re-sent when that computer is heard from again (_mine), or it would go on alone.
            self._mark_lost(member_id, r.device)
            await self._settle(r, {"interrupted": True, "error": f"stopped; the computer did not answer ({e.code})"})
            return {"ok": True, "host": "unreachable"}

    def _mark_lost(self, member_id: str, device: str) -> None:
        """Until ``device`` confirms a helper.stop for this member, anything it sends for it re-sends the stop."""
        self._lost[member_id] = device
        while len(self._lost) > LOST_MAX:
            self._lost.pop(next(iter(self._lost)))

    def _stop_later(self, device: str, member_id: str, reason: str) -> None:
        key = (device, member_id)   # per host: a stop pending on one computer must not swallow one for another
        if key in self._stopping:
            return

        async def go() -> None:
            try:
                await self.hands.call(device, "helper.stop", {"member_id": member_id, "reason": reason[:200]}, timeout=15)
                if self._lost.get(member_id) == device:
                    self._lost.pop(member_id, None)
            except Exception:  # noqa: BLE001 - best effort: the host is unreachable or never started it
                log.info("remote helper %s: stop (%s) not delivered", member_id, reason)
            finally:
                self._stopping.discard(key)
        try:
            t = asyncio.get_running_loop().create_task(go())
            self._stopping.add(key)
            self._bg.add(t)   # the loop keeps only a weak reference to a task
            t.add_done_callback(self._bg.discard)
        except RuntimeError:
            pass

    def _check_lost(self, r: _Remote) -> None:
        if r.done is not None:
            return
        n = self.hands.nodes.get(r.device)
        now = self.clock()
        if n is not None and n.online(now):
            r.offline_since = None
            return
        if r.offline_since is None:
            r.offline_since = now
        # Counted from the last time the host was heard from: a host that went quiet is only seen offline once
        # ONLINE_WINDOW_S (95 s) has passed since then, and counting from that moment made the wait ~200 s.
        since = min(r.offline_since, n.last_seen) if n is not None and n.last_seen else r.offline_since
        if now - since >= self.lost_after_s:
            r.done, r.done_at = {"interrupted": True, "host_lost": True,
                                 "error": f"The computer running this helper went offline for {int(now - since)} s."}, now
            log.warning("remote helper %s lost with %s", r.member_id, r.device)
            # The resume path re-runs this work elsewhere: the host must not keep running it when it comes back.
            self._mark_lost(r.member_id, r.device)
            self._stop_later(r.device, r.member_id, LOST_REASON)
            try:   # the resume turn says "that computer went offline" instead of "Vixi restarted" (swarm/watcher.py)
                self.store().kv_set(f"host_lost:{r.member_id}", {"device": r.device, "at": now})
            except Exception:  # noqa: BLE001
                log.debug("remote helper %s: host_lost mark not written", r.member_id, exc_info=True)
            self._settled(r)

    async def _settle(self, r: _Remote, done: dict[str, Any]) -> None:
        async with r.cond:
            if r.done is None:
                r.done, r.done_at = done, self.clock()
                self._settled(r)
            r.cond.notify_all()

    def _settled(self, r: _Remote) -> None:
        """``r.done`` was just set: nothing held for this helper can reach a host any more, and its proxied waits end
        now (``_HelperStore``: they check ``r.done``; the notify wakes them at once)."""
        r.undelivered.clear()
        r.gave_up.clear()
        r.redeliver.clear()
        if r.waits:
            try:
                self.store().notify()
            except Exception:  # noqa: BLE001 - they still see it at their next look (well under a second here)
                log.debug("remote helper %s: waits not woken", r.member_id, exc_info=True)

    def _sweep(self) -> None:
        """Forget helpers that settled more than DONE_KEEP_S ago (each kept up to EVENTS_MAX events in memory)."""
        cutoff = self.clock() - DONE_KEEP_S
        for mid in [m for m, r in self.remotes.items() if r.done is not None and (r.done_at or 0) < cutoff]:
            self.remotes.pop(mid, None)

    # ------------------------------------------------------------------ host side (hands methods)
    def _mine(self, device: str, params: dict[str, Any], *, stop_orphan: bool = True) -> _Remote:
        mid = str(params.get("member_id") or "")
        if self._lost.get(mid) == device:
            self._stop_later(device, mid, LOST_REASON)   # the host is back and still running a helper settled as lost
        r = self.remotes.get(mid)
        if r is None or r.device != device:
            # Nobody here drives it (this process restarted, or it was forgotten): a notification's error never reaches
            # the host, which would sit on its next gate ask for an hour holding a slot. Stop it there.
            if stop_orphan and mid:
                self._stop_later(device, mid, ORPHAN_REASON)
            raise HandsError("not_yours", "No such helper on this computer.")
        return r

    @staticmethod
    def _first_sight(r: _Remote, seq: int) -> bool:
        """True the first time host seq ``seq`` arrives (in any order: a live event may beat the replay of older ones)."""
        if seq <= r.seen_seq or seq in r.seen_above:
            return False
        r.seen_above.add(seq)
        if len(r.seen_above) > SEEN_ABOVE_MAX:     # the gap is older than anything the host still keeps: give it up
            r.seen_seq = min(r.seen_above)
            r.seen_above.discard(r.seen_seq)
        while r.seen_seq + 1 in r.seen_above:
            r.seen_seq += 1
            r.seen_above.discard(r.seen_seq)
        return True

    async def _on_event(self, device: str, params: dict[str, Any]) -> dict[str, Any]:
        r = self._mine(device, params)
        try:
            seq = int(params.get("seq") or 0)
        except (TypeError, ValueError):
            seq = 0
        ev = params.get("event")
        if not isinstance(ev, dict) or not self._first_sight(r, seq):
            return {"ok": True, "dup": True}       # replayed after a reconnect
        if r.redeliver:
            self._flush_redeliver(r)               # the host is talking again: hand it what did not reach it
        kind = ev.get("kind")
        if kind == "swarm_ack":                     # the helper got this wait's result
            r.undelivered.pop(str(ev.get("id") or ""), None)
            return {"ok": True}
        if kind == "swarm_gave_up":                 # the helper stopped waiting for this call: its content goes as a steer
            self._gave_up(r, str(ev.get("id") or ""))
            return {"ok": True}
        async with r.cond:
            r.seq += 1
            r.events.append({**ev, "seq": r.seq, "hseq": seq})
            if len(r.events) > EVENTS_MAX:
                del r.events[: len(r.events) - EVENTS_MAX]
            r.cond.notify_all()
        return {"ok": True}

    # ------------------------------------------------------------------ late wait results (never lost)
    @staticmethod
    def _has_content(tool: str, res: Any) -> bool:
        """A result that took something the primary marked read: mail, a steer (ask_user returns the steer that ended
        it in ``messages``), an answer."""
        if not isinstance(res, dict):
            return False
        return bool(res.get("messages")) or (tool == "ask_user" and bool(res.get("answered")))

    @staticmethod
    def _late_text(tool: str, res: dict[str, Any]) -> str:
        parts = []
        if tool == "ask_user" and res.get("answered"):
            parts.append(f"[Delivered late] The person answered your ask_user question (question {res.get('question_id')}) "
                         f"after your call had ended. Their answer: {str(res.get('answer') or '')[:LATE_TEXT_MAX]}")
        if res.get("messages"):
            body = json.dumps(res.get("messages") or [], ensure_ascii=False, default=str)
            parts.append(f"[Delivered late] Your {tool} call ended before these messages reached you. They are marked "
                         "read, so this is the only copy:\n" + body[:LATE_TEXT_MAX])
        return "\n\n".join(parts)

    def _hold(self, r: _Remote, cid: str, tool: str, res: dict[str, Any]) -> None:
        if cid in r.gave_up:
            r.gave_up.pop(cid, None)
            r.redeliver.append(self._late_text(tool, res))
            self._flush_redeliver(r)
            return
        r.undelivered[cid] = {"tool": tool, "result": res, "at": self.clock()}
        while len(r.undelivered) > UNDELIVERED_MAX:
            r.undelivered.pop(next(iter(r.undelivered)))

    def _gave_up(self, r: _Remote, cid: str) -> None:
        if not cid:
            return
        held = r.undelivered.pop(cid, None)
        if held is not None:
            r.redeliver.append(self._late_text(held["tool"], held["result"]))
            self._flush_redeliver(r)
            return
        r.gave_up[cid] = self.clock()          # still running here (or it found nothing): its content goes as a steer
        while len(r.gave_up) > GAVE_UP_MAX:
            r.gave_up.pop(next(iter(r.gave_up)))

    def _flush_redeliver(self, r: _Remote) -> None:
        if r.redelivering or not r.redeliver:
            return

        async def go() -> None:
            try:
                while r.redeliver and r.done is None:
                    text = r.redeliver[0]
                    try:
                        res = await self.hands.call(r.device, "helper.steer", {"member_id": r.member_id, "text": text},
                                                    timeout=15)
                    except HandsError:
                        return              # unreachable: retried at the host's next event
                    r.redeliver.pop(0)      # delivered, or the host no longer runs it (nothing to deliver to)
                    if not (isinstance(res, dict) and res.get("ok")):
                        log.info("remote helper %s: late content not taken by the host", r.member_id)
            finally:
                r.redelivering = False
        try:
            t = asyncio.get_running_loop().create_task(go())
        except RuntimeError:
            return
        r.redelivering = True
        self._bg.add(t)
        t.add_done_callback(self._bg.discard)

    async def _on_done(self, device: str, params: dict[str, Any]) -> dict[str, Any]:
        r = self._mine(device, params, stop_orphan=False)   # it ended there: nothing to stop
        res = params.get("result")
        await self._settle(r, res if isinstance(res, dict) else {"failed": True, "error": "malformed result"})
        return {"ok": True}

    async def _on_swarm_tool(self, device: str, params: dict[str, Any]) -> dict[str, Any]:
        r = self._mine(device, params)
        if r.done is not None:
            # settled here (lost, stopped): the member row may already be re-queued by the resume, so the row check below
            # would let a host that came back act as that member next to its replacement
            raise HandsError("stopped", "This helper was stopped.")
        tool = str(params.get("tool") or "")
        if tool not in SWARM_TOOLS:
            raise HandsError("unknown_tool", f"{tool} is not available to a helper on another computer.")
        row = await self._in("quick", self._member_row, r.member_id)
        if row is not None and row.get("status") not in ("queued", "running", "waiting"):
            # settled here (stopped, interrupted by a restart, finished): a host still running it acts for nobody
            raise HandsError("stopped", "This helper was stopped.")
        args = dict(params["args"]) if isinstance(params.get("args"), dict) else {}
        cid = str(args.pop("_call_id", "") or "")[:64]       # the host's id for this call (acks / gave-up name it)
        # the host's agent still holds a live steer behind this call (None: an older host that does not say)
        buffered = args.pop("_steer_buffered", None)
        buffered = buffered if isinstance(buffered, bool) else None
        arrived_wall = time.time()      # swarm.db created_at clock
        call = self._swarm_call
        if call is None:
            from .hermes_plugin import swarm as swarm_tools
            call = swarm_tools.call
        # Executed as the member: the caller is resolved from the member's own child session (lineage), never from
        # anything the host sends.
        if tool not in WAIT_TOOLS:
            res = await self._in("quick", call, tool, args, store=self.store(), session_id=r.session_id, task_id=r.member_id)
        else:
            r.waits += 1
            try:
                res = await self._in("wait", self._wait_call, call, tool, args, time.monotonic(), r,
                                     steer_buffered=buffered, arrived_wall=arrived_wall)
            finally:
                r.waits -= 1
        # Mail / an answer / a steer this call marked read: kept until the host acks it (a board_read with messages
        # carries an id too).
        if cid and r.done is None and self._has_content(tool, res):   # settled: nobody there to take it
            self._hold(r, cid, tool, res)
        return res

    def _wait_call(self, call: Callable[..., Any], tool: str, args: dict[str, Any], arrived: float, r: _Remote, *,
                   steer_buffered: bool | None = None, arrived_wall: float | None = None) -> Any:
        """A blocking proxied call on a wait thread; time spent queued for a thread (a full pool) counts against its
        timeout, so the primary never waits past what the host's proxy expects. Queued past it: timed out at once (a
        timeout of 0 would mean the default there, and ask_user would show a card nobody waits for)."""
        queued = time.monotonic() - arrived
        # (an until wait without its own timeout keeps the primary's until default: 600 s, or until.at)
        if queued > 1.0 and (args.get("timeout_s") or not args.get("until")):
            from .hermes_plugin import swarm_store
            default = swarm_store.ASK_DEFAULT_S if tool == "ask_user" else swarm_store.WAIT_DEFAULT_S
            try:
                t = float(args.get("timeout_s") or default)
            except (TypeError, ValueError):
                t = default
            if t - queued <= 0:
                return self._timed_out(tool)
            args = {**args, "timeout_s": t - queued}
        store = _HelperStore(self.store(), lambda: r.done is not None, steer_buffered,
                             arrived_wall if arrived_wall is not None else time.time())
        return call(tool, args, store=store, session_id=r.session_id, task_id=r.member_id)

    @staticmethod
    def _timed_out(tool: str) -> dict[str, Any]:
        """What the swarm tool answers when its time ran out with nothing (swarm.py wait_for_message / ask_user)."""
        if tool == "ask_user":
            return {"ok": True, "answered": False, "timed_out": True,
                    "hint": "No answer. Go on with your best assumption and state it in your result."}
        return {"ok": True, "messages": [], "timed_out": True, "hint": "Nothing yet. Do other work, or wait again."}

    def _member_row(self, member_id: str) -> dict[str, Any] | None:
        try:
            return self.store().find_member(member_id)
        except Exception:  # noqa: BLE001 - unreadable right now: let the call through (the tool itself checks lineage)
            return None

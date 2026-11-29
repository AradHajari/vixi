"""A helper's live reply text (docs/SWARM.md §14.3): watch state, batching and the in-memory ring. Stdlib only.

Gateway side. Patch p31 makes every helper's progress relay (any depth, background or not, each with its own
``member_id``, ``parent_id``, ``depth``) hand its own child's events to ``vixi_events.relay_event``, which calls
:func:`relay` here. :func:`relay` resolves the ROOT chat from the delegating agent's session and journals ``subagent.start``
/ ``tool`` / ``tool_done`` / ``complete`` there through swarm_events' sink (the root's live run while one runs, else one
journal row; the sidecar's journal tail sends them on), whether or not a root turn is live. ``subagent.text`` is kept
off the stream and the journal; it feeds two things:

* **Ring** (always, in memory only): the member's reply text since its last persisted message, at most ``RING_MAX``
  chars. It restarts at the helper's next tool call (the assistant message with that text is persisted before its tools
  run), at a new model turn with no tool call in between (the schema-retry turn: p31 calls ``vixi_events.new_turn``),
  and is dropped when the helper completes. The sidecar's transcript route reads it on demand as ``live_text`` through
  the gateway route p31 adds (``GET /api/vixi/subagents/<mid>/live`` -> :func:`live_state`).
* **Positions**: each restart opens a new generation ``gen`` (an int that only grows, also across gateway restarts) and
  counts its chars from 0 in UTF-16 code units (what JS ``length`` / ``slice`` count, so screens splice with no
  conversion; an emoji is 2): the ring is the units ``[end - u16(ring), end)`` of that generation. The live route answers
  ``live_gen`` / ``live_end`` with ``live_text``, and every ``subagent.text`` carries ``gen`` and ``at`` (the offset of its
  first char), so a screen splices the two with nothing doubled or lost (docs/SWARM.md §14.3).
* **Live feed** (only while a screen watches the member): batched per member, at most ``RATE_PER_S`` batches a second,
  and flushed at once before the member's next tool event and at its completion. When a watch starts, the ring goes
  out first (text written before the gateway saw the watch is never lost). Posts go to the sidecar's
  ``POST /swarm/event`` (``{"session_id": <root chat>, "event": {"type": "subagent.text", ...}}``, shared interface 1)
  from ONE sender thread, so the helper's own thread never waits on a socket; a batch goes out as several events of at
  most ``TEXT_EVENT_MAX`` escaped bytes each (the sidecar clips any frame over 8 KB). Overflow drops (oldest text
  first, ``dropped``). Never journaled, never on the chat stream.

Watch state is the swarm.db ``kv`` row ``watch:<member_id>`` = ``{"until": <epoch s>, "leases": {<watch_id>: <epoch s>}}``
(shared interface 2): one lease per watching screen, ``until`` = the latest. The sidecar's
``POST|DELETE runs/<id>/members/<mid>/watch`` writes it (:func:`set_watch` / :func:`clear_watch`; a screen's DELETE
removes only its own lease), and the gateway's swarm channel thread, which already wakes when swarm.db changes, calls
:func:`refresh_watched` (one indexed read) so :func:`is_watched` answers from memory. A row past its ``until`` counts
as unwatched. Idle cost: nothing (the sender thread starts on the first watched delta and then sleeps on a condition
with no timeout while nothing is pending).
"""
from __future__ import annotations

import json
import logging
import re
import secrets
import sys
import threading
import time
from collections import OrderedDict
from typing import Any, Callable

log = logging.getLogger("hermes_cloud.swarm_feed")

WATCH_TTL_S = 20
WATCH_FRESH_S = 10     # a renewal whose lease has more left than this writes nothing (no fsync, no gateway wake-up)
WATCH_LEASES_MAX = 32  # watching screens per member (the soonest to expire go first)
WATCH_PREFIX = "watch:"
RATE_PER_S = 4
MIN_INTERVAL_S = 1.0 / RATE_PER_S
RING_MAX = 4000        # live_text: the newest chars of the reply being written
RINGS_MAX = 128        # members with a ring (LRU)
BATCH_MAX = 16000      # pending text of one member while the sidecar is slow (oldest dropped)
TEXT_EVENT_MAX = 6000  # one subagent.text event's delta, ASCII-escaped JSON bytes (the sidecar's frame is 8 KB)
PENDING_MAX = 64       # members with text waiting to be posted
POST_TIMEOUT_S = 5.0
EVENT_PATH = "/swarm/event"
IDENTITY = ("member_id", "subagent_id", "swarm_run_id", "parent_id", "depth", "child_session_id", "delegation_id")

# A key range instead of LIKE: uses kv's primary key index ('watch;' is the first key after every 'watch:...').
_WATCH_RANGE = "key >= 'watch:' AND key < 'watch;'"
_WATCH_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")


# ---------------------------------------------------------------------------------------------- watch rows (shared)
def watch_key(member_id: str) -> str:
    return WATCH_PREFIX + str(member_id)


def valid_watch_id(value: Any) -> str | None:
    """A lease id a screen sent back (None: missing or not one of ours)."""
    return value if isinstance(value, str) and _WATCH_ID.fullmatch(value) else None


def _num(v: Any) -> float:
    try:
        return float(v) if v is not None and not isinstance(v, bool) else 0.0
    except (TypeError, ValueError):
        return 0.0


def _leases(value: Any, now: float) -> dict[str, float]:
    """The leases of one watch row still in force. A row of the older one-lease shape (``{until}``) is one lease ``""``."""
    try:
        v = json.loads(value) if isinstance(value, (str, bytes)) else value
    except ValueError:
        return {}
    if not isinstance(v, dict):
        return {}
    raw = v.get("leases")
    pairs = raw.items() if isinstance(raw, dict) else [("", v.get("until"))]
    return {str(k): u for k, u in ((k, _num(u)) for k, u in pairs) if u > now}


def set_watch(store: Any, member_id: str, ttl_s: float = WATCH_TTL_S, *, watch_id: Any = None) -> tuple[str, float]:
    """Sidecar: start (no ``watch_id``) or renew one screen's lease on ``watch:<mid>``. Returns ``(watch_id, until)``.

    A renewal whose lease still has more than ``WATCH_FRESH_S`` left writes nothing. A write drops the member's expired
    leases and other members' expired rows in the same transaction (one fsync)."""
    now = time.time()
    key = watch_key(member_id)
    wid = valid_watch_id(watch_id)
    if wid:
        row = store.conn().execute("SELECT value FROM kv WHERE key=?", (key,)).fetchone()
        left = _leases(row[0], now).get(wid, now) - now if row else 0.0
        if left > WATCH_FRESH_S:
            return wid, now + left
    else:
        wid = secrets.token_urlsafe(12)
    until = now + float(ttl_s)
    with store.tx() as c:
        c.execute(f"DELETE FROM kv WHERE {_WATCH_RANGE} AND key != ? AND "
                  "COALESCE(CAST(json_extract(value, '$.until') AS REAL), 0) < ?", (key, now))
        row = c.execute("SELECT value FROM kv WHERE key=?", (key,)).fetchone()
        leases = _leases(row[0], now) if row else {}
        leases[wid] = until
        if len(leases) > WATCH_LEASES_MAX:
            leases = dict(sorted(leases.items(), key=lambda kv: kv[1])[-WATCH_LEASES_MAX:])
        c.execute("INSERT OR REPLACE INTO kv VALUES (?,?,?)",
                  (key, json.dumps({"until": max(leases.values()), "leases": leases}), now))
    return wid, until


def clear_watch(store: Any, member_id: str, watch_id: Any = None) -> bool:
    """Sidecar: one screen stopped watching: only its own lease goes. Without a lease id (an older client) nothing is
    removed (another screen may watch the same member): that lease runs out by itself within ``WATCH_TTL_S``."""
    wid = valid_watch_id(watch_id)
    if not wid:
        return False
    key, now = watch_key(member_id), time.time()
    with store.tx() as c:
        row = c.execute("SELECT value FROM kv WHERE key=?", (key,)).fetchone()
        leases = _leases(row[0], now) if row else {}
        removed = leases.pop(wid, None) is not None
        if not removed:
            return False
        if leases:
            c.execute("UPDATE kv SET value=?, updated_at=? WHERE key=?",
                      (json.dumps({"until": max(leases.values()), "leases": leases}), now, key))
        else:
            c.execute("DELETE FROM kv WHERE key=?", (key,))
    return True


def read_watched(store: Any, now: float | None = None) -> dict[str, float]:
    """``{member_id: until}`` of the members with a lease still in force (``until``: the latest one)."""
    now = time.time() if now is None else now
    out: dict[str, float] = {}
    for key, value in store.conn().execute(f"SELECT key, value FROM kv WHERE {_WATCH_RANGE}").fetchall():
        leases = _leases(value, now)
        if leases:
            out[str(key)[len(WATCH_PREFIX):]] = max(leases.values())
    return out


def u16(text: str) -> int:
    """``text``'s length in UTF-16 code units: the unit of ``gen`` / ``at`` / ``live_end`` (docs/SWARM.md §14.3), what a
    JS screen's ``length`` / ``slice`` count. A character outside the BMP (most emoji) is 2."""
    return len(text) + sum(1 for ch in text if ord(ch) > 0xFFFF)


def chunks(text: str, limit: int = TEXT_EVENT_MAX) -> list[tuple[int, str]]:
    """``text`` cut into ``(offset, piece)`` whose ASCII-escaped JSON string is at most ``limit`` bytes each. ``offset``
    counts UTF-16 code units (:func:`u16`); a piece never splits a character (so never a surrogate pair)."""
    if len(json.dumps(text)) <= limit:
        return [(0, text)]
    out, start, unit, start_unit, size = [], 0, 0, 0, 2
    for i, ch in enumerate(text):
        cost = 1 if " " <= ch <= "~" and ch not in '"\\' else len(json.dumps(ch)) - 2
        if size + cost > limit and i > start:
            out.append((start_unit, text[start:i]))
            start, start_unit, size = i, unit, 2
        size += cost
        unit += 2 if ord(ch) > 0xFFFF else 1
    out.append((start_unit, text[start:]))
    return out


# ---------------------------------------------------------------------------------------------- gateway state
class _Batch:
    """One member's text waiting to be posted: ``segs`` = ``[gen, at, text]`` runs (a run per generation, or after a gap)."""
    __slots__ = ("session_id", "ident", "segs", "size", "force", "dropped", "final")

    def __init__(self, session_id: str, ident: dict[str, Any]):
        self.session_id, self.ident = session_id, ident
        self.segs: list[list[Any]] = []
        self.size, self.force, self.dropped, self.final = 0, False, False, False

    @property
    def text(self) -> str:
        return "".join(seg[2] for seg in self.segs)

    def add(self, gen: int, at: int, text: str) -> None:
        last = self.segs[-1] if self.segs else None
        if last is not None and last[0] == gen and last[1] + u16(last[2]) == at:
            last[2] += text
        else:
            self.segs.append([gen, at, text])
        self.size += len(text)
        while self.size > BATCH_MAX and self.segs:   # the sidecar is slow: the oldest text goes
            seg = self.segs[0]
            cut = min(len(seg[2]), self.size - BATCH_MAX)
            seg[1], seg[2] = seg[1] + u16(seg[2][:cut]), seg[2][cut:]
            self.size -= cut
            self.dropped = True
            if not seg[2]:
                self.segs.pop(0)


class _Ring:
    """A member's text since its last persisted message: generation, chars counted in it, the newest ``RING_MAX``."""
    __slots__ = ("gen", "end", "text", "session_id", "ident")

    def __init__(self, gen: int, session_id: str = "", ident: dict[str, Any] | None = None):
        self.gen, self.end, self.text, self.session_id, self.ident = gen, 0, "", session_id, ident or {}


class Feed:
    """Process-wide feed state. ``post(body)`` sends one event to the sidecar (replaceable in tests)."""

    def __init__(self, post: Callable[[dict[str, Any]], Any] | None = None, *, clock: Callable[[], float] = time.monotonic,
                 emit: Callable[[str, str, dict[str, Any]], Any] | None = None,
                 resolve: Callable[[str], str | None] | None = None,
                 run_of: Callable[[str], str | None] | None = None):
        self.post = post or _post
        self.emit = emit or _emit
        self.resolve = resolve or _resolve_root
        self.run_of = run_of or _member_run
        self.clock = clock
        self.roots: OrderedDict[str, str] = OrderedDict()
        self.cond = threading.Condition()
        self.rings: OrderedDict[str, _Ring] = OrderedDict()
        self._gen = 0
        self.pending: dict[str, _Batch] = {}
        self.last_sent: OrderedDict[str, float] = OrderedDict()
        self.seq: dict[str, int] = {}
        self.watched: dict[str, float] = {}
        self.thread: threading.Thread | None = None
        self.stopping = False
        self.posted = 0          # counters (tests, logs)
        self.dropped = 0
        self.stats: dict[str, list[int]] = {}   # member -> [batches, chars, framed by the sidecar] while watched

    # ------------------------------------------------------------------ watched set
    def set_watched(self, watched: dict[str, float]) -> None:
        """The watched set from swarm.db. A member a screen starts watching (again) gets its ring sent first: text it
        wrote before this thread saw the watch is in no transcript read yet and would never be posted."""
        now = time.time()
        with self.cond:
            fresh = [m for m, u in watched.items() if u > now and not self._watched(m)]
            self.watched = dict(watched)
            for mid in [m for m in self.pending if not self._watched(m)]:
                self.pending.pop(mid, None)   # nobody looks any more: drop the unsent text
            for mid in fresh:
                r = self.rings.get(mid)
                if r is not None and r.text and r.session_id:
                    self._queue(mid, r.session_id, r.ident, r.gen, r.end - u16(r.text), r.text)

    def _watched(self, mid: str) -> bool:
        return self.watched.get(mid, 0.0) > time.time()

    def is_watched(self, mid: str) -> bool:
        with self.cond:
            return self._watched(str(mid))

    # ------------------------------------------------------------------ helper events (patch p31, the helper's thread)
    def root_of(self, session_id: str) -> str | None:
        """The ROOT chat of a delegating agent's session: itself for a root chat, else its run's root. A helper's root
        is cached (it never changes); "not a helper" is not (the resolver keeps its own short negative cache)."""
        if not session_id:
            return None
        with self.cond:
            hit = self.roots.get(session_id)
        if hit:
            return hit
        try:
            root = self.resolve(session_id)
        except Exception:  # noqa: BLE001
            root = None
        if not root or root == session_id:
            return session_id
        with self.cond:
            self.roots[session_id] = root
            while len(self.roots) > 4 * RINGS_MAX:
                self.roots.popitem(last=False)
        return root

    def relay(self, name: str, payload: dict[str, Any], parent_session: str) -> bool:
        """One event a helper's relay emitted for its own child (any depth): journaled on the ROOT chat (its live run
        while one runs, else a journal row: swarm_events' sink), except ``subagent.text`` (live feed only). Before a
        tool event or the completion, the member's pending text goes out."""
        root = self.root_of(parent_session) or self.root_of(str(payload.get("child_session_id") or ""))
        mid = str(payload.get("member_id") or payload.get("subagent_id") or "")
        if not root or not mid:
            return False
        if not payload.get("member_id") or not payload.get("swarm_run_id"):
            # The member id IS upstream's subagent id (delegation_ext names members by it); the run comes from the
            # member registry when the relay's shared ref was not stamped yet.
            payload = {**payload, "member_id": mid}
            if not payload.get("swarm_run_id"):
                try:
                    rid = self.run_of(mid)
                except Exception:  # noqa: BLE001
                    rid = None
                if rid:
                    payload["swarm_run_id"] = rid
        if name == "subagent.text":
            self.text(root, payload, str(payload.get("delta") or ""))
            return True
        self.flush(mid, name == "subagent.complete")
        self.emit(root, name, payload)
        return True

    # ------------------------------------------------------------------ from the helper's thread (never blocks on I/O)
    def _next_gen(self) -> int:
        """A new ring generation: only grows, also across a gateway restart (seeded from the clock, in ms)."""
        self._gen = max(self._gen + 1, int(time.time() * 1000))
        return self._gen

    def text(self, session_id: Any, fields: dict[str, Any], delta: str) -> None:
        mid = str(fields.get("member_id") or fields.get("subagent_id") or "")
        if not mid or not delta:
            return
        ident = {k: fields[k] for k in IDENTITY if fields.get(k) is not None}
        with self.cond:
            r = self.rings.pop(mid, None) or _Ring(self._next_gen())
            if session_id:
                r.session_id, r.ident = str(session_id), ident
            at = r.end
            r.end += u16(delta)
            r.text = (r.text + delta)[-RING_MAX:]
            self.rings[mid] = r
            while len(self.rings) > RINGS_MAX:
                self.rings.popitem(last=False)
            if not session_id or not self._watched(mid):
                return
            self._queue(mid, str(session_id), ident, r.gen, at, delta)

    def _queue(self, mid: str, session_id: str, ident: dict[str, Any], gen: int, at: int, text: str) -> None:
        """Under ``cond``: text for a watched member's next batch."""
        b = self.pending.get(mid)
        if b is None:
            if len(self.pending) >= PENDING_MAX:
                self.dropped += 1
                return
            b = self.pending[mid] = _Batch(session_id, dict(ident))
        b.add(gen, at, text)
        self._ensure_sender()
        self.cond.notify()

    def flush(self, mid: str, final: bool = False) -> None:
        """Before the member's next tool event, at a new model turn and at its completion: its pending text goes out
        now; the ring restarts in a new generation (that text is persisted with the assistant message) and, at
        completion, the member's state goes."""
        mid = str(mid)
        with self.cond:
            r = self.rings.pop(mid, None)
            if r is not None and not final:
                self.rings[mid] = _Ring(self._next_gen(), r.session_id, r.ident)
            b = self.pending.get(mid)
            if b is not None:
                b.force = True
                b.final = b.final or final
                self.cond.notify()
            if final and b is None:
                self._done(mid)

    def _done(self, mid: str) -> None:
        """The member completed (its last batch, if any, is out): its state goes, and one log line per watched helper
        (never per batch). Under ``cond``."""
        self.seq.pop(mid, None)
        self.last_sent.pop(mid, None)
        s = self.stats.pop(mid, None)
        if s:
            log.info("swarm_feed: helper %s live text: %d batches, %d chars, %d framed to the edge", mid, *s)

    def live_text(self, mid: str) -> str | None:
        with self.cond:
            r = self.rings.get(str(mid))
            return (r.text or None) if r is not None else None

    def live_state(self, mid: str) -> dict[str, Any]:
        """The live route's answer: ``live_text`` (None when empty) is the UTF-16 units ``[live_end - u16, live_end)`` of
        generation ``live_gen`` (None: no text since the member started or completed)."""
        with self.cond:
            r = self.rings.get(str(mid))
            if r is None:
                return {"live_text": None, "live_gen": None, "live_end": 0}
            return {"live_text": r.text or None, "live_gen": r.gen, "live_end": r.end}

    # ------------------------------------------------------------------ sender thread
    def _ensure_sender(self) -> None:
        if self.thread is None or not self.thread.is_alive():
            self.stopping = False
            self.thread = threading.Thread(target=self._run, name="hermes-cloud-swarm-feed", daemon=True)
            self.thread.start()

    def _due(self) -> tuple[list[tuple[str, _Batch]], float | None]:
        """Batches to post now, and how long until the next one is due (None: nothing pending)."""
        now = self.clock()
        due: list[tuple[str, _Batch]] = []
        wait: float | None = None
        for mid, b in list(self.pending.items()):
            if not b.segs:
                self.pending.pop(mid, None)
                continue
            at = self.last_sent.get(mid, float("-inf")) + MIN_INTERVAL_S
            if b.force or now >= at:
                due.append((mid, b))
            else:
                wait = at - now if wait is None else min(wait, at - now)
        for mid, _ in due:
            self.pending.pop(mid, None)
            self.last_sent.pop(mid, None)
            self.last_sent[mid] = now
            while len(self.last_sent) > 4 * RINGS_MAX:
                self.last_sent.popitem(last=False)
        return due, wait

    def _run(self) -> None:
        while True:
            with self.cond:
                while True:
                    if self.stopping:
                        return
                    due, wait = self._due()
                    if due:
                        break
                    self.cond.wait(wait)   # None: until text arrives (idle = no wake-ups)
                bodies = []
                for mid, b in due:
                    events = []
                    for gen, at, text in b.segs:   # never one frame over 8 KB (the sidecar would clip it)
                        for off, piece in chunks(text):
                            n = self.seq[mid] = self.seq.get(mid, 0) + 1
                            events.append({"type": "subagent.text", **b.ident, "member_id": mid, "delta": piece,
                                           "seq": n, "gen": gen, "at": at + off})
                    if b.dropped and events:
                        events[0]["dropped"] = True
                    for i, event in enumerate(events):
                        bodies.append((mid, b.final and i == len(events) - 1, {"session_id": b.session_id, "event": event}))
            for mid, final, body in bodies:
                try:
                    res = self.post(body)
                    self.posted += 1
                    framed = int(isinstance(res, dict) and bool(res.get("sent")))
                except Exception as exc:  # noqa: BLE001 - live text is best effort; the transcript has it later
                    self.dropped += 1
                    log.debug("swarm_feed: post failed: %s", exc)
                    framed = -1
                with self.cond:
                    if framed >= 0:
                        s = self.stats.setdefault(mid, [0, 0, 0])
                        s[0], s[1], s[2] = s[0] + 1, s[1] + len(body["event"]["delta"]), s[2] + framed
                        while len(self.stats) > PENDING_MAX:
                            self.stats.pop(next(iter(self.stats)))
                    if final:
                        self._done(mid)

    def stop(self, join: float = 0) -> None:
        with self.cond:
            self.stopping = True
            self.cond.notify_all()
        t = self.thread
        if t is not None and join:
            t.join(join)


def _post(body: dict[str, Any]) -> Any:
    from . import client

    res = client.agent_json("POST", EVENT_PATH, body, timeout=POST_TIMEOUT_S)
    if isinstance(res, dict) and res.get("ok") is False:
        raise RuntimeError(str(res.get("error"))[:200])
    return res


def _emit(root_session: str, name: str, payload: dict[str, Any]) -> None:
    from . import swarm_events

    swarm_events.EMITTER.emit(root_session, name, payload)


def _resolve_root(session_id: str) -> str | None:
    """The root chat when ``session_id`` is a helper's session (lane A2's in-memory members, then the store's lineage)."""
    try:
        from . import delegation_ext  # type: ignore[attr-defined]

        return delegation_ext.root_session(session_id)
    except Exception:  # noqa: BLE001 - outside the gateway (tests) or an older plugin
        from . import swarm_store

        return swarm_store.lineage_root(session_id)


def _member_run(member_id: str) -> str | None:
    try:
        from . import delegation_ext  # type: ignore[attr-defined]

        m = delegation_ext.member_by_id(member_id)
    except Exception:  # noqa: BLE001
        return None
    rid = getattr(getattr(m, "run", None), "run_id", None)
    return str(rid) if rid else None


FEED = Feed()


# ---------------------------------------------------------------------------------------------- module API (vixi_events)
def relay(name: str, payload: dict[str, Any], parent_session: str) -> bool:
    return FEED.relay(name, payload, parent_session)


def text(session_id: Any, fields: dict[str, Any], delta: str) -> None:
    FEED.text(session_id, fields, delta)


def flush(member_id: str, final: bool = False) -> None:
    FEED.flush(member_id, final)


def live_text(member_id: str) -> str | None:
    return FEED.live_text(member_id)


def live_state(member_id: str) -> dict[str, Any]:
    return FEED.live_state(member_id)


def is_watched(member_id: str) -> bool:
    return FEED.is_watched(member_id)


def refresh_watched(store: Any) -> None:
    """The swarm channel thread, when swarm.db changed: one indexed kv read."""
    FEED.set_watched(read_watched(store))


def install() -> bool:
    """Gateway only: hand this module to the stream projection (``gateway/platforms/vixi_events.py``, patch p31)."""
    try:
        from gateway.platforms import vixi_events  # type: ignore[import-not-found]
    except Exception:  # noqa: BLE001 - outside the gateway, or an image without the patch
        return False
    fn = getattr(vixi_events, "install_feed", None)
    if not callable(fn):
        return False
    fn(sys.modules[__name__])
    return True

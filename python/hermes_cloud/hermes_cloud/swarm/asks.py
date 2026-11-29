"""The ask book and the swarm relay (docs/SWARM.md §14.1, §14.2). Sidecar only.

ONE tail of the events journal (``vixi-events.sqlite``, by rowid, FileGate-gated: an idle instance does no work). Every
writer lands there (the gateway's live queue through patch p04, ``swarm_events.journal_append`` after the root turn, the
sidecar's own events through the gateway channel), so this single reader sees every helper ask at any depth, however it
is answered, and every swarm / subagent event of every chat. From it:

* **the ask book**: every open helper ask (approval cards with ``swarm{}``, ``ask_user`` questions and the Smart/Full team
  question) per ROOT chat, with its place in the tree. It backs ``GET asks``, the snapshot's ``approvals`` (also when the
  gateway is slow: the last-known copy with ``stale: true``), the answer timer's helper scan (no gateway round trip) and
  the root chat's ``waiting_for_approval`` state (``touch`` re-reports the chat to control's session index).
* **account events** to control (the same instance -> control path as ``watch_done``): ``swarm_ask {sessionId, ask}`` when
  an ask opens, ``swarm_ask_done {sessionId, requestId, outcome, choice, via}`` when it settles.
* **tunnel frames** to the edge: ``{t:"event", kind:"swarm.event", body:{sessionId, event}}`` for every ``swarm.*`` /
  ``subagent.*`` event and every helper ``approval.*`` of a chat (``event.type`` = the event name). Events that are never
  journaled (``subagent.text``) come from the gateway through the socket route ``POST /swarm/event`` and leave the same
  way (:meth:`AskBook.frame`).

Delivery to control is reliable (SWARM.md §14.2): ``swarm_ask`` / ``swarm_ask_done`` go through a small outbox, retried
with backoff until control answers 2xx (control dedupes by request id). Nothing is written while control answers; only
undelivered entries are kept on disk (``.hermes-cloud/swarm-asks-outbox.json``) and re-sent at the next start. At start
the last hour of the journal is read: every ask settled in that hour is re-sent as ``swarm_ask_done``; the still-open
approvals are HELD (not shown, not sent, not timed) until the gateway answers with the asks it waits on: the ones it holds
are re-sent as ``swarm_ask`` (and their chat re-reported), the others died with an earlier gateway and are expired
everywhere (``approval.expired {reason: "gone"}`` + ``swarm_ask_done``). Frames are not repeated. When the screens showing
an open helper approval go away (hold pings stop), ``swarm_ask`` is re-posted once, so control can push the person (its
first push may have been skipped because a screen showed the chat).

Keeping it true (review-instance #0, #3): the gateway's own list is checked for a chat as soon as a new approval of it
opens, again every ``RECONCILE_S`` while any is open (an idle instance with no open approval never wakes for it), and on
reads. Only asks the gateway lists reach the answer timer. A request id the book saw settle is never opened again (a row
the model's terminal planted in the journal cannot bring a settled ask back).
"""
from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
import time
from pathlib import Path
from typing import Any, Awaitable, Callable

from .. import events_journal
from ..hermes_plugin import modes
from ..hermes_plugin.fsgate import FileGate

log = logging.getLogger("hermes_cloud.swarm.asks")

QUESTION = "q:"                 # request id of an ask_user question: q:<message id>
WINDOW_S = 3600.0               # seed window (an approval waits approvals.timeout = 600 s; a question up to 3600 s)
READ_BATCH = 500
FRAME_MAX = 8192                # one frame's event (the edge takes frames up to 32 KB)
ASK_MAX = 7000                  # control takes a swarm_ask body up to 8 KB
FRAME_RATE = 40.0               # frames/s per instance, burst FRAME_BURST: inside the edge's 50/s, burst 300 per person
FRAME_BURST = 200.0
FIELD_MAX = 1000
ASK_TEXT_MAX = 2000
RECONCILE_S = 30.0              # a chat with open approvals is checked against the gateway this often
RETRY_S = 2.0                   # ... this soon while one is not confirmed yet, or after a check the gateway did not answer
GONE_GRACE_S = 10.0             # an ask the gateway does not list is gone only once it is this old
SETTLED_MAX = 4096              # settled request ids remembered (never re-opened)
APPROVAL_NAMES = ("approval.request", "approval.responded", "approval.expired")
BOOT_MAX = 100                  # at start: at most this many open asks and as many settled ones are re-sent
OUTBOX_MAX = 500
OUTBOX_KEEP_S = 86400.0         # an undelivered event older than a day is dropped
BACKOFF_S = (1.0, 2.0, 5.0, 10.0, 30.0)
REPOST_AFTER_S = 8.0            # no hold ping for this long (HOLD_S 5 s + grace): no screen shows the card any more
Deliver = Callable[[str, dict[str, Any]], Awaitable[int]]   # (kind, body) -> control's HTTP status (0: unreachable)

Push = Callable[[str, dict[str, Any]], Awaitable[Any]]
Frame = Callable[[dict[str, Any]], Any]


def relayed(name: str, payload: dict[str, Any]) -> bool:
    """Does this journal event go to the person's other screens as a ``swarm.event`` frame?"""
    if name.startswith(("swarm.", "subagent.")):
        return True
    return name in APPROVAL_NAMES and isinstance(payload.get("swarm"), dict)


def _clip(v: Any, n: int) -> Any:
    if isinstance(v, str) and len(v) > n:
        return v[: n - 1] + "…"
    return v


def _clip_deep(v: Any, n: int, depth: int = 0) -> Any:
    """Every string at any depth clipped to ``n`` characters (lists to 50 entries)."""
    if isinstance(v, str):
        return _clip(v, n)
    if depth > 6:
        return None
    if isinstance(v, dict):
        return {k: _clip_deep(x, n, depth + 1) for k, x in v.items()}
    if isinstance(v, list):
        return [_clip_deep(x, n, depth + 1) for x in v[:50]]
    return v


def _size(v: Any) -> int:
    """Bytes on the wire, never under: ASCII-escaped JSON is at least as long as any UTF-8 serialization of it (control
    and the edge measure UTF-8 bytes)."""
    return len(json.dumps(v, default=str))


#: an ask's identity: what a screen needs to show and answer it even when every text had to go
ASK_IDENTITY = ("request_id", "kind", "swarm_run_id", "member_id", "session_id", "depth", "parent_id", "node",
                "child_session_id", "chat_run_id", "generation", "choices", "sensitive", "pattern_key", "at",
                "timer_ends_at", "stale")


def clip_event(event: dict[str, Any], limit: int = FRAME_MAX) -> dict[str, Any] | None:
    """The event made to fit one frame: long text clipped at any depth (tool args shorter), then shorter, then args and
    output dropped. None = too big even then."""
    if _size(event) <= limit:
        return event
    for n in (FIELD_MAX, 200, 60):
        out = _clip_deep(event, n)
        if isinstance(out.get("args"), dict):
            out["args"] = {k: _clip(v if isinstance(v, str) else json.dumps(v, default=str), min(n, 300))
                           for k, v in out["args"].items()}
        if _size(out) <= limit:
            return out
    out.pop("args", None)
    out.pop("output_tail", None)
    return out if _size(out) <= limit else None


def fit_ask(ask: dict[str, Any], limit: int = ASK_MAX) -> dict[str, Any]:
    """The ask made to fit control's body limit: text clipped at any depth (the path's goals first), then shorter; as a
    last resort only its identity and the path's member ids, which still lets a screen show and answer it."""
    if _size(ask) <= limit:
        return ask
    for n, goal_n in ((500, 60), (120, 40), (40, 20)):
        out = _clip_deep(ask, n)
        if isinstance(out.get("path"), list):
            out["path"] = [{**p, "goal": _clip(p.get("goal"), goal_n)} for p in out["path"] if isinstance(p, dict)]
        if out.get("kind") == "question" and isinstance(out.get("options"), list):
            out["options"] = out["options"][:8]
        if _size(out) <= limit:
            return out
    return {**{k: ask[k] for k in ASK_IDENTITY if k in ask},
            "path": [{"member_id": p.get("member_id")} for p in (ask.get("path") or [])[:20] if isinstance(p, dict)],
            "goal": _clip(ask.get("goal"), 40),
            "what": ask["what"] if isinstance(ask.get("what"), dict) else _clip(ask.get("what"), 40)}


def coalesce(frames: list[tuple[str, dict[str, Any]]]) -> list[tuple[str, dict[str, Any]]]:
    """Within one read: only the newest ``swarm.run`` per (chat, run, member) and ``swarm.board`` per item goes out
    (each is that thing's whole state; the reducer folds the latest), everything else in order."""
    last: dict[tuple, int] = {}
    for i, (sid, ev) in enumerate(frames):
        if ev.get("type") in ("swarm.run", "swarm.board"):
            sub = ev.get("member") if ev["type"] == "swarm.run" else ev.get("item")
            sub_id = sub.get("id") if isinstance(sub, dict) else None
            last[(sid, ev["type"], ev.get("swarm_run_id") or ev.get("run_id"), sub_id)] = i
    keep = set(last.values())
    return [f for i, f in enumerate(frames)
            if f[1].get("type") not in ("swarm.run", "swarm.board") or i in keep]


def outcome_of(name: str, payload: dict[str, Any]) -> tuple[str, str | None, str | None]:
    """(outcome, choice, via) of a settling event (realtime.ts ``SwarmAskDoneAccountEvent``)."""
    if name == "approval.expired":
        return "expired", None, None
    choice = str(payload.get("choice") or "") or None
    via = str(payload.get("via") or "user")
    return ("denied" if choice == "deny" else "allowed"), choice, via


def approval_ask(session: str, payload: dict[str, Any], at: float) -> dict[str, Any] | None:
    """A helper's ``approval.request`` -> protocol ``SwarmAsk``."""
    sw = payload.get("swarm")
    rid = payload.get("request_id")
    if not isinstance(sw, dict) or not rid:
        return None
    path = sw.get("path") if isinstance(sw.get("path"), list) else None
    if not path:
        path = [{"member_id": str(sw.get("member_id") or ""), "goal": str(sw.get("goal") or ""), "node": sw.get("node")}]
    gen = payload.get("execution_generation")
    # as the live card reads once shaped (protocol shapeApprovalRequest): a plugin ask's [[vixi-ask:<key>]] first line is
    # its key, not text to show, and its synthetic "<tool> (plugin approval rule)" command stands for the real one
    ask_key, description = modes.parse_ask(payload.get("description"))
    command = modes.real_command(payload) or payload.get("command")
    return {
        "session_id": session, "request_id": str(rid), "kind": "approval",
        "swarm_run_id": str(sw.get("run_id") or ""), "member_id": str(sw.get("member_id") or ""),
        "path": path, "depth": sw.get("depth") or len(path), "parent_id": sw.get("parent_id"),
        "goal": sw.get("goal"), "node": sw.get("node"), "child_session_id": sw.get("child_session_id"),
        "command": _clip(command, ASK_TEXT_MAX), "description": _clip(description, ASK_TEXT_MAX),
        **({"ask_key": ask_key} if ask_key else {}),
        # the headline the live card has (protocol approvalWhat: {id, target?}), from the helper's own description;
        # else the plain text as before
        "pattern_key": payload.get("pattern_key"), "what": modes.card_what(payload) or _clip(payload.get("what"), 300),
        "sensitive": bool(payload.get("sensitive")), "choices": payload.get("choices"),
        "chat_run_id": payload.get("run_id"), "generation": gen if isinstance(gen, int) and not isinstance(gen, bool) else None,
        "timer_ends_at": None, "at": float(payload.get("ts") or at or time.time()),
    }


def question_ask(session: str, payload: dict[str, Any], at: float) -> dict[str, Any] | None:
    """A ``swarm.message`` question to the person -> ``SwarmAsk`` (``request_id`` = ``q:<message id>``)."""
    msg = payload.get("message")
    if not isinstance(msg, dict) or msg.get("kind") != "question" or msg.get("to") != "user" or msg.get("id") is None:
        return None
    meta = msg.get("meta") if isinstance(msg.get("meta"), dict) else {}
    member = str(msg.get("from") or "")
    goal = meta.get("goal")
    return {
        "session_id": session, "request_id": f"{QUESTION}{msg['id']}", "kind": "question",
        "swarm_run_id": str(payload.get("swarm_run_id") or msg.get("swarm_run_id") or msg.get("run_id") or ""),
        "member_id": member,
        "path": [] if member == "root" else [{"member_id": member, "goal": str(goal or ""), "node": None}],
        "goal": goal, "message_id": int(msg["id"]), "description": _clip(msg.get("body"), ASK_TEXT_MAX),
        "options": [o for o in (meta.get("options") or []) if isinstance(o, str)],
        "recommended": meta.get("recommended"), "choice": meta.get("choice"),
        "timer_ends_at": None, "at": float(msg.get("created_at") or payload.get("ts") or at or time.time()),
    }


def question_settled(payload: dict[str, Any]) -> tuple[str, str, str | None, str | None] | None:
    """(request id, outcome, choice, via) when a ``swarm.message`` answers or expires a question."""
    msg = payload.get("message")
    if not isinstance(msg, dict) or msg.get("reply_to") is None:
        return None
    meta = msg.get("meta") if isinstance(msg.get("meta"), dict) else {}
    rid = f"{QUESTION}{msg['reply_to']}"
    if msg.get("kind") == "answer":
        return rid, "answered", _clip(msg.get("body"), 100), str(meta.get("via") or "user")
    if msg.get("kind") == "system" and meta.get("expired"):
        return rid, "expired", None, None
    return None


class AskBook:
    def __init__(self, home: Path, *, push: Push | None = None, send_frame: Frame | None = None,
                 touch: Callable[[str], None] | None = None, store: Any = None,
                 clock: Callable[[], float] = time.time) -> None:
        self.home = Path(home)
        self.push, self.send_frame, self.touch, self.store = push, send_frame, touch, store
        self.timer: Any = None          # AnswerTimers (timer_ends_at), wired after both exist
        self.now = clock
        # request id -> {"session", "ask", "card", "at", "live": None|False|True (the gateway lists it), "held"?: bool}
        self.open: dict[str, dict[str, Any]] = {}
        self._rowid = 0
        self._seeded = False
        # The gateway's own list of the asks it waits on under a root chat (SwarmHTTP.gateway_approvals; None: no answer).
        # Without it (tests, tools) the journal is trusted as it is: nothing held at start, the timer gets every ask.
        self.gateway_list: Callable[[str], Awaitable[list[dict[str, Any]] | None]] | None = None
        self._next: dict[str, float] = {}             # root chat -> when (self.now()) its next gateway check is due
        self._fails: dict[str, int] = {}              # root chat -> checks in a row the gateway did not answer
        self._settled: dict[str, None] = {}           # request ids seen settled, oldest first (never re-opened)
        self._rlock: asyncio.Lock | None = None
        self.frames_sent = 0
        self.frames_dropped = 0
        self._lock: asyncio.Lock | None = None
        self._tokens, self._refill = FRAME_BURST, time.monotonic()
        self.gate = FileGate(events_journal.journal_path(self.home), max_quiet_s=60.0, hot_s=2.0)
        # reliable delivery (agent.py wires ``deliver``; without it ``push`` is called once, as for watch_done)
        self.deliver: Deliver | None = None
        self.outbox_path = self.home / ".hermes-cloud" / "swarm-asks-outbox.json"
        self.outbox: dict[str, dict[str, Any]] = {}   # "<kind>:<request id>" -> {kind, body, attempts, next_at, added}
        self._loaded = False
        self._on_disk = False
        self._kick: asyncio.Event | None = None
        self._boot: list[tuple[str, dict[str, Any]]] = []
        self._seen: dict[str, float] = {}             # request id -> last hold ping (monotonic)
        self._reposted: set[str] = set()

    # ------------------------------------------------------------------ reading
    def _rows(self, after: int | None, since: float | None = None) -> list[tuple[int, str, str, str, float]]:
        db = events_journal.connect(self.home)
        if db is None:
            return []
        try:
            if since is not None:
                return db.execute(
                    "SELECT rowid, session, name, payload, at FROM events WHERE at>=? AND (name IN "
                    "('approval.request', 'approval.responded', 'approval.expired') OR name='swarm.message') ORDER BY rowid",
                    (since,)).fetchall()
            return db.execute("SELECT rowid, session, name, payload, at FROM events WHERE rowid>? ORDER BY rowid LIMIT ?",
                              (after or 0, READ_BATCH)).fetchall()
        except sqlite3.Error as exc:
            log.debug("asks: journal read failed: %s", exc)
            return []
        finally:
            db.close()

    def _max_rowid(self) -> int:
        db = events_journal.connect(self.home)
        if db is None:
            return 0
        try:
            return int(db.execute("SELECT COALESCE(MAX(rowid), 0) FROM events").fetchone()[0] or 0)
        except sqlite3.Error:
            return 0
        finally:
            db.close()

    def seed(self) -> None:
        """The asks of the last hour, re-learnt at start (no frames). Control hears again of every still-open ask and of
        every ask settled in that hour (``self._boot``): what a crash or an outage kept from it before is not lost."""
        top = self._max_rowid()
        dones: list[tuple[str, dict[str, Any]]] = []
        for rowid, session, name, raw, at in self._rows(None, since=self.now() - WINDOW_S):
            if rowid > top:
                break
            try:
                payload = json.loads(raw)
            except ValueError:
                continue
            if isinstance(payload, dict):
                dones += [e for e in self.ingest(str(session), str(name), payload, float(at or 0)) if e[0] == "swarm_ask_done"]
        self._rowid = top
        self._seeded = True
        held = self.gateway_list is not None   # approvals wait for the gateway's word (a restart may have ended them)
        for r in self.open.values():
            if held and r["ask"]["kind"] == "approval":
                r["held"] = True
        opened = [("swarm_ask", {"sessionId": r["session"], "ask": r["ask"]})
                  for r in sorted(self.open.values(), key=lambda r: r["at"]) if not r.get("held")]
        self._boot = dones[-BOOT_MAX:] + opened[-BOOT_MAX:]

    # ------------------------------------------------------------------ folding
    def ingest(self, session: str, name: str, payload: dict[str, Any], at: float = 0.0) -> list[tuple[str, dict[str, Any]]]:
        """Fold one journal event; returns the account events it causes ``[(kind, body)]``."""
        out: list[tuple[str, dict[str, Any]]] = []
        if name == "approval.request":
            ask = approval_ask(session, payload, at)
            if ask and ask["request_id"] not in self.open and ask["request_id"] not in self._settled:
                self.open[ask["request_id"]] = {"session": session, "ask": ask, "card": payload, "at": ask["at"],
                                                "live": None}
                if not self._fails.get(session):
                    self._next[session] = 0.0   # checked against the gateway now: the timer acts only on what it lists
                out.append(("swarm_ask", {"sessionId": session, "ask": ask}))
        elif name in ("approval.responded", "approval.expired"):
            rid = str(payload.get("request_id") or "")
            if rid:
                self._settle_id(rid)
            if rid in self.open:
                rec = self.open.pop(rid)
                self._seen.pop(rid, None)
                self._reposted.discard(rid)
                outcome, choice, via = outcome_of(name, payload)
                out.append(("swarm_ask_done", {"sessionId": rec["session"], "requestId": rid, "outcome": outcome,
                                               "choice": choice, "via": via}))
        elif name == "swarm.message":
            ask = question_ask(session, payload, at)
            if ask and ask["request_id"] not in self.open and ask["request_id"] not in self._settled:
                self.open[ask["request_id"]] = {"session": session, "ask": ask, "card": payload, "at": ask["at"]}
                out.append(("swarm_ask", {"sessionId": session, "ask": ask}))
            elif not ask:
                done = question_settled(payload)
                if done:
                    self._settle_id(done[0])
                if done and done[0] in self.open:
                    rec = self.open.pop(done[0])
                    out.append(("swarm_ask_done", {"sessionId": rec["session"], "requestId": done[0], "outcome": done[1],
                                                   "choice": done[2], "via": done[3]}))
        return out

    def _settle_id(self, rid: str) -> None:
        self._settled.pop(rid, None)
        self._settled[rid] = None
        while len(self._settled) > SETTLED_MAX:
            self._settled.pop(next(iter(self._settled)))

    async def step(self) -> int:
        """Read what the journal got since the last step; send frames and account events. Returns rows read. Reads
        (snapshot, GET asks) call it too, so they never trail the journal (one indexed query; 0 rows when caught up)."""
        if self._lock is None:
            self._lock = asyncio.Lock()
        async with self._lock:
            return await self._step()

    async def _step(self) -> int:
        if not self._seeded:
            await asyncio.to_thread(self.seed)
            boot, self._boot = self._boot, []
            for kind, body in boot:
                await self._push(kind, body)
            if self.gateway_list is None:   # nothing to check against: chats with open approvals are re-reported now
                for sid in {r["session"] for r in self.open.values() if r["ask"]["kind"] == "approval"}:
                    self._touch(sid)
        rows = await asyncio.to_thread(self._rows, self._rowid)
        sessions: set[str] = set()
        events: list[tuple[str, dict[str, Any]]] = []
        frames: list[tuple[str, dict[str, Any]]] = []
        for rowid, session, name, raw, at in rows:
            self._rowid = max(self._rowid, int(rowid))
            try:
                payload = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(payload, dict):
                continue
            session, name = str(session), str(name)
            if relayed(name, payload):
                frames.append((session, {"type": name, **payload}))
            got = self.ingest(session, name, payload, float(at or 0))
            if got:
                sessions.add(session)
                events.extend(got)
        for session, ev in coalesce(frames):
            await self.frame(session, ev)
        for kind, body in events:
            await self._push(kind, body)
        for sid in sessions:
            self._touch(sid)
        return len(rows)

    async def settle(self, session: str, name: str, payload: dict[str, Any]) -> None:
        """Fold a settle the sidecar itself decided (an ask the gateway no longer waits on) at once."""
        for kind, body in self.ingest(session, name, payload):
            await self._push(kind, body)
        self._touch(session)

    async def _push(self, kind: str, body: dict[str, Any]) -> None:
        if kind == "swarm_ask":
            body = {**body, "ask": fit_ask(body["ask"])}
        rid = str(body.get("requestId") or body.get("ask", {}).get("request_id") or "")
        log.info("asks: %s %s", kind, rid)
        if self.deliver is not None:
            self.enqueue(kind, body, rid)
            return
        if self.push is None:
            return
        try:
            await self.push(kind, body)
        except Exception:  # noqa: BLE001 - control down: the ask stays in GET asks and the chat's state
            log.info("asks: %s not delivered to control", kind)

    # ------------------------------------------------------------------ outbox (reliable swarm_ask / swarm_ask_done)
    def enqueue(self, kind: str, body: dict[str, Any], rid: str) -> None:
        self._load()
        if kind == "swarm_ask_done":
            self.outbox.pop(f"swarm_ask:{rid}", None)   # control drops a late ask of a settled request anyway
        self.outbox[f"{kind}:{rid}"] = {"kind": kind, "body": body, "attempts": 0, "next_at": 0.0, "added": self.now()}
        while len(self.outbox) > OUTBOX_MAX:
            self.outbox.pop(next(iter(self.outbox)))
        if self._on_disk:   # control is unreachable right now: keep the disk copy in step
            self._save()
        if self._kick is not None:
            self._kick.set()

    def _load(self) -> None:
        """Undelivered events a previous process left (read once)."""
        if self._loaded:
            return
        self._loaded = True
        try:
            rows = json.loads(self.outbox_path.read_text())
            self._on_disk = True
        except (OSError, ValueError):
            return
        for r in rows if isinstance(rows, list) else []:
            if isinstance(r, dict) and r.get("kind") in ("swarm_ask", "swarm_ask_done") and isinstance(r.get("body"), dict):
                rid = str(r["body"].get("requestId") or r["body"].get("ask", {}).get("request_id") or "")
                self.outbox.setdefault(f"{r['kind']}:{rid}", {"kind": r["kind"], "body": r["body"], "attempts": 0,
                                                              "next_at": 0.0, "added": float(r.get("added") or self.now())})

    def _save(self) -> None:
        """Only undelivered events are on disk; an empty outbox has no file (the happy path writes nothing)."""
        try:
            if not self.outbox:
                self.outbox_path.unlink(missing_ok=True)
                self._on_disk = False
                return
            self.outbox_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.outbox_path.with_suffix(".tmp")
            tmp.write_text(json.dumps([{"kind": e["kind"], "body": e["body"], "added": e["added"]}
                                       for e in self.outbox.values()], default=str))
            tmp.replace(self.outbox_path)
            self._on_disk = True
        except OSError:
            log.debug("asks: outbox not saved", exc_info=True)

    async def flush(self) -> int:
        """Deliver what is due, oldest first; stops at the first failure (control is down: back off). Returns delivered."""
        self._load()
        if self.deliver is None or not self.outbox:
            return 0
        now, wall, sent, failed, dirty = time.monotonic(), self.now(), 0, False, False
        for key, e in list(self.outbox.items()):
            if wall - e["added"] > OUTBOX_KEEP_S:
                self.outbox.pop(key, None)
                dirty = True
                continue
            if failed or e["next_at"] > now:
                continue
            try:
                status = int(await self.deliver(e["kind"], e["body"]) or 0)
            except Exception:  # noqa: BLE001
                status = 0
            if 200 <= status < 300 or (400 <= status < 500 and status not in (401, 408, 425, 429)):
                if status >= 300:
                    log.warning("asks: control refused %s (%s); dropped", e["kind"], status)
                self.outbox.pop(key, None)
                sent += status < 300
                dirty = dirty or e["attempts"] > 0 or self._on_disk
                continue
            failed = True
            e["attempts"] += 1
            e["next_at"] = now + BACKOFF_S[min(e["attempts"], len(BACKOFF_S)) - 1]
            dirty = True
        if failed:   # everything waits for the same back-off (no hammering a control that is down)
            first = min((e["next_at"] for e in self.outbox.values() if e["attempts"]), default=now)
            for e in self.outbox.values():
                e["next_at"] = max(e["next_at"], first)
        if dirty:
            self._save()
        return sent

    async def outbox_loop(self) -> None:
        """Wakes on a new event or when a back-off ends; an empty outbox sleeps until kicked (no wake-ups)."""
        self._kick = asyncio.Event()
        self._load()
        while True:
            self._kick.clear()
            try:
                await self.flush()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001
                log.exception("asks: outbox flush failed")
            due = [e["next_at"] for e in self.outbox.values()]
            wait = max(0.05, min(due) - time.monotonic()) if due else None
            try:
                await asyncio.wait_for(self._kick.wait(), timeout=wait)
            except asyncio.TimeoutError:
                pass

    # ------------------------------------------------------------------ screens stop showing a card
    def seen(self, request_ids: list[str]) -> None:
        """A screen shows these helper approvals (the answer timer's hold pings). Once no ping came for
        ``REPOST_AFTER_S`` and the ask is still open, ``swarm_ask`` is re-posted once (control may push then)."""
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        now = time.monotonic()
        for rid in request_ids:
            if rid in self.open and rid not in self._reposted:
                self._seen[rid] = now
                loop.call_later(REPOST_AFTER_S, self._unseen, rid)

    def _unseen(self, rid: str) -> None:
        rec = self.open.get(rid)
        last = self._seen.get(rid)
        if rec is None or last is None or rid in self._reposted or rec.get("held") \
                or time.monotonic() - last < REPOST_AFTER_S - 0.05:
            return
        self._reposted.add(rid)
        asyncio.get_running_loop().create_task(self._push("swarm_ask", {"sessionId": rec["session"], "ask": rec["ask"]}))

    def _touch(self, session: str) -> None:
        if self.touch is not None:
            try:
                self.touch(session)
            except Exception:  # noqa: BLE001
                pass

    async def frame(self, session: str, event: dict[str, Any]) -> bool:
        """One ``swarm.event`` frame to the edge (journal tail and the gateway's ``POST /swarm/event``)."""
        if self.send_frame is None or not session or not isinstance(event, dict) or not event.get("type"):
            return False
        if not self._take(str(event.get("type"))):
            self.frames_dropped += 1
            if self.frames_dropped in (1, 10, 100) or self.frames_dropped % 1000 == 0:
                log.warning("asks: %d swarm.event frames dropped (over %s/s)", self.frames_dropped, FRAME_RATE)
            return False
        ev = clip_event(event)
        if ev is None:
            log.debug("asks: %s event too big for a frame", event.get("type"))
            return False
        try:
            res = self.send_frame({"t": "event", "kind": "swarm.event", "body": {"sessionId": session, "event": ev}})
            if asyncio.iscoroutine(res):
                res = await res
        except Exception:  # noqa: BLE001 - no tunnel right now: the chat stream / snapshot still carry it
            return False
        self.frames_sent += 1
        return res is not False

    def _take(self, kind: str) -> bool:
        """Token bucket under the edge's per-person limit. Helper approvals always go (they also ride swarm_ask)."""
        now = time.monotonic()
        self._tokens = min(FRAME_BURST, self._tokens + (now - self._refill) * FRAME_RATE)
        self._refill = now
        if self._tokens >= 1:
            self._tokens -= 1
            return True
        return kind.startswith("approval.")

    async def loop(self) -> None:
        if self.deliver is not None:
            asyncio.get_running_loop().create_task(self.outbox_loop())
        while True:
            n = 0
            try:
                n = await self.step() if (not self._seeded or self.gate.due()) else 0
                await self.reconcile_open()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001
                log.exception("asks: step failed")
            wait = self._next_check_in()   # None: no open approval, the journal gate alone wakes the loop
            if wait is None:
                await self.gate.sleep(0.25, busy=n >= READ_BATCH)
                continue
            due = asyncio.Event()           # the next gateway check wakes the gate's wait (no cancelled waits left behind)
            timer = asyncio.get_running_loop().call_later(max(0.25, wait), due.set)
            try:
                await self.gate.sleep(0.25, busy=n >= READ_BATCH, also=due)
            finally:
                timer.cancel()

    # ------------------------------------------------------------------ views
    def _with_timer(self, ask: dict[str, Any]) -> dict[str, Any]:
        if self.timer is None or ask.get("kind") != "approval":
            return dict(ask)
        try:
            return {**ask, "timer_ends_at": self.timer.timer_ends_at(ask["request_id"])}
        except Exception:  # noqa: BLE001
            return dict(ask)

    def asks(self, session: str | None = None) -> list[dict[str, Any]]:
        """Open asks (all chats, or one root chat), oldest first. Approvals held at start (not confirmed by the gateway
        yet) are not open for anyone."""
        recs = sorted(self.open.values(), key=lambda r: r["at"])
        return [self._with_timer(r["ask"]) for r in recs
                if (session is None or r["session"] == session) and not r.get("held")]

    def approvals_of(self, session: str) -> list[dict[str, Any]]:
        return [a for a in self.asks(session) if a["kind"] == "approval"]

    def has_open(self, session: str) -> bool:
        return any(r["session"] == session and r["ask"]["kind"] == "approval" and not r.get("held")
                   for r in self.open.values())

    def cards(self, session: str | None = None) -> list[dict[str, Any]]:
        """The open helper approval cards (journal payloads) of a chat: ``/state`` ``pendingApprovals``."""
        return [r["card"] for r in sorted(self.open.values(), key=lambda r: r["at"])
                if r["ask"]["kind"] == "approval" and not r.get("held") and (session is None or r["session"] == session)]

    def timer_cards(self) -> list[tuple[str, dict[str, Any]]]:
        """``[(root chat, card)]`` for the answer timer (its helper scan): only asks the gateway itself listed (a card
        that exists only in the journal is never decided by the clock or Auto; review-instance #0)."""
        checked = self.gateway_list is not None
        return [(r["session"], r["card"]) for r in self.open.values()
                if r["ask"]["kind"] == "approval" and not r.get("held") and (not checked or r.get("live") is True)]

    def snapshot_row(self, ask: dict[str, Any], *, stale: bool = False) -> dict[str, Any]:
        """An ask in the snapshot's ``approvals[]`` shape (protocol ``SwarmApproval``)."""
        row = {"request_id": ask["request_id"], "command": ask.get("command"), "description": ask.get("description"),
               "pattern_key": ask.get("pattern_key"), "member_id": ask.get("member_id"), "goal": ask.get("goal"),
               "node": ask.get("node"), "swarm_run_id": ask.get("swarm_run_id"),
               "child_session_id": ask.get("child_session_id"), "path": ask.get("path"), "depth": ask.get("depth"),
               "parent_id": ask.get("parent_id"), "chat_run_id": ask.get("chat_run_id"), "generation": ask.get("generation"),
               "sensitive": bool(ask.get("sensitive")), "what": ask.get("what"), "choices": ask.get("choices"),
               "timer_ends_at": ask.get("timer_ends_at")}
        if stale:
            row["stale"] = True
        return row

    # ------------------------------------------------------------------ keeping it true (the gateway's own list)
    def _approval_roots(self) -> set[str]:
        return {r["session"] for r in self.open.values() if r["ask"]["kind"] == "approval"}

    def due_check(self, session: str) -> bool:
        """Is a gateway check due for this chat (it has open or held approvals and its next check time came)?"""
        if session not in self._approval_roots():
            return False
        return self.now() >= self._next.get(session, 0.0)

    def _next_check_in(self) -> float | None:
        """Seconds until the next chat's check is due; None when no approval is open (nothing to wake for)."""
        if self.gateway_list is None:
            return None
        roots = self._approval_roots()
        if not roots:
            return None
        return max(0.0, min(self._next.get(r, 0.0) for r in roots) - self.now())

    async def reconcile_open(self) -> None:
        """Check every chat whose check is due (the loop, right after reading the journal)."""
        if self.gateway_list is None:
            return
        for root in sorted(self._approval_roots()):
            if self.due_check(root):
                try:
                    await self.reconcile_chat(root)
                except asyncio.CancelledError:
                    raise
                except Exception:  # noqa: BLE001
                    log.exception("asks: reconcile of %s failed", root[:12])

    async def reconcile_chat(self, root: str) -> bool:
        """Check this chat's approvals against the gateway's own list, when due. Listed ones are confirmed (the timer may
        act on them; one held at start is sent to control now and its chat re-reported); ones it no longer lists (it
        restarted) are expired everywhere once ``GONE_GRACE_S`` old. False when the gateway did not answer (snapshot
        rows say ``stale``); the next try backs off."""
        if self.gateway_list is None:
            return True
        if self._rlock is None:
            self._rlock = asyncio.Lock()
        async with self._rlock:
            if not self.due_check(root):
                return not self._fails.get(root)
            try:
                live = await self.gateway_list(root)
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001
                live = None
            now = self.now()
            if live is None:
                n = self._fails[root] = self._fails.get(root, 0) + 1
                self._next[root] = now + min(RECONCILE_S, RETRY_S * 2 ** (n - 1))
                return False
            self._fails.pop(root, None)
            ids = {str(a.get("request_id")) for a in live if isinstance(a, dict) and a.get("request_id")}
            gone, confirmed = [], []
            for rid, rec in list(self.open.items()):
                if rec["session"] != root or rec["ask"]["kind"] != "approval":
                    continue
                if rid in ids:
                    rec["live"] = True
                    if rec.pop("held", False):
                        confirmed.append(rec)
                elif now - float(rec["at"] or 0) >= GONE_GRACE_S:
                    gone.append(rec)
                elif rec.get("live") is not True:
                    rec["live"] = False
            for rec in gone:
                await self._expire(rec, "gone")
            for rec in sorted(confirmed, key=lambda r: r["at"]):
                await self._push("swarm_ask", {"sessionId": rec["session"], "ask": rec["ask"]})
            if confirmed:
                self._touch(root)
            unsure = any(r["session"] == root and r["ask"]["kind"] == "approval" and r.get("live") is not True
                         for r in self.open.values())
            self._next[root] = now + (RETRY_S if unsure else RECONCILE_S)
            return True

    async def expire(self, request_id: str, reason: str = "gone") -> bool:
        """An open approval the gateway says nobody waits on any more: expired on every screen now."""
        rec = self.open.get(str(request_id))
        if rec is None or rec["ask"]["kind"] != "approval":
            return False
        await self._expire(rec, reason)
        return True

    def check_soon(self, request_id: str) -> str | None:
        """Make this ask's chat due for a gateway check now; returns that chat (None: the ask is not open)."""
        rec = self.open.get(str(request_id))
        if rec is None:
            return None
        if not self._fails.get(rec["session"]):
            self._next[rec["session"]] = 0.0
        return rec["session"]

    async def _expire(self, rec: dict[str, Any], reason: str) -> None:
        ask, card, root = rec["ask"], rec["card"], rec["session"]
        body = {"request_id": ask["request_id"], "run_id": card.get("run_id"), "reason": reason,
                "swarm": {"run_id": ask.get("swarm_run_id"), "member_id": ask.get("member_id")}}
        if self.store is not None:
            try:
                await asyncio.to_thread(self.store.emit, root, "approval.expired", body, force=True)
            except Exception:  # noqa: BLE001 - the book and control still hear it below
                log.warning("asks: approval.expired for %s not journaled", ask["request_id"][:12], exc_info=True)
        await self.settle(root, "approval.expired", body)   # off the book now (the journal copy then no-ops)

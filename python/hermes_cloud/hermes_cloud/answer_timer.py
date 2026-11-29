"""The answer timer: a card that waits on the person is answered for them after N seconds (default 20).

Owner request (2026-11-08): every interruption the person has to answer gets a 20 s countdown; with no answer Vixi goes on
with the recommendation (approvals: allow once; a helper's question: its recommended option, else the first one). The
countdown stops while the person is reading.

Where the deadline lives: HERE, in the sidecar, so it also runs when no device is open (the owner wants Vixi to go on
while he is away). Clients only show it and send "hold" pings while the person is reading the card
(``POST /hermes-cloud/sessions/:id/answer-timer {"hold": true, "ids"?, "mode"?}``); each ping keeps the clock still for
``HOLD_S`` seconds, then it runs again. A hidden tab or a closed app sends no pings, so the clock runs.

What it answers (every tick, ~1 s):
* approval cards of a chat's live run (events journal, patch p04), through the gateway's own approval route with
  ``X-Vixi-Via: timer`` + ``X-Vixi-After: <s>``: p04 journals ``approval.responded {via: "timer", after_s}``, so every
  device's card reads "Approved automatically after 20 s" (the auditable record);
* helpers' ``ask_user`` questions (swarm store): answered with the recommended option and ``meta.via = "timer"``;
* helpers' approval asks (the sidecar's ask book, read from the events journal; SWARM.md §14.1): answered on the
  helper's own queue, journaled ``via: "timer"``. Their clock is the other way round: it counts ONLY while a screen
  shows the card, i.e. a hold ping with ``mode: "seen"`` from any view that renders it (the root chat or the helper's
  own chat) keeps it counting for ``HOLD_S``. A hold WITHOUT ``mode`` (every client before §14.1, which shows the card
  as "Paused" while it pings) keeps its old meaning: pause. It never starts or advances a helper's clock and pauses one
  a seen ping started, so an ask that only gets those holds never runs by the clock (review-instance #1). An ask nobody
  has on screen never runs by the clock either: it waits, the person gets a push (``swarm_ask``), and silence until
  ``approvals.timeout`` denies it (2026-11-19 root cause: an unseen helper ask was allowed after 20 s). Only asks the
  gateway itself lists reach this timer (the ask book's reconcile), and the gateway re-checks floors / Auto on its own
  queue entry before it resolves (``delegation_ext.unattended_refusal``): a refusal leaves the card waiting.

Floors (``modes.timer_floor``): writes to agent-instruction files (AGENTS.md, CLAUDE.md, SOUL.md, .cursorrules: upstream's
always-ask guard), money (paid tools past their limit, paying / buying), org policy cards, guardian-denied cards, typing
passwords and irreversible deletes outside scratch locations are NEVER allowed by the clock: they keep waiting for the
person and the card says so ("Waits for you"). Payments confirmed on the device are not approval cards.

Auto chats (owner policy 2026-11-09, QA-015): every card an Auto chat runs (``modes.card_auto_runs``: everything but an
org policy card, a write to an agent-instruction file, or a key the user turned off in Settings → Auto mode) is answered at once (0 s, no floor, holds and the
chat's timer switch do not apply), journaled ``via: "auto"`` ("Allowed by Auto"). The rest follows the clock as above.

Settings (``.hermes-cloud/answer_timer.json``, this instance = one person): ``{enabled, seconds}`` plus per-chat overrides.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable

from . import signed_state
from .hermes_plugin import modes

log = logging.getLogger("hermes_cloud.answer_timer")

DEFAULT_S = 20
MIN_S, MAX_S = 5, 600
HOLD_S = 5.0          # one hold ping keeps the clock still this long (clients ping every ~2 s while the person reads)
TICK_S = 1.0
HELPER_SCAN_S = 4.0   # helpers' approval asks need a gateway round trip: looked at less often
OPEN_ANSWER = "(No answer in time: go on with your best assumption and say which one you made.)"


# ---------------------------------------------------------------------------------------------------- the clock
@dataclass
class Countdown:
    """``seconds`` that only run while nobody holds them. ``hold(now)`` stops the clock until ``now + HOLD_S``."""
    seconds: float
    start: float
    deadline: float = 0.0
    held_until: float = 0.0
    last: float = 0.0

    def __post_init__(self) -> None:
        self.deadline = self.deadline or self.start + self.seconds
        self.last = self.last or self.start

    def _advance(self, now: float) -> None:
        paused = min(now, self.held_until) - self.last
        if paused > 0:
            self.deadline += paused
        self.last = max(self.last, now)

    def hold(self, now: float, for_s: float = HOLD_S) -> None:
        self._advance(now)
        self.held_until = max(self.held_until, now + for_s)

    def paused(self, now: float) -> bool:
        return now < self.held_until

    def remaining(self, now: float) -> float:
        self._advance(now)
        return max(0.0, self.deadline - now)

    def expired(self, now: float) -> bool:
        return not self.paused(now) and self.remaining(now) <= 0

    def retry_after(self, now: float, s: float) -> None:
        """An answer was refused: try again in ``s``."""
        self.hold(now, s)


@dataclass
class SeenCountdown(Countdown):
    """A helper's approval (§14.1): ``seconds`` that run only while a screen shows the card. ``seen(now)`` = a screen
    shows it (``mode: "seen"``): it counts until ``now + HOLD_S``. ``hold(now)`` = a legacy hold: paused until
    ``now + HOLD_S``, which wins over seen. Unseen time never counts, so an ask nobody saw is never decided."""
    seen_until: float = 0.0
    not_before: float = 0.0

    def _advance(self, now: float) -> None:
        if now <= self.last:
            return
        # counted = (last, now] while seen (before seen_until) and not held (from held_until on)
        counted = max(0.0, min(now, self.seen_until) - max(self.last, self.held_until))
        self.deadline += (now - self.last) - counted
        self.last = now

    def seen(self, now: float, for_s: float = HOLD_S) -> None:
        self._advance(now)
        self.seen_until = max(self.seen_until, now + for_s)

    def paused(self, now: float) -> bool:
        return now >= self.seen_until or now < self.held_until

    def expired(self, now: float) -> bool:
        # only seen time moves it, so reaching 0 means it was on screen that long
        return now >= self.not_before and self.remaining(now) <= 0

    def retry_after(self, now: float, s: float) -> None:
        self.not_before = now + s


# ---------------------------------------------------------------------------------------------------- settings
def clamp_seconds(v: Any) -> int:
    try:
        n = int(v)
    except (TypeError, ValueError):
        raise ValueError(f"seconds must be a whole number between {MIN_S} and {MAX_S}") from None
    if not MIN_S <= n <= MAX_S:
        raise ValueError(f"seconds must be between {MIN_S} and {MAX_S}")
    return n


class TimerSettings:
    """``{"enabled": bool, "seconds": int, "sessions": {sid: {"enabled"?: bool, "seconds"?: int}}}`` on disk."""

    def __init__(self, path: Path | None, key: str = "") -> None:
        self.path = path
        self.key = key  # signs the file (signed_state.py): the model's terminal cannot write timer settings
        self.data: dict[str, Any] = {"enabled": True, "seconds": DEFAULT_S, "sessions": {}}
        try:
            d = signed_state.loads(path.read_text(encoding="utf-8"), key, "answer_timer") if path and path.exists() else {}
        except (OSError, ValueError):
            d = {}
        if isinstance(d, dict):
            if isinstance(d.get("enabled"), bool):
                self.data["enabled"] = d["enabled"]
            try:
                self.data["seconds"] = clamp_seconds(d.get("seconds", DEFAULT_S))
            except ValueError:
                pass
            if isinstance(d.get("sessions"), dict):
                self.data["sessions"] = {str(k): v for k, v in d["sessions"].items() if isinstance(v, dict)}

    def _save(self) -> None:
        if not self.path:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(signed_state.dumps(self.data, self.key, "answer_timer"), encoding="utf-8")
        os.chmod(tmp, 0o600)
        tmp.replace(self.path)

    def effective(self, session: str | None) -> dict[str, Any]:
        """``{enabled, seconds, sessionEnabled, sessionSeconds}``: the chat's own choice wins over the default."""
        own = self.data["sessions"].get(session or "", {}) if session else {}
        se = own.get("enabled") if isinstance(own.get("enabled"), bool) else None
        ss = own.get("seconds") if isinstance(own.get("seconds"), int) else None
        return {"enabled": self.data["enabled"] if se is None else se, "seconds": ss or self.data["seconds"],
                "defaultEnabled": self.data["enabled"], "defaultSeconds": self.data["seconds"],
                "sessionEnabled": se, "sessionSeconds": ss}

    def update(self, body: Any, session: str | None = None) -> dict[str, Any]:
        """``{enabled?: bool|null, seconds?: int|null}``; on a chat, null clears its own choice (follow the default)."""
        if not isinstance(body, dict):
            raise ValueError("expected an object")
        target = self.data if session is None else dict(self.data["sessions"].get(session, {}))
        if "enabled" in body:
            v = body["enabled"]
            if v is None and session is not None:
                target.pop("enabled", None)
            elif isinstance(v, bool):
                target["enabled"] = v
            else:
                raise ValueError("enabled must be true or false")
        if "seconds" in body:
            v = body["seconds"]
            if v is None and session is not None:
                target.pop("seconds", None)
            else:
                target["seconds"] = clamp_seconds(v)
        if session is not None:
            if target:
                self.data["sessions"][session] = target
            else:
                self.data["sessions"].pop(session, None)
            while len(self.data["sessions"]) > 2000:
                self.data["sessions"].pop(next(iter(self.data["sessions"])))
        self._save()
        return self.effective(session)


# ---------------------------------------------------------------------------------------------------- the timers
UNATTENDED_PREFIX = modes.UNATTENDED_PREFIX   # automation runs (control creates the session id): no person is watching them


def _refusal(res: Any) -> str | None:
    """The gateway refused a timer / Auto answer: the floor it found, else None. A helper's ask answers
    ``(409, {"error": {"code": "refused", "reason"}})`` (``SwarmHTTP.approve``); a root card's route answers
    ``(409, "refused", reason)`` (``agent._answer_by_auto``, patch p04 ``vixi_events.approval_refusal``)."""
    if not isinstance(res, tuple) or len(res) < 2 or res[0] != 409:
        return None
    if res[1] == "refused":
        return str((res[2] if len(res) > 2 else "") or "refused")[:40]
    if not isinstance(res[1], dict):
        return None
    err = res[1].get("error")
    if not isinstance(err, dict) or err.get("code") != "refused":
        return None
    return str(err.get("reason") or "refused")[:40]


# The floors the shipped clients know (packages/client ``TimerFloor``, i18n ``app.chat.timer.floor.*``). Anything else
# (a refusal's ``auto`` / ``refused`` / ``unknown``, an automation chat's ``unattended``) goes on the wire as the generic
# "Waits for you": a helper's card with no floor (its clock is stopped), a root card as ``guardian`` (the badge
# "Waits for you"; root cards have no floor-less waiting state in the clients).
CLIENT_FLOORS = frozenset({"instructions", "money", "org", "guardian", "password", "delete"})
# Refusals that can pass on a later try: the gateway's mode cache had not caught up with a switch to Auto yet ("auto"),
# or it could not read its own entry ("unknown"). Retried REFUSAL_RETRIES times, then the card waits for the person
# until the chat's mode changes (a new verdict re-evaluates it).
RETRY_REFUSALS = frozenset({"auto", "unknown"})
REFUSAL_RETRIES = 3
_REMEMBER = 4000   # request ids whose first card / floor the timer remembers (a key that leaves and comes back)


def wire_floor(kind: str, floor: str | None) -> str | None:
    if floor is None or floor in CLIENT_FLOORS:
        return floor
    return None if kind == "helper_approval" else "guardian"


def is_unattended(session: str | None) -> bool:
    """An automation run in Manual / Smart waits at ``needs_input`` until a person answers: the clock never does (QA-024)."""
    return str(session or "").startswith(UNATTENDED_PREFIX)


Pending = Callable[[str], list[dict[str, Any]]]                      # session -> open approval cards (journal)
Waiting = Callable[[], list[str]]                                    # sessions whose run waits for an approval
AnswerCard = Callable[[dict[str, Any], int], Awaitable[Any]]          # (card, after_s) -> status or (status, code)


@dataclass
class _Item:
    kind: str                 # approval | question | helper_approval
    session: str
    clock: Countdown
    card: dict[str, Any] = field(default_factory=dict)
    floor: str | None = None
    choice: str | None = None  # question: the option the clock picks
    done: bool = False
    forced: bool = False       # a cost choice (QA-023): its own 20 s, runs even with the timer switched off, never Auto-skipped
    auto: bool = False         # an Auto chat runs it: answered at once, as Auto
    refused: bool = False      # the gateway refused a timer / Auto answer (its own entry has a floor): waits for the person
    why: str | None = None     # the gateway's refusal reason
    verdict: bool = False      # the sidecar's Auto verdict when it was refused: a different verdict (a mode change) re-evaluates
    retries: int = 0           # retryable refusals ("auto", "unknown") so far


def _chats_of(card: dict[str, Any]) -> set[str]:
    """The helper chats that render this helper's card (the asker's own chat; §14.1)."""
    sw = card.get("swarm") if isinstance(card.get("swarm"), dict) else {}
    return {str(x) for x in (sw.get("child_session_id"), card.get("child_session_id")) if x}


class AnswerTimers:
    def __init__(self, settings: TimerSettings, *, waiting: Waiting, pending: Pending, answer_card: AnswerCard,
                 store: Any = None, helper_approvals: Callable[[str], Awaitable[list[dict[str, Any]]]] | None = None,
                 answer_helper: Callable[[str, str, int], Awaitable[Any]] | None = None,
                 auto_allow: Callable[[str], list[str] | None] | None = None,
                 answer_auto: Callable[[dict[str, Any]], Awaitable[Any]] | None = None,
                 helper_asks: Callable[[], list[tuple[str, dict[str, Any]]]] | None = None,
                 clock: Callable[[], float] = time.monotonic, gate: Any = None,
                 wall: Callable[[], float] = time.time) -> None:
        """``gate``: a FileGate over the files cards come from (events journal, swarm.db); with nothing tracked the 1 s
        tick scans only when it opens. ``auto_allow(session)``: the Auto allow-list when that chat is on Auto, else None. ``answer_auto(card)``: allow it
        once as Auto (``via: "auto"``)."""
        self.settings = settings
        self.waiting, self.pending, self.answer_card = waiting, pending, answer_card
        self.auto_allow, self.answer_auto = auto_allow, answer_auto
        self.store, self.helper_approvals, self.answer_helper = store, helper_approvals, answer_helper
        # ``helper_asks()`` -> [(root chat, approval.request payload with swarm{})]: the sidecar's ask book (in memory,
        # no gateway round trip). Without it the old 4 s control-channel scan (``helper_approvals``) is used.
        self.helper_asks = helper_asks
        # on_seen([request ids]): a screen shows these helper approvals (each hold ping); the ask book re-posts swarm_ask
        # once the pings stop (§14.2)
        self.on_seen: Callable[[list[str]], None] | None = None
        self.now, self.wall = clock, wall
        self.items: dict[str, _Item] = {}     # "a:<request_id>" | "q:<message id>" | "h:<request_id>"
        # An approval's FIRST card and its floor, per key, also after the item went away: a later journal row with the same
        # request id (the model's terminal can write that file) never replaces the card or clears its floor
        # (review-instance-fixes #0). The gateway re-checks every timer / Auto answer on its own entry anyway.
        self._first: dict[str, tuple[dict[str, Any], str | None]] = {}
        self._last_helper_scan = 0.0
        self.gate = gate

    # ----- discovery
    def _auto_runs(self, kind: str, session: str, card: dict[str, Any]) -> bool:
        """An approval in an Auto chat that Auto runs: answered at once."""
        if kind == "question" or self.auto_allow is None:
            return False
        try:
            allow = self.auto_allow(session)
            return allow is not None and modes.card_auto_runs(card, allow)
        except Exception:  # noqa: BLE001 - cannot tell: the clock decides as usual
            return False

    def _first_card(self, key: str, kind: str, session: str, card: dict[str, Any]) -> tuple[dict[str, Any], str | None]:
        """The card and floor this approval had when the timer first saw it (kept for the key's whole life)."""
        first = self._first.get(key)
        if first is None:
            floor = "unattended" if is_unattended(session) else modes.timer_floor(card)
            first = self._first[key] = (card, floor)
            while len(self._first) > _REMEMBER:
                self._first.pop(next(iter(self._first)))
        return first

    def _track(self, key: str, kind: str, session: str, card: dict[str, Any], *, choice: str | None = None) -> _Item:
        it = self.items.get(key)
        first_floor: str | None = None
        if kind != "question":
            card, first_floor = self._first_card(key, kind, session, card)
        auto = self._auto_runs(kind, session, card)
        if it is None or (not it.done and it.auto != auto and not it.refused) or (
                not it.done and it.refused and it.why in RETRY_REFUSALS and auto != it.verdict):
            # new, or the chat changed to / from Auto (also for a card refused only because of the mode)
            secs = 0 if auto else self.settings.effective(session)["seconds"]
            forced = False
            meta = card.get("meta") if kind == "question" and isinstance(card.get("meta"), dict) else {}
            own = meta.get("timer_s")
            if meta.get("choice") and isinstance(own, (int, float)) and not isinstance(own, bool):
                secs, forced = max(MIN_S, min(int(own), MAX_S)), True   # Smart/Full team: always its own 20 s default
            floor = None if auto or kind == "question" else first_floor
            clock = SeenCountdown(secs, self.now()) if kind == "helper_approval" and not auto else Countdown(secs, self.now())
            it = self.items[key] = _Item(kind, session, clock, card, floor, choice, forced=forced, auto=auto)
        elif kind == "question":
            it.card = card
        return it

    def _scan_approvals(self) -> set[str]:
        seen: set[str] = set()
        for session in self.waiting():
            for card in self.pending(session):
                rid = card.get("request_id")
                # A helper's card in the root run's journal is the helper's (its own queue, the swarm channel): h:
                if not rid or not card.get("run_id") or isinstance(card.get("swarm"), dict):
                    continue
                key = f"a:{rid}"
                seen.add(key)
                self._track(key, "approval", session, card)
        return seen

    def _scan_questions(self) -> set[str]:
        seen: set[str] = set()
        if self.store is None:
            return seen
        try:
            qs = self.store.open_questions()
        except Exception as exc:  # noqa: BLE001 - swarm store busy or absent: next tick
            log.debug("answer timer: questions unavailable: %s", type(exc).__name__)
            return seen
        for q in qs:
            meta = q.get("meta") or {}
            opts = [o for o in (meta.get("options") or []) if isinstance(o, str) and o]
            rec = meta.get("recommended") if meta.get("recommended") in opts else (opts[0] if opts else None)
            key = f"q:{q['id']}"
            seen.add(key)
            self._track(key, "question", str(q.get("root_session_id") or ""), q, choice=rec)
        return seen

    async def _scan_helpers(self) -> set[str] | None:
        """None: not looked at this tick (keep what we track)."""
        if self.helper_asks is not None:
            seen: set[str] = set()
            try:
                asks = list(self.helper_asks())
            except Exception:  # noqa: BLE001
                return None
            for root, card in asks:
                rid = card.get("request_id")
                if not rid:
                    continue
                key = f"h:{rid}"
                seen.add(key)
                self._track(key, "helper_approval", str(root), card)
            return seen
        if self.helper_approvals is None or self.store is None:
            return None
        now = self.now()
        if now - self._last_helper_scan < HELPER_SCAN_S:
            return None
        self._last_helper_scan = now
        seen: set[str] = set()
        try:
            roots = {str(r) for r in await asyncio.to_thread(self._active_roots)}
        except Exception:  # noqa: BLE001
            return None
        for root in roots:
            try:
                cards = await self.helper_approvals(root)
            except Exception:  # noqa: BLE001
                continue
            for card in cards:
                rid = card.get("request_id")
                if not rid:
                    continue
                key = f"h:{rid}"
                seen.add(key)
                self._track(key, "helper_approval", root, card)
        return seen

    def _active_roots(self) -> list[str]:
        rows = self.store.conn().execute("SELECT DISTINCT root_session_id FROM runs WHERE status IN ('running', 'waiting')").fetchall()
        return [r[0] for r in rows if r[0]]

    # ----- the loop
    async def tick(self) -> int:
        """Look for open cards, answer the expired ones. Returns how many were answered."""
        seen = await asyncio.to_thread(self._scan_approvals)
        seen |= await asyncio.to_thread(self._scan_questions)
        helpers = await self._scan_helpers()
        seen |= helpers or set()
        for key in [k for k in self.items if k not in seen and not (k.startswith("h:") and helpers is None)]:
            self.items.pop(key, None)   # answered by someone, or the run ended
        n = 0
        now = self.now()
        for key, it in list(self.items.items()):
            # Auto: no floor and no timer switch; its 0 s clock only waits out the retry pause after a refusal.
            if it.done or not it.clock.expired(now) or (not it.auto and (it.floor or not (it.forced or self.settings.effective(it.session)["enabled"]))):
                continue
            it.done = True
            if await self._answer(key, it):
                n += 1
            elif key in self.items:   # refused for another reason than "already answered": try again shortly
                it.done = False
                it.clock.retry_after(self.now(), 3.0)
        return n

    async def _answer(self, key: str, it: _Item) -> bool:
        if it.auto and not self._auto_runs(it.kind, it.session, it.card):
            return False   # the chat left Auto since the scan (a switch to Manual): the next tick puts it on its clock
        secs = int(round(it.clock.seconds))
        try:
            if it.kind == "approval":
                res = await (self.answer_auto(it.card) if it.auto and self.answer_auto else self.answer_card(it.card, secs))
                status = res[0] if isinstance(res, tuple) else res
                ok = status == 200
                if not ok:
                    self._on_refusal(key, it, _refusal(res))
            elif it.kind == "helper_approval":
                sw = it.card.get("swarm") if isinstance(it.card.get("swarm"), dict) else {}
                run = str(it.card.get("swarm_run_id") or sw.get("run_id") or it.card.get("run_id") or "")
                res = await self._call_helper(run, str(it.card["request_id"]), secs, "auto" if it.auto else "timer")
                ok = bool(res and (res[0] if isinstance(res, tuple) else res) == 200)
                if not ok:
                    self._on_refusal(key, it, _refusal(res))
            else:
                q = it.card
                text = it.choice or OPEN_ANSWER
                await asyncio.to_thread(self.store.answer, q["run_id"], int(q["id"]), text,
                                        meta={"via": "timer", "after_s": secs})
                ok = True
        except Exception as exc:  # noqa: BLE001 - answered elsewhere first, or the gateway is busy: the card stays
            log.info("answer timer: %s %s not answered: %s", it.kind, key[2:10], type(exc).__name__)
            return False
        if ok:
            log.info("answer timer: %s %s in %s answered %s", it.kind, key[2:10], it.session[:8],
                     "by Auto" if it.auto else f"after {secs}s")
        return ok

    def _on_refusal(self, key: str, it: _Item, why: str | None) -> None:
        """The gateway refused this timer / Auto answer on its own entry (``why``; None = not a refusal). A floor it found
        leaves the card waiting for the person. A refusal that can pass later ("auto": its mode cache lags a switch,
        "unknown": a read error) is retried after the tick's pause, a few times; after that it waits too, until the chat's
        mode changes (:meth:`_track` re-evaluates it then)."""
        if not why:
            return
        if why in RETRY_REFUSALS and it.retries < REFUSAL_RETRIES:
            it.retries += 1
            log.info("answer timer: the gateway refused %s %s for now (%s), trying again", it.kind, key[2:10], why)
            return
        it.refused, it.why, it.verdict, it.auto, it.floor = True, why, it.auto, False, why
        log.warning("answer timer: the gateway refused to answer %s %s (%s)", it.kind, key[2:10], why)

    async def _call_helper(self, run_id: str, rid: str, secs: int, via: str) -> Any:
        if self.answer_helper is None:
            return None
        try:
            return await self.answer_helper(run_id, rid, secs, via)   # type: ignore[call-arg]
        except TypeError:   # an answer_helper without ``via`` (older wiring / tests)
            return await self.answer_helper(run_id, rid, secs)

    def _counting(self, it: _Item, now: float) -> bool:
        """The clock of this card is running toward an automatic answer right now."""
        return not (it.done or it.auto or it.floor or it.clock.paused(now)
                    or not (it.forced or self.settings.effective(it.session)["enabled"]))

    def timer_ends_at(self, request_id: str) -> float | None:
        """Epoch s when the clock would decide this helper ask, or None: no clock counts (nobody has the card on screen,
        a floor, Auto, the timer off). The snapshot's ``approvals[].timer_ends_at`` and ``GET asks`` carry it."""
        it = self.items.get(f"h:{request_id}")
        now = self.now()
        if it is None or not self._counting(it, now):
            return None
        return round(self.wall() + it.clock.remaining(now), 3)

    async def loop(self) -> None:
        while True:
            try:
                if self.items or self.gate is None or self.gate.due():
                    await self.tick()
            except Exception:  # noqa: BLE001
                log.exception("answer timer: tick failed")
            if self.gate is None:
                await asyncio.sleep(TICK_S)
            else:
                await self.gate.sleep(TICK_S, busy=bool(self.items))

    # ----- what the clients see / send
    def state(self, session: str) -> dict[str, Any]:
        """Every open card of this chat. A helper's approval also says whether its seen clock runs now (§14.1):
        ``counting`` and, while it does, ``endsAt`` (epoch ms); ``paused`` is true whenever it does not count (clients from
        before §14.1 show "Paused")."""
        now = self.now()
        cards = []
        for key, it in self.items.items():
            mine = it.session == session or (it.kind == "helper_approval" and session in _chats_of(it.card))
            if not mine or it.done or it.auto:   # Auto answers it within a second: no countdown to show
                continue
            row = {"id": key[2:], "kind": it.kind, "remainingMs": int(it.clock.remaining(now) * 1000),
                   "seconds": int(round(it.clock.seconds)), "paused": it.clock.paused(now),
                   "floor": wire_floor(it.kind, it.floor),
                   **({"choice": it.choice} if it.kind == "question" else {}),
                   **({"forced": True} if it.forced else {})}
            if it.kind == "helper_approval":
                counting = self._counting(it, now)
                row["counting"], row["paused"] = counting, not counting
                if counting:
                    row["endsAt"] = int(round((self.wall() + it.clock.remaining(now)) * 1000))
            cards.append(row)
        return {**self.settings.effective(session), "holdMs": int(HOLD_S * 1000), "cards": cards}

    def hold(self, session: str, ids: Any = None, mode: Any = None) -> dict[str, Any]:
        """A screen holds these cards: every open card of this chat (or just ``ids``) keeps still for ``HOLD_S``.

        A helper's approval (§14.1) counts only on ``mode == "seen"`` (the client says the card is on screen now); a hold
        without it is a legacy hold and pauses its clock (review-instance #1). Both tell the ask book a screen holds
        it (re-post / push once the pings stop). The helper's own chat (its child session) pings with its own id."""
        want = {str(x) for x in ids} if isinstance(ids, list) and ids else None
        seen = mode == "seen"
        now = self.now()
        shown: list[str] = []
        for key, it in self.items.items():
            mine = it.session == session or (it.kind == "helper_approval" and session in _chats_of(it.card))
            if mine and not it.auto and (want is None or key[2:] in want):   # Auto never waits for reading
                if it.kind == "helper_approval":
                    if seen and isinstance(it.clock, SeenCountdown):
                        it.clock.seen(now)
                    else:
                        it.clock.hold(now)
                    shown.append(key[2:])
                else:
                    it.clock.hold(now)
        if shown and self.on_seen is not None:
            try:
                self.on_seen(shown)
            except Exception:  # noqa: BLE001
                pass
        return self.state(session)

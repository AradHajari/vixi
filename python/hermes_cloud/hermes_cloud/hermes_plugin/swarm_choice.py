"""Smart team or Full team: the cost choice before multi-agent work on Free and Plus (QA-023, docs/SWARM.md §8a).

Owner policy (2026-11-09): on the Free and the basic paid (Plus) plan, warn before multi-agent work, say it burns many
tokens, give the person 20 s to pick, then default to the cheaper way. The cheaper way is still multi-agent when the
task needs it: the agent sizes the team to the need, never a fixed full team.

How it works (gateway side, before any helper starts; :func:`delegation_ext.prepare` calls :func:`gate`):

* Applies when the person's own plan (``plan_usage.fetch()``, the sidecar's ``PlanUsage``) is in :data:`CAPS` and the
  model use is not an organization's. Pro and org plans: no gate, no card. An unknown plan (no sidecar) never gates.
* One choice per chat turn (not per helper, not per swarm in the turn): the first ``delegate_task`` of the turn creates
  the swarm run (if none), posts an ``ask`` card into the root chat as a run QUESTION (``meta.choice``) and waits;
  parallel calls of the same turn wait for that one answer. The question is an ordinary run question, so it rides on
  everything that already works for them: the same card family, the answer timer (20 s, held while the person reads),
  answering from any device, restore after a refresh, the run's own answer route.
* The answer is ``smart`` or ``full``. Nobody answers (timer, no device open, offline): ``smart``. Stop / Send now
  while waiting: ``smart`` too (the turn is going away anyway).
* ``smart``: at most :data:`CAPS`[plan] helpers for the whole turn, nested helpers included (the lead may use fewer,
  or none); helpers default to the Fast model option; the lead is told the cap and what to do (tool result note).
  ``full``: what the agent planned.
* The choice is persisted on the run (``runs.spec.choice``: mode, cap, used, via) and shows on the run card.

Auto mode does NOT skip the card: Auto accepts approvals, this is a cost choice; with the 20 s default Auto still never
burns tokens silently. A plan change mid-run (an upgrade) lifts the cap on the next helper. Stdlib only.
"""
from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Callable

from . import plan_usage

log = logging.getLogger("hermes_cloud.plugin.swarm_choice")

CAPS = {"free": 3, "plus": 4}            # helpers a Smart team may use in one turn (@hermes/protocol SMART_TEAM_CAP)
SMART, FULL = "smart", "full"
OPTIONS = [SMART, FULL]
TIMER_S = 20
HARD_WAIT_S = 180.0                       # holds while reading can stretch the 20 s; never block the turn past this
POLL_S = 0.4
SMART_TIER = "fast"                       # helpers' model option on a Smart team (model_tiers.py)
KIND = "swarm_mode"                       # meta.choice.kind
MAX_TRACKED = 300
HOLD_TTL_S = 120.0                        # a held place no call settled (no result hook) frees itself

REFUSED_TEXT = ("The person chose the cheaper Smart team and its {cap} helper(s) for this turn are already used. Do the "
                "rest yourself, or combine what is left into the helpers' results. Do not try another way to start "
                "more helpers.")
NOTE_TEXT = ("[Plan choice] The person is on the {plan} plan and chose the cheaper Smart team: use at most {cap} helpers "
            "in this turn ({used} used so far) and delegate only what truly runs in parallel; a single helper, or none, "
            "is fine when one agent can do the work. {dropped}Never try to get around this limit.")


@dataclass
class Choice:
    key: tuple[str, str]
    plan: str = ""
    cap: int = 0
    mode: str | None = None
    via: str | None = None
    used: int = 0
    run_id: str | None = None
    message_id: int | None = None
    dropped: int = 0
    # helpers a delegate_task call took from the cap that have not started yet (call key -> [count, monotonic]); they
    # become `used` as each one starts (started), and what never started goes back (settle): prod QA, refused tasks
    held: dict[str, list[float]] = field(default_factory=dict)
    done: threading.Event = field(default_factory=threading.Event)
    lock: threading.Lock = field(default_factory=threading.Lock)


_LOCK = threading.Lock()
_CHOICES: dict[tuple[str, str], Choice] = {}
_store_fn: Callable[[], Any] | None = None
_abort_fn: Callable[[], Callable[[], bool] | None] | None = None


def reset() -> None:
    with _LOCK:
        _CHOICES.clear()


def set_store(fn: Callable[[], Any] | None) -> None:
    """Tests: the store the card is written to. Default: ``swarm_store.default()``."""
    global _store_fn
    _store_fn = fn


def set_abort(fn: Callable[[], Callable[[], bool] | None] | None) -> None:
    global _abort_fn
    _abort_fn = fn


def _store() -> Any:
    if _store_fn is not None:
        return _store_fn()
    from . import swarm_store
    return swarm_store.default()


def _abort() -> Callable[[], bool] | None:
    if _abort_fn is not None:
        return _abort_fn()
    try:
        from tools.interrupt import is_interrupted  # type: ignore[import-not-found]
        return is_interrupted
    except Exception:  # noqa: BLE001 - outside the gateway
        return None


# ---------------------------------------------------------------------------------------------------- policy
def plan_of(usage: dict[str, Any] | None) -> str | None:
    """The gated plan id (``free``/``plus``), else None: Pro, an organization's model use, or an unknown plan."""
    if not usage or usage.get("scope") == "organization":
        return None
    p = usage.get("plan")
    return p if isinstance(p, str) and p in CAPS else None


def estimate(requested: int, cap: int) -> dict[str, int]:
    """Rough cost in 'normal answers' (the lead plus one answer per helper): what the card says."""
    n = max(1, int(requested))
    return {"fullX": n + 1, "smartX": min(n, cap) + 1}


def _near(usage: dict[str, Any] | None) -> int | None:
    f = (usage or {}).get("fraction")
    if isinstance(f, bool) or not isinstance(f, (int, float)):
        return None
    pct = int(round(float(f) * 100))
    return pct if pct >= plan_usage.WARN_FRACTION * 100 else None


def card_body(plan: str, cap: int, requested: int, near: int | None) -> str:
    """The English fallback text of the question (apps with the strings render their own, translated)."""
    est = estimate(requested, cap)
    text = (f"This will use a lot of your allowance. A full team runs {requested} helpers at once and uses about "
            f"{est['fullX']}x what a normal answer does. A smart team uses only the helpers the task needs "
            f"(up to {cap}) and costs less.")
    if near is not None:
        text += f" You have used {near}% of today's allowance, so the smart team is the safer choice."
    return text


# ---------------------------------------------------------------------------------------------------- the gate
def _key(root: str, turn: str) -> tuple[str, str]:
    return (root, turn or "")


def lookup(root: str, turn: str) -> Choice | None:
    with _LOCK:
        return _CHOICES.get(_key(root, turn))


def _persist(ch: Choice, store: Any) -> None:
    try:
        run = store.ensure_run(ch.key[0], spec={"choice": {"mode": ch.mode, "cap": ch.cap if ch.mode == SMART else None,
                                                           "used": ch.used, "plan": ch.plan, "via": ch.via}})
        ch.run_id = run["id"]
        store.emit_run(run, force=True)
    except Exception:  # noqa: BLE001 - the choice still applies; only the label is lost
        log.debug("swarm choice not persisted", exc_info=True)


def _ask(ch: Choice, requested: int, usage: dict[str, Any] | None, title: str | None, store: Any) -> str:
    """Post the card and wait for the answer; returns ``smart``/``full`` and sets ``ch.via``."""
    near = _near(usage)
    est = estimate(requested, ch.cap)
    run = store.ensure_run(ch.key[0], title=title)
    ch.run_id = run["id"]
    meta = {"options": list(OPTIONS), "recommended": SMART, "timer_s": TIMER_S, "timeout_s": TIMER_S, "goal": "",
            "choice": {"kind": KIND, "plan": ch.plan, "cap": ch.cap, "requested": requested, "nearLimit": near, **est}}
    (msg,) = store.send(run["id"], "root", "user", card_body(ch.plan, ch.cap, requested, near), kind="question", meta=meta,
                        resolve=False)
    ch.message_id = int(msg["id"])
    deadline = time.monotonic() + HARD_WAIT_S
    abort = _abort()
    while True:
        left = deadline - time.monotonic()
        r = store.wait(run["id"], "root", timeout_s=max(0.0, min(left, 5.0)), kind="answer", reply_to=msg["id"],
                       should_abort=abort, member_status=False)
        if r["messages"]:
            got = r["messages"][0]
            via = (got.get("meta") or {}).get("via")
            ch.via = "timer" if via == "timer" else "user"
            return FULL if str(got.get("body") or "").strip().lower() == FULL else SMART
        if r["stopped"] or left <= 0:
            break
    ch.via = "default"   # Stop / Send now / nobody and nothing ticking: the cheaper way
    try:   # expire the card (a late tap gets 409) and tell the person what happened
        with store.tx() as cx:
            cx.execute("UPDATE messages SET read_at=? WHERE id=? AND read_at IS NULL", (time.time(), msg["id"]))
        store.send(run["id"], "root", "user", "No answer in time: Vixi went on with the smart team.", kind="system",
                   reply_to=msg["id"], meta={"expired": True, "via": "default"}, resolve=False)
    except Exception:  # noqa: BLE001
        pass
    late = store.take(run["id"], "root", kind="answer", reply_to=msg["id"])
    if late:
        ch.via = "user"
        return FULL if str(late[0].get("body") or "").strip().lower() == FULL else SMART
    return SMART


def gate(root_session: str, turn: str, requested: int, *, top_level: bool, title: str | None = None,
         usage: dict[str, Any] | None = None) -> Choice | None:
    """The turn's choice, asking first when this is the first multi-agent call of a gated turn. None = no gate
    (Pro, org, unknown plan, or a nested call of a turn that was never gated)."""
    key = _key(root_session, turn)
    with _LOCK:
        ch = _CHOICES.get(key)
    if ch is not None:
        ch.done.wait(HARD_WAIT_S + 30)   # a parallel call of the same turn waits for the one answer
        return ch if ch.mode else None
    if not top_level:
        return None
    usage = usage if usage is not None else plan_usage.fetch(timeout=1.5)
    plan = plan_of(usage)
    if plan is None:
        return None
    with _LOCK:
        ch = _CHOICES.get(key)
        mine = ch is None
        if mine:
            ch = _CHOICES[key] = Choice(key=key, plan=plan, cap=CAPS[plan])
            while len(_CHOICES) > MAX_TRACKED:
                _CHOICES.pop(next(iter(_CHOICES)))
    if not mine:
        ch.done.wait(HARD_WAIT_S + 30)
        return ch if ch.mode else None
    try:
        store = _store()
        ch.mode = _ask(ch, requested, usage, title, store)
    except Exception:  # noqa: BLE001 - no store / card failed: the cheaper way, no card
        log.info("swarm choice card unavailable; defaulting to the smart team", exc_info=True)
        ch.mode, ch.via = SMART, ch.via or "default"
        store = None
    try:
        if store is not None:
            _persist(ch, store)
    finally:
        ch.done.set()
    return ch


# ---------------------------------------------------------------------------------------------------- enforcement
def _held(ch: Choice) -> int:
    """Places held by calls still starting their helpers (``ch.lock`` held); stale holds are dropped."""
    now = time.monotonic()
    for k in [k for k, (_, at) in ch.held.items() if now - at > HOLD_TTL_S]:
        ch.held.pop(k, None)
    return int(sum(n for n, _ in ch.held.values()))


def apply(ch: Choice | None, tasks: list, *, usage: dict[str, Any] | None = None, hold: str | None = None) -> str | None:
    """Enforce the choice on a delegate_task call: trim ``tasks`` in place to the helpers still allowed, give Smart
    helpers the Fast model option. Returns a refusal text when no helper may start, else None.

    ``hold`` (the call's key): the places are only held until the helpers really start (:func:`started` per helper,
    :func:`settle` when the call returned), so tasks the delegation backend then refuses never use up the cap. Without
    it they count at once."""
    if ch is None or ch.mode != SMART:
        return None
    if usage is None:
        usage = plan_usage.fetch(timeout=1.0)
    if usage and plan_of(usage) is None and usage.get("plan") is not None:
        return None   # the plan changed mid-run (upgraded to Pro / joined an organization): no cap any more
    with ch.lock:
        left = max(0, ch.cap - ch.used - _held(ch))
        if left <= 0:
            ch.dropped += len(tasks)
            return REFUSED_TEXT.format(cap=ch.cap)
        if len(tasks) > left:
            ch.dropped += len(tasks) - left
            del tasks[left:]
        if hold:
            n = ch.held.get(hold, [0, 0.0])[0]
            ch.held[hold] = [n + len(tasks), time.monotonic()]
        else:
            ch.used += len(tasks)
        used = ch.used
    for t in tasks:
        if isinstance(t, dict) and not t.get("tier"):
            t["tier"] = SMART_TIER
    if ch.run_id:
        try:
            _persist(ch, _store())
        except Exception:  # noqa: BLE001
            pass
    log.debug("smart team: %s/%s helpers used", used, ch.cap)
    return None


def started(ch: Choice | None, hold: str | None) -> None:
    """One helper of the call ``hold`` really started: it uses its place now."""
    if ch is None or ch.mode != SMART:
        return
    with ch.lock:
        h = ch.held.get(hold or "")
        if h and h[0] > 0:
            h[0] -= 1
        ch.used += 1


def settle(ch: Choice | None, hold: str | None) -> None:
    """The call ``hold`` returned: places it held for helpers that never started (refused tasks, a failed call) go back."""
    if ch is None or not hold:
        return
    with ch.lock:
        if ch.held.pop(hold, None) is None:
            return
    if ch.run_id:
        try:
            _persist(ch, _store())
        except Exception:  # noqa: BLE001
            pass


def note_for(ch: Choice | None) -> str | None:
    """What the lead reads next to a delegate_task result on a Smart team."""
    if ch is None or ch.mode != SMART:
        return None
    dropped = (f"{ch.dropped} requested helper(s) were not started: do that part yourself. " if ch.dropped else "")
    return NOTE_TEXT.format(plan=ch.plan.capitalize(), cap=ch.cap, used=ch.used, dropped=dropped)

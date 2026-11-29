"""QA-023: Smart team or Full team before multi-agent work on Free and Plus (hermes_plugin/swarm_choice.py).

Real swarm store + real answer timer with a fake clock; the gateway side (delegation_ext.prepare) is driven in a thread
because the gate blocks until the card is answered."""
from __future__ import annotations

import asyncio
import threading
import time

import pytest

from hermes_cloud import answer_timer as at
from hermes_cloud.hermes_plugin import client, delegation_ext as dx, plan_usage, swarm_choice as sc, swarm_events
from hermes_cloud.swarm import store as st

FREE = {"plan": "free", "planName": "Free", "scope": "plan", "fraction": 0.1, "reached": False, "policy": "p"}
PLUS = {**FREE, "plan": "plus", "planName": "Plus"}
PRO = {**FREE, "plan": "pro", "planName": "Pro"}
ORG = {**FREE, "plan": "plus", "scope": "organization", "fraction": None}


class Clock:
    t = 1000.0

    def __call__(self) -> float:
        return self.t


@pytest.fixture
def s(tmp_path):
    events: list = []
    store = st.Store(tmp_path / "swarm.db", emitter=swarm_events.Emitter(lambda *a: events.append(a)))
    sc.reset()
    sc.set_store(lambda: store)
    sc.set_abort(None)
    store.events = events
    yield store
    sc.set_store(None)
    sc.set_abort(None)
    sc.reset()


def _gate_in_thread(usage, requested=5, turn="t1", **kw):
    out: dict = {}

    def run():
        out["choice"] = sc.gate("chat1", turn, requested, top_level=True, usage=usage, **kw)
        out["done"] = True

    th = threading.Thread(target=run, daemon=True)
    th.start()
    return th, out


def _wait_card(s, timeout=3.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        qs = s.open_questions()
        if qs:
            return qs[0]
        time.sleep(0.02)
    raise AssertionError("no card was posted")


def _timers(s, clock, **kw):
    return at.AnswerTimers(at.TimerSettings(None), waiting=lambda: [], pending=lambda x: [], answer_card=None,
                           store=s, clock=clock, **kw)


# ------------------------------------------------------------------ who is gated
@pytest.mark.parametrize("usage,plan", [(FREE, "free"), (PLUS, "plus"), (PRO, None), (ORG, None), (None, None), ({}, None)])
def test_only_free_and_plus_are_gated(usage, plan):
    assert sc.plan_of(usage) == plan


def test_pro_org_and_unknown_plan_get_no_card(s):
    for u in (PRO, ORG, None):
        sc.reset()
        assert sc.gate("chat1", "t1", 4, top_level=True, usage=u or {}) is None
    assert s.open_questions() == [] and s.runs_for("chat1") == []


# ------------------------------------------------------------------ the card + the 20 s default
def test_free_gets_a_card_with_two_choices_and_smart_is_the_default_after_20_s(s):
    th, out = _gate_in_thread(FREE, requested=5, title="Compare phones")
    q = _wait_card(s)
    meta = q["meta"]
    assert meta["options"] == ["smart", "full"] and meta["recommended"] == "smart" and meta["timer_s"] == 20
    assert meta["choice"]["kind"] == "swarm_mode" and meta["choice"]["cap"] == 3 and meta["choice"]["requested"] == 5
    assert meta["choice"]["fullX"] == 6 and meta["choice"]["smartX"] == 4 and meta["choice"]["nearLimit"] is None
    assert "model" not in q["body"].lower() and "$" not in q["body"] and "usd" not in q["body"].lower()
    clock = Clock()
    t = _timers(s, clock)
    asyncio.run(t.tick())
    card = t.state("chat1")["cards"][0]
    assert card["seconds"] == 20 and card["choice"] == "smart" and card["forced"] is True
    clock.t += 19
    asyncio.run(t.tick())
    assert th.is_alive()
    clock.t += 2
    asyncio.run(t.tick())
    th.join(3)
    ch = out["choice"]
    assert ch.mode == "smart" and ch.via == "timer" and ch.cap == 3
    run = s.runs_for("chat1")[0]
    assert run["spec"]["choice"] == {"mode": "smart", "cap": 3, "used": 0, "plan": "free", "via": "timer"}
    assert s.run_payload(run)["choice"]["mode"] == "smart"


def test_the_clock_holds_while_reading_and_ignores_the_timer_switch_and_default_seconds(s):
    th, out = _gate_in_thread(PLUS)
    _wait_card(s)
    clock = Clock()
    settings = at.TimerSettings(None)
    settings.update({"enabled": False, "seconds": 300})      # the person turned the timer off: this card still defaults
    t = at.AnswerTimers(settings, waiting=lambda: [], pending=lambda x: [], answer_card=None, store=s, clock=clock)
    asyncio.run(t.tick())
    assert t.state("chat1")["cards"][0]["seconds"] == 20
    t.hold("chat1")
    clock.t += 4
    asyncio.run(t.tick())
    assert th.is_alive()
    clock.t += 30
    asyncio.run(t.tick())
    th.join(3)
    assert out["choice"].mode == "smart" and out["choice"].cap == 4


def test_auto_mode_still_shows_the_card_and_defaults_to_smart(s):
    th, out = _gate_in_thread(FREE)
    _wait_card(s)
    clock = Clock()
    t = _timers(s, clock, auto_allow=lambda sid: ["install", "payments"])    # the chat is on Auto
    asyncio.run(t.tick())
    asyncio.run(t.tick())
    assert th.is_alive() and t.state("chat1")["cards"][0]["seconds"] == 20    # not answered at once
    clock.t += 21
    asyncio.run(t.tick())
    th.join(3)
    assert out["choice"].mode == "smart"


def test_the_person_can_pick_full_team_from_any_device(s):
    th, out = _gate_in_thread(FREE)
    q = _wait_card(s)
    s.answer(q["run_id"], q["id"], "full")        # the run's answer route: any device
    th.join(3)
    ch = out["choice"]
    assert ch.mode == "full" and ch.via == "user"
    tasks = [{"goal": f"g{i}"} for i in range(6)]
    assert sc.apply(ch, tasks) is None and len(tasks) == 6 and all("tier" not in t for t in tasks)
    assert sc.note_for(ch) is None
    with pytest.raises(st.SwarmError) as e:
        s.answer(q["run_id"], q["id"], "smart")   # a second device tapping late
    assert e.value.status == 409


def test_nobody_answers_or_stop_pressed_defaults_to_smart_and_expires_the_card(s):
    stop = {"v": False}
    sc.set_abort(lambda: (lambda: stop["v"]))
    th, out = _gate_in_thread(FREE)
    q = _wait_card(s)
    stop["v"] = True                                  # Stop / Send now while the card is open
    th.join(5)
    assert out["choice"].mode == "smart" and out["choice"].via == "default"
    assert s.open_questions() == []
    with pytest.raises(st.SwarmError):
        s.answer(q["run_id"], q["id"], "full")


def test_near_the_limit_the_card_says_so(s):
    th, _ = _gate_in_thread({**FREE, "fraction": 0.82})
    q = _wait_card(s)
    assert q["meta"]["choice"]["nearLimit"] == 82 and "82%" in q["body"]
    s.answer(q["run_id"], q["id"], "smart")
    th.join(3)


def test_the_card_survives_a_refresh_it_is_an_open_run_question(s):
    th, _ = _gate_in_thread(FREE)
    q = _wait_card(s)
    snap = s.snapshot(q["run_id"])                    # what a reloading device reads
    open_ = [m for m in snap["messages"] if m["kind"] == "question" and not m["read_at"]]
    assert len(open_) == 1 and open_[0]["meta"]["choice"]["kind"] == "swarm_mode"
    s.answer(q["run_id"], q["id"], "smart")
    th.join(3)


# ------------------------------------------------------------------ one card per turn, cap enforcement
def test_parallel_swarms_in_one_turn_share_one_card(s):
    results = []
    ths = [threading.Thread(target=lambda: results.append(sc.gate("chat1", "t1", 3, top_level=True, usage=FREE)), daemon=True)
           for _ in range(3)]
    for th in ths:
        th.start()
    q = _wait_card(s)
    time.sleep(0.3)
    assert len(s.open_questions()) == 1
    s.answer(q["run_id"], q["id"], "smart")
    for th in ths:
        th.join(3)
    assert len(results) == 3 and len({id(r) for r in results}) == 1


def test_smart_team_caps_helpers_for_the_whole_turn_and_uses_the_fast_option(s):
    th, out = _gate_in_thread(FREE)
    q = _wait_card(s)
    s.answer(q["run_id"], q["id"], "smart")
    th.join(3)
    ch = out["choice"]
    first = [{"goal": f"g{i}"} for i in range(5)]
    assert sc.apply(ch, first, usage=FREE) is None
    assert [t["goal"] for t in first] == ["g0", "g1", "g2"] and all(t["tier"] == "fast" for t in first)
    assert ch.used == 3 and ch.dropped == 2
    note = sc.note_for(ch)
    assert "at most 3 helpers" in note and "2 requested helper(s) were not started" in note and "Free" in note
    more = [{"goal": "late"}]
    refusal = sc.apply(ch, more, usage=FREE)       # a nested helper of the lead after the choice: same cap
    assert refusal and "3 helper(s)" in refusal and ch.used == 3
    assert s.runs_for("chat1")[0]["spec"]["choice"]["used"] == 3


def test_a_smart_team_may_be_one_helper_and_keeps_an_explicit_model_option(s):
    th, out = _gate_in_thread(PLUS)
    q = _wait_card(s)
    s.answer(q["run_id"], q["id"], "smart")
    th.join(3)
    one = [{"goal": "only one", "tier": "smart"}]
    assert sc.apply(out["choice"], one, usage=PLUS) is None and one == [{"goal": "only one", "tier": "smart"}]
    four = [{"goal": str(i)} for i in range(6)]
    assert sc.apply(out["choice"], four, usage=PLUS) is None and len(four) == 3     # 4 on Plus, 1 used


def test_an_upgrade_mid_run_lifts_the_cap(s):
    th, out = _gate_in_thread(FREE)
    q = _wait_card(s)
    s.answer(q["run_id"], q["id"], "smart")
    th.join(3)
    tasks = [{"goal": str(i)} for i in range(6)]
    assert sc.apply(out["choice"], tasks, usage=PRO) is None and len(tasks) == 6


def test_a_nested_call_of_a_turn_that_was_never_gated_is_left_alone(s):
    assert sc.gate("chat1", "t9", 2, top_level=False, usage=FREE) is None
    assert s.open_questions() == []


def test_a_broken_store_defaults_to_smart_without_a_card():
    sc.reset()
    sc.set_store(lambda: (_ for _ in ()).throw(RuntimeError("db gone")))
    try:
        ch = sc.gate("chat1", "t1", 3, top_level=True, usage=FREE)
    finally:
        sc.set_store(None)
        sc.reset()
    assert ch.mode == "smart" and ch.via == "default"


# ------------------------------------------------------------------ through delegate_task's prepare
class Agent:
    def __init__(self, sid="chat1", turn="t1"):
        self.session_id, self._delegate_depth, self._current_turn_id = sid, 0, turn
        self._session_messages = []


@pytest.fixture
def gateway(s, monkeypatch):
    dx.reset()
    plan_usage.reset()
    dx.set_store(None)
    box = {"usage": FREE}
    monkeypatch.setattr(client, "call", lambda method, path, body=None, timeout=30.0: (
        (200, {"usage": box["usage"]}) if path == "/usage" else (404, {})))
    yield box
    dx.reset()
    plan_usage.reset()


def test_prepare_refuses_to_start_more_helpers_than_a_smart_team_allows(s, gateway):
    parent = Agent()
    tasks = [{"goal": f"Research {i}"} for i in range(5)]
    out: dict = {}
    th = threading.Thread(target=lambda: out.update(r=dx.prepare(parent, tasks)), daemon=True)
    th.start()
    q = _wait_card(s)
    s.answer(q["run_id"], q["id"], "smart")
    th.join(5)
    assert out["r"] is None and len(tasks) == 3 and all(t["tier"] == "fast" for t in tasks)
    again = [{"goal": "one more"}]
    assert "cheaper Smart team" in dx.prepare(parent, again)           # same turn: capped, no second card
    assert s.open_questions() == []
    note = dx._choice_note("chat1", '{"results": []}')
    assert '"plan_choice"' in note and "at most 3 helpers" in note
    # the next turn of the chat is a new choice
    nxt = Agent(turn="t2")
    th2 = threading.Thread(target=lambda: dx.prepare(nxt, [{"goal": "x"}]), daemon=True)
    th2.start()
    q2 = _wait_card(s)
    assert q2["id"] != q["id"]
    s.answer(q2["run_id"], q2["id"], "full")
    th2.join(5)


def test_prepare_on_pro_starts_everything_with_no_card(s, gateway):
    gateway["usage"] = PRO
    tasks = [{"goal": f"Research {i}"} for i in range(6)]
    assert dx.prepare(Agent(), tasks) is None and len(tasks) == 6
    assert s.open_questions() == [] and "tier" not in tasks[0]


def _smart_turn(s, parent, tasks, built=0):
    """The first delegate_task of a Free turn: the person picks Smart team on the card; the first ``built`` helpers are
    then built on the same thread (as upstream does)."""
    out: dict = {}

    def call():
        out["r"] = dx.prepare(parent, tasks)
        for i, t in enumerate(tasks[:built]):
            dx.child_built(parent, Agent(sid=f"child-{i}"), t)

    th = threading.Thread(target=call, daemon=True)
    th.start()
    q = _wait_card(s)
    s.answer(q["run_id"], q["id"], "smart")
    th.join(5)
    return out["r"]


def test_refused_helper_starts_do_not_use_up_the_smart_team(s, gateway):
    """Prod QA (run_a887146d3c70): the backend refused both tasks of the first call, yet they used 2 of the 3 places,
    so the retry started 1 of its 2 helpers. Only helpers that really start count."""
    parent = Agent()
    parent._vixi_delegate_call = {"call_id": "call-1"}
    first = [{"goal": "Tidy my scratch folders"}, {"goal": "Run a long timer"}]
    assert _smart_turn(s, parent, first) is None and len(first) == 2
    # upstream's route gate refused every task after prepare: no child was built, delegate_task returned an error
    out = dx.transform_tool_result("delegate_task", "chat1", '{"error": "Task 0: ... was not started."}',
                                   tool_call_id="call-1")
    ch = sc.lookup("chat1", "t1")
    assert ch.used == 0 and ch.held == {} and "(0 used so far)" in out
    # the retry: both helpers start
    parent._vixi_delegate_call = {"call_id": "call-2"}
    retry = [{"goal": "Tidy my scratch folders"}, {"goal": "Run a long timer"}]
    assert dx.prepare(parent, retry) is None and len(retry) == 2
    for i, t in enumerate(retry):
        dx.child_built(parent, Agent(sid=f"child-{i}"), t)
    out = dx.transform_tool_result("delegate_task", "chat1", '{"status": "dispatched", "count": 2}', tool_call_id="call-2")
    assert ch.used == 2 and ch.dropped == 0 and "(2 used so far)" in out and "not started" not in out
    assert s.runs_for("chat1")[0]["spec"]["choice"]["used"] == 2
    # the cap still holds: 1 place left, a call for 3 starts 1
    parent._vixi_delegate_call = {"call_id": "call-3"}
    more = [{"goal": f"More {i}"} for i in range(3)]
    assert dx.prepare(parent, more) is None and len(more) == 1


def test_a_partly_refused_call_gives_back_only_the_places_it_did_not_use(s, gateway):
    parent = Agent()
    parent._vixi_delegate_call = {"call_id": "c1"}
    tasks = [{"goal": "a"}, {"goal": "b"}, {"goal": "c"}]
    assert _smart_turn(s, parent, tasks, built=1) is None    # b and c refused by their route
    dx.transform_tool_result("delegate_task", "chat1", '{"results": []}', tool_call_id="c1")
    ch = sc.lookup("chat1", "t1")
    assert ch.used == 1 and ch.held == {}
    parent._vixi_delegate_call = {"call_id": "c2"}
    again = [{"goal": "b"}, {"goal": "c"}, {"goal": "d"}]
    assert dx.prepare(parent, again) is None and len(again) == 2


def test_parallel_calls_still_share_the_cap_while_their_helpers_start(s, gateway):
    """Held places count against the cap: two calls of one turn never start more than the cap between them."""
    parent = Agent()
    parent._vixi_delegate_call = {"call_id": "p1"}
    assert _smart_turn(s, parent, [{"goal": "a"}, {"goal": "b"}]) is None
    parent._vixi_delegate_call = {"call_id": "p2"}
    second = [{"goal": "c"}, {"goal": "d"}]
    assert dx.prepare(parent, second) is None and len(second) == 1    # 2 held + 1 = the cap of 3


def test_a_hold_nobody_settles_frees_itself(s, gateway, monkeypatch):
    th, out = _gate_in_thread(FREE)
    q = _wait_card(s)
    s.answer(q["run_id"], q["id"], "smart")
    th.join(3)
    ch = out["choice"]
    assert sc.apply(ch, [{"goal": str(i)} for i in range(3)], usage=FREE, hold="h1") is None
    assert sc.apply(ch, [{"goal": "x"}], usage=FREE, hold="h2")              # all 3 held
    now = time.monotonic()
    monkeypatch.setattr(sc.time, "monotonic", lambda: now + sc.HOLD_TTL_S + 1)
    late = [{"goal": "y"}]
    assert sc.apply(ch, late, usage=FREE, hold="h3") is None and len(late) == 1


def test_a_run_title_sent_inside_a_task_titles_the_run_and_leaves_the_task(s, gateway):
    """Prod QA: Haiku put the top-level `run_title` inside each task; the 'vixi' backend refused the unknown task key."""
    gateway["usage"] = PRO
    parent = Agent()
    tasks = [{"goal": "Tidy my scratch folders", "run_title": "Two helpers"}, {"goal": "Timer", "run_title": "Other"}]
    assert dx.prepare(parent, tasks) is None
    assert all("run_title" not in t for t in tasks)
    assert parent._vixi_swarm_run.title == "Two helpers"
    top = [{"goal": "x", "run_title": "inner"}]
    assert dx.prepare(Agent(turn="t2"), top, run_title="Outer") is None and "run_title" not in top[0]


# ------------------------------------------------------------------ the AI knows the policy
def test_the_prompt_section_states_the_policy_on_free_and_plus_only():
    for u, cap in ((FREE, 3), (PLUS, 4)):
        text = plan_usage.render(u)
        assert "Smart team" in text and f"up to {cap} helpers" in text and "Never try to get around their choice" in text
        # the person decides the cost on the card: no cost words that make the lead skip helpers it needs
        assert "burn" not in text and "at most" not in text and "Plan helpers as the task needs" in text
        assert len(text) <= plan_usage.MAX_CHARS
    assert "Smart team" not in plan_usage.render(PRO) and "Smart team" not in plan_usage.render(ORG)

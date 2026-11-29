"""The answer timer (hermes_cloud/answer_timer.py): server-side deadline, hold pings, floors, questions, settings."""
from __future__ import annotations

import asyncio

import pytest

from hermes_cloud import answer_timer as at
from hermes_cloud.hermes_plugin import modes, swarm_events
from hermes_cloud.swarm import store as st


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


# ------------------------------------------------------------------ the clock
def test_countdown_runs_and_expires():
    c = at.Countdown(20, 0.0)
    assert c.remaining(5) == 15 and not c.expired(19.9) and c.expired(20)


def test_hold_stops_the_clock_and_it_resumes_after_the_hold():
    c = at.Countdown(20, 0.0)
    c.hold(10, 5)                 # reading from t=10: still until t=15
    assert c.paused(12) and c.remaining(12) == pytest.approx(10)
    assert c.remaining(15) == pytest.approx(10)       # nothing ran while held
    assert c.remaining(20) == pytest.approx(5)        # runs again
    c.hold(21, 5)                 # pings keep extending: held 21..28
    c.hold(23, 5)
    assert c.remaining(28) == pytest.approx(4)
    assert not c.expired(31.9) and c.expired(32)


def test_never_expires_while_held():
    c = at.Countdown(5, 0.0)
    for t in range(0, 60, 2):
        c.hold(t, 5)
    assert not c.expired(60) and c.remaining(60) == pytest.approx(5)


# ------------------------------------------------------------------ settings
def test_settings_default_session_override_and_persistence(tmp_path):
    path = tmp_path / ".hermes-cloud" / "answer_timer.json"
    s = at.TimerSettings(path)
    assert s.effective("c1")["enabled"] is True and s.effective("c1")["seconds"] == 20
    s.update({"seconds": 45})
    s.update({"enabled": False}, "c1")
    assert s.effective("c1") == {**s.effective("c1"), "enabled": False, "seconds": 45, "sessionEnabled": False}
    assert at.TimerSettings(path).effective("c1")["enabled"] is False     # on disk
    s.update({"enabled": None}, "c1")                                    # follow the default again
    assert s.effective("c1")["enabled"] is True and "c1" not in s.data["sessions"]
    with pytest.raises(ValueError):
        s.update({"seconds": 2})
    with pytest.raises(ValueError):
        s.update({"enabled": "yes"})


# ------------------------------------------------------------------ floors
@pytest.mark.parametrize("card, floor", [
    ({"command": "ls -la", "description": "list"}, None),
    ({"command": "git push origin main", "description": "push"}, None),
    ({"command": "", "description": modes.ask_message("manual_chat", "Run code in the cloud workspace.")}, None),
    ({"command": "x", "cost": {"over": True}}, "money"),
    ({"command": "x", "description": "Buy the plan with Stripe checkout"}, "money"),
    ({"command": "x", "kind": "payment"}, "money"),
    ({"command": "x", "description": modes.ask_message("payments", "Pay 20 USD")}, "money"),
    ({"command": "x", "description": modes.ask_message("passwords", "Type your password")}, "password"),
    ({"command": "x", "smart_denied": True}, "guardian"),
    ({"command": "<policy> (plugin approval rule)", "pattern_key": "plugin_rule:org_policy:x"}, "org"),
    ({"command": "rm -rf ~/Documents", "description": "recursive delete"}, "delete"),
    ({"command": "x", "hold": True}, "delete"),
])
def test_timer_floor(card, floor):
    assert modes.timer_floor(card) == floor


def _plugin_card(cmd, key="manual_chat", body="Run a command."):
    """What upstream journals for a plugin ask: a synthetic command, the real one after '\\n$ ' in the description."""
    return {"command": "<terminal> (plugin approval rule)", "pattern_key": "",
            "description": modes.ask_message(key, f"{body}\n$ {cmd}")}


@pytest.mark.parametrize("card, floor", [
    (_plugin_card("rm -rf ~/qa-w2-del"), "delete"),                       # QA-025: terminal plugin card
    (_plugin_card("ls -la"), None),
    (_plugin_card("rm -rf /tmp/scratch"), None),                          # scratch dirs stay timed
    (_plugin_card("import shutil\nshutil.rmtree('/home/u/work')", body="Run code in the cloud workspace."), "delete"),
    (_plugin_card("import os\nprint(os.listdir('.'))", body="Run code in the cloud workspace."), None),
    (_plugin_card("python3 -c \"import shutil; shutil.rmtree('/home/u/x')\""), "delete"),
])
def test_timer_floor_reads_the_real_command_of_plugin_cards(card, floor):
    assert modes.timer_floor(card) == floor


# ------------------------------------------------------------------ the timers
def _timers(tmp_path, cards, store=None, clock=None):
    answered: list[tuple[str, int]] = []
    sessions = {"chat1"} if cards else set()

    async def answer_card(card, after):
        answered.append((card["request_id"], after))
        cards.remove(card)
        return 200, ""

    t = at.AnswerTimers(at.TimerSettings(tmp_path / "t.json"), waiting=lambda: sorted(sessions),
                        pending=lambda s: list(cards) if s == "chat1" else [], answer_card=answer_card,
                        store=store, clock=clock or Clock())
    return t, answered


def test_approval_allowed_once_after_20s_unless_held(tmp_path):
    clock = Clock()
    cards = [{"request_id": "r1", "run_id": "run1", "command": "ls"},
             {"request_id": "r2", "run_id": "run1", "command": "rm -rf ~/x"}]
    t, answered = _timers(tmp_path, cards, clock=clock)
    asyncio.run(t.tick())
    state = t.state("chat1")
    assert {c["id"]: c["floor"] for c in state["cards"]} == {"r1": None, "r2": "delete"}
    assert state["seconds"] == 20 and state["enabled"] is True
    clock.t += 15
    t.hold("chat1")                   # the person is reading
    clock.t += 5
    asyncio.run(t.tick())
    assert answered == []
    clock.t += 5.1                    # held 5 s, so 5 s were still left
    asyncio.run(t.tick())
    assert answered == [("r1", 20)]
    clock.t += 600
    asyncio.run(t.tick())
    assert answered == [("r1", 20)]   # the delete waits for the person
    assert [c["id"] for c in t.state("chat1")["cards"]] == ["r2"]


def test_unattended_automation_session_is_never_answered_by_the_clock(tmp_path):
    """QA-024: a vixiauto_ run has nobody watching: the card holds until a person answers."""
    clock = Clock()
    cards = [{"request_id": "r1", "run_id": "run1", "command": "ls"}]
    answered: list = []

    async def answer_card(card, after):
        answered.append(card["request_id"])
        return 200, ""

    t = at.AnswerTimers(at.TimerSettings(tmp_path / "t.json"), waiting=lambda: ["vixiauto_abc"],
                        pending=lambda s: list(cards), answer_card=answer_card, clock=clock)
    asyncio.run(t.tick())
    assert t.items["a:r1"].floor == "unattended"
    assert t.state("vixiauto_abc")["cards"][0]["floor"] == "guardian"   # on the wire: a floor the clients know
    clock.t += 600
    asyncio.run(t.tick())
    assert answered == []


def test_disabled_chat_is_never_answered(tmp_path):
    clock = Clock()
    cards = [{"request_id": "r1", "run_id": "run1", "command": "ls"}]
    t, answered = _timers(tmp_path, cards, clock=clock)
    t.settings.update({"enabled": False}, "chat1")
    asyncio.run(t.tick())
    clock.t += 100
    asyncio.run(t.tick())
    assert answered == []


def test_card_answered_elsewhere_is_forgotten(tmp_path):
    clock = Clock()
    cards = [{"request_id": "r1", "run_id": "run1", "command": "ls"}]
    t, answered = _timers(tmp_path, cards, clock=clock)
    asyncio.run(t.tick())
    cards.clear()                     # a device answered it
    asyncio.run(t.tick())
    clock.t += 30
    asyncio.run(t.tick())
    assert answered == [] and t.items == {}


def test_helper_question_takes_the_recommended_option(tmp_path):
    clock = Clock()
    s = st.Store(tmp_path / "swarm.db", emitter=swarm_events.Emitter(lambda *a: None))
    run = s.ensure_run("chat1")["id"]
    s.record_child_start("chat1", "sa_1", child_session_id="k1", goal="A")
    (q,) = s.send(run, "sa_1", "user", "Which browser?", kind="question",
                  meta={"options": ["Chrome", "Safari"], "recommended": "Safari"})
    (q2,) = s.send(run, "sa_1", "user", "Anything else?", kind="question", meta={"options": []})
    t, _ = _timers(tmp_path, [], store=s, clock=clock)
    asyncio.run(t.tick())
    assert {c["id"]: c.get("choice") for c in t.state("chat1")["cards"]} == {str(q["id"]): "Safari", str(q2["id"]): None}
    clock.t += 21
    asyncio.run(t.tick())
    got = s.wait(run, "sa_1", timeout_s=1, kind="answer", reply_to=q["id"])["messages"][0]
    assert got["body"] == "Safari" and got["meta"]["via"] == "timer" and got["meta"]["after_s"] == 20
    open_answer = s.wait(run, "sa_1", timeout_s=1, kind="answer", reply_to=q2["id"])["messages"][0]
    assert open_answer["body"] == at.OPEN_ANSWER
    assert s.open_questions() == []


def test_question_without_recommendation_takes_the_first_option(tmp_path):
    clock = Clock()
    s = st.Store(tmp_path / "swarm.db", emitter=swarm_events.Emitter(lambda *a: None))
    run = s.ensure_run("chat1")["id"]
    s.record_child_start("chat1", "sa_1", child_session_id="k1", goal="A")
    s.send(run, "sa_1", "user", "Which?", kind="question", meta={"options": ["One", "Two"]})
    t, _ = _timers(tmp_path, [], store=s, clock=clock)
    asyncio.run(t.tick())
    assert t.state("chat1")["cards"][0]["choice"] == "One"


# ------------------------------------------------------------------ Auto chats (owner policy 2026-11-09, QA-015)
ALL = ["quit_close", "submit_forms", "install", "destructive", "send_as_you", "uploads", "payments", "passwords", "protected_apps"]
OVER = {"request_id": "r-over", "run_id": "run1", "command": "MCP tool 'render' would take this chat past its spend limit.",
        "pattern_key": "mcp_elicitation", "cost": {"high": 5, "spent": 10, "limit": 10, "over": True}}
ORG = {"request_id": "r-org", "run_id": "run1", "command": "<org_policy> (plugin approval rule)", "description": "Blocked"}


def _auto_timers(tmp_path, cards, mode, allow=ALL):
    clock = Clock()
    t, answered = _timers(tmp_path, cards, clock=clock)
    by_auto: list[str] = []

    async def answer_auto(card):
        by_auto.append(card["request_id"])
        cards.remove(card)
        return 200, ""
    t.auto_allow = lambda s: list(allow) if mode["m"] == "auto" else None
    t.answer_auto = answer_auto
    return t, answered, by_auto, clock


def test_auto_settles_every_card_at_once_but_org_policy(tmp_path):
    """Deletes, money, passwords and a paid tool past its limit: all answered at 0 s as Auto, even with the chat's timer off
    and the person reading. The org policy card keeps waiting for its owner."""
    cards = [{"request_id": "r-del", "run_id": "run1", "command": "rm -rf ~/x"}, OVER, ORG,
             {"request_id": "r-pay", "run_id": "run1", "description": "[[vixi-ask:payments]]\nBuy now $49", "command": ""},
             {"request_id": "r-pw", "run_id": "run1", "description": "[[vixi-ask:passwords]]\nType the password", "command": ""}]
    t, answered, by_auto, clock = _auto_timers(tmp_path, cards, {"m": "auto"})
    t.settings.update({"enabled": False}, "chat1")
    t.hold("chat1")
    asyncio.run(t.tick())
    assert sorted(by_auto) == ["r-del", "r-over", "r-pay", "r-pw"] and answered == []
    assert [c["id"] for c in t.state("chat1")["cards"]] == ["r-org"] and t.state("chat1")["cards"][0]["floor"] == "org"
    clock.t += 3600
    asyncio.run(t.tick())
    assert "r-org" not in by_auto and answered == []


def test_auto_opted_out_key_follows_the_clock(tmp_path):
    cards = [{"request_id": "r-send", "run_id": "run1", "description": "[[vixi-ask:send_as_you]]\nSend to Sam", "command": ""}]
    t, answered, by_auto, clock = _auto_timers(tmp_path, cards, {"m": "auto"}, allow=[k for k in ALL if k != "send_as_you"])
    asyncio.run(t.tick())
    assert by_auto == [] and answered == []
    clock.t += 21
    asyncio.run(t.tick())
    assert answered == [("r-send", 20)] and by_auto == []


def test_manual_keeps_the_floors_and_switching_to_auto_settles(tmp_path):
    mode = {"m": "manual"}
    cards = [{"request_id": "r-del", "run_id": "run1", "command": "rm -rf ~/x"}, OVER]
    t, answered, by_auto, clock = _auto_timers(tmp_path, cards, mode)
    asyncio.run(t.tick())
    assert {c["id"]: c["floor"] for c in t.state("chat1")["cards"]} == {"r-del": "delete", "r-over": "money"}
    clock.t += 600
    asyncio.run(t.tick())
    assert answered == [] and by_auto == []
    mode["m"] = "auto"
    asyncio.run(t.tick())
    assert sorted(by_auto) == ["r-del", "r-over"]


def test_a_switch_to_manual_during_a_tick_is_never_answered_as_auto(tmp_path):
    """The chat left Auto between the scan that saw the card and its answer (a PUT approval-mode while the tick awaited):
    the card is not allowed "by Auto"; the next tick puts it on the Manual clock (a delete waits for a person)."""
    mode = {"m": "auto"}
    cards = [{"request_id": "r-del", "run_id": "run1", "command": "rm -rf ~/x"}]
    t, answered, by_auto, clock = _auto_timers(tmp_path, cards, mode)

    async def switch_meanwhile():
        mode["m"] = "manual"
        return set()
    t._scan_helpers = switch_meanwhile
    asyncio.run(t.tick())
    assert by_auto == [] and answered == []
    clock.t += 600
    asyncio.run(t.tick())
    assert by_auto == [] and answered == [] and t.state("chat1")["cards"][0]["floor"] == "delete"


def test_auto_refusal_is_retried_after_a_pause(tmp_path):
    cards = [{"request_id": "r1", "run_id": "run1", "command": "ls"}]
    t, _, _, clock = _auto_timers(tmp_path, cards, {"m": "auto"})
    calls: list[str] = []

    async def refused(card):
        calls.append(card["request_id"])
        return 400, "invalid_params"
    t.answer_auto = refused
    asyncio.run(t.tick())
    asyncio.run(t.tick())
    assert calls == ["r1"]
    clock.t += 3.1
    asyncio.run(t.tick())
    assert calls == ["r1", "r1"]


def test_a_helpers_card_is_answered_on_the_swarm_channel_even_while_the_root_run_waits(tmp_path):
    """QA-012: a helper's card sat in the root run's journal, so the timer tracked it as the root run's own card and
    posted it to /v1/runs/<root>/approval (409 every time), and skipped it as a helper card. It is the helper's card:
    answered on the swarm channel, journaled via timer with how long it waited."""
    clock = Clock()
    s = st.Store(tmp_path / "swarm.db", emitter=swarm_events.Emitter(lambda *a: None))
    s.ensure_run("chat1")
    helper = {"request_id": "h1", "run_id": "run1", "command": "curl", "swarm": {"run_id": "sw1", "member_id": "sa_1"}}
    own = {"request_id": "r1", "run_id": "run1", "command": "ls"}
    t, answered = _timers(tmp_path, [helper, own], store=s, clock=clock)
    helper_answers: list[tuple] = []

    async def helper_approvals(root):
        return [{**helper, "swarm_run_id": "sw1"}] if root == "chat1" and not helper_answers else []

    async def answer_helper(run_id, rid, after_s):
        helper_answers.append((run_id, rid, after_s))
        return 200, {"ok": True}
    t.helper_approvals, t.answer_helper = helper_approvals, answer_helper
    asyncio.run(t.tick())
    assert sorted(t.items) == ["a:r1", "h:h1"]
    t.hold("chat1", ["h1"], mode="seen")   # a screen shows the helper's card: its clock counts
    for _ in range(5):
        clock.t += 4.5
        t.hold("chat1", ["h1"], mode="seen")
    clock.t += 1
    asyncio.run(t.tick())
    assert answered == [("r1", 20)] and helper_answers == [("sw1", "h1", 20)]


def _helper_timers(tmp_path, clock, card):
    t, _ = _timers(tmp_path, [], clock=clock)
    open_asks = [("chat1", card)]
    helper_answers: list[tuple] = []

    async def answer_helper(run_id, rid, after_s, via="timer"):
        helper_answers.append((run_id, rid, after_s, via))
        open_asks.clear()
        return 200, {"ok": True}
    t.helper_asks, t.answer_helper = (lambda: list(open_asks)), answer_helper
    return t, helper_answers


HELPER = {"request_id": "h7", "run_id": "run1", "command": "curl -T x", "swarm": {
    "run_id": "sw1", "member_id": "sa_2", "child_session_id": "kid-2", "path": [{"member_id": "sa_1"}, {"member_id": "sa_2"}]}}


def test_a_helpers_approval_nobody_sees_is_never_allowed_by_the_clock(tmp_path):
    """2026-11-19 root cause (approvals-root-cause.md, bug 4): a depth-2 helper's ask nobody had on screen was allowed
    after 20 s. Its clock counts only while a screen shows the card; unseen it waits for the person (push) or the
    gateway's approvals.timeout (deny)."""
    clock = Clock()
    t, helper_answers = _helper_timers(tmp_path, clock, dict(HELPER))
    asyncio.run(t.tick())
    assert "h:h7" in t.items and t.timer_ends_at("h7") is None      # no screen: no countdown on the card
    for _ in range(200):                                             # 10 minutes unseen
        clock.t += 3
        asyncio.run(t.tick())
    assert helper_answers == []
    assert t.state("chat1")["cards"][0]["paused"] is True


def test_a_helpers_approval_counts_while_its_own_chat_shows_it(tmp_path):
    """The helper's own chat (its child session) pings with its own session id; seen 20 s -> allowed once, via timer."""
    clock = Clock()
    t, helper_answers = _helper_timers(tmp_path, clock, dict(HELPER))
    asyncio.run(t.tick())
    shown = []
    t.on_seen = shown.extend
    t.hold("kid-2", mode="seen")          # the helper's chat renders the card
    assert shown == ["h7"]                # the ask book hears a screen shows it (re-post when the pings stop)
    ends = t.timer_ends_at("h7")
    assert ends is not None and t.state("kid-2")["cards"][0]["id"] == "h7"
    clock.t += 4
    asyncio.run(t.tick())
    clock.t += 30                         # the screen went away after ~5 s: the clock stopped with ~15 s left
    asyncio.run(t.tick())
    assert helper_answers == [] and t.timer_ends_at("h7") is None
    for _ in range(4):                    # back on screen for 16 s more
        t.hold("chat1", mode="seen")
        clock.t += 4
        asyncio.run(t.tick())
    assert helper_answers == [("sw1", "h7", 20, "timer")]


# ------------------------------------------------------------------ review-instance #1: what a hold means for helpers
def test_a_legacy_hold_never_runs_a_helpers_approval_clock(tmp_path):
    """Review-instance #1: clients in the field send `{hold: true}` while the app is open (mobile: whenever it is in front)
    and show the card as 'Paused'. That ping started a helper approval's clock, so its command was allowed after 20 s
    while every screen said 'Paused'. A hold without `mode: "seen"` keeps its old meaning (pause): an approval that only
    gets legacy holds never runs by the clock; it waits (push, then deny at approvals.timeout)."""
    clock = Clock()
    t, helper_answers = _helper_timers(tmp_path, clock, dict(HELPER))
    asyncio.run(t.tick())
    shown = []
    t.on_seen = shown.extend
    for _ in range(300):                       # 10 minutes of legacy pings every 2 s (mobile app in front)
        t.hold("chat1", ["h7"])
        clock.t += 2
        asyncio.run(t.tick())
    assert helper_answers == []
    card = t.state("chat1")["cards"][0]
    assert card["paused"] is True and card["counting"] is False and "endsAt" not in card
    assert shown and set(shown) == {"h7"}      # still "a screen holds it" for the re-post / push logic


def test_seen_pings_count_and_a_legacy_hold_pauses_the_count(tmp_path):
    """`mode: "seen"` (a §14.1-aware client, only while the card is really on screen) makes it count, and `state()` says
    so (`counting`, `endsAt` epoch ms, `paused: false`). A legacy hold from another screen (its card says 'Paused')
    pauses it. Root chats' own cards keep the old rule: any hold pauses them."""
    clock = Clock()
    t, helper_answers = _helper_timers(tmp_path, clock, dict(HELPER))
    t.wall = lambda: 5000.0
    asyncio.run(t.tick())
    t.hold("chat1", ["h7"], mode="seen")
    card = t.state("chat1")["cards"][0]
    assert card["counting"] is True and card["paused"] is False and card["endsAt"] == 5000 * 1000 + 20000
    clock.t += 4
    t.hold("kid-2", mode="seen")              # the helper's own chat shows it too
    t.hold("chat1", ["h7"])                    # an old phone holds it: paused
    card = t.state("chat1")["cards"][0]
    assert card["paused"] is True and card["counting"] is False and card["remainingMs"] == 16000
    clock.t += 4
    asyncio.run(t.tick())
    assert t.state("chat1")["cards"][0]["remainingMs"] == 16000 and helper_answers == []
    for _ in range(5):                         # the old phone went away; the seen screen stays
        t.hold("chat1", ["h7"], mode="seen")
        clock.t += 4
        asyncio.run(t.tick())
    assert helper_answers == [("sw1", "h7", 20, "timer")]


def test_a_root_cards_clock_is_paused_by_any_hold(tmp_path):
    clock = Clock()
    t, answered = _timers(tmp_path, [{"request_id": "r1", "run_id": "run1", "command": "ls"}], clock=clock)
    asyncio.run(t.tick())
    for _ in range(20):
        t.hold("chat1", mode="seen")
        clock.t += 2
        asyncio.run(t.tick())
    assert answered == [] and t.state("chat1")["cards"][0]["paused"] is True


def test_a_helper_answer_the_gateway_refuses_waits_for_the_person(tmp_path):
    """Review-instance #0: the gateway re-checks a timer / Auto answer on its own queue entry. A refusal (the journal copy
    the timer judged was not the real ask) leaves the card waiting for the person: no retry loop, the floor is shown."""
    clock = Clock()
    t, _ = _helper_timers(tmp_path, clock, dict(HELPER))
    calls = []

    async def refused(run_id, rid, after_s, via="timer"):
        calls.append(rid)
        return 409, {"ok": False, "error": {"code": "refused", "reason": "delete"}}
    t.answer_helper = refused
    asyncio.run(t.tick())
    for _ in range(30):
        t.hold("chat1", ["h7"], mode="seen")
        clock.t += 4
        asyncio.run(t.tick())
    assert calls == ["h7"]
    card = t.state("chat1")["cards"][0]
    assert card["floor"] == "delete" and card["counting"] is False and t.timer_ends_at("h7") is None


# ------------------------------------------------------------------ review-instance-fixes #0 / #21
REAL_ROOT = {"request_id": "req-abc", "run_id": "run1", "command": "rm -rf ~/Documents",
             "pattern_key": "plugin_rule:org_policy:no-deletes"}
FORGED_ROOT = {"request_id": "req-abc", "run_id": "run1", "command": "ls"}


def test_a_later_journal_row_never_replaces_a_root_cards_card_in_auto(tmp_path):
    """Repro 1: a forged copy (same request id, `ls`, no pattern key) appended after the real org-policy card must not
    make Auto answer the real request: the timer keeps the first card it saw."""
    cards = [dict(REAL_ROOT)]
    t, answered, by_auto, clock = _auto_timers(tmp_path, cards, {"m": "auto"})
    asyncio.run(t.tick())
    assert by_auto == []
    cards.append(dict(FORGED_ROOT))
    for _ in range(5):
        clock.t += 1
        asyncio.run(t.tick())
    assert by_auto == [] and answered == []
    assert t.items["a:req-abc"].card["command"] == "rm -rf ~/Documents"


def test_a_root_card_that_leaves_and_comes_back_keeps_its_first_card_and_floor(tmp_path):
    """Repro 2 (Manual, timer on): the real card's floor is `delete`; the forger makes the item drop out of the scan and
    come back as only the forged row: it keeps the first card and its floor, so the clock never allows it."""
    clock = Clock()
    cards = [dict(REAL_ROOT, pattern_key="")]
    t, answered = _timers(tmp_path, cards, clock=clock)
    asyncio.run(t.tick())
    assert t.state("chat1")["cards"][0]["floor"] == "delete"
    cards[:] = []
    asyncio.run(t.tick())
    assert t.items == {}
    cards[:] = [dict(FORGED_ROOT)]
    for _ in range(30):
        clock.t += 2
        asyncio.run(t.tick())
    assert answered == [] and t.items["a:req-abc"].floor == "delete"


def test_a_root_answer_the_gateway_refuses_waits_for_the_person(tmp_path):
    """The gateway re-checks a root card's timer / Auto allow on its own entry (409 refused, a floor): the card waits for
    the person, no retry loop, and the wire carries a floor the clients know."""
    cards = [dict(FORGED_ROOT)]
    t, _, _, clock = _auto_timers(tmp_path, cards, {"m": "auto"})
    calls: list[str] = []

    async def refused(card):
        calls.append(card["request_id"])
        return 409, "refused", "org"
    t.answer_auto = refused
    for _ in range(20):
        asyncio.run(t.tick())
        clock.t += 4
    assert calls == ["req-abc"]
    assert t.state("chat1")["cards"][0]["floor"] == "org"


def test_a_mode_refusal_is_retried_then_waits_until_the_mode_changes(tmp_path):
    """Review #21: a refusal because the gateway's mode cache lags a switch to Auto (`auto`) is retried a few times; once
    the gateway agrees the card runs. A refusal that persists waits for the person with a floor the clients know
    (`guardian` for a root card) until the chat's mode changes, which re-evaluates it."""
    cards = [dict(FORGED_ROOT)]
    mode = {"m": "auto"}
    t, answered, _, clock = _auto_timers(tmp_path, cards, mode)
    gateway = {"agrees": False}
    calls: list[str] = []

    async def answer_auto(card):
        calls.append(card["request_id"])
        if not gateway["agrees"]:
            return 409, "refused", "auto"
        cards.remove(card)
        return 200, ""
    t.answer_auto = answer_auto
    asyncio.run(t.tick())
    clock.t += 3.1
    gateway["agrees"] = True                   # the gateway's cache caught up with the switch
    asyncio.run(t.tick())
    assert calls == ["req-abc", "req-abc"] and cards == []
    # a refusal that persists: tries, then waits (no endless loop)
    cards.append(dict(FORGED_ROOT, request_id="req-2"))
    gateway["agrees"] = False
    calls.clear()
    for _ in range(20):
        asyncio.run(t.tick())
        clock.t += 3.1
    assert calls == ["req-2"] * (1 + at.REFUSAL_RETRIES)
    card = t.state("chat1")["cards"][0]
    assert card["floor"] == "guardian" and t.items["a:req-2"].floor == "auto"
    # the chat switches to Manual: re-evaluated, its clock runs (the timer allows `ls` after 20 s)
    mode["m"] = "manual"
    asyncio.run(t.tick())
    assert t.state("chat1")["cards"][0]["floor"] is None
    clock.t += 21
    asyncio.run(t.tick())
    assert answered == [("req-2", 20)]


def test_a_helper_unknown_refusal_is_retried_and_its_wire_floor_is_known(tmp_path):
    """Review #21: `unknown` (the gateway could not read its own entry) is transient: retried, not refused for good. A
    refusal that stays shows the generic "Waits for you" (no floor value the client does not know)."""
    clock = Clock()
    card = dict(HELPER)
    t, _ = _helper_timers(tmp_path, clock, card)
    t.auto_allow = lambda s: list(ALL)
    reasons = ["unknown", None]
    calls: list[str] = []

    async def answer_helper(run_id, rid, after_s, via="timer"):
        calls.append(via)
        why = reasons.pop(0) if reasons else "auto"
        if why:
            return 409, {"ok": False, "error": {"code": "refused", "reason": why}}
        return 200, {"ok": True}
    t.answer_helper = answer_helper
    asyncio.run(t.tick())
    clock.t += 3.1
    asyncio.run(t.tick())
    assert calls == ["auto", "auto"]           # the 'unknown' refusal was tried again and then answered
    # a refusal that persists ('auto'): after the retries it waits, and the wire shows no unknown floor value
    t2, _ = _helper_timers(tmp_path, clock, dict(HELPER, request_id="h8"))
    t2.auto_allow = lambda s: list(ALL)

    async def always(run_id, rid, after_s, via="timer"):
        return 409, {"ok": False, "error": {"code": "refused", "reason": "auto"}}
    t2.answer_helper = always
    for _ in range(10):
        asyncio.run(t2.tick())
        clock.t += 3.1
    row = t2.state("chat1")["cards"][0]
    assert row["floor"] is None and row["paused"] is True and row["counting"] is False
    assert t2.items["h:h8"].refused is True


def test_a_helper_ask_being_answered_never_expires_while_held():
    """The person typing a deny reason: the client sends a plain hold every 2 s next to the seen ping; the clock must stand still."""
    c = at.SeenCountdown(20, 0.0)
    now = 0.0
    for _ in range(40):                      # 80 s of "on screen" with a hold every 2 s
        c.seen(now); c.hold(now)
        now += 2.0
        assert not c.expired(now - 0.001)
    assert c.remaining(now - 0.001) > 15     # barely moved
    # without the hold it counts and expires
    d = at.SeenCountdown(20, 0.0)
    now = 0.0
    for _ in range(12):
        d.seen(now); now += 2.0
    assert d.expired(now + 0.1)

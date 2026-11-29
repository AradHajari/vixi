"""Per-turn injections are not repeated while the model's context still holds them (docs/handoffs/context/DESIGN.md TC-4):
the workspace and devices blocks, the per-turn "Now:" line and the approval mode-change note. The history a
``pre_llm_call`` hook receives is the live message list; every earlier user row carries ``api_content`` (its content plus
the context injected on that turn), and an edit/rewind or a compaction has already removed the rows that are gone."""
from __future__ import annotations

import copy
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

import pytest

from hermes_cloud import sessions
from hermes_cloud.hermes_plugin import approvals, prompt, session_devices as sd, time_common, workspaces as ws


def user(text, injected=None):
    row = {"role": "user", "content": text}
    if injected:
        row["api_content"] = text + "\n\n" + injected
    return row


def reply(text="ok"):
    return {"role": "assistant", "content": text}


def chat(*turns):
    """History for the next turn: earlier (message, injected context) turns, each answered, then the current message
    (the hook's history ends with the current user row, not yet stamped)."""
    *done, (current, _) = turns
    rows = []
    for text, injected in done:
        rows += [user(text, injected), reply()]
    return rows + [user(current)]


# ------------------------------------------------------------------------------------------------ workspaces
WS = {
    "id": "w1", "name": "Quantum physics", "kind": "learning", "goal": "Understand QM basics", "todoListId": "L1",
    "briefVersion": 4,
    "brief": {"summary": "Covered superposition.", "done": ["lesson 1"], "facts": ["Prefers analogies"]},
    "todos": [{"id": "t1", "title": "Entanglement intro", "done": False}],
    "log": [{"sessionId": "s0", "title": "Teach me superposition", "summary": "Explained superposition with coins."}],
    "current": {"summary": "Started on interference."},
}


class Control:
    def __init__(self):
        self.answers: dict = {}

    def __call__(self, method, path, body=None, timeout=30.0):
        return self.answers.get((method, urlsplit(path).path), (200, {}))


@pytest.fixture
def control(monkeypatch):
    c = Control()
    monkeypatch.setattr(time_common.client, "call", c)
    monkeypatch.setattr(time_common, "_swarm_member", lambda sid: None)
    ws.invalidate()
    ws._turn_of.clear()
    ws._injected.clear()
    return c


def set_ws(control, w):
    control.answers[("GET", "/workspaces/context")] = (200, {"workspace": w, "recentUnassigned": []})
    ws.invalidate()


def wcall(turn, message, history):
    out = ws.pre_llm_call(session_id="s1", turn_id=turn, user_message=message, conversation_history=history)
    return out["context"] if out else None


def test_workspace_block_once_until_its_state_changes(control):
    set_ws(control, WS)
    first = wcall("t1", "go on", chat(("go on", None)))
    assert first.startswith('Workspace: "Quantum physics"') and "This chat so far: Started on interference." in first
    # turn 2, same state: the block is in the history (turn 1's row), so nothing is added
    assert wcall("t2", "more", chat(("go on", first), ("more", None))) is None
    # only this chat's rolling summary and the user's message changed: still nothing
    set_ws(control, dict(WS, current={"summary": "Now on the double slit."}))
    assert wcall("t3", "and then?", chat(("go on", first), ("more", None), ("and then?", None))) is None
    # the brief changed: a new block, once
    changed = dict(WS, briefVersion=5, brief=dict(WS["brief"], summary="Covered interference too."))
    set_ws(control, changed)
    hist = chat(("go on", first), ("more", None), ("why?", None))
    second = wcall("t4", "why?", hist)
    assert second and "Brief v5: Covered interference too." in second
    assert wcall("t5", "ok", chat(("go on", first), ("more", None), ("why?", second), ("ok", None))) is None
    # an edit/rewind removed the newest block (the older one is still there): the current one again
    assert wcall("t6", "redo", chat(("go on", first), ("redo", None))) == second


@pytest.mark.parametrize("change", [
    {"todos": [{"id": "t1", "title": "Entanglement intro", "done": False}, {"id": "t9", "title": "Bell test", "done": False}]},
    {"todos": [{"id": "t1", "title": "Entanglement intro", "done": True}]},
    {"log": [{"sessionId": "s7", "title": "Spin", "summary": "Spin explained."}, *WS["log"]]},
    {"brief": dict(WS["brief"], facts=["Prefers analogies", "Visual learner"])},
    {"id": "w2"},
])
def test_workspace_block_reinjected_when_underlying_state_changes(control, change):
    set_ws(control, WS)
    first = wcall("t1", "go on", chat(("go on", None)))
    set_ws(control, dict(WS, **change))
    again = wcall("t2", "more", chat(("go on", first), ("more", None)))
    assert again and (again != first or "id" in change)        # another workspace with the same text: once more


def test_workspace_block_after_compaction_or_restart(control):
    set_ws(control, WS)
    first = wcall("t1", "go on", chat(("go on", None)))
    # a compaction replaced the early rows with a summary: the block is gone from the context
    compacted = [{"role": "user", "content": "[CONTEXT COMPACTION] earlier turns summarised"}, reply(), user("next")]
    assert wcall("t2", "next", compacted) == first
    # a gateway restart forgets what was injected: once more, then quiet again
    ws._injected.clear()
    hist = chat(("go on", first), ("more", None))
    assert wcall("t3", "more", hist) == first
    assert wcall("t4", "more", chat(("go on", first), ("more", first), ("again", None))) is None


def test_workspace_router_and_recent_blocks_dedupe(control):
    lst = [{"id": f"w{i}", "name": f"Project {i}", "kind": "jobs", "summary": "s", "lastActiveAt": 100 - i} for i in range(7)]
    set_ws(control, None)
    control.answers[("GET", "/workspaces")] = (200, {"workspaces": lst})
    router = wcall("a", "hi", chat(("hi", None)))
    assert router.startswith("The user's workspaces: ")
    assert wcall("b", "two", chat(("hi", router), ("two", None))) is None          # turn 2: still in the context
    recent = wcall("c", "three", chat(("hi", router), ("two", None), ("three", None)))
    assert recent.startswith("The user's recently used workspaces: ")             # turn 3: the short pointer, once
    assert wcall("d", "four", chat(("hi", router), ("two", None), ("three", recent), ("four", None))) is None
    # order changes only (another chat was used): nothing new; a new workspace among the recent five: again
    ws.invalidate()
    swapped = {"w0": 96, "w4": 100}
    control.answers[("GET", "/workspaces")] = (200, {"workspaces": [
        dict(w, lastActiveAt=swapped.get(w["id"], w["lastActiveAt"])) for w in lst]})
    assert wcall("e", "five", chat(("hi", router), ("three", recent), ("five", None))) is None
    ws.invalidate()
    control.answers[("GET", "/workspaces")] = (200, {"workspaces": [{"id": "wn", "name": "New", "lastActiveAt": 999}, *lst]})
    assert "New" in wcall("f", "six", chat(("hi", router), ("three", recent), ("six", None)))


# ------------------------------------------------------------------------------------------------ devices
MAC = "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b"
PC = "11111111-2222-4333-8444-555555555555"
NODE = {"kind": "node", "deviceId": MAC, "name": "Alex's MacBook", "os": "macos"}
NODES = [{"id": MAC, "node_id": "mbp-alex", "name": "Alex's MacBook", "os": "macos", "online": True, "computer": True},
         {"id": PC, "node_id": "win-box", "name": "Gaming PC", "os": "windows", "online": False, "computer": True}]


@pytest.fixture
def devices(tmp_path, monkeypatch):
    nodes = copy.deepcopy(NODES)
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setattr(sd.client, "nodes_list", lambda: {"ok": True, "nodes": nodes})
    sd._turn_of.clear()
    sd._injected.clear()
    meta = sessions.SessionMeta(tmp_path)
    meta.set_origin("c1", NODE)
    return meta, nodes


def dcall(turn, message, history):
    out = sd.pre_llm_call(session_id="c1", turn_id=turn, user_message=message, conversation_history=history)
    return out["context"] if out else None


def test_devices_block_once_and_named_computer_nudge_still_per_message(devices):
    first = dcall("t1", "hello", chat(("hello", None)))
    assert first.startswith("Devices in this chat: Alex's MacBook (default, online, macOS).")
    assert dcall("t2", "what's up", chat(("hello", first), ("what's up", None))) is None
    # a message naming a computer: only the short nudge (the block is still in the context)
    msg = "list Downloads on my gaming pc"
    assert dcall("t3", msg, chat(("hello", first), (msg, None))) == "This message names Gaming PC: start with node_* tools on it."


def test_devices_first_block_with_nudge_then_quiet(devices):
    msg = "check the Gaming PC please"
    first = dcall("t1", msg, chat((msg, None)))
    assert first.startswith("Devices in this chat: ") and first.endswith("This message names Gaming PC: start with node_* tools on it.")
    assert dcall("t2", "thanks", chat((msg, first), ("thanks", None))) is None


def test_devices_block_reinjected_on_change_or_when_gone(devices):
    meta, nodes = devices
    first = dcall("t1", "hello", chat(("hello", None)))
    nodes[1]["online"] = True                     # the PC came online: the block does not show that for another computer
    assert dcall("t2", "more", chat(("hello", first), ("more", None))) is None
    meta.connect("c1", PC)                                       # connected to this chat
    second = dcall("t3", "x", chat(("hello", first), ("more", None), ("x", None)))
    assert second and "Gaming PC (online, Windows)" in second
    assert dcall("t4", "y", chat(("hello", first), ("x", second), ("y", None))) is None
    nodes[0]["online"] = False                                   # the chat's Mac went offline
    third = dcall("t5", "z", chat(("hello", first), ("x", second), ("z", None)))
    assert third and "Alex's MacBook (default, offline, macOS)" in third
    # a rewind back before the newest block: the current block again
    assert dcall("t6", "w", chat(("hello", first), ("w", None))) == third
    # a compaction dropped every block
    assert dcall("t7", "v", [{"role": "user", "content": "summary"}, reply(), user("v")]) == third


# ------------------------------------------------------------------------------------------------ the Now line
T0 = datetime(2026, 11, 19, 15, 42, 0, tzinfo=timezone(timedelta(hours=1)))


@pytest.fixture
def clock(monkeypatch):
    now = {"t": T0}
    monkeypatch.setattr(time_common, "local_now", lambda: now["t"])
    monkeypatch.setattr(time_common, "tz_name", lambda: "Europe/Berlin")
    monkeypatch.setattr(time_common, "_now_cache", None)
    time_common._now_turn.clear()
    time_common._said.clear()
    time_common._prompt_at.clear()

    def at(**delta):
        now["t"] = T0 + timedelta(**delta)
        return now["t"]
    return at


def ncall(turn, history, first=None, sid="n1"):
    out = time_common.pre_llm_call(session_id=sid, turn_id=turn, user_message="x", conversation_history=history,
                                   is_first_turn=first)
    return out["context"] if out else None


def test_now_line_cadence(clock):
    assert ncall("t1", chat(("hi", None)), first=True) is None                 # first turn: the prompt has the time
    assert ncall("t1b", chat(("hi", None))) is None                            # no earlier user row: first turn too
    clock(minutes=5)
    line = ncall("t2", chat(("hi", None), ("later", None)), first=False)
    assert line == "Now: Thu 19 Nov 2026, 15:47 Europe/Berlin (UTC+01:00)."
    clock(minutes=6)                                                          # 1 min after the line: nothing
    assert ncall("t3", chat(("hi", None), ("later", line), ("again", None))) is None
    clock(minutes=7, seconds=30)                                              # 2.5 min after it: a new line
    line2 = ncall("t4", chat(("hi", None), ("later", line), ("again", None), ("more", None)))
    assert line2 == "Now: Thu 19 Nov 2026, 15:49 Europe/Berlin (UTC+01:00)."
    clock(minutes=8)                                                          # the history lost the newest line
    assert ncall("t5", chat(("hi", None), ("later", line), ("rewound", None))) == "Now: Thu 19 Nov 2026, 15:50 Europe/Berlin (UTC+01:00)."
    clock(minutes=8, seconds=30)
    assert ncall("t6", [{"role": "user", "content": "summary"}, reply(), user("after compaction")]) is not None
    assert ncall("t6", [{"role": "user", "content": "summary"}, reply(), user("same turn")]) is None   # once per turn id


def test_now_line_after_restart_reads_the_history(clock):
    clock(minutes=1)
    hist_line = "Now: Thu 19 Nov 2026, 15:43 Europe/Berlin (UTC+01:00)."
    base = (("hi", None), ("later", "other note\n\n" + hist_line + "\n\nDevices in this chat: none yet."))
    clock(minutes=2, seconds=50)                                              # 1:50 after 15:43:00
    assert ncall("r1", chat(*base, ("now?", None))) is None
    clock(minutes=3)                                                          # 2:00 after 15:43:00
    assert ncall("r2", chat(*base, ("now?", None))) == "Now: Thu 19 Nov 2026, 15:45 Europe/Berlin (UTC+01:00)."
    # another zone, negative offset
    toronto = "Now: Thu 19 Nov 2026, 09:44 America/Toronto (UTC-05:00)."
    assert time_common.newest_now([user("a", toronto)]) == datetime(2026, 11, 19, 9, 44, tzinfo=timezone(timedelta(hours=-5)))
    assert time_common.newest_now([user("Now: I want it", None), reply()]) is None   # the user's own words never parse


def test_now_line_counts_the_system_prompt_written_at_a_compaction(clock):
    clock(minutes=30)
    section = time_common.now_section(fetch=lambda path, q: (503, None))
    assert section({"session_id": "n1"}).startswith("Time when these instructions were written: Thu 19 Nov 2026, 16:12")
    clock(minutes=31)
    assert ncall("c1", [{"role": "user", "content": "summary"}, reply(), user("go on")]) is None
    clock(minutes=33)
    assert ncall("c2", [{"role": "user", "content": "summary"}, reply(), user("go on")]).startswith("Now: Thu 19 Nov 2026, 16:15")


def test_system_section_retitled_and_rule_survives(clock, monkeypatch):
    def fetch(path, q):
        if path == "/calendar/events":
            return 200, {"events": [{"title": "Standup " + "x" * 60, "start": "2026-11-19T16:00:00+01:00"}] * 3}
        return 200, {"todos": [{"id": "a"}, {"id": "b", "dueDate": "2026-11-01"}]}
    text = time_common.render_now(fetch)
    assert text.startswith("Time when these instructions were written: Thu 19 Nov 2026, 15:42 Europe/Berlin (UTC+01:00).\n")
    assert "chat start" not in text and "Next events: today 16:00 Standup" in text and "Todos today: 2 open (1 overdue)." in text
    assert text.endswith(time_common.NOW_RULE) and len(text) <= time_common.NOW_MAX_CHARS
    assert '"Now: …" line' in time_common.NOW_RULE and "UTC offset" in time_common.NOW_RULE
    assert "calendar_*/todo_*/automation_*" in time_common.NOW_RULE
    monkeypatch.setattr(time_common, "_agenda", lambda fetch=None: ["L" * 200, "M" * 200])   # too long: the rule stays
    long = time_common.render_now()
    assert long.endswith(time_common.NOW_RULE) and len(long) <= time_common.NOW_MAX_CHARS
    assert "L" * 200 in long and "M" * 200 not in long


# ------------------------------------------------------------------------------------------------ approval mode note
@pytest.fixture
def mode(monkeypatch):
    state = {"st": {"effective": "manual"}, "calls": 0}

    def fake_state(sid, timeout=3.0):
        state["calls"] += 1
        return state["st"]
    monkeypatch.setattr(approvals, "_state", fake_state)
    monkeypatch.setitem(prompt.RENDERED_MODE, "m1", "manual")
    return state


def acall(history, sid="m1"):
    out = approvals.pre_llm_call(session_id=sid, turn_id="t", conversation_history=history)
    return out["context"] if out else None


def test_mode_note_one_shot_rewind_and_second_change(mode):
    assert acall(chat(("hi", None))) is None                                  # as rendered in the system prompt
    mode["st"] = {"effective": "auto", "autoAllow": ["submit_forms"]}
    auto = acall(chat(("hi", None), ("go", None)))
    assert auto.startswith("Approval mode changed: This chat is on Auto")
    hist = (("hi", None), ("go", "Devices in this chat: none yet.\n\n" + auto + "\n\nNow: x"))
    assert acall(chat(*hist, ("next", None))) is None                         # one-shot
    assert acall(chat(("hi", None), ("rewound", None))) == auto               # an edit removed it: again
    mode["st"] = {"effective": "smart"}
    smart = acall(chat(*hist, ("next", None)))
    assert smart == "Approval mode changed: " + prompt.BROWSER_RULE           # a second change
    mode["st"] = {"effective": "manual"}                                      # back to the prompt's mode after a note
    manual = acall(chat(*hist, ("more", smart), ("again", None)))
    assert manual == "Approval mode changed: " + prompt.BROWSER_CARD_RULE
    assert acall(chat(*hist, ("more", smart), ("again", manual), ("x", None))) is None


def test_mode_note_after_gateway_restart(mode, monkeypatch):
    monkeypatch.delitem(prompt.RENDERED_MODE, "m1")
    mode["st"] = {"effective": "smart"}
    assert acall(chat(("hi", None), ("go", None))) is None and mode["calls"] == 0   # nothing known: no note, no fetch
    auto = "Approval mode changed: " + prompt.render_mode_rules({"effective": "auto"})
    assert acall(chat(("hi", auto), ("go", None))) == "Approval mode changed: " + prompt.BROWSER_RULE
    mode["st"] = {"effective": "auto"}
    assert acall(chat(("hi", auto), ("go", None))) is None

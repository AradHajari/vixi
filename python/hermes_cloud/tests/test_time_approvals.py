"""time_approvals: which calendar / automation / agent calls need send_as_you / destructive (docs/TIME.md §5.5,
docs/AGENTS.md §5)."""
from __future__ import annotations

import pytest

from hermes_cloud.hermes_plugin import time_approvals as ta

EV_GUESTS = {"id": "e1", "title": "Sync", "attendees": [{"email": "me@x.com", "self": True}, {"email": "sam@y.com"}],
             "organizer": {"email": "boss@y.com"}}
EV_SOLO = {"id": "e2", "title": "Gym", "attendees": []}
EV_SERIES = {"id": "e3~2026-11-06T09:00:00Z", "title": "Standup", "recurringEventId": "e3", "attendees": []}


def lookup_with(ev=None, au=None, ag=None):
    return lambda kind, _id: ev if kind == "event" else ag if kind == "agent" else au


@pytest.mark.parametrize("tool,args,ev,au,keys", [
    ("calendar_create_event", {"title": "Gym"}, None, None, []),
    ("calendar_create_event", {"title": "Lunch", "attendees": [{"email": "a@b.com"}]}, None, None, ["send_as_you"]),
    ("calendar_update_event", {"id": "e2", "start": "2026-11-06T10:00:00Z"}, EV_SOLO, None, []),
    ("calendar_update_event", {"id": "e1", "start": "2026-11-06T10:00:00Z"}, EV_GUESTS, None, ["send_as_you"]),
    ("calendar_update_event", {"id": "e1", "start": "2026-11-06T10:00:00Z", "notify_guests": False}, EV_GUESTS, None, []),
    ("calendar_respond", {"id": "e1", "response": "accept"}, EV_GUESTS, None, ["send_as_you"]),
    ("calendar_delete_event", {"id": "e2"}, EV_SOLO, None, []),
    ("calendar_delete_event", {"id": "e1"}, EV_GUESTS, None, ["destructive"]),
    ("calendar_delete_event", {"id": EV_SERIES["id"], "scope": "this"}, EV_SERIES, None, []),
    ("calendar_delete_event", {"id": EV_SERIES["id"], "scope": "all"}, EV_SERIES, None, ["destructive"]),
    ("calendar_delete_event", {"id": "gone", "scope": "following"}, None, None, ["destructive"]),   # unknown: fail closed
    ("automation_delete", {"id": "a1"}, None, {"name": "x", "runCount": 0}, []),
    ("automation_delete", {"id": "a1"}, None, {"name": "x", "runCount": 4}, ["destructive"]),
    ("todo_add", {"title": "x"}, None, None, []),
    ("todo_delete", {"id": "t1"}, None, None, []),                                                  # undoable: runs
    ("todo_suggest", {"suggestions": [{"kind": "delete", "id": "t1", "reason": "r"}]}, None, None, []),
    ("todo_update", {"id": "t1", "agent": "Scout"}, None, None, []),
    ("agent_manage", {"action": "delete", "agent": "Scout"}, None, None, ["destructive"]),          # no undo for an agent
    ("agent_manage", {"action": "DELETE", "agent": "gone"}, None, None, ["destructive"]),
    ("agent_manage", {"action": "delete"}, None, None, []),                                         # refused by the tool itself
    ("agent_manage", {"action": "create", "name": "Scout"}, None, None, []),
    ("agent_manage", {"action": "update", "agent": "Scout", "instructions": "x"}, None, None, []),
    ("agent_manage", {"action": "pause", "agent": "Scout"}, None, None, []),
    ("agent_manage", {"action": "resume", "agent": "Scout"}, None, None, []),
    ("agent_manage", {"action": "run", "agent": "Scout"}, None, None, []),
    ("agent_manage", {"action": "remember", "note": "n"}, None, None, []),
    ("agent_manage", {"action": "list"}, None, None, []),
    ("agent_manage", {"action": "activity", "agent": "Scout"}, None, None, []),
])
def test_keys(tool, args, ev, au, keys):
    assert list(ta.keys_for(tool, args, "s1", lookup=lookup_with(ev, au))) == keys


class Appr:
    def __init__(self, auto=False, allow=()):
        self.auto, self.allow, self.asked = auto, set(allow), []

    def is_auto(self, sid):
        return self.auto

    def auto_allowed(self, sid, key):
        return self.auto and key in self.allow

    def _ask(self, tool, args, message, key, sid, *, auto_key=False, **kw):
        self.asked.append((tool, key, message, auto_key))
        return {"action": "approve", "message": message, "rule_key": f"vixi_ask:{key}:{tool}"}


ARGS = {"title": "Lunch", "attendees": [{"email": "a@b.com"}]}


def test_allowed_in_auto_runs_silently():
    a = Appr(auto=True, allow={"send_as_you"})
    assert ta.decide("calendar_create_event", ARGS, "s1", lookup=lookup_with(), approvals_mod=a) is None and not a.asked


def test_not_allowed_in_auto_asks_with_key():
    a = Appr(auto=True)
    out = ta.decide("calendar_create_event", ARGS, "s1", lookup=lookup_with(), approvals_mod=a)
    assert out["action"] == "approve" and out["rule_key"] == "vixi_ask:send_as_you:calendar_create_event"
    assert "Not allowed in Auto yet" in a.asked[0][2] and "a@b.com" in a.asked[0][2] and a.asked[0][3] is True


def test_ask_chat_asks_too():
    a = Appr(auto=False)
    out = ta.decide("calendar_delete_event", {"id": "e1"}, "s1", lookup=lookup_with(EV_GUESTS), approvals_mod=a)
    assert out["action"] == "approve" and a.asked[0][1] == "destructive" and "Not allowed" not in a.asked[0][2]


def test_agent_delete_asks_with_the_agents_name():
    a = Appr(auto=False)
    out = ta.decide("agent_manage", {"action": "delete", "agent": "ag_1"}, "s1", lookup=lookup_with(ag={"id": "ag_1", "name": "Scout"}),
                    approvals_mod=a)
    assert out["action"] == "approve" and out["rule_key"] == "vixi_ask:destructive:agent_manage"
    assert a.asked[0][1] == "destructive" and "Delete the agent “Scout”" in a.asked[0][2] and "Not allowed" not in a.asked[0][2]
    a = Appr(auto=True)                                                     # Auto without `destructive` allowed still asks
    ta.decide("agent_manage", {"action": "delete", "agent": "Scout"}, "s1", lookup=lookup_with(), approvals_mod=a)
    assert "Delete the agent “Scout”" in a.asked[0][2] and "Not allowed in Auto yet" in a.asked[0][2]
    for action in ("create", "pause", "run", "remember", "list"):           # the hook lets every other action through
        assert ta.pre_tool_call(tool_name="agent_manage", session_id="s1", args={"action": action, "agent": "Scout"}) is None
    assert "todo_delete" not in ta.GATED and "todo_suggest" not in ta.GATED


def test_hook_ignores_other_tools_and_fails_closed(monkeypatch):
    assert ta.pre_tool_call(tool_name="terminal", args={}) is None
    monkeypatch.setattr(ta, "decide", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("x")))
    assert ta.pre_tool_call(tool_name="calendar_respond", args={"id": "e1"})["action"] == "approve"


def test_default_auto_deletes_and_invites_without_a_card():
    """Owner policy 2026-11-09: with the default allow-list (everything), an Auto chat deletes a series, a guest event or an
    automation with history, and sends invites, with no card."""
    from hermes_cloud.permissions import DEFAULT_AUTO_ALLOW
    a = Appr(auto=True, allow=DEFAULT_AUTO_ALLOW)
    look = lookup_with(EV_GUESTS, {"name": "x", "runCount": 4}, {"name": "Scout"})
    for tool, args in (("calendar_delete_event", {"id": "e1"}), ("calendar_delete_event", {"id": "gone", "scope": "all"}),
                       ("automation_delete", {"id": "a1"}), ("calendar_create_event", ARGS), ("calendar_respond", {"id": "e1"}),
                       ("agent_manage", {"action": "delete", "agent": "Scout"})):
        assert ta.decide(tool, args, "s1", lookup=look, approvals_mod=a) is None, tool
    assert not a.asked

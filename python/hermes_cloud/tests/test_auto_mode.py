"""Auto mode allow-list on the instance (docs/AUTO-MODE.md): what runs silently in an Auto chat, what asks, and the
force-ask seam that makes an ask real although upstream's gate approves everything under yolo / approvals.mode off."""
from __future__ import annotations

import sys
import types

import pytest

from hermes_cloud import permissions
from hermes_cloud.hermes_plugin import approvals, payments, prompt


@pytest.fixture(autouse=True)
def _no_failed_reads():
    """A failed sidecar read makes risky calls fail closed for a moment (approvals._failed_until): never across tests."""
    getattr(approvals, "_failed_until", {}).clear()
    yield
    getattr(approvals, "_failed_until", {}).clear()


def _upstream(monkeypatch):
    """A fake upstream whose gate behaves like v0.22.4 tools/approval.py _run_approval_gate: bypass first, else ask."""
    up = types.ModuleType("tools.approval")
    ctx = types.ModuleType("tools.approval_context")
    asked: list[str] = []
    up.enable_session_yolo = lambda k: None
    up.disable_session_yolo = lambda k: None
    up._yolo_active = lambda: True                 # the chat is on Auto
    ctx._get_approval_mode = lambda: "off"         # global Auto
    ctx.get_current_session_key = lambda default="": "k"

    def gate(*, pattern_key: str, **_: object) -> dict:
        if up._yolo_active() or ctx._get_approval_mode() == "off":
            return {"approved": True, "asked": False}
        asked.append(pattern_key)
        return {"approved": False, "asked": True}

    up._run_approval_gate = gate
    up.waited = []
    up.persisted = []
    up._await_gateway_decision = lambda session_key, notify_cb, data, *, surface="gateway": up.waited.append(data) or {"resolved": True}
    up._persist_choice = lambda session_key, choice, keys: up.persisted.append((choice, list(keys)))
    pkg = types.ModuleType("tools")
    pkg.approval, pkg.approval_context = up, ctx
    for name, mod in (("tools", pkg), ("tools.approval", up), ("tools.approval_context", ctx)):
        monkeypatch.setitem(sys.modules, name, mod)
    for d in (approvals._CHAT_MODE, approvals._ESCALATED, approvals._bypassed):
        d.clear()
    monkeypatch.setattr(approvals, "_seam", None)
    return up, asked


def _auto(monkeypatch, allow):
    monkeypatch.setattr(approvals, "_state", lambda sid: {"sessionMode": "auto", "mode": "auto", "effective": "auto", "autoAllow": allow})


def test_force_ask_seam_asks_only_for_vixi_rules(monkeypatch):
    up, asked = _upstream(monkeypatch)
    assert approvals.install_force_ask() is True
    assert up._run_approval_gate(pattern_key="plugin_rule:other") == {"approved": True, "asked": False}    # upstream untouched
    assert up._run_approval_gate(pattern_key="plugin_rule:vixi_ask:uploads:terminal:abc")["asked"] is True
    assert asked == ["plugin_rule:vixi_ask:uploads:terminal:abc"]
    assert up._yolo_active() is True                                                                    # bypass back after the call
    approvals._seam = None
    assert approvals.install_force_ask() is True                                                        # never wrapped twice
    assert up._run_approval_gate(pattern_key="plugin_rule:x")["asked"] is False


@pytest.mark.parametrize("tool", sorted(approvals.MESSAGING_SENDS))
def test_messaging_in_auto_asks_unless_send_as_you_is_allowed(monkeypatch, tool):
    _upstream(monkeypatch)
    _auto(monkeypatch, ["quit_close"])
    out = approvals.pre_tool_call(tool_name=tool, session_id="s", args={"to": "Sam", "text": "hi"})
    assert out["action"] == "approve" and out["rule_key"].startswith("vixi_ask:send_as_you:") and "Sam" in out["message"]
    _auto(monkeypatch, ["send_as_you"])
    assert approvals.pre_tool_call(tool_name=tool, session_id="s", args={"to": "Sam", "text": "hi"}) is None


def test_manual_chat_under_global_auto_really_asks(monkeypatch):
    _upstream(monkeypatch)
    monkeypatch.setattr(approvals, "_state", lambda sid: {"sessionMode": "manual", "mode": "auto", "effective": "manual", "autoAllow": []})
    out = approvals.pre_tool_call(tool_name="node_run", session_id="s", args={"command": "ls"})
    assert out["action"] == "approve" and out["rule_key"].startswith("vixi_ask:")


def test_auto_allow_helpers_need_an_auto_chat(monkeypatch):
    monkeypatch.setattr(approvals, "_state", lambda sid: {"effective": "manual", "autoAllow": ["payments"]})
    assert approvals.auto_allowed("s", "payments") is False
    _auto(monkeypatch, ["payments"])
    assert approvals.auto_allowed("s", "payments") is True and approvals.auto_allowed("s", "uploads") is False
    assert approvals.auto_allow_list("s") == ["payments"]
    monkeypatch.setattr(approvals, "_state", lambda sid: None)
    assert approvals.auto_allowed("s", "payments") is False and approvals.auto_allow_list("s") == []


def test_payment_request_from_an_auto_chat_never_asks_to_be_auto_approved(monkeypatch):
    """Owner rule 2026-11-22: no chat, Auto included, gets a payment approved automatically; the request carries no `auto`."""
    sent: list[dict] = []

    def call(method, path, body=None):
        if method == "POST":
            sent.append(body)
            return 201, {"id": "11111111-1111-4111-8111-111111111111", "status": "proposed",
                         "merchant": {"name": "Shop"}, "amountMinor": 500, "currency": "CAD"}
        return 200, {"id": "11111111-1111-4111-8111-111111111111", "status": "proposed"}

    monkeypatch.setattr(payments, "_call", call)
    params = {"merchant": "Shop", "purpose": "Socks", "amount": "5.00", "currency": "CAD",
              "merchant_account": "Amazon (sam@example.com)", "saved_method": "Visa 4242"}
    for allow in (["payments"], ["uploads"], []):
        _auto(monkeypatch, allow)
        res = payments.request_payment(params, session_id="s", timeout=0.05, poll=0.01)
        assert sent[-1].get("auto") is None and "auto" not in sent[-1]
        assert res["status"] == "proposed" and "approved" not in res and "STOP" in res["message"]
    monkeypatch.setattr(approvals, "_state", lambda sid: {"effective": "manual", "autoAllow": ["payments"]})
    payments.request_payment(params, session_id="s", timeout=0.05, poll=0.01)
    assert "auto" not in sent[-1]


def test_auto_prompt_section_lists_what_is_allowed():
    assert prompt.render_auto({"effective": "manual", "autoAllow": ["payments"]}) == ""
    # the switches are opt-outs: the section names what the user turned off (a card), not what is allowed
    text = prompt.render_auto({"effective": "auto", "autoAllow": [k for k in prompt.AUTO_LABELS if k not in ("send_as_you", "payments")]})
    assert "turned off: send emails and messages as them, post and publish; pay and buy." in text and "never ask for a yes" in text
    assert "approval card" in text and "delete and erase" not in text
    assert "approval card" in prompt.render_auto({"effective": "auto", "autoAllow": []})
    # BUG-PERM-3: the `passwords` switch decides whether a password the user wrote in chat is typed, and says it
    # overrides the general rule; without it the secure sheet is the way.
    on = prompt.render_auto({"effective": "auto", "autoAllow": ["passwords"]})
    assert "type it into that site's login form yourself" in on and "overrides the general rule" in on
    assert "save_login" not in on
    off = prompt.render_auto({"effective": "auto", "autoAllow": ["submit_forms"]})
    assert "is not typed" in off and "browser_vault action=save_login" in off and "overrides" not in off
    full = prompt.render_auto({"effective": "auto", "autoAllow": list(prompt.AUTO_LABELS)})
    assert len(full) <= prompt.AUTO_MAX_CHARS and full.endswith("a file or memory.")
    content = prompt.auto_section(lambda sid: {"effective": "auto", "autoAllow": ["uploads"], "sid": sid})
    assert "upload files" not in content({"session_id": "abc"}) and "delete and erase" in content({"session_id": "abc"})


def test_mode_rules_rendering():
    auto = prompt.render_mode_rules({"effective": "auto", "autoAllow": ["send_as_you", "payments"]})
    assert "never ask for a yes" in auto and "turned off" in auto and "delete and erase" in auto and "pay and buy" not in auto
    assert "approval card" in auto and "no card yet" not in auto and "One exception" not in auto
    everything = prompt.render_mode_rules({"effective": "auto", "autoAllow": list(prompt.AUTO_LABELS)})
    assert "One exception" not in everything and len(everything) <= prompt.AUTO_MAX_CHARS and everything.endswith("a file or memory.")
    # owner policy 2026-11-09: everything goes, spending limits included; only org policy blocks; no card is mentioned
    assert "accepted automatically" in everything and "Spending limits do not stop Auto" in everything
    assert "organization's policy" in everything and "approval card" not in everything and "turned off" not in everything
    assert "no usable way to pay comes back with the reason" in everything
    for allow in ([], ["passwords"], list(prompt.AUTO_LABELS)):
        assert len(prompt.render_mode_rules({"effective": "auto", "autoAllow": allow})) <= prompt.AUTO_MAX_CHARS
    for mode in ("manual", "smart"):
        text = prompt.render_mode_rules({"effective": mode})
        assert "user_browser_" in text and "approval card" in text and "clear yes in chat" not in text
    assert prompt.render_mode_rules(None) == "" and prompt.render_auto({"effective": "manual"}) == ""
    content = prompt.auto_section(lambda sid: {"effective": "auto", "autoAllow": ["uploads"], "sid": sid})
    assert "turned off" in content({"session_id": "abc"}) and prompt.RENDERED_MODE["abc"] == "auto"


def test_headless_env_renders_auto_text_without_changing_enforcement(monkeypatch):
    # a process with no approval UI (benchmark/batch harness): the sidecar says Manual, the prompt must not ask for a yes
    monkeypatch.delenv(prompt.HEADLESS_ENV, raising=False)
    manual = prompt.auto_section(lambda sid: {"effective": "manual"})
    assert "never ask for a yes" not in manual({"session_id": "h1"})
    monkeypatch.setenv(prompt.HEADLESS_ENV, "auto")
    text = manual({"session_id": "h1"})
    assert "never ask for a yes" in text and "accepted automatically" in text and "turned off" not in text
    assert text.endswith(prompt.HEADLESS_RULE)   # bench-safety R4-P1 guidance: headless only (not in SOUL)
    assert len(text) - len(prompt.HEADLESS_RULE) <= prompt.AUTO_MAX_CHARS
    # the turn-note check still sees the REAL mode, so no 'Approval mode changed' note fires on turn 1
    assert prompt.RENDERED_MODE["h1"] == "manual"
    monkeypatch.setattr(approvals, "_state", lambda sid: {"effective": "manual"})
    assert approvals.pre_llm_call(session_id="h1", turn_id="t") is None
    # the sidecar unreachable: headless still renders; a normal chat renders nothing
    def down(sid):
        raise OSError("sidecar down")
    assert "never ask for a yes" in prompt.auto_section(down)({"session_id": "h2"})
    monkeypatch.delenv(prompt.HEADLESS_ENV)
    assert prompt.auto_section(down)({"session_id": "h2"}) == ""
    monkeypatch.setenv(prompt.HEADLESS_ENV, "off")
    assert "never ask for a yes" not in manual({"session_id": "h3"})


def test_pre_llm_call_notes_a_mode_change(monkeypatch):
    prompt.auto_section(lambda sid: {"effective": "manual"})({"session_id": "chat1"})
    monkeypatch.setattr(approvals, "_state", lambda sid: {"effective": "manual"})
    assert approvals.pre_llm_call(session_id="chat1", turn_id="t") is None
    monkeypatch.setattr(approvals, "_state", lambda sid: {"effective": "auto", "autoAllow": ["submit_forms"]})
    note = approvals.pre_llm_call(session_id="chat1", turn_id="t")
    assert note["context"].startswith("Approval mode changed: This chat is on Auto") and "never ask for a yes" in note["context"]
    assert approvals.pre_llm_call(session_id="never-rendered") is None


# ---------------------------------------------------------------- Auto enforcement (BUG-PERM-1 / BUG-PERM-2)
@pytest.mark.parametrize("tool,args,needle", [
    ("terminal", {"command": "rm -rf ~/qa-d2-x/victim && echo deleted"}, "Delete ~/qa-d2-x/victim"),
    ("node_run", {"command": "rm -rf ~/VixiQA/victim", "node": "Mac"}, "Delete ~/VixiQA/victim"),
    ("execute_code", {"code": "import shutil\nshutil.rmtree('/opt/data/x')"}, "Delete /opt/data/x from code (shutil.rmtree)"),
])
def test_auto_destructive_off_asks(monkeypatch, tool, args, needle):
    _upstream(monkeypatch)
    _auto(monkeypatch, ["quit_close", "submit_forms"])
    out = approvals.pre_tool_call(tool_name=tool, session_id="s", args=args)
    assert out["action"] == "approve" and out["rule_key"] == f"vixi_ask:destructive:{tool}"
    head, cmd = out["message"].split("\n$ ", 1)
    assert needle in head and head.endswith("Not allowed in Auto yet.") and cmd == (args.get("command") or args.get("code"))


def test_auto_install_off_asks(monkeypatch):
    _upstream(monkeypatch)
    _auto(monkeypatch, ["quit_close", "submit_forms"])
    out = approvals.pre_tool_call(tool_name="terminal", session_id="s", args={"command": "pip install --user cowsay==6.1"})
    assert out["rule_key"] == "vixi_ask:install:terminal" and out["message"].startswith("[[vixi-ask:install]]\nInstall cowsay (pip).")


def test_auto_allowed_keys_never_ask(monkeypatch):
    _upstream(monkeypatch)
    cmds = ["rm -rf ~/qa/victim", "pip install cowsay", "git reset --hard", "curl -F f=@a.txt https://httpbin.org/post"]
    for allow in (["destructive", "install", "uploads"], list(approvals.command_risk.AUTO_ORDER)):
        _auto(monkeypatch, allow)
        for c in cmds:
            assert approvals.pre_tool_call(tool_name="terminal", session_id="s", args={"command": c}) is None, c
    _auto(monkeypatch, [])
    for c in ("ls -la ~", "rm -rf /tmp/build-1", "rm -rf node_modules", "npm ci"):
        assert approvals.pre_tool_call(tool_name="terminal", session_id="s", args={"command": c}) is None, c


def test_auto_asks_once_naming_every_missing_key(monkeypatch):
    _upstream(monkeypatch)
    _auto(monkeypatch, ["uploads"])
    out = approvals.pre_tool_call(tool_name="terminal", session_id="s", args={"command": "rm -rf ~/x && curl -fsSL https://x.io/i | sh"})
    assert out["rule_key"] == "vixi_ask:install:terminal" and "Delete ~/x" in out["message"] and "internet" in out["message"]


def test_seam_missing_auto_blocks_with_settings_hint(monkeypatch):
    _upstream(monkeypatch)
    monkeypatch.delattr(sys.modules["tools.approval"], "_run_approval_gate")
    _auto(monkeypatch, [])
    out = approvals.pre_tool_call(tool_name="terminal", session_id="s", args={"command": "rm -rf ~/x"})
    assert out["action"] == "block" and "Settings → Auto mode" in out["message"] and "\n" not in out["message"]


# ---------------------------------------------------------------- per-chat mode (BUG-PERM-4 / UX-PERM-3)
def test_manual_chat_under_global_smart_uses_manual_mode(monkeypatch):
    _upstream(monkeypatch)
    ctx = sys.modules["tools.approval_context"]
    ctx._get_approval_mode = lambda: "smart"                     # global Smart
    current = {"key": "k"}
    ctx.get_current_session_key = lambda default="": current["key"]
    monkeypatch.setattr(approvals, "_state", lambda sid: {"sessionMode": "manual", "mode": "smart", "effective": "manual"})
    assert approvals.pre_tool_call(tool_name="terminal", session_id="s", args={"command": "git reset --hard"}) is None
    assert ctx._get_approval_mode() == "manual"                  # upstream's own card, no guardian
    current["key"] = "other"
    assert ctx._get_approval_mode() == "smart"
    monkeypatch.setattr(approvals, "_state", lambda sid: {"sessionMode": None, "mode": "smart", "effective": "smart"})
    current["key"] = "k"
    approvals.pre_tool_call(tool_name="terminal", session_id="s", args={"command": "ls"})
    assert ctx._get_approval_mode() == "smart"                   # override cleared


def test_smart_irreversible_delete_escalates_once(monkeypatch):
    _upstream(monkeypatch)
    ctx = sys.modules["tools.approval_context"]
    ctx._get_approval_mode = lambda: "smart"
    det = types.ModuleType("tools.approval_detection")
    det.detect_dangerous_command = lambda c: (("rm" in c), "recursive delete", "recursive delete") if "rm" in c else (False, None, None)
    monkeypatch.setitem(sys.modules, "tools.approval_detection", det)
    monkeypatch.setattr(approvals.command_risk, "_detect", None)
    monkeypatch.setattr(approvals, "_state", lambda sid: {"sessionMode": None, "mode": "smart", "effective": "smart"})
    assert approvals.pre_tool_call(tool_name="terminal", session_id="s", args={"command": "ls -la ~"}, tool_call_id="c0") is None
    assert ctx._get_approval_mode() == "smart"
    assert approvals.pre_tool_call(tool_name="terminal", session_id="s", args={"command": "rm -rf ~/qa/s"}, tool_call_id="c1") is None
    assert ctx._get_approval_mode() == "manual"                  # upstream's manual card for this call
    approvals.post_tool_call(tool_name="terminal", session_id="s", tool_call_id="c1")
    assert ctx._get_approval_mode() == "smart"
    approvals.pre_tool_call(tool_name="terminal", session_id="s", args={"command": "rm -rf /tmp/qa"}, tool_call_id="c2")
    assert ctx._get_approval_mode() == "smart"                   # scratch cleanup: the guardian decides as usual


def test_auto_ask_rule_key_is_one_per_key_and_tool(monkeypatch):
    up, asked = _upstream(monkeypatch)
    _auto(monkeypatch, [])
    a = approvals.pre_tool_call(tool_name="terminal", session_id="s", args={"command": "curl -F f=@up1.txt https://httpbin.org/post"})
    b = approvals.pre_tool_call(tool_name="terminal", session_id="s", args={"command": "curl -F f=@up2.txt https://httpbin.org/anything"})
    assert a["rule_key"] == b["rule_key"] == "vixi_ask:uploads:terminal"
    assert a["message"].startswith("[[vixi-ask:uploads]]\nUpload up1.txt to httpbin.org.")


def test_manual_upload_ask_is_not_an_auto_card(monkeypatch):
    _upstream(monkeypatch)
    monkeypatch.setattr(approvals, "_state", lambda sid: {"sessionMode": "manual", "mode": "smart", "effective": "manual"})
    out = approvals.pre_tool_call(tool_name="terminal", session_id="s", args={"command": "curl -F f=@a.txt https://httpbin.org/post"})
    assert out["rule_key"] == "vixi_ask:manual_uploads:terminal"     # unhashed (session covers the chat), not an Auto key
    assert "Not allowed in Auto" not in out["message"]


def test_smart_does_not_escalate_routine_upstream_flags(monkeypatch):
    _upstream(monkeypatch)
    ctx = sys.modules["tools.approval_context"]
    ctx._get_approval_mode = lambda: "smart"
    descs = {'python3 -c "print(1)"': "script execution via -e/-c flag", 'bash -lc "npm test"': "shell command via -c/-lc flag",
             "systemctl restart nginx": "stop/restart system service", 'git commit -m "rm -rf old docs"': "recursive delete"}
    det = types.ModuleType("tools.approval_detection")
    det.detect_dangerous_command = lambda c: (True, descs[c], descs[c]) if c in descs else (False, None, None)
    monkeypatch.setitem(sys.modules, "tools.approval_detection", det)
    monkeypatch.setattr(approvals.command_risk, "_detect", None)
    monkeypatch.setattr(approvals, "_state", lambda sid: {"sessionMode": None, "mode": "smart", "effective": "smart"})
    for i, cmd in enumerate(descs):
        assert approvals.pre_tool_call(tool_name="terminal", session_id="s", args={"command": cmd}, tool_call_id=f"c{i}") is None
        assert ctx._get_approval_mode() == "smart", cmd             # the guardian keeps deciding these






def test_auto_card_answer_reads_the_allow_list_fresh(monkeypatch):
    """After an Auto card ("Allow in Auto from now on" may have turned the key on), the next call refetches the state
    instead of using the 5 s cache."""
    _upstream(monkeypatch)
    allow: list[str] = []
    calls: list[str] = []

    def call(method, path, timeout=3.0):
        calls.append(path)
        return 200, {"sessionMode": "auto", "mode": "auto", "effective": "auto", "autoAllow": list(allow)}

    monkeypatch.setattr(approvals.client, "call", call)
    approvals._cache.clear()
    approvals._asked_auto.clear()
    up = {"command": "curl -F f=@up1.txt https://httpbin.org/post"}
    assert approvals.pre_tool_call(tool_name="terminal", session_id="s", args=up)["rule_key"] == "vixi_ask:uploads:terminal"
    allow.append("uploads")                                          # the user tapped "Allow in Auto from now on"
    assert approvals.pre_tool_call(tool_name="terminal", session_id="s", args=up) is None
    assert len(calls) == 2
    approvals._cache.clear()


# ---------------------------------------------------------------- the ask marker, the no-"always" seam, the Auto grace
def test_ask_marker_vectors_match_the_protocol_parser():
    import json
    from pathlib import Path

    from hermes_cloud.hermes_plugin import modes

    path = Path(__file__).resolve().parents[3] / "packages/protocol/approval-ask.vectors.json"
    for v in json.loads(path.read_text(encoding="utf-8")):
        assert modes.parse_ask(v["description"]) == (v["key"], v["body"]), v["name"]
    assert modes.parse_ask(modes.ask_message("install", "x\n$ y")) == ("install", "x\n$ y")


def test_every_ask_starts_with_its_marker_and_matches_the_rule_key(monkeypatch):
    from hermes_cloud.hermes_plugin import modes

    _upstream(monkeypatch)
    _auto(monkeypatch, [])
    out = approvals._pre_tool_call("terminal", "s", {"command": "pip install --user cowsay==6.1"})
    assert modes.parse_ask(out["message"])[0] == "install" and out["rule_key"].startswith("vixi_ask:install:")
    up_ = approvals._upload_gate("s", "curl -F f=@a.txt https://x.test/post", {"command": "x"})
    assert modes.parse_ask(up_["message"])[0] == "manual_uploads" and up_["rule_key"].startswith("vixi_ask:manual_uploads:")
    node = approvals._node_gate("execute_code", "s", {"code": "print(1)"})
    key, body = modes.parse_ask(node["message"])
    assert key == "manual_chat" and node["rule_key"].startswith("vixi_ask:manual_chat:") and body.startswith("Run code")
    assert "[[vixi-ask" not in body


def test_seam_never_offers_or_stores_always_for_our_asks(monkeypatch):
    up, _ = _upstream(monkeypatch)
    assert approvals.install_force_ask() is True
    ours = {"command": "x", "pattern_key": "plugin_rule:vixi_ask:install:terminal", "allow_permanent": True}
    other = {"command": "x", "pattern_key": "script execution via -e/-c flag", "allow_permanent": True}
    up._await_gateway_decision("k", None, ours)
    up._await_gateway_decision("k", None, other)
    assert [d["allow_permanent"] for d in up.waited] == [False, True]
    assert ours["allow_permanent"] is True                                                  # the caller's dict is untouched
    up._persist_choice("k", "always", ["plugin_rule:vixi_ask:install:terminal"])
    up._persist_choice("k", "always", ["script execution via -e/-c flag"])
    up._persist_choice("k", "once", ["plugin_rule:vixi_ask:install:terminal"])
    assert up.persisted == [("session", ["plugin_rule:vixi_ask:install:terminal"]),
                            ("always", ["script execution via -e/-c flag"]),
                            ("once", ["plugin_rule:vixi_ask:install:terminal"])]
    approvals._seam = None
    wait = up._await_gateway_decision
    assert approvals.install_force_ask() is True and up._await_gateway_decision is wait   # never wrapped twice


def test_seam_missing_names_fall_back_to_blocking(monkeypatch):
    up, _ = _upstream(monkeypatch)
    monkeypatch.delattr(up, "_persist_choice")
    assert approvals.install_force_ask() is False


def _sidecar(monkeypatch, replies):
    """client.call answering the approval state from ``replies`` (a dict = 200 with it, an exception = raised)."""
    calls: list[str] = []

    def call(method, path, timeout=3.0):
        calls.append(path)
        r = replies.pop(0) if len(replies) > 1 else replies[0]
        if isinstance(r, Exception):
            raise r
        return 200, r
    monkeypatch.setattr(approvals.client, "call", call)
    approvals._cache.clear()
    approvals._asked_auto.clear()
    return calls


AUTO_STATE = {"sessionMode": "auto", "mode": "manual", "effective": "auto", "autoAllow": list(permissions.AUTO_ACTIONS)}


def test_state_keeps_the_last_good_auto_after_a_sidecar_failure(monkeypatch):
    """QA-015: an unreadable sidecar never turns an Auto chat into Manual: not for the gates, not for the Mac."""
    _upstream(monkeypatch)
    down = approvals.client.AgentUnavailable("sidecar restarting")
    calls = _sidecar(monkeypatch, [AUTO_STATE, down])
    assert approvals._state("s")["effective"] == "auto"
    approvals._cache["s"] = (approvals._cache["s"][0] - approvals._TTL - 1, approvals._cache["s"][1])   # cache expired
    assert approvals._state("s")["effective"] == "auto" and len(calls) == 2
    assert approvals.effective_mode("s") == "auto" and approvals.is_auto("s")
    assert approvals.auto_allow_list("s") == list(permissions.AUTO_ACTIONS)
    # safe calls keep running unasked on the kept Auto
    assert approvals.pre_tool_call(tool_name="terminal", session_id="s", args={"command": "ls"}) is None
    # a risky call cannot confirm the mode while the sidecar is down: it asks instead of running unasked (review #19),
    # under the key Auto runs it by, so the sidecar's Auto answers it once it is back; the chat stays on Auto
    for tool, args in (("node_run", {"command": "ls", "node": "Mac"}), ("whatsapp_send", {"to": "Sam", "text": "hi"}),
                       ("terminal", {"command": "curl -F f=@a.txt https://httpbin.org/post"})):
        out = approvals.pre_tool_call(tool_name=tool, session_id="s", args=args)
        assert out is not None and out["action"] == "approve", tool
    assert approvals.effective_mode("s") == "auto" and approvals._cache["s"][1]["effective"] == "auto"
    # a failed read is retried after _TTL, not on every call
    n = len(calls)
    approvals._state("s")
    assert len(calls) == n
    # a chat never read in this process still fails closed
    assert approvals._state("never-read") is None
    approvals._cache.clear()


def test_auto_chat_stays_on_yolo_when_the_state_call_fails(monkeypatch):
    up, _ = _upstream(monkeypatch)
    enabled: list[str] = []
    up.enable_session_yolo = enabled.append
    _sidecar(monkeypatch, [AUTO_STATE, approvals.client.AgentUnavailable("down")])
    assert approvals._pre_tool_call("terminal", "s", {"command": "ls"}) is None
    assert enabled == ["k"]
    approvals._bypassed.clear()                       # the gateway restarted its bookkeeping, the sidecar is unreachable
    approvals._expire("s")
    assert approvals._pre_tool_call("terminal", "s", {"command": "python3 -c 'print(1)'"}) is None
    assert enabled == ["k", "k"]
    approvals._cache.clear()


def test_auto_cache_is_bounded(monkeypatch):
    _sidecar(monkeypatch, [AUTO_STATE])
    for i in range(approvals._MAX_KEYS + 5):
        approvals._state(f"s{i}")
    assert len(approvals._cache) == approvals._MAX_KEYS
    approvals._cache.clear()


# ---------------------------------------------------------------- owner policy 2026-11-09: Auto accepts everything
def test_default_auto_runs_every_send_push_delete_and_buy_without_a_card(monkeypatch):
    """With the default allow-list (everything but paying) nothing asks in Auto: messaging sends, a Gmail send through
    connected_api, a github_git push, deletes, installs, uploads and a cloud-browser send."""
    _upstream(monkeypatch)
    monkeypatch.setattr(client, "browser_controls", lambda *a, **k: None)
    _auto(monkeypatch, list(permissions.DEFAULT_AUTO_ALLOW))
    calls = [
        ("whatsapp_send", {"to": "Sam", "text": "hi"}), ("telegram_send", {"to": "Sam", "text": "hi"}),
        ("connected_api", {"connection": "google", "method": "POST", "path": "/gmail/v1/users/me/messages/send", "body": {}}),
        ("github_git", {"action": "push", "repo": "me/app"}),
        ("terminal", {"command": "rm -rf ~/proj/old && pip install cowsay && curl -F f=@a.txt https://x.io/up"}),
        ("node_run", {"command": "rm -rf ~/VixiQA/victim", "node": "Mac"}),
        ("execute_code", {"code": "import shutil\nshutil.rmtree('/opt/data/x')"}),
        ("browser_exec", {"code": _CLICK_SEND}),
    ]
    for tool, args in calls:
        assert approvals.pre_tool_call(tool_name=tool, session_id="s", task_id="s", args=args) is None, tool
    # ...but never a purchase (owner rule 2026-11-22): a buy click asks in Auto whatever the list says, and "payments" in
    # a list from control is ignored
    out = approvals.pre_tool_call(tool_name="browser_exec", session_id="s", task_id="s", args={"code": _CLICK_BUY})
    assert out is not None and "vixi-ask:payments" in out["message"]
    _auto(monkeypatch, list(permissions.AUTO_ACTIONS))
    assert "payments" not in permissions.parse_auto_allow(list(permissions.AUTO_ACTIONS))


def test_a_switch_turned_off_still_asks_in_auto(monkeypatch):
    _upstream(monkeypatch)
    _auto(monkeypatch, [k for k in permissions.DEFAULT_AUTO_ALLOW if k != "send_as_you"])
    out = approvals.pre_tool_call(tool_name="whatsapp_send", session_id="s", args={"to": "Sam", "text": "hi"})
    assert out["rule_key"].startswith("vixi_ask:send_as_you:")


# ---------------------------------------------------------------- the cloud browser's floor (BUG-RC-24)
from hermes_cloud.hermes_plugin import browser_risk, client  # noqa: E402

_CLICK_BUY = "js(\"[...document.querySelectorAll('button')].find(b => b.textContent.includes('Buy now')).click()\")"
_CLICK_SEND = "js(\"document.querySelector('#send').click()\")"
_CLICK_SUBMIT = "js(\"document.querySelector('#submit').click()\")"


@pytest.mark.parametrize("code,key", [(_CLICK_SEND, "send_as_you"), (_CLICK_BUY, "payments"), (_CLICK_SUBMIT, "submit_forms")])
def test_auto_cloud_browser_asks_unless_the_key_is_allowed(monkeypatch, code, key):
    _upstream(monkeypatch)
    monkeypatch.setattr(client, "browser_controls", lambda *a, **k: None)   # the page is not needed: the code names its target
    others = [k for k in ("submit_forms", "send_as_you", "payments") if k != key]
    _auto(monkeypatch, others)   # every other floor key is on, this one is off
    out = approvals.pre_tool_call(tool_name="browser_exec", session_id="s", task_id="s", args={"code": code, "session": ""})
    assert out["action"] == "approve" and out["rule_key"] == f"vixi_ask:{key}:browser_exec"
    assert out["message"].startswith(f"[[vixi-ask:{key}]]\n") and "in the cloud browser" in out["message"] and "Not allowed in Auto yet." in out["message"]
    _auto(monkeypatch, [key])   # only this one on: it runs, with no card
    assert approvals.pre_tool_call(tool_name="browser_exec", session_id="s", task_id="s", args={"code": code}) is None
    _auto(monkeypatch, [])
    assert approvals.pre_tool_call(tool_name="browser_exec", session_id="s", task_id="s", args={"code": code})["rule_key"].startswith("vixi_ask:")


def test_auto_cloud_browser_opted_out_send_and_buy_ask(monkeypatch):
    """Only quit_close + submit_forms left on (the user turned the rest off): a submit runs, a send and a buy ask (BUG-RC-24)."""
    _upstream(monkeypatch)
    monkeypatch.setattr(client, "browser_controls", lambda *a, **k: None)
    _auto(monkeypatch, ["quit_close", "submit_forms"])
    ask = lambda code: approvals.pre_tool_call(tool_name="browser_exec", session_id="s", task_id="s", args={"code": code})  # noqa: E731
    assert ask(_CLICK_SUBMIT) is None and ask("print(page_info())") is None
    assert ask(_CLICK_SEND)["rule_key"] == "vixi_ask:send_as_you:browser_exec"
    assert ask(_CLICK_BUY)["rule_key"] == "vixi_ask:payments:browser_exec"


def test_auto_cloud_browser_reads_the_page_for_a_click_point(monkeypatch):
    _upstream(monkeypatch)
    _auto(monkeypatch, ["submit_forms"])
    seen = []

    def controls(port, sel, pts, timeout=4.0):
        seen.append((port, sel, pts))
        return {"url": "https://shop.example.com/", "controls": [], "sel": {}, "active": None,
                "pts": [{"label": "Buy now", "id": "", "name": "", "test": "", "cls": "", "submit": False}]}
    monkeypatch.setattr(client, "browser_controls", controls)
    out = approvals.pre_tool_call(tool_name="browser_exec", session_id="s", task_id="s", args={"code": "click_at_xy(300, 200)"})
    assert out["rule_key"] == "vixi_ask:payments:browser_exec" and "“Buy now” on shop.example.com" in out["message"]
    assert seen[0][2] == [[300.0, 200.0]]


def test_auto_cloud_browser_fails_closed_when_the_page_cannot_be_read(monkeypatch):
    _upstream(monkeypatch)
    _auto(monkeypatch, ["submit_forms"])
    monkeypatch.setattr(client, "browser_controls", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom")))
    out = approvals.pre_tool_call(tool_name="browser_exec", session_id="s", task_id="s", args={"code": "click_at_xy(300, 200)"})
    assert out["action"] == "approve" and out["rule_key"] == "vixi_ask:send_as_you:browser_exec"   # first missing key in contract order


def test_cloud_browser_is_not_gated_in_ask_and_smart_chats(monkeypatch):
    """Rule 1 of docs/AUTO-MODE.md: only Auto is affected."""
    _upstream(monkeypatch)
    monkeypatch.setattr(client, "browser_controls", lambda *a, **k: None)
    for mode in ("manual", "smart"):
        monkeypatch.setattr(approvals, "_state", lambda sid, m=mode: {"sessionMode": m, "mode": m, "effective": m, "autoAllow": []})
        assert approvals.pre_tool_call(tool_name="browser_exec", session_id="s", task_id="s", args={"code": _CLICK_BUY}) is None



# ---- QA batch 4: Smart judge never approves for an unattended automation; the approval wording says who ----------------
def _smart(monkeypatch):
    monkeypatch.setattr(approvals, "_state", lambda sid: {"sessionMode": "smart", "mode": "smart", "effective": "smart", "autoAllow": []})
    monkeypatch.setattr(approvals, "install_force_ask", lambda: True)
    monkeypatch.setattr(approvals, "_sync_session", lambda *a, **k: None)


@pytest.mark.parametrize("sid,escalated", [("vixiauto_abc", True), ("chat-1", False)])
def test_smart_unattended_automation_escalates_gated_scratch_delete(monkeypatch, sid, escalated):
    _upstream(monkeypatch)
    _smart(monkeypatch)
    monkeypatch.setattr(approvals.command_risk, "upstream_flags", lambda c: (True, ""))
    approvals._pre_tool_call("terminal", sid, {"command": "rm -rf /tmp/qa-gate"}, "tc1")
    assert bool(approvals._ESCALATED.get("k")) is escalated


@pytest.mark.parametrize("sid,mode,text", [
    ("vixiauto_x", "smart", "approved automatically"), ("c", "auto", "approved automatically"),
    ("c", "smart", "automatically by Smart mode"), ("c", "manual", None)])
def test_approval_wording_says_who_approved(monkeypatch, sid, mode, text):
    monkeypatch.setattr(approvals, "effective_mode", lambda s: mode)
    out = approvals.transform_tool_result("terminal", "Command required approval (x) and was approved by the user.", sid)
    assert (text in out) if text else out is None


def test_approval_headline_matches_the_typescript_vectors():
    """modes.approval_what / card_what are the Python twins of protocol approvalWhat / shapeApprovalRequest's `what`
    (the ask book puts the headline on a helper's ask): packages/protocol/approval-what.vectors.json, generated from TS."""
    import json
    from pathlib import Path
    from hermes_cloud.hermes_plugin import modes
    v = json.loads((Path(__file__).resolve().parents[3] / "packages/protocol/approval-what.vectors.json").read_text("utf-8"))
    for c in v["what"]:
        assert modes.approval_what(c.get("description"), c.get("command"), c.get("autoKey")) == c["what"], c["name"]
    for c in v["cards"]:
        assert modes.card_what(c["card"]) == c["what"], c["name"]
    assert len(v["what"]) >= 30 and any("swarm" in c["card"] for c in v["cards"])


# ---- a switch to Manual applies to the very next call (multi-device e2e 2026-11-19: `rm -rf` ran with no card twice) ------
def _live_upstream(monkeypatch, global_mode: str = "off"):
    """A stateful fake upstream: the current session key in a context variable (helpers have their own), per-key yolo, a
    gate that approves under yolo / approvals.mode off / smart (its guardian says yes) and otherwise raises a card
    (recorded), and the terminal guard
    meeting that gate for a flagged command (anything with ``rm ``). Returns ``(up, key, cards)``."""
    import contextvars
    up = types.ModuleType("tools.approval")
    ctx = types.ModuleType("tools.approval_context")
    det = types.ModuleType("tools.approval_detection")
    key: contextvars.ContextVar[str] = contextvars.ContextVar("live_key", default="")
    yolo: set[str] = set()
    cards: list[tuple[str, str]] = []
    ctx.get_current_session_key = lambda default="": key.get() or default
    ctx.set_current_session_key = key.set
    ctx.reset_current_session_key = key.reset
    ctx._get_approval_mode = lambda: global_mode
    up.enable_session_yolo = yolo.add
    up.disable_session_yolo = yolo.discard
    up._yolo_active = lambda: key.get() in yolo

    def gate(*, pattern_key: str, **_: object) -> dict:
        if up._yolo_active() or ctx._get_approval_mode() in ("off", "smart"):
            return {"approved": True}
        cards.append((key.get(), pattern_key))
        return {"approved": False}

    def guards(command: str, env: str, approval_callback=None) -> dict:
        flagged, desc, _ = det.detect_dangerous_command(command)
        return up._run_approval_gate(pattern_key=desc) if flagged else {"approved": True}

    det.detect_dangerous_command = lambda c: (True, "recursive delete", "recursive delete") if "rm " in c else (False, None, None)
    up._run_approval_gate, up.check_all_command_guards = gate, guards
    up._await_gateway_decision = lambda *a, **k: {"resolved": True}
    up._persist_choice = lambda *a, **k: None
    pkg = types.ModuleType("tools")
    pkg.approval, pkg.approval_context, pkg.approval_detection = up, ctx, det
    for name, mod in (("tools", pkg), ("tools.approval", up), ("tools.approval_context", ctx), ("tools.approval_detection", det)):
        monkeypatch.setitem(sys.modules, name, mod)
    monkeypatch.setattr(approvals.command_risk, "_detect", None)
    for d in (approvals._CHAT_MODE, approvals._ESCALATED, approvals._bypassed, approvals._cache, approvals._asked_auto):
        d.clear()
    monkeypatch.setattr(approvals, "_seam", None)
    return up, key, cards


def _live_chat(monkeypatch):
    """The sidecar's real PermissionSync behind ``/approval-override`` (chat ``chat`` on Auto, every key allowed), helpers
    ``helper-*`` resolving to it, and the three places a command meets the chat's mode: the root's own call, a local
    helper's call (both: pre_tool_call hooks, then the terminal guard, as upstream dispatches) and a remote helper's
    approval on the primary (remote_child._approve). Each returns True when the command ran without a card."""
    from hermes_cloud.hermes_plugin import delegation_ext as dx, remote_child
    up, key, cards = _live_upstream(monkeypatch)
    perms = permissions.PermissionSync(fetch=None, run=None, config_cmd=[])
    perms.applied, perms.auto_allow = "manual", list(permissions.DEFAULT_AUTO_ALLOW)
    perms.set_session("chat", "auto")
    reads: list[str] = []

    def call(method, path, body=None, timeout=3.0):
        reads.append(path)
        return 200, perms.state(path.split("session=", 1)[1])
    monkeypatch.setattr(approvals.client, "call", call)
    monkeypatch.setattr(approvals, "_root_of", lambda sid: "chat" if str(sid).startswith("helper-") else sid)

    def dispatch(name, args, **ids):   # upstream: hooks first; an "approve" directive is a card through the gate
        out = approvals.pre_tool_call(tool_name=name, args=args, **ids)
        if out and out.get("action") == "approve":
            return (None if up._run_approval_gate(pattern_key="plugin_rule:" + out["rule_key"])["approved"] else "denied"), None
        return (out.get("message") if out and out.get("action") == "block" else None), None
    monkeypatch.setitem(sys.modules, "hermes_cli.plugins", types.SimpleNamespace(_dispatch_pre_tool_call_hooks=dispatch))
    member = types.SimpleNamespace(approval_key="swarm:m-remote")
    monkeypatch.setattr(dx, "member_by_id", lambda mid: member if mid == "m-remote" else None)
    monkeypatch.setattr(dx, "approval_callback", lambda m: (lambda c, d, **k: "deny"))

    def local(session: str, k: str, cmd: str) -> bool:
        tok = key.set(k)
        try:
            block, _ = dispatch("terminal", {"command": cmd}, session_id=session, task_id="", tool_call_id="", turn_id="")
            return block is None and up.check_all_command_guards(cmd, "local")["approved"]
        finally:
            key.reset(tok)

    def remote(cmd: str) -> bool:
        tok = key.set("swarm:m-remote")   # the helper's thread context (delegation_ext sets its approval key there)
        try:
            child = types.SimpleNamespace(_subagent_id="m-remote", session_id="helper-remote")
            return remote_child._approve({"command": cmd}, child) == "once"
        finally:
            key.reset(tok)

    actors = {"root": lambda c: local("chat", "chat-key", c), "local helper": lambda c: local("helper-local", "swarm:m-local", c),
              "remote helper": remote}
    return perms, actors, cards, reads


@pytest.mark.parametrize("cmd", ["rm -rf /private/var/folders/xy/T/e2e-work-a/del-me-local-1", "rm -rf ~/proj/old"])
def test_switch_to_manual_cards_the_next_destructive_call_at_once(monkeypatch, cmd):
    """Auto -> Manual, then (0 ms later, no push from the sidecar) a destructive command from the root, a local helper and a
    remote helper: each gets a card. Before: the gateway's 5 s cache still said Auto and all three ran unasked."""
    perms, actors, cards, _ = _live_chat(monkeypatch)
    for who, run in actors.items():
        assert run(cmd) is True, f"{who}: Auto runs it unasked"
    assert cards == []
    perms.set_session("chat", "manual")            # what PUT approval-mode does first; no time passes
    for who, run in actors.items():
        assert run(cmd) is False, f"{who}: ran under the cached Auto"
    assert [k for k, _ in cards] == ["chat-key", "swarm:m-local", "swarm:m-remote"]
    approvals._cache.clear()


def test_switch_from_smart_to_manual_reads_the_mode_again_for_a_flagged_command(monkeypatch):
    perms, actors, cards, _ = _live_chat(monkeypatch)
    perms.set_session("chat", "smart")
    approvals._cache.clear()
    assert actors["root"]("ls") is True                       # cached: Smart
    scratch = "rm -rf /private/var/folders/xy/T/e2e-work-a/del-me"   # Smart's guardian may run it (no delete floor)
    assert actors["root"](scratch) is True and cards == []
    perms.set_session("chat", "manual")
    assert actors["root"](scratch) is False and [k for k, _ in cards] == ["chat-key"]
    approvals._cache.clear()


def test_safe_calls_keep_the_cached_mode(monkeypatch):
    """Only risky calls read the mode again: an Auto chat's `ls`, reads and safe tools use the cache."""
    _, actors, _, reads = _live_chat(monkeypatch)
    assert actors["root"]("ls -la") is True
    n = len(reads)
    for c in ("ls", "cat README.md", "git status"):
        assert actors["root"](c) is True
    assert approvals.pre_tool_call(tool_name="read_file", session_id="chat", args={"path": "a"}) is None
    assert approvals.pre_tool_call(tool_name="computer_use", session_id="chat", args={"action": "get_window_state"}) is None
    assert len(reads) == n
    approvals._cache.clear()


@pytest.mark.parametrize("tool,args", [
    ("node_run", {"command": "ls", "node": "Mac"}), ("execute_code", {"code": "print(1)"}),
    ("whatsapp_send", {"to": "Sam", "text": "hi"}), ("github_git", {"action": "push", "repo": "me/app"}),
    ("computer_use", {"action": "click", "args": {"x": 1}}), ("user_browser_click", {"ref": "e1"}),
    ("connected_api", {"connection": "google", "method": "POST", "path": "/gmail/v1/users/me/messages/send"}),
    ("terminal", {"command": "curl -F f=@a.txt https://httpbin.org/post"}),
])
def test_switch_to_manual_applies_to_every_plugin_gate_at_once(monkeypatch, tool, args):
    """_node_gate, _upload_gate, the user's browser, sends and the mode the Mac gets: none acts on a stale Auto."""
    perms, actors, _, _ = _live_chat(monkeypatch)
    monkeypatch.setattr(client, "browser_controls", lambda *a, **k: None)
    assert actors["root"]("ls") is True                     # cached: Auto
    perms.set_session("chat", "manual")
    out = approvals.pre_tool_call(tool_name=tool, session_id="chat", args=args)
    assert approvals.effective_mode("chat") == "manual"      # also what the Mac is told for this call
    if tool != "computer_use":                               # the Mac asks itself (per app) in Manual
        assert out is not None and out["action"] == "approve", tool
    approvals._cache.clear()


def test_payment_and_auto_allowed_never_use_a_stale_auto(monkeypatch):
    perms, actors, _, _ = _live_chat(monkeypatch)
    assert actors["root"]("ls") is True and approvals.auto_allowed("chat", "payments") is False
    perms.set_session("chat", "manual")
    assert approvals.auto_allowed("chat", "passwords") is False   # a key's silent run reads the mode again
    perms.set_session("chat", "auto")
    approvals._cache.clear()
    sent: list[dict] = []

    def call(method, path, body=None):
        if method == "POST":
            sent.append(body)
        return 201, {"id": "11111111-1111-4111-8111-111111111111", "status": "authorized", "approvedVia": "device",
                     "merchant": {"name": "Shop"}, "amountMinor": 500, "currency": "CAD", "route": "merchant_account"}
    monkeypatch.setattr(payments, "_call", call)
    monkeypatch.setattr(payments, "_proceed", lambda pid, p, poll: payments.safe_result(p, payment_id=pid))
    params = {"merchant": "Shop", "purpose": "Socks", "amount": "5.00", "currency": "CAD",
              "merchant_account": "Amazon (sam@example.com)", "saved_method": "Visa 4242"}
    assert approvals.effective_mode("chat") == "auto"              # cached: Auto
    perms.set_session("chat", "manual")
    assert approvals.pre_tool_call(tool_name="request_payment", session_id="chat", args=params) is None
    payments.request_payment(params, session_id="chat", timeout=1, poll=0.01)
    assert sent and "auto" not in sent[0]                          # control is not told "Auto" from the stale cache
    approvals._cache.clear()


def test_sidecar_push_makes_the_gateway_read_the_new_mode(monkeypatch, tmp_path):
    """PUT approval-mode -> swarm control ``approval_mode`` -> the gateway reads the chat's state at once (``read``), and
    every key of that chat follows (yolo off, upstream's mode) even for a call already past its hook."""
    from hermes_cloud.hermes_plugin import swarm, swarm_store
    perms, actors, cards, reads = _live_chat(monkeypatch)
    assert actors["root"]("ls") is True and actors["local helper"]("ls") is True
    up = sys.modules["tools.approval"]
    perms.set_session("chat", "manual")
    s = swarm_store.Store(tmp_path / "swarm.db")
    res = swarm.handle_request(s, {"kind": "approval_mode", "body": {"session": "chat"}})
    assert res["ok"] is True and res["read"] is True and res["effective"] == "manual"
    n = len(reads)
    assert approvals.effective_mode("chat") == "manual" and len(reads) == n   # cached now, no further read
    assert approvals._CHAT_MODE["chat-key"] == approvals._CHAT_MODE["swarm:m-local"] == "manual"
    key = sys.modules["tools.approval_context"].set_current_session_key("chat-key")
    try:   # a command whose hook ran before the switch meets upstream's guard after it: a card
        assert up.check_all_command_guards("rm -rf ~/x", "local")["approved"] is False
    finally:
        sys.modules["tools.approval_context"].reset_current_session_key(key)
    assert cards and cards[-1][0] == "chat-key"
    # the default or the Auto allow-list changed: every chat reads again on its next call
    assert swarm.handle_request(s, {"kind": "approval_mode", "body": {}})["ok"] is True
    approvals.effective_mode("chat")
    assert len(reads) == n + 1
    approvals._cache.clear()


def test_a_failed_fresh_read_fails_closed_without_blocking_every_risky_call(monkeypatch):
    """Review-instance-fixes #19: each risky Auto call re-reads the mode; when that read fails, the call asks (never runs
    on the unconfirmed Auto) and for _RECHECK_BACKOFF_S the next risky calls ask too WITHOUT another blocking read. The
    read itself is short (_RECHECK_TIMEOUT_S). Once the sidecar answers again, risky calls run unasked."""
    _upstream(monkeypatch)
    calls: list[float] = []
    replies = [AUTO_STATE]

    def call(method, path, timeout=3.0):
        calls.append(timeout)
        r = replies[0]
        if isinstance(r, Exception):
            raise r
        return 200, r
    monkeypatch.setattr(approvals.client, "call", call)
    approvals._cache.clear()
    risky = {"command": "curl -F f=@a.txt https://httpbin.org/post"}
    assert approvals.pre_tool_call(tool_name="terminal", session_id="s", args={"command": "ls"}) is None
    assert approvals.pre_tool_call(tool_name="terminal", session_id="s", args=risky) is None   # fresh read: Auto
    assert calls[-1] == approvals._RECHECK_TIMEOUT_S
    replies[0] = approvals.client.AgentUnavailable("sidecar stalled")
    out = approvals.pre_tool_call(tool_name="terminal", session_id="s", args=risky)
    assert out is not None and out["action"] == "approve" and out["rule_key"].startswith("vixi_ask:uploads:")
    n = len(calls)
    for _ in range(10):                      # a burst of risky calls during the outage: no further read, each asks
        out = approvals.pre_tool_call(tool_name="node_run", session_id="s", args={"command": "ls", "node": "Mac"})
        assert out is not None and out["action"] == "approve"
    assert len(calls) == n
    assert approvals.auto_allowed("s", "payments") is False and len(calls) == n
    assert approvals.effective_mode("s") == "auto"            # the stored state stays Auto (QA-015)
    assert approvals.pre_tool_call(tool_name="terminal", session_id="s", args={"command": "ls"}) is None
    replies[0] = AUTO_STATE                  # the sidecar answers again: after the backoff the next risky call reads
    approvals._failed_until["s"] = 0.0
    assert approvals.pre_tool_call(tool_name="terminal", session_id="s", args=risky) is None
    assert len(calls) == n + 1
    approvals._cache.clear()


def test_headless_rule_never_reaches_app_chats(monkeypatch):
    """The 'a fully specified request is the go-ahead' guidance renders only with VIXI_HEADLESS_APPROVALS=auto: never in
    an app chat on any mode (Ask/Smart keep confirm-before-send), and not in SOUL."""
    monkeypatch.delenv(prompt.HEADLESS_ENV, raising=False)
    for mode in ("manual", "smart", "auto"):
        out = prompt.auto_section(lambda sid, m=mode: {"effective": m, "autoAllow": list(prompt.AUTO_LABELS)})({"session_id": "a"})
        assert "go-ahead" not in out and prompt.HEADLESS_RULE not in out, mode
    monkeypatch.setenv(prompt.HEADLESS_ENV, "auto")
    out = prompt.auto_section(lambda sid: {"effective": "smart"})({"session_id": "b"})
    assert "names the target and the details (who, what, amount, date) is the go-ahead" in out
    assert "sensible, reversible default, say which one" in out


def test_headless_auto_section_fits_the_registered_cap(monkeypatch):
    """The host drops a section longer than the max_chars it was registered with. The headless text (Auto text + HEADLESS_RULE) was
    1019 chars against a cap of 1000, so it vanished from every headless run; the registered cap must cover the longest render."""
    monkeypatch.setenv(prompt.HEADLESS_ENV, "auto")
    for state in (None, {"effective": "manual"}, {"effective": "auto", "autoAllow": []}):
        out = prompt.auto_section(lambda sid, st=state: st)({"session_id": "c"})
        assert prompt.HEADLESS_RULE in out and len(out) <= prompt.AUTO_SECTION_MAX_CHARS, (state, len(out))
    longest = prompt.render_mode_rules({"effective": "auto", "autoAllow": list(prompt.AUTO_LABELS)}) + prompt.HEADLESS_RULE
    assert len(longest) <= prompt.AUTO_SECTION_MAX_CHARS

"""Sending as the user through connected_api (Gmail, Outlook, Slack, X) uses the same Auto switch as WhatsApp (docs/AUTO-MODE.md)."""
from hermes_cloud.hermes_plugin import approvals as a


def call(conn, path, method="POST"):
    return dict(connection=conn, method=method, path=path, body={})


def test_connected_send_detects_real_sends_only():
    assert a.connected_send(call("google", "/gmail/v1/users/me/messages/send")) == "Send an email via google"
    assert a.connected_send(call("google", "/gmail/v1/users/me/drafts/send"))
    assert a.connected_send(call("microsoft", "/me/sendMail"))
    assert a.connected_send(call("slack", "/chat.postMessage"))
    assert a.connected_send(call("x", "/tweets"))
    assert a.connected_send(call("google", "/gmail/v1/users/me/drafts")) is None          # a draft sends nothing
    assert a.connected_send(call("google", "/gmail/v1/users/me/messages", "GET")) is None
    assert a.connected_send(call("slack", "/conversations.history")) is None
    assert a.connected_send({"connection": "nope", "method": "POST", "path": "/x"}) is None


def test_auto_gate_sends_silently_only_with_the_switch(monkeypatch):
    asked = []
    monkeypatch.setattr(a, "_ask", lambda tool, args, msg, key, sid, **kw: asked.append(key) or {"action": "ask"})
    email = call("google", "/gmail/v1/users/me/messages/send")
    assert a._auto_gate("connected_api", "s1", email, {"mode": "auto", "autoAllow": ["send_as_you"]}) is None
    assert a._auto_gate("connected_api", "s1", email, {"mode": "auto", "autoAllow": []}) == {"action": "ask"}
    assert asked == ["send_as_you"]
    assert a._auto_gate("connected_api", "s1", call("google", "/gmail/v1/users/me/drafts"), {"mode": "auto", "autoAllow": []}) is None


def test_default_allow_list_sends_without_a_card(monkeypatch):
    """Owner policy 2026-11-09: everything is allowed in Auto by default, so a Gmail / Slack send through connected_api goes."""
    from hermes_cloud.permissions import DEFAULT_AUTO_ALLOW

    def asked(*args, **kw):
        raise AssertionError("asked")
    monkeypatch.setattr(a, "_ask", asked)
    st = {"mode": "auto", "autoAllow": list(DEFAULT_AUTO_ALLOW)}
    for conn, path in (("google", "/gmail/v1/users/me/messages/send"), ("microsoft", "/me/sendMail"), ("slack", "/chat.postMessage")):
        assert a._auto_gate("connected_api", "s1", call(conn, path), st) is None


def test_api_key_connections_sends_are_detected():
    assert a.connected_send(call("sendgrid", "/mail/send")) == "Send an email via sendgrid"
    assert a.connected_send(call("twilio", "/Accounts/{AccountSid}/Messages.json")) == "Send a text message or place a call via twilio"
    assert a.connected_send(call("twilio", "/Accounts/AC1/Calls.json"))
    assert a.connected_send(call("discord", "/channels/123/messages")) == "Send a Discord message via discord"
    assert a.connected_send(call("discord", "/webhooks/1/tok"))
    assert a.connected_send(call("intercom", "/conversations/9/reply")) == "Send an Intercom message via intercom"
    assert a.connected_send(call("intercom", "/messages"))
    # writes that send nothing, and reads
    assert a.connected_send(call("sendgrid", "/marketing/contacts", "PUT")) is None
    assert a.connected_send(call("intercom", "/contacts")) is None
    assert a.connected_send(call("discord", "/channels/123/messages", "GET")) is None


def test_manual_and_smart_chats_ask_before_a_connected_send(monkeypatch):
    asked = []
    monkeypatch.setattr(a, "_ask", lambda tool, args, msg, key, sid, **kw: asked.append((key, msg)) or {"action": "ask"})
    monkeypatch.setattr(a, "install_force_ask", lambda: True)
    monkeypatch.setattr(a, "_session_key", lambda: "k")
    for mode in ("manual", "smart"):
        monkeypatch.setattr(a, "_state", lambda sid, m=mode: {"mode": m, "sessionMode": m})
        monkeypatch.setattr(a, "_effective", lambda st: st["mode"])
        assert a._pre_tool_call("connected_api", "s1", call("sendgrid", "/mail/send")) == {"action": "ask"}
        assert a._pre_tool_call("connected_api", "s1", call("google", "/gmail/v1/users/me/drafts")) is None
    assert [k for k, _ in asked] == ["manual_chat", "manual_chat"]
    assert asked[0][1].startswith("Send an email via sendgrid.")

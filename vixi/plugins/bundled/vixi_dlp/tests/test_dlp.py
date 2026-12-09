"""Policy, request redaction and the plugin's hooks (with a stand-in plugin context)."""

from __future__ import annotations

import json

import pytest

CARD = "4242 4242 4242 4242"
IBAN = "GB82 WEST 1234 5698 7654 32"
KEY = "sk-ant-api03-" + "Ab3" * 30


def policy(mods, **settings):
    return mods.policy.Policy.from_settings(lambda key, default=None: settings.get(key, default))


class TestPolicy:
    def test_defaults(self, mods):
        p = policy(mods)
        assert p.actions == mods.policy.DEFAULT_ACTIONS
        assert p.checked() == ["secret", "card", "iban", "ssn", "sin"]  # no terms listed: term is off

    def test_settings_override_and_bad_values_ignored(self, mods):
        p = policy(mods, actions={"email": "redact", "card": "nonsense", "bogus": "block", "IBAN": "Block"},
                   terms="Falcon, ,Acme")
        assert p.actions["email"] == "redact" and p.actions["card"] == "block" and p.actions["iban"] == "block"
        assert "bogus" not in p.actions
        assert p.terms == ("Acme", "Falcon")

    def test_scan_hides_redact_and_block_keeps_approve(self, mods):
        p = policy(mods, actions={"email": "redact"})
        s = mods.policy.scan(f"card {CARD}, iban {IBAN}, mail a@b.example, key {KEY}", p)
        assert CARD not in s.text and "[REDACTED:card]" in s.text
        assert IBAN in s.text  # approve: the model may see it
        assert "[REDACTED:email]" in s.text
        assert KEY not in s.text
        assert dict(s.hits) == {"card": 1, "iban": 1, "email": 1, "secret": 1}
        assert s.strictest(p) == "block"
        assert s.kinds_with(p, "approve") == ["iban"]
        assert all(CARD.replace(" ", "") not in fp for _, fp in s.fingerprints)

    def test_secret_allowed_passes(self, mods):
        s = mods.policy.scan(f"key {KEY}", policy(mods, actions={"secret": "allow"}))
        assert s.text == f"key {KEY}" and not s.hits

    def test_secret_approve_is_found_but_not_hidden(self, mods):
        s = mods.policy.scan(f"key {KEY}", policy(mods, actions={"secret": "approve"}))
        assert s.text == f"key {KEY}" and s.hits["secret"] == 1

    def test_describe(self, mods):
        assert mods.policy.describe(["card"]) == "a payment card number"
        assert mods.policy.describe(["card", "iban", "term"]).endswith(", a bank account number (IBAN) and a restricted word")


class TestRequestRedaction:
    def test_chat_completions(self, mods):
        req = {
            "model": "m", "tools": [{"type": "function", "function": {"name": "t", "description": f"x {CARD}"}}],
            "messages": [
                {"role": "system", "content": "be nice"},
                {"role": "user", "content": [{"type": "text", "text": f"my card {CARD}"},
                                             {"type": "image_url", "image_url": {"url": "data:image/png;base64,4242424242424242"}}]},
                {"role": "assistant", "content": None, "tool_calls": [
                    {"id": "c1", "type": "function", "function": {"name": "send", "arguments": json.dumps({"card": CARD})}}]},
                {"role": "tool", "tool_call_id": "c1", "content": f"saved {CARD}"},
            ],
        }
        out, found = mods.request.redact_request(req, policy(mods))
        sent = json.dumps(out["messages"])
        assert CARD not in sent and sent.count("[REDACTED:card]") == 3
        assert json.loads(out["messages"][2]["tool_calls"][0]["function"]["arguments"]) == {"card": "[REDACTED:card]"}
        assert out["messages"][1]["content"][1]["image_url"]["url"].startswith("data:image/png;base64,4242")
        assert out["tools"] == req["tools"]  # schemas untouched
        assert found.hits["card"] == 3
        assert CARD in json.dumps(req)  # the caller's copy is not mutated

    def test_anthropic_messages(self, mods):
        req = {"system": [{"type": "text", "text": f"user card on file {CARD}"}], "messages": [
            {"role": "assistant", "content": [
                {"type": "thinking", "thinking": f"they gave {CARD}", "signature": "sig"},
                {"type": "tool_use", "id": "tu1", "name": "pay", "input": {"number": CARD}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "tu1", "content": f"ok {CARD}"}]},
        ]}
        out, _ = mods.request.redact_request(req, policy(mods))
        assert out["system"][0]["text"] == "user card on file [REDACTED:card]"
        thinking, tool_use = out["messages"][0]["content"]
        assert thinking["thinking"] == f"they gave {CARD}"  # signed: left as the provider issued it
        assert tool_use["input"] == {"number": "[REDACTED:card]"} and tool_use["id"] == "tu1"
        assert out["messages"][1]["content"][0]["content"] == "ok [REDACTED:card]"

    def test_responses(self, mods):
        req = {"instructions": "hi", "input": [
            {"type": "message", "role": "user", "content": [{"type": "input_text", "text": f"card {CARD}"}]},
            {"type": "function_call", "call_id": "x", "name": "f", "arguments": json.dumps({"c": CARD})},
            {"type": "function_call_output", "call_id": "x", "output": f"done {CARD}"},
            {"type": "reasoning", "encrypted_content": "4242424242424242", "summary": []},
        ]}
        out, _ = mods.request.redact_request(req, policy(mods))
        dumped = json.dumps(out["input"][:3])
        assert CARD not in dumped and "4242424242424242" not in dumped
        assert out["input"][3]["encrypted_content"] == "4242424242424242"

    def test_withhold(self, mods):
        out = mods.request.withhold_request({"model": "m", "messages": [{"role": "user", "content": "x"}]})
        assert out["model"] == "m" and out["messages"][0]["role"] == "user"
        assert "withheld" in out["messages"][0]["content"]


@pytest.fixture
def make(plugin, fake_ctx, audit):
    def build(**settings):
        ctx = fake_ctx(settings)
        return plugin.Plugin(ctx, audit=lambda: audit), ctx
    return build


class TestPlugin:
    def test_register(self, plugin, fake_ctx):
        ctx = fake_ctx()
        plugin.register(ctx)
        assert set(ctx.hooks) == {"pre_llm_call", "pre_tool_call"}
        assert set(ctx.middleware) == {"llm_request", "aux_llm_request"} and "dlp" in ctx.commands

    def test_typed_message_with_block_kind_is_stopped(self, make, audit):
        p, _ = make()
        out = p.on_pre_llm_call(user_message=f"charge {CARD}", session_id="s1")
        assert out["action"] == "block" and "payment card number" in out["message"]
        assert CARD not in out["message"]
        assert audit.summary() == [("message", "card", "block", 1)]

    def test_typed_message_parts_and_clean_text(self, make):
        p, _ = make()
        assert p.on_pre_llm_call(user_message="hello there") is None
        out = p.on_pre_llm_call(user_message=[{"type": "text", "text": f"key {KEY}"}, {"type": "image_url"}])
        assert out["action"] == "block" and "credential" in out["message"]

    def test_typed_message_with_approve_or_redact_kind_goes_on(self, make, audit):
        p, _ = make(actions={"email": "redact"})
        assert p.on_pre_llm_call(user_message=f"iban {IBAN}, mail a@b.example", session_id="s") is None
        assert {(k, a) for _, k, a, _ in audit.summary()} == {("iban", "approve"), ("email", "redact")}

    def test_terms(self, make):
        p, _ = make(terms=["Project Falcon"])
        assert p.on_pre_llm_call(user_message="status of project falcon?")["action"] == "block"

    def test_llm_request_redacts_and_logs_each_value_once_per_session(self, make, audit):
        p, _ = make()
        req = {"model": "m", "messages": [{"role": "user", "content": f"card {CARD}"}]}
        res = p.on_llm_request(request=req, session_id="s1")
        assert res["request"]["messages"][0]["content"] == "card [REDACTED:card]" and res["source"] == "vixi-dlp"
        p.on_llm_request(request=req, session_id="s1")  # the next call resends the history
        assert audit.summary() == [("model", "card", "block", 1)]
        p.on_llm_request(request=req, session_id="s2")
        assert audit.summary() == [("model", "card", "block", 2)]

    def test_llm_request_without_matches_is_untouched(self, make):
        p, _ = make()
        assert p.on_llm_request(request={"messages": [{"role": "user", "content": "hi"}]}) is None
        assert p.on_llm_request(request={"messages": [{"role": "user", "content": f"iban {IBAN}"}]}) is None

    def test_llm_request_fails_closed(self, make, mods, monkeypatch):
        p, _ = make()
        monkeypatch.setattr(mods.policy.Policy, "from_settings", classmethod(lambda cls, get: 1 / 0))
        res = p.on_llm_request(request={"messages": [{"role": "user", "content": f"card {CARD}"}]})
        assert CARD not in json.dumps(res["request"]) and res["reason"] == "scan failed"

    def test_tool_calls(self, make, audit):
        p, _ = make()
        assert p.on_pre_tool_call("web_search", {"query": "weather"}) is None
        blocked = p.on_pre_tool_call("send_email", {"body": f"card {CARD}"}, session_id="s")
        assert blocked["action"] == "block" and "send_email" in blocked["message"]
        ask = p.on_pre_tool_call("send_email", {"body": f"wire to {IBAN}"})
        assert ask == {"action": "approve", "message": "send_email would send a bank account number (IBAN)"}
        assert ("tool_call", "card", "block", 1) in audit.summary()

    def test_tool_call_check_fails_closed(self, make, mods, monkeypatch):
        p, _ = make()
        monkeypatch.setattr(mods.policy.Policy, "from_settings", classmethod(lambda cls, get: 1 / 0))
        assert p.on_pre_tool_call("terminal", {"command": "ls"})["action"] == "block"

    def test_status(self, make, clock):
        p, _ = make(terms=["Falcon"])
        assert "Nothing found in the last 7 days." in p.status()
        p.on_pre_llm_call(user_message=f"card {CARD}")
        text = p.status()
        assert "card    block" in text and "(1 listed)" in text
        assert "typed messages" in text
        clock.now += 8 * 86400
        assert "Nothing found" in p.status()

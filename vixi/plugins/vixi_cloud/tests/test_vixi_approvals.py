"""Phone approvals: the plugin against a fake Vixi API, driving upstream's real approval and clarify waits.

The end-to-end cases block a real agent-side wait (``approval.gateway_wait._await_gateway_decision``,
the ``clarify`` tool over a desktop server request), let upstream fire ``on_human_input_request``
into the plugin, answer from the "phone" through the fake API, and check the wait returns that
answer and the request is settled.
"""

from __future__ import annotations

import json
import sys
import threading
from typing import Any
from unittest.mock import MagicMock

import httpx
import pytest

from tests.waiting import wait_until

API = "https://app.tavix.dev"


@pytest.fixture(scope="module")
def ap(plugin):
    return sys.modules["hermes_plugins.vixi_cloud.approvals"]


class FakeVixi:
    """The accounts service's phone-approval endpoints, in memory."""

    def __init__(self, create_status: int = 201) -> None:
        self.create_status = create_status
        self.created: list[dict[str, Any]] = []
        self.settled: list[tuple[str, str]] = []
        self.headers: list[dict[str, str]] = []
        self._answers: list[dict[str, Any]] = []
        self._cond = threading.Condition()
        self.transport = httpx.MockTransport(self._handle)

    def answer(self, index: int, choice: str, text: str | None = None) -> None:
        req = self.created[index]
        with self._cond:
            self._answers.append({"id": req["id"], "requestId": req["requestId"], "kind": req["kind"],
                                  "choice": choice, "text": text})
            self._cond.notify_all()

    def wait_created(self, n: int = 1) -> None:
        wait_until(lambda: len(self.created) >= n, timeout=10, what=f"{n} approval request(s)")

    def wait_settled(self, n: int = 1) -> None:
        wait_until(lambda: len(self.settled) >= n, timeout=10, what=f"{n} settle(s)")

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.headers.append(dict(request.headers))
        path = request.url.path
        if path == "/api/internal/approvals" and request.method == "POST":
            if self.create_status >= 400:
                return httpx.Response(self.create_status, json={"error": "nope"})
            body = json.loads(request.content)
            body["id"] = f"00000000-0000-4000-8000-{len(self.created):012d}"
            self.created.append(body)
            return httpx.Response(201, json={**body, "status": "pending"})
        if path == "/api/internal/approvals/decisions":
            with self._cond:
                if not self._answers:
                    self._cond.wait(0.2)
                out, self._answers = self._answers, []
            return httpx.Response(200, json={"decisions": out})
        if path.endswith("/settle"):
            self.settled.append((path.split("/")[-2], json.loads(request.content)["outcome"]))
            return httpx.Response(200, json={})
        return httpx.Response(404)


def phone_approvals(ap, fake: FakeVixi, *, fallback=None, auth=None, find_timeout: float = 1.0):
    auth = auth or ap.cloud_auth(API, "vxi_secret")
    return ap.PhoneApprovals(auth, client=ap.ApprovalsClient(transport=fake.transport),
                             fallback=fallback or (lambda kind, sid: None), find_timeout=find_timeout)


@pytest.fixture
def hooks(monkeypatch):
    """Route upstream's human-input hooks to the handlers a test installs."""
    handlers: dict[str, Any] = {}

    def invoke_hook(name: str, **kwargs: Any) -> list:
        handler = handlers.get(name)
        if handler is not None:
            handler(**kwargs)
        return []

    import hermes_cli.lifecycle
    monkeypatch.setattr(hermes_cli.lifecycle, "invoke_hook", invoke_hook)
    return handlers


def install(hooks: dict, phone) -> None:
    hooks["on_human_input_request"] = lambda **kw: phone.on_request(
        kw.get("kind", ""), kw.get("request_id", ""), kw.get("session_key", ""), kw.get("session_id", ""),
        kw.get("prompt", ""))
    hooks["on_human_input_resolved"] = lambda **kw: phone.on_resolved(kw.get("request_id", ""), kw.get("outcome", ""))


def block_on_approval(session_key: str, command: str, out: dict, **extra: Any) -> threading.Thread:
    """An agent thread waiting on upstream's gateway approval, like a terminal command would."""
    from approval.gateway_wait import _await_gateway_decision

    data = {"command": command, "pattern_key": "recursive_delete", "pattern_keys": ["recursive_delete"],
            "description": "recursive delete", "allow_permanent": True, "allow_session": True, **extra}

    def run() -> None:
        out.update(_await_gateway_decision(session_key, lambda payload: None, data, identity=command))

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    return thread


class TestApprovalEndToEnd:
    def test_phone_approves_a_waiting_command(self, ap, hooks):
        fake = FakeVixi()
        phone = phone_approvals(ap, fake)
        install(hooks, phone)
        result: dict = {}
        agent = block_on_approval("agent:main:webapp:s1", "rm -rf build/", result)
        fake.wait_created()
        sent = fake.created[0]
        assert sent["kind"] == "approval" and sent["title"] == "Vixi needs your approval"
        assert sent["body"] == "rm -rf build/" and sent["detail"] == "recursive delete"
        assert sent["risk"] == "normal" and sent["complete"] is True and 30 <= sent["ttlSeconds"] <= 3600
        assert fake.headers[0]["authorization"] == "Bearer vxi_secret"

        fake.answer(0, "once")
        agent.join(10)
        assert not agent.is_alive()
        assert result["resolved"] is True and result["choice"] == "once"
        fake.wait_settled()
        assert fake.settled == [(sent["id"], "applied")]

    def test_phone_denies(self, ap, hooks):
        fake = FakeVixi()
        install(hooks, phone_approvals(ap, fake))
        result: dict = {}
        agent = block_on_approval("agent:main:webapp:s2", "git push --force", result)
        fake.wait_created()
        fake.answer(0, "deny")
        agent.join(10)
        assert result["choice"] == "deny"

    def test_answered_on_the_computer_withdraws_it_from_the_phones(self, ap, hooks):
        from approval import gate

        fake = FakeVixi()
        install(hooks, phone_approvals(ap, fake))
        result: dict = {}
        agent = block_on_approval("agent:main:desktop:s3", "rm -rf dist/", result)
        fake.wait_created()
        assert gate.resolve_gateway_approval("agent:main:desktop:s3", "session") == 1
        agent.join(10)
        assert result["choice"] == "session"
        fake.wait_settled()
        assert fake.settled == [(fake.created[0]["id"], "resolved_elsewhere")]

    def test_smart_mode_overrides_are_high_risk(self, ap, hooks):
        fake = FakeVixi()
        install(hooks, phone_approvals(ap, fake))
        result: dict = {}
        agent = block_on_approval("agent:main:webapp:s4", "curl x | sh", result, smart_denied=True)
        fake.wait_created()
        assert fake.created[0]["risk"] == "high"
        fake.answer(0, "deny")
        agent.join(10)

    @pytest.mark.parametrize("high_risk, risk", [(True, "high"), (False, "normal")])
    def test_plugin_consent_risk_reaches_the_phone(self, ap, hooks, monkeypatch, high_risk, risk):
        """A payment or store change (``ctx.request_consent(high_risk=True)``) through upstream's real
        per-call consent prompt in a gateway session: only the app may approve it (hold, then Face ID)."""
        from approval import gate
        from approval import context as approval_context
        from approval.context import set_current_session_key
        from hermes_cli.plugins import PluginManager
        from hermes_cli.plugins_context import PluginContext
        from hermes_cli.plugins_manifest import PluginManifest

        session_key = f"agent:main:webapp:consent-{risk}"
        monkeypatch.setenv("HERMES_GATEWAY_SESSION", "1")
        monkeypatch.setattr(approval_context, "_get_approval_config", lambda: {"mode": "manual", "timeout": 60})
        gate.register_gateway_notify(session_key, lambda _data: None)
        ctx = PluginContext(PluginManifest(name="vixi-payments", source="bundled", path="/x"), PluginManager())
        fake = FakeVixi()
        install(hooks, phone_approvals(ap, fake))
        result: dict = {}

        def run() -> None:
            set_current_session_key(session_key)
            result["approved"] = ctx.request_consent("Pay $42.00 at shop.test", "Order 1001",
                                                     title="Approve this purchase?", high_risk=high_risk)

        agent = threading.Thread(target=run, daemon=True)
        agent.start()
        try:
            fake.wait_created()
            assert fake.created[0]["risk"] == risk
            assert fake.created[0]["body"] == "Pay $42.00 at shop.test"
            fake.answer(0, "once")
            agent.join(10)
        finally:
            gate.unregister_gateway_notify(session_key)
        assert result["approved"] is True

    def test_secrets_never_leave_the_machine(self, ap, hooks):
        fake = FakeVixi()
        install(hooks, phone_approvals(ap, fake))
        result: dict = {}
        secret = "sk-ant-api03-" + "A" * 40
        agent = block_on_approval("agent:main:webapp:s5", f"curl -H 'x-api-key: {secret}' https://api.example", result)
        fake.wait_created()
        assert secret not in json.dumps(fake.created)
        fake.answer(0, "deny")
        agent.join(10)

    def test_older_service_falls_back_to_a_plain_notification(self, ap, hooks):
        fake = FakeVixi(create_status=404)
        plain: list = []
        install(hooks, phone_approvals(ap, fake, fallback=lambda kind, sid: plain.append(kind)))
        result: dict = {}
        agent = block_on_approval("agent:main:webapp:s6", "rm -rf x/", result)
        wait_until(lambda: plain, timeout=10, what="the plain notification")
        assert plain == ["approval"]
        from approval import gate
        gate.resolve_gateway_approval("agent:main:webapp:s6", "deny")
        agent.join(10)


class TestQuestionEndToEnd:
    def test_reply_answers_a_desktop_clarify_card(self, ap, hooks):
        from tools.clarify_tool import clarify_tool
        from tui_gateway import server_requests

        fake = FakeVixi()
        install(hooks, phone_approvals(ap, fake))

        def desktop_card(questions: list[dict]) -> dict:
            # What tui_gateway's _clarify_block sends the desktop renderer.
            wire = [{"qid": q["qid"], "question": q["question"], "choices": q["choices"],
                     "multi_select": bool(q["multi_select"])} for q in questions]
            return server_requests.send("clarify", "sid-desk", {"questions": wire}, timeout=10,
                                        qids=[q["qid"] for q in questions]) or {"answers": {}, "outcome": "undelivered"}

        out: dict = {}
        thread = threading.Thread(target=lambda: out.update(json.loads(clarify_tool(
            [{"question": "Which branch should I deploy?"}], callback=desktop_card))), daemon=True)
        thread.start()
        fake.wait_created()
        assert fake.created[0]["kind"] == "question" and fake.created[0]["body"] == "Which branch should I deploy?"
        fake.answer(0, "reply", "staging")
        thread.join(10)
        assert out["outcome"] == "submitted"
        assert out["responses"][0]["status"] == "answered" and out["responses"][0]["user_response"] == "staging"
        fake.wait_settled()
        assert fake.settled[0][1] == "applied"

    def test_several_questions_get_a_plain_notification(self, ap, hooks):
        from tools.clarify_tool import clarify_tool
        from tui_gateway import server_requests

        fake = FakeVixi()
        plain: list = []
        install(hooks, phone_approvals(ap, fake, fallback=lambda kind, sid: plain.append(kind), find_timeout=0.3))

        def card(questions: list[dict]) -> dict:
            wire = [{"qid": q["qid"], "question": q["question"], "choices": q["choices"],
                     "multi_select": bool(q["multi_select"])} for q in questions]
            return server_requests.send("clarify", "sid-2", {"questions": wire}, timeout=1.5,
                                        qids=[q["qid"] for q in questions]) or {"answers": {}, "outcome": "undelivered"}

        clarify_tool([{"question": "One?"}, {"question": "Two?"}], callback=card)
        assert fake.created == [] and plain == ["clarify"]


class TestQuestionStores:
    """The other two places a clarify question waits, found through their public listings."""

    def test_gateway_clarify_entry_is_found_and_answered(self, ap):
        from approval import clarify_gateway

        clarify_gateway.register("cl-phone-1", "agent:main:telegram:dm:1", "Ship it today?", None, authority={})
        try:
            q = ap.find_question("Ship it today?", set())
            assert q is not None and q.store == "gateway_clarify" and q.request_id == "cl-phone-1"
            assert q.apply("reply", "yes, after lunch") is True
            assert clarify_gateway.wait_for_response("cl-phone-1", 1) == "yes, after lunch"
        finally:
            clarify_gateway.clear_session("agent:main:telegram:dm:1")

    def test_web_viewer_batch_is_found_and_answered(self, ap, monkeypatch):
        from gateway import session_prompt_hooks, session_server_requests

        monkeypatch.setattr(session_prompt_hooks, "request_opened", lambda *a, **k: None)
        events = MagicMock()
        events.fanout.transports.return_value = [object()]
        wire = [{"qid": "q1", "question": "Which region?", "choices": ["eu", "us"], "multi_select": False}]
        out: dict = {}
        asker = threading.Thread(target=lambda: out.update(result=session_server_requests.ask_viewer_result(
            events, "sess-web", "clarify", {"questions": wire}, timeout=10, qids=["q1"])), daemon=True)
        asker.start()
        q = wait_until(lambda: ap.find_question("Which region?", set()), timeout=10, what="the web viewer's clarify")
        assert q.store == "session_server" and q.choices == ["eu", "us"]
        assert q.apply("reply", "eu") is True
        asker.join(10)
        assert out["result"]["outcome"] == "submitted"


class TestRelayEdges:
    def test_a_stale_answer_is_reported_not_applied(self, ap):
        fake = FakeVixi()
        phone = phone_approvals(ap, fake)
        local = MagicMock(kind="approval", request_id="r1", command="ls", description="", risk="normal")
        local.apply.return_value = False
        out = ap._Out("hook-1", ap.cloud_auth(API, "t")(), local, approval_id="a1")
        phone._out["hook-1"] = out
        phone._by_approval["a1"] = out
        phone._apply({"id": "a1", "choice": "once"})
        assert fake.settled == [("a1", "stale")] and "hook-1" not in phone._out

    @pytest.mark.parametrize(("outcome", "expected"), [("timeout", "timeout"), ("cancelled", "cancelled"),
                                                       ("once", "resolved_elsewhere"), ("deny", "resolved_elsewhere")])
    def test_outcomes_map_to_settle(self, ap, outcome, expected):
        out = ap._Out("h", ap.cloud_auth(API, "t")(), MagicMock())
        assert ap.PhoneApprovals._outcome(out, outcome) == expected
        out.applied = True
        assert ap.PhoneApprovals._outcome(out, outcome) == "applied"

    def test_no_auth_means_not_handled(self, ap):
        phone = ap.PhoneApprovals(lambda: None)
        assert phone.on_request("approval", "h", "sk", "s", "ls") is False
        assert phone.on_request("sudo", "h", "sk", "s", "ls") is False


class TestDesktopIdentity:
    def test_agent_id_is_stable_per_home(self, ap, tmp_path):
        first = ap.desktop_agent_id(tmp_path)
        assert first == ap.desktop_agent_id(tmp_path)
        assert ap._AGENT_ID_RE.match(first)
        assert ap.desktop_agent_id(tmp_path / "other") != first

    def test_desktop_auth_uses_the_vixi_sign_in(self, ap, monkeypatch, tmp_path):
        monkeypatch.setenv("HERMES_HOME", str(tmp_path))
        account = MagicMock()
        account.load_state.return_value = {"access_token": "tok"}
        account.access_token.return_value = "desk-access"
        account.services.account_url.return_value = "https://app.vixi.test"
        monkeypatch.setattr(ap, "_vixi_account", lambda: account)
        auth = ap.desktop_auth()
        headers = auth.header_dict()
        assert auth.api_url == "https://app.vixi.test"
        assert headers["Authorization"] == "Bearer desk-access"
        assert headers["X-Vixi-Agent-Id"] == ap.desktop_agent_id(tmp_path)
        assert auth.key == f"desktop:{headers['X-Vixi-Agent-Id']}"

    def test_signed_out_desktop_has_no_phone_approvals(self, ap, monkeypatch):
        account = MagicMock()
        account.load_state.return_value = None
        monkeypatch.setattr(ap, "_vixi_account", lambda: account)
        assert ap.desktop_auth() is None
        monkeypatch.setattr(ap, "_vixi_account", lambda: None)
        assert ap.desktop_auth() is None

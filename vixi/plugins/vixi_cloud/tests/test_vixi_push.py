"""Push notifications: payload rules, HTTP contract, the tool and the hooks."""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import MagicMock

import httpx
import pytest

API = "https://app.tavix.dev"
PUBLIC = "https://brave-otter.agents.tavix.dev"
TOKEN = "inst_tok_secret"


class Recorder:
    """An httpx MockTransport that records requests and answers with a fixed status."""

    def __init__(self, status: int = 200, body: Any = None, exc: Exception | None = None) -> None:
        self.requests: list[httpx.Request] = []
        self.status, self.body, self.exc = status, body if body is not None else {"sent": 1}, exc
        self.transport = httpx.MockTransport(self._handle)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.exc is not None:
            raise self.exc
        return httpx.Response(self.status, json=self.body)

    def payloads(self) -> list[dict[str, Any]]:
        return [json.loads(r.content) for r in self.requests]


@pytest.fixture
def config(push_mod):
    return push_mod.PushConfig(api_url=API, token=TOKEN, public_url=PUBLIC)


def client(push_mod, config, recorder: Recorder):
    return push_mod.PushClient(config, transport=recorder.transport)


class TestConfig:
    def test_from_env_requires_url_and_token(self, push_mod, monkeypatch):
        assert push_mod.PushConfig.from_env() is None
        monkeypatch.setenv("VIXI_API_URL", API)
        assert push_mod.PushConfig.from_env() is None
        monkeypatch.setenv("VIXI_INSTANCE_TOKEN", TOKEN)
        cfg = push_mod.PushConfig.from_env()
        assert cfg is not None and cfg.endpoint == f"{API}/api/internal/push" and cfg.public_url == ""

    def test_from_env_strips_slash_and_reads_public_url(self, push_mod, monkeypatch):
        monkeypatch.setenv("VIXI_API_URL", API + "/")
        monkeypatch.setenv("VIXI_INSTANCE_TOKEN", TOKEN)
        monkeypatch.setenv("VIXI_PUBLIC_URL", PUBLIC + "/")
        cfg = push_mod.PushConfig.from_env()
        assert cfg.api_url == API and cfg.public_url == PUBLIC

    def test_from_env_rejects_non_http(self, push_mod, monkeypatch):
        monkeypatch.setenv("VIXI_API_URL", "ftp://app.tavix.dev")
        monkeypatch.setenv("VIXI_INSTANCE_TOKEN", TOKEN)
        assert push_mod.PushConfig.from_env() is None


class TestPayload:
    def test_minimal(self, push_mod, config):
        c = push_mod.PushClient(config)
        assert c.build_payload("Hi", "There") == {"title": "Hi", "body": "There"}

    def test_truncation(self, push_mod, config):
        c = push_mod.PushClient(config)
        p = c.build_payload("t" * 300, "b" * 900)
        assert len(p["title"]) == 120 and p["title"].endswith("…")
        assert len(p["body"]) == 500 and p["body"].endswith("…")

    def test_whitespace_collapsed_and_required(self, push_mod, config):
        c = push_mod.PushClient(config)
        assert c.build_payload("  a \n b ", "c\t\td")["title"] == "a b"
        with pytest.raises(push_mod.PushError, match="title"):
            c.build_payload("   ", "body")
        with pytest.raises(push_mod.PushError, match="body"):
            c.build_payload("title", "")

    def test_url_must_be_this_instance(self, push_mod, config):
        c = push_mod.PushClient(config)
        assert c.build_payload("a", "b", url=PUBLIC + "/chat/1")["url"] == PUBLIC + "/chat/1"
        assert c.build_payload("a", "b", url=PUBLIC + ":443/x")["url"] == PUBLIC + ":443/x"  # same origin
        for bad in ("https://evil.example/x", "http://brave-otter.agents.tavix.dev/x", "javascript:alert(1)"):
            with pytest.raises(push_mod.PushError):
                c.build_payload("a", "b", url=bad)

    def test_url_refused_without_public_url(self, push_mod):
        c = push_mod.PushClient(push_mod.PushConfig(api_url=API, token=TOKEN))
        with pytest.raises(push_mod.PushError):
            c.build_payload("a", "b", url=PUBLIC)

    def test_category(self, push_mod, config):
        c = push_mod.PushClient(config)
        assert c.build_payload("a", "b", category="Reminder")["category"] == "reminder"
        with pytest.raises(push_mod.PushError, match="category"):
            c.build_payload("a", "b", category="has space")


class TestSend:
    def test_request_contract(self, push_mod, config):
        rec = Recorder()
        result = client(push_mod, config, rec).send({"title": "a", "body": "b"})
        assert result.ok and result.status_code == 200
        (req,) = rec.requests
        assert req.method == "POST"
        assert str(req.url) == f"{API}/api/internal/push"
        assert req.headers["authorization"] == f"Bearer {TOKEN}"
        assert req.headers["content-type"] == "application/json"
        assert rec.payloads() == [{"title": "a", "body": "b"}]

    @pytest.mark.parametrize("status,needle", [(401, "token"), (403, "token"), (404, "devices"),
                                               (429, "too many"), (500, "could not send")])
    def test_http_errors_do_not_raise(self, push_mod, config, status, needle):
        result = client(push_mod, config, Recorder(status=status)).send({"title": "a", "body": "b"})
        assert not result.ok and result.status_code == status and needle in result.error

    def test_network_error_does_not_raise(self, push_mod, config):
        result = client(push_mod, config, Recorder(exc=httpx.ConnectError("boom"))).send({"title": "a", "body": "b"})
        assert not result.ok and "reached" in result.error

    def test_token_not_in_result(self, push_mod, config):
        result = client(push_mod, config, Recorder(status=401)).send({"title": "a", "body": "b"})
        assert TOKEN not in json.dumps(result.as_dict())


class TestBackgroundSender:
    def test_sends_off_thread(self, push_mod, config):
        rec = Recorder()
        sender = push_mod.BackgroundSender(client(push_mod, config, rec))
        assert sender.submit({"title": "a", "body": "b"})
        assert sender.flush(5)
        assert rec.payloads() == [{"title": "a", "body": "b"}]

    def test_full_queue_drops(self, push_mod, config):
        sender = push_mod.BackgroundSender(client(push_mod, config, Recorder()), maxsize=1)
        sender._ensure_thread = lambda: None  # no worker: the queue stays full
        assert sender.submit({"title": "1", "body": "1"})
        assert not sender.submit({"title": "2", "body": "2"})


# ---- plugin wiring ---------------------------------------------------------


class FakeSender:
    def __init__(self) -> None:
        self.sent: list[dict[str, str]] = []

    def submit(self, payload):
        self.sent.append(payload)
        return True


def notifier(plugin, push_mod, config, *, viewers=None, child=False, fork="", clock=None, rec=None):
    ctx = MagicMock()
    ctx.session_viewers.return_value = viewers or []
    ctx.in_delegated_child.return_value = child
    ctx.fork_origin.return_value = fork
    sender = FakeSender()
    n = plugin.Notifier(ctx, client(push_mod, config, rec or Recorder()), sender,
                        **({"clock": clock} if clock else {}))
    return n, sender


class TestRegister:
    def test_push_off_without_env(self, plugin):
        """Without an instance token (a desktop-local agent) only the phone-approval hooks are installed:
        no tool the agent could not use, and no "Vixi finished"."""
        ctx = MagicMock()
        plugin.register(ctx)
        ctx.register_tool.assert_not_called()
        hooks = {c.args[0] for c in ctx.register_hook.call_args_list}
        assert hooks == {"on_human_input_request", "on_human_input_resolved"}

    def test_push_on_registers_tool_and_hooks(self, plugin, monkeypatch):
        monkeypatch.setenv("VIXI_API_URL", API)
        monkeypatch.setenv("VIXI_INSTANCE_TOKEN", TOKEN)
        ctx = MagicMock()
        plugin.register(ctx)
        tools = {c.kwargs["name"]: c.kwargs for c in ctx.register_tool.call_args_list}
        assert set(tools) == {"vixi_notify", "vixi_location_reminder"}
        assert all(t["toolset"] == "vixi" for t in tools.values())
        assert tools["vixi_notify"]["schema"] is plugin.NOTIFY_SCHEMA
        hooks = {c.args[0] for c in ctx.register_hook.call_args_list}
        assert hooks == {"on_human_input_request", "on_human_input_resolved", "on_session_end"}

    def test_hook_names_are_valid_upstream_hooks(self, plugin):
        from hermes_cli.plugins import VALID_HOOKS
        assert {"on_human_input_request", "on_human_input_resolved", "on_session_end"} <= set(VALID_HOOKS)

    def test_manifest_matches_registration(self, plugin):
        from pathlib import Path
        from hermes_cli.plugins_manifest import parse_manifest_file
        plugin_dir = Path(plugin.__file__).parent
        manifest = parse_manifest_file(plugin_dir / "plugin.yaml", plugin_dir, "user", "")
        assert manifest is not None
        assert manifest.name == "vixi-cloud"
        assert manifest.kind in ("", "standalone")  # a general plugin: opt-in via plugins.enabled
        assert manifest.provides_tools == ["vixi_notify", "vixi_location_reminder"]
        assert set(manifest.provides_hooks) == {"on_human_input_request", "on_human_input_resolved", "on_session_end"}


class TestTool:
    def test_schema(self, plugin):
        s = plugin.NOTIFY_SCHEMA
        assert s["name"] == "vixi_notify"
        assert s["parameters"]["required"] == ["title", "body"]
        assert set(s["parameters"]["properties"]) == {"title", "body", "url", "category"}

    def test_sends_and_reports(self, plugin, push_mod, config):
        rec = Recorder()
        n, _ = notifier(plugin, push_mod, config, rec=rec)
        out = json.loads(n.handle_notify({"title": "Flight booked", "body": "AC 101, seat 4A.", "category": "travel"}))
        assert out == {"success": True, "status": 200}
        assert rec.payloads() == [{"title": "Flight booked", "body": "AC 101, seat 4A.", "category": "travel"}]

    def test_validation_error_is_reported_not_raised(self, plugin, push_mod, config):
        rec = Recorder()
        n, _ = notifier(plugin, push_mod, config, rec=rec)
        out = json.loads(n.handle_notify({"title": "x", "body": "y", "url": "https://evil.example"}))
        assert out["success"] is False and "url" in out["error"]
        assert rec.requests == []

    def test_api_failure_reported(self, plugin, push_mod, config):
        n, _ = notifier(plugin, push_mod, config, rec=Recorder(status=404))
        out = json.loads(n.handle_notify({"title": "x", "body": "y"}))
        assert out["success"] is False and out["status"] == 404


class TestHooks:
    def test_approval_when_nobody_watching(self, plugin, push_mod, config):
        n, sender = notifier(plugin, push_mod, config)
        n.on_human_input_request(kind="approval", session_id="s1", platform="local", prompt="[redacted]")
        assert sender.sent == [{"title": "Vixi needs your approval",
                                "body": "Vixi is waiting for you to approve a step before it goes on.",
                                "url": PUBLIC, "category": "approval"}]

    def test_kind_copy(self, plugin, push_mod, config):
        n, sender = notifier(plugin, push_mod, config)
        n.on_human_input_request(kind="clarify", session_id="s1")
        n.on_human_input_request(kind="something_new", session_id="s2")
        assert sender.sent[0]["title"] == "Vixi has a question"
        assert sender.sent[1]["title"] == "Vixi needs you" and sender.sent[1]["category"] == "something_new"

    def test_active_viewer_skips(self, plugin, push_mod, config):
        n, sender = notifier(plugin, push_mod, config, viewers=[{"name": "webapp", "idle_seconds": 5.0}])
        n.on_human_input_request(kind="approval", session_id="s1")
        n.on_session_end(session_id="s1", completed=True)
        assert sender.sent == []

    @pytest.mark.parametrize("viewers", [[{"idle_seconds": 600}], [{"idle_seconds": None}], [{}], ["junk"]])
    def test_idle_or_unknown_viewer_still_notifies(self, plugin, push_mod, config, viewers):
        n, sender = notifier(plugin, push_mod, config, viewers=viewers)
        n.on_session_end(session_id="s1", completed=True)
        assert len(sender.sent) == 1 and sender.sent[0]["category"] == "turn_complete"

    def test_viewer_lookup_failure_is_not_active(self, plugin, push_mod, config):
        n, sender = notifier(plugin, push_mod, config)
        n._ctx.session_viewers.side_effect = RuntimeError("no gateway")
        n.on_session_end(session_id="s1", completed=True)
        assert len(sender.sent) == 1

    def test_ctx_without_helpers(self, plugin, push_mod, config):
        sender = FakeSender()
        n = plugin.Notifier(object(), client(push_mod, config, Recorder()), sender)
        n.on_session_end(session_id="s1", completed=True)
        assert len(sender.sent) == 1

    @pytest.mark.parametrize("kw", [{"child": True}, {"fork": "background_review"}])
    def test_side_agents_skip(self, plugin, push_mod, config, kw):
        n, sender = notifier(plugin, push_mod, config, **kw)
        n.on_session_end(session_id="s1", completed=True)
        n.on_human_input_request(kind="approval", session_id="s1")
        assert sender.sent == []

    @pytest.mark.parametrize("kw", [{"completed": False}, {"completed": True, "failed": True},
                                    {"completed": True, "interrupted": True}])
    def test_only_completed_turns(self, plugin, push_mod, config, kw):
        n, sender = notifier(plugin, push_mod, config)
        n.on_session_end(session_id="s1", **kw)
        assert sender.sent == []

    def test_messaging_platform_skips(self, plugin, push_mod, config):
        n, sender = notifier(plugin, push_mod, config)
        n.on_session_end(session_id="s1", completed=True, platform="telegram")
        n.on_human_input_request(kind="approval", session_id="s1", platform="Slack")
        assert sender.sent == []

    def test_cron_turn_notifies(self, plugin, push_mod, config):
        n, sender = notifier(plugin, push_mod, config)
        n.on_session_end(session_id="cron_1", completed=True, platform="cron")
        assert sender.sent[0]["title"] == "Vixi finished"

    def test_cooldown_per_session_and_category(self, plugin, push_mod, config):
        now = [1000.0]
        n, sender = notifier(plugin, push_mod, config, clock=lambda: now[0])
        n.on_session_end(session_id="s1", completed=True)
        n.on_session_end(session_id="s1", completed=True)  # within cooldown
        n.on_session_end(session_id="s2", completed=True)
        n.on_human_input_request(kind="approval", session_id="s1")
        now[0] += plugin.COOLDOWN_SEC + 1
        n.on_session_end(session_id="s1", completed=True)
        assert [(p["category"]) for p in sender.sent] == ["turn_complete", "turn_complete", "approval", "turn_complete"]

    def test_no_url_without_public_url(self, plugin, push_mod):
        cfg = push_mod.PushConfig(api_url=API, token=TOKEN)
        n, sender = notifier(plugin, push_mod, cfg)
        n.on_session_end(session_id="s1", completed=True)
        assert "url" not in sender.sent[0]

    def test_hooks_never_raise(self, plugin, push_mod, config):
        n, _ = notifier(plugin, push_mod, config)
        n.sender = MagicMock(submit=MagicMock(side_effect=RuntimeError("boom")))
        n.on_session_end(session_id="s1", completed=True)
        n.on_human_input_request(kind="approval", session_id="s9")

    def test_copy_has_no_exclamation_marks(self, plugin):
        texts = [t for pair in plugin.HUMAN_INPUT_COPY.values() for t in pair]
        texts += [*plugin.HUMAN_INPUT_FALLBACK, *plugin.TURN_COMPLETE_COPY]
        assert all("!" not in t for t in texts)

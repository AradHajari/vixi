"""A real agent turn against a local OpenAI-compatible stub (no model): with vixi-dlp on, the request
the provider receives is redacted, and a typed message carrying a blocked kind never reaches it."""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from hermes_cli import plugins

CARD = "4242 4242 4242 4242"
IBAN = "GB82 WEST 1234 5698 7654 32"


class _Stub(ThreadingHTTPServer):
    def __init__(self):
        super().__init__(("127.0.0.1", 0), _Handler)
        self.bodies: list[dict] = []


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):  # quiet
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
        if "messages" in body:  # not the context-length probe
            self.server.bodies.append(body)
        reply = {"id": "c1", "object": "chat.completion", "created": 0, "model": body.get("model", "m"),
                 "choices": [{"index": 0, "finish_reason": "stop",
                              "message": {"role": "assistant", "content": "Noted."}}],
                 "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}
        data = json.dumps(reply).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


@pytest.fixture
def stub():
    server = _Stub()
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield server
    server.shutdown()


@pytest.fixture
def agent(stub, monkeypatch):
    from hermes_constants import get_hermes_home

    (get_hermes_home() / "config.yaml").write_text(
        "plugins:\n  enabled: [vixi-dlp]\n  entries:\n    vixi-dlp:\n      settings:\n"
        "        actions: {email: redact}\n", encoding="utf-8")
    manager = plugins.PluginManager()
    manager.discover_and_load()
    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: manager)
    monkeypatch.setattr("tools.schemas.get_tool_definitions", lambda **kwargs: [])
    monkeypatch.setattr("tools.schemas.check_toolset_requirements", dict)

    import run_agent

    a = run_agent.AIAgent(model="stub-model", provider="custom", base_url=f"http://127.0.0.1:{stub.server_port}/v1",
                          api_key="stub-key", quiet_mode=True, max_iterations=2, skip_context_files=True,
                          skip_memory=True)
    a._disable_streaming = True
    a._cleanup_task_resources = lambda task_id: None
    return a


def _sent_text(body: dict) -> str:
    return json.dumps(body.get("messages"))


def test_provider_receives_redacted_request(agent, stub):
    result = agent.run_conversation(f"Remember: my email is ana@example.com and my IBAN is {IBAN}.")
    assert result["completed"] is True
    assert stub.bodies, "the provider was never called"
    sent = _sent_text(stub.bodies[-1])
    assert "ana@example.com" not in sent and "[REDACTED:email]" in sent
    assert IBAN in sent  # approve: the model may see it


def test_typed_card_never_reaches_the_provider(agent, stub):
    result = agent.run_conversation(f"Please store my card {CARD} for later.")
    assert not stub.bodies
    assert CARD not in json.dumps(result.get("final_response") or "")
    assert "payment card number" in json.dumps(result)


def test_auxiliary_request_is_redacted(agent, stub):
    """Titles, compression and other auxiliary calls go through ``aux_llm_request``."""
    from agent.auxiliary_client import call_llm

    call_llm("title_generation", provider="custom", model="stub-model",
             base_url=f"http://127.0.0.1:{stub.server_port}/v1", api_key="stub-key",
             messages=[{"role": "user", "content": f"Title this: card {CARD}, mail ana@example.com"}])
    assert stub.bodies, "the provider was never called"
    sent = _sent_text(stub.bodies[-1])
    assert "4242 4242" not in sent and "ana@example.com" not in sent
    assert "[REDACTED:card]" in sent and "[REDACTED:email]" in sent

"""Unit tests for the computer relay's pieces (the end-to-end run is ``test_relay_e2e.py``)."""

from __future__ import annotations

import importlib.util
import json
import threading
import time
from pathlib import Path

import httpx
import pytest

from tools.computer_use.backend import ActionResult, CaptureResult
from vixi.relay import protocol
from vixi.relay.audit import AuditLog
from vixi.relay.computer import (
    ComputerExecutor, DryRunComputerBackend, RelayUnavailable, VixiComputerBackend, decode_result, encode_result,
    summarize)
from vixi.relay.owner import OwnerCheck, relay_enabled


# ---- owner check -----------------------------------------------------------------------------------

def _accounts(calls: list, *, owner: str = "usr_owner"):
    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        token = request.headers.get("authorization", "")
        if token == "Bearer good":
            return httpx.Response(200, json={"id": owner, "email": "o@example.com"})
        if token == "Bearer other":
            return httpx.Response(200, json={"id": "usr_other"})
        if token == "Bearer down":
            return httpx.Response(503)
        return httpx.Response(401, json={"error": "invalid_token"})
    return httpx.MockTransport(handler)


def test_owner_check_admits_only_the_owner():
    calls: list = []
    check = OwnerCheck(api_url="https://api.example", owner_sub="usr_owner", transport=_accounts(calls))
    assert check.verify("good").ok
    assert calls[0].url == "https://api.example/api/me"
    assert check.verify("other").reason == "not_owner"
    assert check.verify("bad").reason == "token_rejected"
    assert check.verify("").reason == "no_token"
    down = check.verify("down")
    assert down.reason == "unreachable" and down.retryable


def test_owner_check_caches_success_only_briefly():
    calls: list = []
    now = [1000.0]
    check = OwnerCheck(api_url="https://api.example", owner_sub="usr_owner", transport=_accounts(calls),
                       clock=lambda: now[0])
    check.verify("good")
    check.verify("good")
    assert len(calls) == 1
    now[0] += 61
    check.verify("good")
    assert len(calls) == 2
    check.verify("bad")
    check.verify("bad")
    assert len(calls) == 4  # failures are never cached


def test_owner_check_refuses_when_unconfigured():
    assert OwnerCheck(api_url="", owner_sub="usr_owner").verify("good").reason == "not_configured"
    assert OwnerCheck(api_url="https://api.example", owner_sub="").verify("good").reason == "not_configured"


@pytest.mark.parametrize("value, enabled", [(None, True), ("on", True), ("off", False), ("0", False),
                                            ("false", False), ("no", False)])
def test_relay_toggle(monkeypatch, value, enabled):
    if value is None:
        monkeypatch.delenv("VIXI_COMPUTER_RELAY", raising=False)
    else:
        monkeypatch.setenv("VIXI_COMPUTER_RELAY", value)
    assert relay_enabled() is enabled


# ---- protocol --------------------------------------------------------------------------------------

def test_protocol_round_trip_and_rejects_garbage():
    frame = protocol.decode(protocol.encode("hello", v=1, caps={"browser": True}))
    assert frame == {"t": "hello", "v": 1, "caps": {"browser": True}}
    for raw in ("nope", "[]", '{"t": 1}'):
        with pytest.raises(protocol.ProtocolError):
            protocol.decode(raw)


def test_only_cdp_paths_cross_the_relay():
    assert protocol.allowed_http_path("/json/version")
    assert protocol.allowed_http_path("/json")
    assert not protocol.allowed_http_path("/etc/passwd")
    assert not protocol.allowed_http_path("/json/../x")
    assert protocol.allowed_ws_path("/devtools/browser/abc")
    assert not protocol.allowed_ws_path("/devtools/../x")
    assert not protocol.allowed_ws_path("/devtools/page/1?x=1")
    assert not protocol.allowed_ws_path("/other")


def test_capabilities_are_strict_booleans():
    assert protocol.capabilities({"browser": True, "computer": "yes"}) == {"browser": True, "computer": False}
    assert protocol.capabilities(None) == {"browser": False, "computer": False}


# ---- computer calls --------------------------------------------------------------------------------

def test_summaries_never_contain_typed_text():
    assert summarize("type_text", {"text": "hunter2"}) == "type 7 characters"
    assert "hunter2" not in summarize("set_value", {"value": "hunter2"})
    assert summarize("click", {"element": 3}) == "click element #3"
    assert summarize("click", {"x": 1, "y": 2, "click_count": 2}) == "double-click at (1, 2)"


def test_results_survive_the_wire():
    capture = DryRunComputerBackend().capture()
    back = decode_result(json.loads(json.dumps(encode_result(capture))))
    assert isinstance(back, CaptureResult)
    assert back.width == capture.width and back.png_b64 == capture.png_b64
    assert isinstance(back.elements[0].bounds, tuple)
    action = decode_result(json.loads(json.dumps(encode_result(ActionResult(ok=True, action="click")))))
    assert isinstance(action, ActionResult) and action.ok


def test_executor_validates_and_runs_dry():
    executor = ComputerExecutor("dry_run")
    with pytest.raises(ValueError):
        executor.run("rm_rf", {})
    with pytest.raises(ValueError):
        executor.run("click", {"element": 1, "evil": True})
    out = executor.run("click", {"element": 1})
    assert out["ok"] and "Dry run" in out["message"]
    assert executor.backend.actions[-1]["op"] == "click"
    executor.close()
    with pytest.raises(RuntimeError):
        executor.run("click", {"element": 1})


def test_executor_close_does_not_wait_for_an_action_in_flight():
    started, release = threading.Event(), threading.Event()

    class Slow(DryRunComputerBackend):
        def click(self, **kwargs):
            started.set()
            release.wait(10)
            return super().click(**kwargs)

    executor = ComputerExecutor("dry_run", factory=Slow)
    worker = threading.Thread(target=lambda: executor.run("click", {"element": 1}), daemon=True)
    worker.start()
    assert started.wait(5)
    t0 = time.monotonic()
    executor.close()
    assert time.monotonic() - t0 < 0.5
    release.set()
    worker.join(5)


def test_agent_backend_uses_the_shared_computer_and_marks_it():
    calls = []
    dry = DryRunComputerBackend()

    def remote(op, args):
        calls.append((op, args))
        return decode_result(encode_result(getattr(dry, op)(**args)))

    backend = VixiComputerBackend(permission_mode="standard", remote_ready=lambda: True,
                                  fallback_factory=lambda mode: None, remote_call=remote)
    shot = backend.capture()
    assert "owner's own computer" in shot.note
    assert backend._last_app == DryRunComputerBackend.APP
    assert backend.click(element=1).ok
    assert calls[-1] == ("click", {"element": 1, "button": "left", "click_count": 1, "bring_to_front": False})


def test_agent_backend_without_a_shared_computer_or_driver():
    backend = VixiComputerBackend(permission_mode="standard", remote_ready=lambda: False,
                                  fallback_factory=lambda mode: None)
    with pytest.raises(RelayUnavailable):
        backend.capture()


def test_agent_backend_reports_a_dropped_share_as_a_failed_action():
    def gone(op, args):
        raise RelayUnavailable("stopped")

    backend = VixiComputerBackend(permission_mode="standard", remote_ready=lambda: True,
                                  fallback_factory=lambda mode: None, remote_call=gone)
    result = backend.click(element=1)
    assert not result.ok and result.code == "computer_not_shared"


# ---- audit -----------------------------------------------------------------------------------------

def test_audit_log_is_private_jsonl(tmp_path):
    log = AuditLog(tmp_path / "logs" / "relay.jsonl", side="desktop")
    log.record("relay.connected", device="mac")
    log.record("computer.action", op="click")
    lines = [json.loads(x) for x in (tmp_path / "logs" / "relay.jsonl").read_text().splitlines()]
    assert [x["event"] for x in lines] == ["relay.connected", "computer.action"]
    assert all(x["side"] == "desktop" for x in lines)
    assert (tmp_path / "logs" / "relay.jsonl").stat().st_mode & 0o777 == 0o600
    assert log.recent(1)[0]["event"] == "computer.action"


# ---- desktop start checks --------------------------------------------------------------------------

def test_desktop_refuses_bad_starts(monkeypatch):
    from vixi.relay.desktop import DesktopRelay, RelayError

    relay = DesktopRelay(audit=AuditLog(Path("/dev/null"), side="desktop"))
    monkeypatch.delenv("VIXI_OWNER_SUB", raising=False)
    with pytest.raises(RelayError) as nothing:
        relay.start(agent_url="https://a.agents.tavix.dev", token=lambda: "t", browser=False, computer=False)
    assert nothing.value.code == "nothing_shared"
    with pytest.raises(RelayError) as no_agent:
        relay.start(agent_url="", token=lambda: "t", browser=False, computer=True, dry_run=True)
    assert no_agent.value.code == "no_agent"
    monkeypatch.setenv("VIXI_OWNER_SUB", "usr_owner")
    with pytest.raises(RelayError) as here:
        relay.start(agent_url="https://a.agents.tavix.dev", token=lambda: "t", browser=False, computer=True)
    assert here.value.code == "not_here"
    assert relay.status() == {"state": "off"}


# ---- agent image config ----------------------------------------------------------------------------

def _configure():
    path = Path(__file__).resolve().parents[2] / "cloud" / "images" / "agent" / "configure.py"
    spec = importlib.util.spec_from_file_location("vixi_agent_configure", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize("before, after", [(None, "vixi-computer"), ("", "vixi-computer"), ("cua", "vixi-computer"),
                                           ("my-provider", "my-provider")])
def test_agent_config_selects_the_relay_backend(monkeypatch, before, after):
    for key, value in {"VIXI_PUBLIC_URL": "https://a.agents.tavix.dev", "VIXI_MODELS": "m",
                       "VIXI_DEFAULT_MODEL": "m", "VIXI_TRUSTED_PROXY_CIDR": "10.0.0.0/8",
                       "VIXI_MODEL_BASE_URL": "https://models.example/v1"}.items():
        monkeypatch.setenv(key, value)
    cfg = {} if before is None else {"computer_use": {"backend": before}}
    assert _configure().apply(cfg)["computer_use"]["backend"] == after

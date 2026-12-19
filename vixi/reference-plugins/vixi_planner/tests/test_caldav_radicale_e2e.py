"""End to end against a real CalDAV server: a local Radicale, the bundled vixi-planner loaded by the
real plugin manager (default-on, no ``plugins.enabled`` entry) and every call sent through
``tools.calls.handle_function_call``, the agent's own tool path (pre_tool_call hooks and the
plugin's approval rules, then the registry). The user's approvals come through the gateway approval
channel, as the desktop, web and mobile approval cards answer them.

Opt-in (``HERMES_RUN_E2E=1``, upstream's opt-in for E2E tests that start local services or
reach the network; ``scripts/run_tests.sh`` forwards it) with Radicale available: a ``radicale`` command, or ``uvx`` to
fetch it. The server listens on a free loopback port with no authentication and keeps its
collections in the test's temporary folder.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import socket
import subprocess
import time
import urllib.error
import urllib.request

import pytest

SESSION = "test:vixi-planner:caldav"
DAY = "2030-03-12"  # a Tuesday far from today, so "today" views and reminders stay out of it


def _radicale_cmd() -> list[str] | None:
    if path := shutil.which("radicale"):
        return [path]
    if path := shutil.which("uvx"):
        return [path, "--from", "radicale", "radicale"]
    return None


pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(os.environ.get("HERMES_RUN_E2E", "").strip() != "1",
                       reason="real CalDAV E2E: set HERMES_RUN_E2E=1 to opt in"),
    pytest.mark.skipif(_radicale_cmd() is None, reason="Radicale not installed (and no uvx to fetch it)"),
]


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _dav(method: str, url: str, body: str = "", depth: str | None = None) -> tuple[int, str]:
    # Radicale (auth "none") makes the principal of whoever names themselves, as the planner does.
    headers = {"Content-Type": "application/xml; charset=utf-8", "Authorization": "Basic dml4aTp1bnVzZWQ="}
    if depth is not None:
        headers["Depth"] = depth
    req = urllib.request.Request(url, data=body.encode() or None, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, r.read().decode()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode()


@pytest.fixture
def radicale(tmp_path):
    port = _free_port()
    proc = subprocess.Popen(
        [*_radicale_cmd(), "--server-hosts", f"127.0.0.1:{port}", "--auth-type", "none",
         "--storage-filesystem-folder", str(tmp_path / "collections")],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f"http://127.0.0.1:{port}/"
    for _ in range(240):  # uvx may download Radicale on a first run
        try:
            urllib.request.urlopen(base, timeout=1)
            break
        except urllib.error.HTTPError:
            break
        except Exception:
            if proc.poll() is not None:
                pytest.fail("Radicale exited at start")
            time.sleep(0.25)
    else:
        proc.kill()
        pytest.fail("Radicale did not start")
    calendar = f"{base}vixi/work/"
    status, _ = _dav("MKCALENDAR", calendar,
                     '<?xml version="1.0"?><C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">'
                     "<D:set><D:prop><D:displayname>Work</D:displayname></D:prop></D:set></C:mkcalendar>")
    assert status == 201
    yield {"base": base, "calendar": calendar}
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()


@pytest.fixture
def agent(monkeypatch, radicale):
    from approval import context as approval_context
    from approval import gate as approval_gate
    from approval.context import set_current_session_key
    from hermes_cli.config import save_config
    from hermes_cli.plugins import discover_plugins, get_plugin_manager

    monkeypatch.setenv("VIXI_CALDAV_URL", radicale["base"])
    monkeypatch.setenv("VIXI_CALDAV_USERNAME", "vixi")
    monkeypatch.setenv("VIXI_CALDAV_PASSWORD", "unused")
    save_config({"timezone": "Europe/Berlin"}, merge_existing=True)
    discover_plugins(force=True)
    assert "vixi-planner" in {p.manifest.name for p in get_plugin_manager()._plugins.values() if p.enabled}

    set_current_session_key(SESSION)
    monkeypatch.setenv("HERMES_SESSION_KEY", SESSION)
    monkeypatch.setenv("HERMES_GATEWAY_SESSION", "1")
    monkeypatch.setattr(approval_context, "_get_approval_config", lambda: {"mode": "manual", "timeout": 30})
    state = {"cards": []}

    def notify(data):
        state["cards"].append(data)
        approval_gate.resolve_gateway_approval(SESSION, "once")

    approval_gate.register_gateway_notify(SESSION, notify)

    def call(name, **args):
        from tools.calls import handle_function_call
        return json.loads(handle_function_call(name, args, task_id="e2e", session_id=SESSION))

    state["call"] = call
    yield state
    approval_gate.unregister_gateway_notify(SESSION)


def _events_on_server(calendar: str) -> list[str]:
    status, body = _dav("PROPFIND", calendar, depth="1")
    assert status == 207
    return re.findall(r"href>([^<]+\.ics)</", body)


def test_tasks_and_a_calendar_event_end_to_end(agent, radicale):
    call = agent["call"]

    added = call("task_add", title="Book dentist", due=f"{DAY}T10:00")
    listed = call("task_list", view="all")
    assert [t["title"] for t in listed["tasks"]] == ["Book dentist"]
    assert listed["tasks"][0]["id"] == added["added"]["id"]

    cals = call("calendar_list_calendars")
    assert [c["name"] for c in cals["calendars"]] == ["Work"] and cals["connected"][0]["service"] == "caldav"

    created = call("calendar_create_event", title="Design review", start=f"{DAY}T14:00", duration_minutes=45)
    event_id = created["created"]["id"]
    assert created["created"]["start"] == f"{DAY}T14:00:00+01:00"
    assert len(_events_on_server(radicale["calendar"])) == 1

    moved = call("calendar_move_event", event_id=event_id, start=f"{DAY}T16:30")
    assert moved["moved"]["start"] == f"{DAY}T16:30:00+01:00" and moved["moved"]["end"] == f"{DAY}T17:15:00+01:00"
    assert call("calendar_list_events", start=DAY)["events"][0]["start"] == f"{DAY}T16:30:00+01:00"

    undone = call("calendar_undo")
    assert undone["undone"] == moved["change_id"]
    [event] = call("calendar_list_events", start=DAY)["events"]
    assert (event["title"], event["start"]) == ("Design review", f"{DAY}T14:00:00+01:00")

    # Create, move and undo each asked the user once; reads and task writes asked nothing.
    assert len(agent["cards"]) == 3
    assert len(_events_on_server(radicale["calendar"])) == 1

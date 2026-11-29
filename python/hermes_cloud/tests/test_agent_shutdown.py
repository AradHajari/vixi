"""Regression tests for Agent.shutdown() cancelling/awaiting _message_tasks (PY-08)."""
from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest

from hermes_cloud.agent import Agent


class _StubCloser:
    def __init__(self, events: list[str], name: str):
        self.events = events
        self.name = name

    async def aclose(self) -> None:
        self.events.append(self.name)

    async def close(self) -> None:
        self.events.append(self.name)

    async def stop(self) -> None:
        self.events.append(self.name)


@pytest.mark.asyncio
async def test_shutdown_cancels_and_awaits_message_tasks_before_http_close(tmp_path: Path, monkeypatch):
    events: list[str] = []
    agent = Agent.__new__(Agent)
    agent.s = SimpleNamespace(hermes_home=tmp_path, backup_on_stop=False)
    agent.proc = tmp_path / "proc"
    agent._tasks = []
    agent._message_tasks = set()
    agent.browser_view = _StubCloser(events, "browser_view")
    agent.screen_view = _StubCloser(events, "screen_view")
    agent.whatsapp = _StubCloser(events, "whatsapp")
    agent.telegram = _StubCloser(events, "telegram")
    agent.tunnel = None
    agent.checkpointer = None
    agent.local = _StubCloser(events, "local")
    agent.http = _StubCloser(events, "http")

    async def fake_report_once(*, force: bool = False):
        events.append("report_once")

    agent.report_once = fake_report_once  # type: ignore[method-assign]
    agent.backup_configured = lambda: False  # type: ignore[method-assign]
    monkeypatch.setenv("HERMES_RUNNER_GEN", "1")
    monkeypatch.setattr("hermes_cloud.agent.checkpoint_all", lambda _h: {})

    started = asyncio.Event()

    async def slow_handler():
        started.set()
        try:
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            events.append("message_task_cancelled")
            raise

    task = asyncio.create_task(slow_handler())
    agent._message_tasks.add(task)
    task.add_done_callback(agent._message_tasks.discard)
    await started.wait()

    await agent.shutdown()

    assert task.cancelled()
    assert "message_task_cancelled" in events
    assert "http" in events
    assert events.index("message_task_cancelled") < events.index("http")
    assert events.index("message_task_cancelled") < events.index("browser_view")

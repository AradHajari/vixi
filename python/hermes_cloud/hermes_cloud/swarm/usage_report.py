"""Tells control which sessions are swarm helpers, so Settings → Usage counts their model calls as helpers (docs/BILLING.md
"Settings → Usage"). Every helper runs its own upstream session, and its calls reach LiteLLM with that session id
(``x-litellm-session-id``); control only knows chats and automation runs, so without this report a helper's cost would
show up as an untitled chat.

Every ``interval`` seconds: helper members (kind != 'root') with a session id that started in the last ``window`` seconds
and weren't reported yet → ``POST /internal/instance/usage/sessions`` ``{sessions:[{id, kind:"helper", parentId, runId,
label}]}`` (≤200 per call). Reported ids are remembered in ``state_file`` (last 5000) so a restart doesn't resend all.
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from pathlib import Path
from typing import Any, Awaitable, Callable

log = logging.getLogger("hermes_cloud.swarm.usage")

KEEP = 5000
BATCH = 200


class HelperUsageReporter:
    def __init__(self, store: Any, control_proxy: Callable[..., Awaitable[tuple[int, Any]]], state_file: Path,
                 interval: float = 60.0, window: float = 2 * 86_400.0, clock: Callable[[], float] = time.time) -> None:
        self.store, self.control_proxy, self.state_file = store, control_proxy, state_file
        self.interval, self.window, self.clock = interval, window, clock
        self._sent: list[str] = self._load()

    def _load(self) -> list[str]:
        try:
            v = json.loads(self.state_file.read_text(encoding="utf-8"))
            return [str(x) for x in v.get("sent", [])][-KEEP:] if isinstance(v, dict) else []
        except (OSError, ValueError):
            return []

    def _save(self) -> None:
        try:
            self.state_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.state_file.with_suffix(".tmp")
            tmp.write_text(json.dumps({"sent": self._sent[-KEEP:]}), encoding="utf-8")
            tmp.replace(self.state_file)
        except OSError:
            log.warning("usage report: could not save state", exc_info=True)

    def pending(self) -> list[dict[str, Any]]:
        if not self.store.exists():
            return []
        since = self.clock() - self.window
        rows = self.store.conn().execute(
            "SELECT m.session_id, m.run_id, m.goal, r.root_session_id FROM members m JOIN runs r ON r.id = m.run_id "
            "WHERE m.kind != 'root' AND m.session_id IS NOT NULL AND m.session_id != '' AND COALESCE(m.started_at, 0) >= ? "
            "ORDER BY m.started_at", (since,)).fetchall()
        sent = set(self._sent)
        out: list[dict[str, Any]] = []
        for sid, run_id, goal, root in rows:
            if sid in sent or sid == root:
                continue
            sent.add(sid)
            out.append({"id": str(sid)[:200], "kind": "helper", "parentId": (str(root)[:200] if root else None),
                        "runId": str(run_id)[:200], "label": (str(goal)[:200] if goal else None)})
        return out

    async def tick(self) -> int:
        try:
            todo = await asyncio.to_thread(self.pending)
        except Exception:  # noqa: BLE001
            log.warning("usage report: reading the swarm store failed", exc_info=True)
            return 0
        done = 0
        for i in range(0, len(todo), BATCH):
            chunk = todo[i:i + BATCH]
            status, _ = await self.control_proxy("POST", "/internal/instance/usage/sessions", {"sessions": chunk}, timeout=10.0)
            if status != 200:
                break  # retried next tick
            self._sent.extend(s["id"] for s in chunk)
            done += len(chunk)
        if done:
            self._sent = self._sent[-KEEP:]
            await asyncio.to_thread(self._save)
        return done

    async def loop(self) -> None:
        while True:
            await asyncio.sleep(self.interval)
            try:
                await self.tick()
            except Exception:  # noqa: BLE001
                log.warning("usage report failed", exc_info=True)

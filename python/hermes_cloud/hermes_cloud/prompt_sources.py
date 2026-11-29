"""Open chats pick up a changed system prompt on their next turn (upstream ``hermes sessions refresh-prompts``).

A continuing session replays the system prompt it stored when it began, so the provider prefix cache stays warm. What
Vixi puts in that frozen prompt and can change while chats are open:

* ``SOUL.md`` and the plugin's prompt text (``hermes_plugin/prompt.py``, ``prompt_shape.py``, and ``toolset_scope.py``,
  which leaves out the sections and SOUL lines about tools a session's toolsets do not include): change with an image roll;
* the capability-tree index (``skills.render_index``): changes when the user renames, moves, deletes, reverts or resets
  skills on the What Vixi knows page (and with the shipped tree on an image roll);
* the time zone on the "Conversation started" line (``timezone:`` in config.yaml, written by tz_config.py when the user's
  device zone changes).

Memory is not here: its edits reach open chats as a turn note (vixi-memory ``edits_note``), and so do connection and
approval-mode changes (connectors / approvals ``pre_llm_call``).

``check()`` fingerprints those sources and, when the fingerprint differs from the one recorded at the last refresh,
asks upstream for a refresh (``upstream_ops.py refresh-prompts`` = ``SessionDB.request_prompt_refresh()``): every
continuing session rebuilds its prompt once on its next turn (one prompt-cache miss each; history and session ids are
kept). It runs at sidecar start (after an image roll), after a time-zone change, and (debounced) after knows-page skill
edits. The agent's own skill edits do not force a refresh by themselves (they would cost every open chat a cache miss
for a leaf skill_find already finds); they ride along with the next one.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
from pathlib import Path
from typing import Awaitable, Callable

from .hermes_plugin import prompt as plugin_prompt
from .hermes_plugin import prompt_shape
from .hermes_plugin import skills as sk
from .hermes_plugin import toolset_scope

log = logging.getLogger("hermes_cloud.prompt_sources")

Run = Callable[[list[str], "bytes | None", float], Awaitable["tuple[int, str]"]]
STATE_NAME = "prompt-sources.json"
DEBOUNCE_S = 3.0
_TZ = re.compile(r"^timezone:[ \t]*(.*?)[ \t]*$", re.M)


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:16]


def _read(p: Path) -> bytes:
    try:
        return p.read_bytes()
    except OSError:
        return b""


class PromptSources:
    def __init__(self, home: Path, run: Run, cmd: list[str], *, live: sk.Live | None = None,
                 debounce: float = DEBOUNCE_S) -> None:
        self.home = Path(home)
        self.run, self.cmd = run, list(cmd)
        self.live = live or sk.Live(self.home / "skills")
        self.state_file = self.home / ".hermes-cloud" / STATE_NAME
        self.debounce = debounce
        self._loop: asyncio.AbstractEventLoop | None = None
        self._pending: asyncio.TimerHandle | None = None
        self._lock = asyncio.Lock()

    # ------------------------------------------------------------------ fingerprint
    def fingerprint(self) -> dict[str, str]:
        cfg = _read(self.home / "config.yaml").decode("utf-8", "replace")
        m = _TZ.search(cfg)
        code = b"".join(_read(Path(mod.__file__)) for mod in (plugin_prompt, prompt_shape, toolset_scope))
        try:
            index = sk.render_index(self.live.tree())
        except Exception:  # noqa: BLE001 - an unreadable tree is not a reason to refresh every chat
            index = ""
        return {"soul": _sha(_read(self.home / "SOUL.md")), "plugin": _sha(code), "skills": _sha(index.encode()),
                "tz": (m.group(1).strip("'\"") if m else "")}

    def _recorded(self) -> dict[str, str] | None:
        try:
            d = json.loads(self.state_file.read_text(encoding="utf-8"))
            return d.get("sources") if isinstance(d, dict) and isinstance(d.get("sources"), dict) else None
        except (OSError, ValueError):
            return None

    def _record(self, sources: dict[str, str], epoch: int) -> None:
        self.state_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.state_file.with_name(f".{STATE_NAME}.tmp")
        tmp.write_text(json.dumps({"sources": sources, "epoch": epoch}), encoding="utf-8")
        tmp.replace(self.state_file)

    # ------------------------------------------------------------------ refresh
    async def check(self, reason: str = "") -> bool:
        """Request a refresh when the prompt sources changed since the last one; True when one was requested."""
        async with self._lock:
            now = await asyncio.to_thread(self.fingerprint)
            before = self._recorded()
            if before == now:
                return False
            changed = sorted(k for k in now if (before or {}).get(k) != now[k])
            code, out = await self.run([*self.cmd, "refresh-prompts"], None, 60.0)
            try:
                res = json.loads(out.strip().splitlines()[-1]) if out.strip() else {}
            except (ValueError, IndexError):
                res = {}
            if code != 0 or not res.get("ok"):
                log.warning("prompt refresh (%s; %s) failed (%s): %s", reason, ",".join(changed), code, out[-300:])
                return False  # not recorded: the next check asks again
            self._record(now, int(res.get("epoch") or 0))
            log.info("prompt refresh requested (%s; changed %s): epoch %s, %s session(s)", reason or "check",
                     ",".join(changed), res.get("epoch"), res.get("sessions"))
            return True

    def bind(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    def poke(self, reason: str = "edit") -> None:
        """Schedule a debounced ``check`` from any thread (the knows API runs in a worker thread)."""
        loop = self._loop
        if loop is None or loop.is_closed():
            return

        def arm() -> None:
            if self._pending is not None:
                self._pending.cancel()
            self._pending = loop.call_later(self.debounce, lambda: loop.create_task(self.check(reason)))

        loop.call_soon_threadsafe(arm)

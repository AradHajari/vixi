"""Audit events for the computer relay, one JSON object per line.

Both sides keep one: the agent in ``$HERMES_HOME/logs/vixi-relay.jsonl`` (what the agent was let do,
by whom, from where) and the desktop in its own home (what the agent did on this machine). Events
carry no secrets: no tokens, no typed text (only its length), no screenshots.

Events: ``relay.connected``, ``relay.refused``, ``relay.disconnected``, ``relay.stopped`` (the owner's
stop), ``browser.stream`` (a Chrome DevTools socket opened), ``browser.navigate`` (a page the agent
opened or navigated to), ``computer.action`` (one desktop action, summarized).
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any, Callable, Optional

logger = logging.getLogger("vixi.relay")

FILE_NAME = "vixi-relay.jsonl"
MAX_BYTES = 5 * 1024 * 1024


def default_path() -> Path:
    try:
        from hermes_constants import get_hermes_home
        home = Path(get_hermes_home())
    except ImportError:  # the relay CLI run outside a Hermes install
        home = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")
    return home / "logs" / FILE_NAME


class AuditLog:
    """Append-only JSONL file plus an in-memory tail (for the desktop's activity list)."""

    def __init__(self, path: Optional[Path] = None, *, side: str, keep: int = 50,
                 clock: Callable[[], float] = time.time) -> None:
        self._path = path
        self._side = side
        self._clock = clock
        self._tail: deque[dict[str, Any]] = deque(maxlen=keep)
        self._lock = threading.Lock()

    @property
    def path(self) -> Path:
        return self._path or default_path()

    def record(self, event: str, **fields: Any) -> dict[str, Any]:
        entry = {"at": round(self._clock(), 3), "side": self._side, "event": event,
                 **{k: v for k, v in fields.items() if v is not None}}
        with self._lock:
            self._tail.append(entry)
            try:
                path = self.path
                path.parent.mkdir(parents=True, exist_ok=True)
                if path.exists() and path.stat().st_size > MAX_BYTES:
                    path.replace(path.with_suffix(".jsonl.1"))
                fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
                with os.fdopen(fd, "a", encoding="utf-8") as fh:
                    fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
            except OSError:
                logger.debug("vixi relay: audit write failed", exc_info=True)
        logger.info("vixi relay audit: %s", json.dumps(entry, ensure_ascii=False))
        return entry

    def recent(self, limit: int = 20) -> list[dict[str, Any]]:
        with self._lock:
            return list(self._tail)[-limit:]

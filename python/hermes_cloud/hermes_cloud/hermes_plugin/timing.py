"""Turn timing from inside the gateway: the first model call of each API turn is reported to the sidecar
(``POST /turn-mark``), which puts it into that turn's ``turn timing`` log line (hermes_cloud/warmup.py). Fire and
forget on a daemon thread: a slow or missing sidecar never holds the turn."""
from __future__ import annotations

import threading
import time
from collections import deque
from typing import Any

from . import client

_seen: deque[tuple[str, str]] = deque(maxlen=256)
_lock = threading.Lock()


def _send(session: str, at: float) -> None:
    try:
        client.call("POST", "/turn-mark", {"session": session, "at": at}, timeout=0.5)
    except Exception:  # noqa: BLE001 - timing only
        pass


def pre_llm_call(session_id: Any = None, turn_id: Any = None, platform: Any = None, **_: Any) -> None:
    if not isinstance(session_id, str) or not session_id or platform not in (None, "", "api_server"):
        return None
    if turn_id:  # once per turn (the sidecar keeps only the first mark of a turn anyway)
        key = (session_id, str(turn_id))
        with _lock:
            if key in _seen:
                return None
            _seen.append(key)
    threading.Thread(target=_send, args=(session_id, time.time()), name="vixi-turn-mark", daemon=True).start()
    return None

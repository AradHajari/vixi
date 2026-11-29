"""Edge-side per-stream timing for the tunnel: `vixi-turn-edge ...` (no content, only counts and times)."""
from __future__ import annotations

import json
import logging
import re
import time
from typing import AsyncIterator

LOG = logging.getLogger("hermes_plugins.hermes_cloud.turn")
_SESSION = re.compile(r"/api/sessions/([^/?]+)/")
_first_stream = True


def session_of(path: str) -> str:
    m = _SESSION.search(path)
    return m.group(1) if m else "-"


async def timed(source: AsyncIterator[bytes], session: str, start: float, headers_ms: int = -1) -> AsyncIterator[bytes]:
    """Yields every chunk unchanged; logs one line when the stream ends or is closed."""
    global _first_stream
    cold = _first_stream
    _first_stream = False
    t_started: float | None = None
    started_ts = -1.0
    t_first: float | None = None
    deltas = 0
    nbytes = 0
    pending = b""  # an incomplete trailing line
    event = b""
    try:
        async for chunk in source:
            try:
                nbytes += len(chunk)
                lines = (pending + chunk).split(b"\n")
                pending = lines.pop()[-4096:]
                for line in lines:
                    line = line.rstrip(b"\r")
                    if line.startswith(b"event:"):
                        event = line[6:].strip()
                    elif line.startswith(b"data:"):
                        if event == b"run.started" and t_started is None:
                            t_started = time.monotonic()
                            try:
                                obj = json.loads(line[5:])
                                d = obj.get("d") if isinstance(obj.get("d"), dict) else {}
                                started_ts = float(obj.get("ts", d.get("ts", -1)))
                            except Exception:  # noqa: BLE001
                                pass
                        elif event == b"assistant.delta":
                            deltas += 1
                            if t_first is None and t_started is not None:
                                t_first = time.monotonic()
            except Exception as exc:  # noqa: BLE001 - bookkeeping must not break the stream
                LOG.debug("turn timing: %s", exc)
            yield chunk
    finally:
        try:
            end = time.monotonic()
            LOG.info(
                "vixi-turn-edge session=%s cold=%d headers_ms=%d run_started_ts=%.3f start_to_run_ms=%d first_delta_ms=%d "
                "deltas=%d total_ms=%d bytes=%d",
                session, int(cold), headers_ms, started_ts,
                int((t_started - start) * 1000) if t_started else -1,
                int((t_first - t_started) * 1000) if t_first and t_started else -1,
                deltas, int((end - start) * 1000), nbytes,
            )
        except Exception:  # noqa: BLE001
            pass
        aclose = getattr(source, "aclose", None)
        if aclose:
            await aclose()

"""Frames on the relay socket (one JSON object per text frame).

Desktop → agent
  ``hello``        first frame: ``{v, device, capabilities: {browser, computer}, computer_mode, client}``
  ``auth``         a fresh access token for the periodic owner re-check: ``{token}``
  ``bye``          the owner stopped sharing: ``{reason}``; the socket closes right after
  ``http_res``     ``{rid, status, body}`` answer to ``http``
  ``ws_opened``    ``{sid}`` the Chrome socket for a stream is open
  ``ws_closed``    ``{sid, reason}`` the Chrome socket closed, or could not open
  ``computer_res`` ``{rid, ok, value | error}`` answer to ``computer``

Agent → desktop
  ``welcome``      ``{v, session}`` after the owner check passed
  ``http``         ``{rid, method, path}``: a CDP discovery request (``/json...`` only)
  ``ws_open``      ``{sid, path}``: open a Chrome DevTools socket (``/devtools/...`` only)
  ``ws_close``     ``{sid}``
  ``computer``     ``{rid, op, args}``: one ``ComputerUseBackend`` call

Both ways
  ``ws_msg``       ``{sid, data}``: one CDP message on a stream

Close codes the agent uses: 4401 the token or owner check failed, 4403 the relay is off on this
agent, 4409 a newer connection from the owner replaced this one, 4400 a protocol error.
"""

from __future__ import annotations

import json
from typing import Any

VERSION = 1

PATH = "/api/plugins/vixi-cloud/relay"

CLOSE_UNAUTHORIZED = 4401
CLOSE_DISABLED = 4403
CLOSE_REPLACED = 4409
CLOSE_PROTOCOL = 4400
CLOSE_SERVICE_UNAVAILABLE = 1013

# A screenshot frame (base64 PNG inside JSON) stays well under this; it bounds memory per frame.
MAX_FRAME_BYTES = 32 * 1024 * 1024

# The agent re-checks the owner's token this often; the desktop sends a fresh one a bit sooner.
REVERIFY_SECONDS = 300.0
TOKEN_PUSH_SECONDS = 240.0

COMPUTER_OPS = frozenset({
    "capture", "click", "drag", "scroll", "type_text", "key", "list_apps", "list_windows",
    "focus_app", "set_value", "wait",
})


class ProtocolError(ValueError):
    """A frame that is not valid for this protocol."""


def encode(kind: str, **fields: Any) -> str:
    return json.dumps({"t": kind, **fields}, separators=(",", ":"), ensure_ascii=False)


def decode(raw: str | bytes) -> dict[str, Any]:
    if isinstance(raw, bytes):
        raw = raw.decode("utf-8")
    if len(raw) > MAX_FRAME_BYTES:
        raise ProtocolError("frame too large")
    try:
        frame = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ProtocolError(f"not JSON: {exc}") from exc
    if not isinstance(frame, dict) or not isinstance(frame.get("t"), str):
        raise ProtocolError("frame must be an object with a string 't'")
    return frame


def allowed_http_path(path: str) -> bool:
    """CDP discovery endpoints only (``/json``, ``/json/version``, ``/json/list``, ``/json/new?…``…)."""
    return isinstance(path, str) and (path == "/json" or path.startswith(("/json/", "/json?"))) and ".." not in path


def allowed_ws_path(path: str) -> bool:
    """Chrome DevTools sockets only (``/devtools/browser/<id>``, ``/devtools/page/<id>``)."""
    return isinstance(path, str) and path.startswith("/devtools/") and ".." not in path and "?" not in path


def capabilities(raw: Any) -> dict[str, bool]:
    raw = raw if isinstance(raw, dict) else {}
    return {"browser": raw.get("browser") is True, "computer": raw.get("computer") is True}

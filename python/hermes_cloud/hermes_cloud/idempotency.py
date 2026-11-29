"""Idempotent chat sends (mobile offline queue, docs/handoffs/trust-server-todo.md section 2).

The app sends ``Idempotency-Key: <client message id>`` on ``POST /api/sessions/<id>/chat/stream`` (and ``/chat``). The first
request with a key for a session runs; a repeat within the TTL answers ``409 {"error": {"code": "duplicate_message"}}``
and does NOT reach Hermes again. If the first attempt failed before Hermes accepted it (connection error, 5xx/4xx
from Vixi), the key is released so the client's retry runs. Keys survive an instance restart (small JSON file on the
data volume, written atomically). Keys are opaque; nothing from the message is stored.
"""
from __future__ import annotations

import json
import logging
import os
import re
import time
from pathlib import Path
from typing import Callable

log = logging.getLogger("hermes_cloud.idempotency")

TTL_S = 24 * 3600
MAX_KEYS = 5000
KEY_RE = re.compile(r"^[\x21-\x7e]{1,200}$")  # visible ASCII, no spaces
CHAT_PATH = re.compile(r"^/api/sessions/([^/]+)/chat(?:/stream)?$")

DUPLICATE_BODY = json.dumps({"error": {"code": "duplicate_message", "message": "That message was already received."}}).encode()
INVALID_BODY = json.dumps({"error": {"code": "invalid", "message": "Idempotency-Key must be 1-200 visible characters."}}).encode()


def header(headers: dict | None, name: str) -> str | None:
    """A request header by case-insensitive name (``name`` in lower case)."""
    for k, v in (headers or {}).items():
        if str(k).lower() == name:
            return str(v)
    return None


class _Claim:
    """A claimed key. ``accept()`` once Vixi took the message; ``release()`` is then a no-op."""

    def __init__(self, store: "IdempotencyStore", session: str, key: str) -> None:
        self._store, self._session, self._key, self._accepted = store, session, key, False

    def accept(self) -> None:
        self._accepted = True

    def release(self) -> None:
        if not self._accepted:
            self._store.release(self._session, self._key)


class IdempotencyStore:
    def __init__(self, path: Path | None, *, now: Callable[[], float] = time.time) -> None:
        self.path = path
        self.now = now
        self._keys: dict[str, float] = {}
        if path and path.exists():
            try:
                data = json.loads(path.read_text())
                self._keys = {str(k): float(v) for k, v in data.items()}
            except (OSError, ValueError, AttributeError):
                log.warning("idempotency: could not read %s, starting empty", path)
        self._prune()

    def _prune(self) -> None:
        cutoff = self.now() - TTL_S
        self._keys = {k: t for k, t in self._keys.items() if t > cutoff}
        if len(self._keys) > MAX_KEYS:
            for k, _ in sorted(self._keys.items(), key=lambda kv: kv[1])[: len(self._keys) - MAX_KEYS]:
                del self._keys[k]

    def _save(self) -> None:
        if not self.path:
            return
        try:
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self._keys))
            os.replace(tmp, self.path)
        except OSError as exc:
            log.warning("idempotency: could not persist keys: %s", exc)

    def claim(self, session: str, key: str) -> bool:
        """True if this (session, key) is new (now claimed); False if it was already taken within the TTL."""
        self._prune()
        k = f"{session}:{key}"
        if k in self._keys:
            return False
        self._keys[k] = self.now()
        self._save()
        return True

    def release(self, session: str, key: str) -> None:
        if self._keys.pop(f"{session}:{key}", None) is not None:
            self._save()

    def check(self, method: str, path: str, headers: dict):
        """Tunnel hook. Returns None when the request is not a keyed chat send, ``("reply", status, headers, body)`` to
        answer immediately, or ``("run", claim)`` when the key was claimed (``claim.accept()`` when Vixi took it, else ``claim.release()``)."""
        if method.upper() != "POST":
            return None
        m = CHAT_PATH.match(path.split("?", 1)[0].rstrip("/"))
        key = header(headers, "idempotency-key")
        if not m or key is None:
            return None
        hdr = {"content-type": "application/json"}
        if not KEY_RE.match(key):
            return ("reply", 400, hdr, INVALID_BODY)
        session = m.group(1)
        if not self.claim(session, key):
            return ("reply", 409, hdr, DUPLICATE_BODY)
        return ("run", _Claim(self, session, key))

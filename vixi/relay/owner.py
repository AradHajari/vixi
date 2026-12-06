"""The agent's check that a relay connection comes from its owner.

The desktop presents the owner's Vixi access token (public client ``vixi-desktop``; opaque or a JWT
for ``<accounts>/api``). The agent asks the Vixi API who that token belongs to
(``GET {VIXI_API_URL}/api/me``, vixi/CONTRACT.md) and admits it only when the user id is this
instance's owner, ``VIXI_OWNER_SUB``. The accounts service applies its own rules there (client
allowlist, expiry, revocation, ended sessions), so the agent never sees a token it cannot verify.
Positive answers are cached for a minute, keyed by a hash of the token, so a reconnect storm does
not become an accounts storm. Failures are never cached.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import threading
import time
from dataclasses import dataclass
from typing import Callable, Optional

import httpx

ENV_API_URL = "VIXI_API_URL"
ENV_OWNER_SUB = "VIXI_OWNER_SUB"
ENV_RELAY = "VIXI_COMPUTER_RELAY"

CACHE_SECONDS = 60.0
TIMEOUT_SECONDS = 10.0


@dataclass(frozen=True)
class Verdict:
    ok: bool
    reason: str = ""          # "" | no_token | not_configured | token_rejected | not_owner | unreachable
    user_id: str = ""

    @property
    def retryable(self) -> bool:
        return self.reason == "unreachable"


def relay_enabled() -> bool:
    """``VIXI_COMPUTER_RELAY`` turns the relay off on an agent (``off``/``0``/``false``); on by default."""
    return (os.environ.get(ENV_RELAY) or "on").strip().lower() not in ("off", "0", "false", "no")


class OwnerCheck:
    def __init__(self, *, api_url: Optional[str] = None, owner_sub: Optional[str] = None,
                 transport: Optional[httpx.BaseTransport] = None, clock: Callable[[], float] = time.monotonic):
        self._api_url = (api_url if api_url is not None else os.environ.get(ENV_API_URL) or "").strip().rstrip("/")
        self._owner = (owner_sub if owner_sub is not None else os.environ.get(ENV_OWNER_SUB) or "").strip()
        self._transport = transport
        self._clock = clock
        self._cache: dict[str, float] = {}
        self._lock = threading.Lock()

    @property
    def configured(self) -> bool:
        return bool(self._api_url and self._owner)

    @property
    def owner(self) -> str:
        return self._owner

    def verify(self, token: str) -> Verdict:
        token = (token or "").strip()
        if not token:
            return Verdict(False, "no_token")
        if not self.configured:
            return Verdict(False, "not_configured")
        key = hashlib.sha256(token.encode("utf-8")).hexdigest()
        now = self._clock()
        with self._lock:
            expires = self._cache.get(key)
            if expires is not None and expires > now:
                return Verdict(True, user_id=self._owner)
        try:
            with httpx.Client(transport=self._transport, timeout=TIMEOUT_SECONDS, follow_redirects=False) as client:
                resp = client.get(f"{self._api_url}/api/me", headers={
                    "Authorization": f"Bearer {token}", "Accept": "application/json"})
        except httpx.HTTPError:
            return Verdict(False, "unreachable")
        if resp.status_code in (401, 403):
            return Verdict(False, "token_rejected")
        if resp.status_code != 200:
            return Verdict(False, "unreachable")
        try:
            user_id = str((resp.json() or {}).get("id") or "")
        except ValueError:
            return Verdict(False, "unreachable")
        if not user_id or not hmac.compare_digest(user_id.encode("utf-8"), self._owner.encode("utf-8")):
            return Verdict(False, "not_owner", user_id)
        with self._lock:
            self._cache[key] = now + CACHE_SECONDS
            if len(self._cache) > 256:
                self._cache = {k: v for k, v in self._cache.items() if v > now}
        return Verdict(True, user_id=user_id)

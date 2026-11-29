"""Phone approval proofs: the phone's biometric payment key (Ed25519, docs/PAYMENTS.md D7) signs its answer.

The instance only relays; the node verifies. Public keys come from the control plane (`GET /v1/devices/payment-keys`,
authenticated with this node's own device token), never from the instance, so a compromised instance cannot mint a
signer. Message (UTF-8, same shape as the money-approval proof `approval:v1:...`):

    node-approval:v1:<request_id>:<node device id>:<allow|deny>:<ts>:<nonce>

`nonce` is the per-request value this node generated and announced (`approval.request.nonce`).
"""

from __future__ import annotations

import time
from typing import Any, Awaitable, Callable

from hermes_node.keys import verify

SKEW_S = 120
REFETCH_MIN_S = 10.0
CACHE_TTL_S = 300.0


def phone_message(request_id: str, node_device_id: str, allow: bool, ts: int, nonce: str) -> str:
    return f"node-approval:v1:{request_id}:{node_device_id}:{'allow' if allow else 'deny'}:{ts}:{nonce}"


class PhoneKeys:
    def __init__(self, fetch: Callable[[], Awaitable[list[dict[str, Any]]]], now: Callable[[], float] = time.monotonic):
        self._fetch, self._now = fetch, now
        self._keys: dict[str, str] = {}
        self._at = -1e9
        self._tried = -1e9

    async def key_for(self, device_id: str) -> str | None:
        t = self._now()
        if device_id in self._keys and t - self._at < CACHE_TTL_S:
            return self._keys[device_id]
        if t - self._tried >= REFETCH_MIN_S:   # a missing id may be a phone enrolled a minute ago, but never hammer control
            self._tried = t
            try:
                rows = await self._fetch()
            except Exception:  # noqa: BLE001 - control unreachable: no key, so Allow stays denied
                rows = None
            if rows is not None:
                self._keys = {r["deviceId"]: r["publicKey"] for r in rows
                              if isinstance(r, dict) and isinstance(r.get("deviceId"), str) and isinstance(r.get("publicKey"), str)}
                self._at = t
        return self._keys.get(device_id)


def verify_phone(public_key: str, request_id: str, node_device_id: str, allow: bool, ts: int, nonce: str, sig: str) -> bool:
    return verify(public_key, phone_message(request_id, node_device_id, allow, ts, nonce), sig)

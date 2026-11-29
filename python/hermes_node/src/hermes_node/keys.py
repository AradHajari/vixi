"""Ed25519 device key, byte-compatible with `@hermes/client` keys.ts.

The private key is the 32-byte seed, stored base64url (no padding) like the JS client.
Signatures are base64url(Ed25519.sign(utf8(message))). The refresh signing string is
`refresh:<deviceId>:<ts>` (packages/protocol `refreshSigningString`).
"""

from __future__ import annotations

import base64
import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from hermes_node.store import write_private

KEYCHAIN_SERVICE = "hermes-node"
KEYCHAIN_ACCOUNT = "device-key"


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def from_b64url(s: str) -> bytes:
    s = s.strip().replace("+", "-").replace("/", "_").rstrip("=")
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def refresh_signing_string(device_id: str, ts: int) -> str:
    return f"refresh:{device_id}:{ts}"


@dataclass(frozen=True)
class DeviceKey:
    seed: bytes

    def __post_init__(self) -> None:
        if len(self.seed) != 32:
            raise ValueError("device key seed must be 32 bytes")

    @property
    def _priv(self) -> Ed25519PrivateKey:
        return Ed25519PrivateKey.from_private_bytes(self.seed)

    @property
    def public_key(self) -> str:
        raw = self._priv.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
        return b64url(raw)

    def sign(self, message: str) -> str:
        return b64url(self._priv.sign(message.encode("utf-8")))

    def __repr__(self) -> str:  # never leak the seed into logs
        return f"DeviceKey(public_key={self.public_key!r})"


def verify(public_key: str, message: str, signature: str) -> bool:
    try:
        Ed25519PublicKey.from_public_bytes(from_b64url(public_key)).verify(from_b64url(signature), message.encode("utf-8"))
        return True
    except (InvalidSignature, ValueError):
        return False


# ---------------------------------------------------------------- storage

def _keychain_get() -> str | None:
    r = subprocess.run(
        ["security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT, "-w"],
        capture_output=True, text=True,
    )
    return r.stdout.strip() if r.returncode == 0 and r.stdout.strip() else None


def _keychain_set(value: str) -> None:
    # Feed the command through `security -i` on stdin so the seed never appears in argv / ps.
    cmd = f'add-generic-password -U -s {KEYCHAIN_SERVICE} -a {KEYCHAIN_ACCOUNT} -w "{value}"\n'
    r = subprocess.run(["security", "-i"], input=cmd, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError("could not store the device key in the macOS Keychain")


def load_or_create(home: Path, use_keychain: bool = False) -> DeviceKey:
    """Load the device key (Keychain on macOS when enabled, else `<home>/key` mode 0600) or create it."""
    path = home / "key"
    if use_keychain and sys.platform == "darwin":
        try:
            existing = _keychain_get()
            if existing:
                return DeviceKey(from_b64url(existing))
            # First run with the Keychain: adopt an existing key file (never mint a new identity), then remove the file.
            if path.exists():
                seed = from_b64url(path.read_text())
                DeviceKey(seed)
                _keychain_set(b64url(seed))
                path.unlink()
                return DeviceKey(seed)
            seed = os.urandom(32)
            _keychain_set(b64url(seed))
            return DeviceKey(seed)
        except (RuntimeError, OSError):
            pass  # Keychain unavailable (locked, headless): fall back to the 0600 file below
    if path.exists():
        return DeviceKey(from_b64url(path.read_text()))
    seed = os.urandom(32)
    write_private(path, b64url(seed) + "\n")
    return DeviceKey(seed)

"""Ed25519 device key, byte-compatible with `@hermes/client` keys.ts.

The private key is the 32-byte seed, stored base64url (no padding) like the JS client.
Signatures are base64url(Ed25519.sign(utf8(message))). The refresh signing string is
`refresh:<deviceId>:<ts>` (packages/protocol `refreshSigningString`).
"""

from __future__ import annotations

import base64
import hashlib
import os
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

# The OS secret store item holding a home's key. Homes paired before per-home items keep the shared legacy item
# (KEYCHAIN_ACCOUNT): moving it would mint a new identity for a paired node. New homes get "device-key-<hash of home>", so
# two homes on one computer (a second profile, a test node) are two devices instead of sharing one key.
KEY_ACCOUNT_MARKER = "key.account"


def home_key_account(home: Path) -> str:
    return "device-key-" + hashlib.sha256(os.path.realpath(home).encode()).hexdigest()[:20]


def _key_backend():
    from hermes_node import secretstore
    return secretstore.default_backend()


def _keychain_get(account: str = KEYCHAIN_ACCOUNT) -> str | None:
    from hermes_node.secretstore import KeychainError
    be = _key_backend()
    if be is None:
        raise RuntimeError("no secret store")
    try:
        return be.get(account)
    except KeychainError as e:
        raise RuntimeError("secret store unavailable") from e


def _keychain_set(value: str, account: str = KEYCHAIN_ACCOUNT) -> None:
    from hermes_node.secretstore import KeychainError
    be = _key_backend()
    if be is None:
        raise RuntimeError("no secret store")
    try:
        be.set(account, value)
    except KeychainError as e:
        raise RuntimeError("could not store the device key in the secret store") from e


def _was_paired(home: Path) -> bool:
    """The home was paired before this version (its tokens or the non-secret paired marker are there)."""
    return (home / "paired.json").exists() or (home / "tokens.json").exists()


def key_account(home: Path) -> str:
    """Which secret-store item holds this home's key: recorded in <home>/key.account once chosen."""
    try:
        acct = (home / KEY_ACCOUNT_MARKER).read_text().strip()
        if acct in (KEYCHAIN_ACCOUNT, home_key_account(home)):
            return acct
    except OSError:
        pass
    if _was_paired(home) and not (home / "key").exists():
        return KEYCHAIN_ACCOUNT     # paired with the shared item: keep its identity
    return home_key_account(home)


def _remember(home: Path, account: str) -> None:
    try:
        write_private(home / KEY_ACCOUNT_MARKER, account + "\n")
    except OSError:
        pass


def load_or_create(home: Path, use_keychain: bool = False) -> DeviceKey:
    """Load the device key (the OS secret store when enabled: Keychain, DPAPI, libsecret; else `<home>/key` mode 0600) or create it."""
    path = home / "key"
    if use_keychain:
        try:
            acct = key_account(home)
            existing = _keychain_get(acct)
            if existing:
                _remember(home, acct)
                return DeviceKey(from_b64url(existing))
            # First run with the store: adopt an existing key file (never mint a new identity), then remove the file
            # once the store gives it back.
            seed = from_b64url(path.read_text()) if path.exists() else os.urandom(32)
            DeviceKey(seed)
            _keychain_set(b64url(seed), acct)
            if _keychain_get(acct) != b64url(seed):
                raise RuntimeError("secret store read-back mismatch")
            _remember(home, acct)
            if path.exists():
                from hermes_node.secretstore import secure_delete
                secure_delete(path)
            return DeviceKey(seed)
        except (RuntimeError, OSError, ValueError):
            pass  # store unavailable (locked, headless): fall back to the 0600 file below
    if path.exists():
        return DeviceKey(from_b64url(path.read_text()))
    seed = os.urandom(32)
    write_private(path, b64url(seed) + "\n")
    return DeviceKey(seed)

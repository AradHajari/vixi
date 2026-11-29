"""Secret storage for small blobs (device tokens): macOS Keychain with a 0600-file fallback.

* `Backend` is a tiny interface (get/set/delete by account). `SecurityCliBackend` drives `/usr/bin/security`:
  reads come back on stdout, writes go through `security -i` on STDIN, so a secret is never in argv / `ps`.
  Values are restricted to base64url so no shell-ish quoting is ever needed.
* Nothing here logs a value. Errors are generic (`KeychainError`) and carry no secret.
* Tests inject a fake backend with `set_backend()`.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path
from typing import Any, Protocol

from hermes_node.store import read_json, write_json_private

SERVICE = "hermes-node"
# A Keychain call that waits for a password prompt must not hang the node: the child is killed and the call degrades (not set).
KEYCHAIN_TIMEOUT_S = 5
_SAFE = re.compile(r"^[A-Za-z0-9_\-]+$")


class KeychainError(Exception):
    pass


class Backend(Protocol):
    def get(self, account: str) -> str | None: ...
    def set(self, account: str, value: str) -> None: ...
    def delete(self, account: str) -> None: ...


class SecurityCliBackend:
    """macOS Keychain through `security`. Items are generic passwords (service `hermes-node`)."""

    def __init__(self, binary: str = "security", service: str = SERVICE):
        self.binary, self.service = binary, service

    def get(self, account: str) -> str | None:
        _check(account)
        try:
            r = subprocess.run([self.binary, "find-generic-password", "-s", self.service, "-a", account, "-w"],
                               capture_output=True, text=True, timeout=KEYCHAIN_TIMEOUT_S)
        except (OSError, subprocess.SubprocessError) as e:
            raise KeychainError("keychain unavailable") from e
        if r.returncode == 44:  # errSecItemNotFound
            return None
        if r.returncode != 0:
            raise KeychainError("keychain read failed")
        return r.stdout.strip() or None

    def set(self, account: str, value: str) -> None:
        _check(account)
        _check(value)
        cmd = f'add-generic-password -U -s {self.service} -a {account} -w "{value}"\n'
        try:
            r = subprocess.run([self.binary, "-i"], input=cmd, capture_output=True, text=True, timeout=KEYCHAIN_TIMEOUT_S)
        except (OSError, subprocess.SubprocessError) as e:
            raise KeychainError("keychain unavailable") from e
        if r.returncode != 0 or "error" in (r.stderr or "").lower():
            raise KeychainError("keychain write failed")

    def delete(self, account: str) -> None:
        _check(account)
        try:
            subprocess.run([self.binary, "delete-generic-password", "-s", self.service, "-a", account],
                           capture_output=True, text=True, timeout=KEYCHAIN_TIMEOUT_S)
        except (OSError, subprocess.SubprocessError) as e:
            raise KeychainError("keychain unavailable") from e


def _check(s: str) -> None:
    if not _SAFE.match(s):
        raise KeychainError("value not keychain-safe")


_backend: Backend | None = None


def set_backend(b: Backend | None) -> None:
    """Install a backend (tests). None restores the platform default."""
    global _backend
    _backend = b


def default_backend() -> Backend | None:
    if _backend is not None:
        return _backend
    import shutil
    import sys
    if os.environ.get("HERMES_NODE_KEYCHAIN") == "0":
        return None
    # Windows and Linux have no Keychain here: tokens live in `<home>/tokens.json` (0600 on POSIX; on Windows the home's
    # ACL is restricted to the user by store.ensure_home, `%APPDATA%\\Vixi\\node` by default).
    if sys.platform == "darwin" and shutil.which("security"):
        return SecurityCliBackend()
    return None


# ---------------------------------------------------------------- tokens

def tokens_account(home: Path) -> str:
    """One Keychain item per node home (several profiles / test homes never collide)."""
    return "tokens-" + hashlib.sha256(os.path.realpath(home).encode()).hexdigest()[:20]


def _enc(data: dict[str, Any]) -> str:
    return base64.urlsafe_b64encode(json.dumps(data, separators=(",", ":"), sort_keys=True).encode()).decode().rstrip("=")


def _dec(s: str) -> dict[str, Any] | None:
    try:
        d = json.loads(base64.urlsafe_b64decode(s + "=" * (-len(s) % 4)))
        return d if isinstance(d, dict) else None
    except Exception:  # noqa: BLE001 - corrupt item: treat as absent
        return None


PAIRED_MARKER = "paired.json"


def _mark_paired(home: Path, device_id: Any) -> None:
    """Non-secret flag so the Mac app can tell "paired" without reading the Keychain (it used to look for tokens.json)."""
    write_json_private(home / PAIRED_MARKER, {"paired": True, "deviceId": device_id if isinstance(device_id, str) else None})


def secure_delete(path: Path) -> None:
    """Overwrite with zeros, fsync, unlink (best effort: APFS copy-on-write and SSD wear levelling can keep old blocks)."""
    try:
        size = path.stat().st_size
        fd = os.open(path, os.O_WRONLY)
        try:
            os.write(fd, b"\0" * max(size, 1))
            os.fsync(fd)
        finally:
            os.close(fd)
    except OSError:
        pass
    try:
        path.unlink()
    except FileNotFoundError:
        pass


def load_tokens(home: Path, use_keychain: bool | None = None) -> dict[str, Any] | None:
    """Return {deviceId, accessToken, refreshToken} or None. Migrates `<home>/tokens.json` into the Keychain once."""
    path = home / "tokens.json"
    be = default_backend() if use_keychain is not False else None
    if be is not None:
        acct = tokens_account(home)
        try:
            stored = be.get(acct)
            if stored:
                d = _dec(stored)
                if d:
                    if path.exists():
                        secure_delete(path)  # a stale plaintext copy next to a good Keychain item
                    _mark_paired(home, d.get("deviceId"))
                    return d
            raw = read_json(path)
            if raw:
                be.set(acct, _enc(raw))
                if _dec(be.get(acct) or "") == raw:  # read back before destroying the file
                    _mark_paired(home, raw.get("deviceId"))
                    secure_delete(path)
                return raw
            return None
        except KeychainError:
            pass  # locked / headless: use the 0600 file below
    return read_json(path)


def save_tokens(home: Path, data: dict[str, Any], use_keychain: bool | None = None) -> None:
    path = home / "tokens.json"
    be = default_backend() if use_keychain is not False else None
    if be is not None:
        try:
            acct = tokens_account(home)
            be.set(acct, _enc(data))
            if _dec(be.get(acct) or "") == data:
                _mark_paired(home, data.get("deviceId"))
                if path.exists():
                    secure_delete(path)
                return
        except KeychainError:
            pass
    write_json_private(path, data)


def delete_tokens(home: Path) -> None:
    be = default_backend()
    if be is not None:
        try:
            be.delete(tokens_account(home))
        except KeychainError:
            pass
    secure_delete(home / "tokens.json")
    secure_delete(home / PAIRED_MARKER)

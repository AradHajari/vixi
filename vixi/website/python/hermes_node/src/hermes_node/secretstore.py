"""Secret storage for small blobs (device tokens, device key): the OS secret store with a 0600-file fallback.

* macOS: the Keychain (`SecurityCliBackend`). Windows: DPAPI (`DpapiBackend`, CryptProtectData through ctypes: the blob is
  bound to this Windows user, kept under `%LOCALAPPDATA%\\Vixi\\secrets`). Linux: libsecret through the `secret-tool` CLI
  when it is installed and a session bus is up (`SecretToolBackend`). Anything else, or a store that fails (locked,
  headless): the 0600 file, and `storage_status()` carries a one-line warning the node status shows.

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

    name = "keychain"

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


class DpapiBackend:
    """Windows DPAPI (CryptProtectData, user scope): one encrypted blob per account in `dir`. No new dependency (ctypes)."""

    name = "dpapi"

    def __init__(self, dir: Path | None = None, crypt: Any = None):
        base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA") or str(Path.home())
        self.dir = Path(dir) if dir else Path(base) / "Vixi" / "secrets"
        self.crypt = crypt or _DpapiCrypt()

    def _path(self, account: str) -> Path:
        _check(account)
        return self.dir / f"{account}.dpapi"

    def get(self, account: str) -> str | None:
        p = self._path(account)
        try:
            blob = p.read_bytes()
        except FileNotFoundError:
            return None
        except OSError as e:
            raise KeychainError("secret store unavailable") from e
        try:
            return self.crypt.unprotect(blob).decode("ascii") or None
        except Exception as e:  # noqa: BLE001 - another user's / machine's blob, or a corrupt one
            raise KeychainError("secret store read failed") from e

    def set(self, account: str, value: str) -> None:
        p = self._path(account)
        _check(value)
        try:
            blob = self.crypt.protect(value.encode("ascii"))
        except Exception as e:  # noqa: BLE001
            raise KeychainError("secret store write failed") from e
        from hermes_node.store import write_private_bytes
        try:
            write_private_bytes(p, blob)
        except OSError as e:
            raise KeychainError("secret store write failed") from e

    def delete(self, account: str) -> None:
        secure_delete(self._path(account))


class _DpapiCrypt:
    """CryptProtectData / CryptUnprotectData (crypt32.dll), CRYPTPROTECT_UI_FORBIDDEN: never a prompt."""

    def _api(self):
        import ctypes
        from ctypes import wintypes

        class BLOB(ctypes.Structure):
            _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]
        return ctypes, BLOB, ctypes.windll.crypt32, ctypes.windll.kernel32  # type: ignore[attr-defined]

    def _run(self, fn_name: str, data: bytes) -> bytes:
        ctypes, BLOB, crypt32, kernel32 = self._api()
        buf = ctypes.create_string_buffer(data, len(data))
        src = BLOB(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
        out = BLOB()
        fn = getattr(crypt32, fn_name)
        if not fn(ctypes.byref(src), None, None, None, None, 0x1, ctypes.byref(out)):  # 0x1 = CRYPTPROTECT_UI_FORBIDDEN
            raise OSError("dpapi call failed")
        try:
            return ctypes.string_at(out.pbData, out.cbData)
        finally:
            kernel32.LocalFree(out.pbData)

    def protect(self, data: bytes) -> bytes:
        return self._run("CryptProtectData", data)

    def unprotect(self, blob: bytes) -> bytes:
        return self._run("CryptUnprotectData", blob)


class SecretToolBackend:
    """Linux libsecret (GNOME Keyring, KWallet's Secret Service) through `secret-tool`. The value goes in on STDIN, never argv."""

    name = "libsecret"

    def __init__(self, binary: str = "secret-tool", service: str = SERVICE, run: Any = None):
        self.binary, self.service = binary, service
        self.run = run or subprocess.run

    def _attrs(self, account: str) -> list[str]:
        _check(account)
        return ["service", self.service, "account", account]

    def get(self, account: str) -> str | None:
        try:
            r = self.run([self.binary, "lookup", *self._attrs(account)], capture_output=True, text=True, timeout=KEYCHAIN_TIMEOUT_S)
        except (OSError, subprocess.SubprocessError) as e:
            raise KeychainError("secret service unavailable") from e
        if r.returncode != 0:
            if (r.stderr or "").strip():     # no D-Bus / locked collection: an error, not "absent"
                raise KeychainError("secret service read failed")
            return None
        return (r.stdout or "").strip() or None

    def set(self, account: str, value: str) -> None:
        _check(value)
        try:
            r = self.run([self.binary, "store", f"--label=Vixi AI ({account})", *self._attrs(account)], input=value,
                         capture_output=True, text=True, timeout=KEYCHAIN_TIMEOUT_S)
        except (OSError, subprocess.SubprocessError) as e:
            raise KeychainError("secret service unavailable") from e
        if r.returncode != 0:
            raise KeychainError("secret service write failed")

    def delete(self, account: str) -> None:
        try:
            self.run([self.binary, "clear", *self._attrs(account)], capture_output=True, text=True, timeout=KEYCHAIN_TIMEOUT_S)
        except (OSError, subprocess.SubprocessError) as e:
            raise KeychainError("secret service unavailable") from e


def _check(s: str) -> None:
    if not _SAFE.match(s):
        raise KeychainError("value not keychain-safe")


_backend: Backend | None = None


def set_backend(b: Backend | None) -> None:
    """Install a backend (tests). None restores the platform default."""
    global _backend
    _backend = b


_failed: set[str] = set()       # stores that failed in this process: not asked again (no 5 s timeout per call)
_status: dict[str, Any] = {"store": None, "warning": None}

FILE_WARNING = "Sign-in tokens are kept in a private file on this computer: no system secret store is available."


def default_backend() -> Backend | None:
    """The OS secret store: Keychain (macOS), DPAPI (Windows), libsecret via `secret-tool` (Linux, when present). None: the
    0600 file (HERMES_NODE_KEYCHAIN=0, no store, or a store that failed earlier in this process)."""
    if _backend is not None:
        return _backend
    import shutil
    import sys
    if os.environ.get("HERMES_NODE_KEYCHAIN") == "0":
        return None
    b: Backend | None = None
    if sys.platform == "darwin" and shutil.which("security"):
        b = SecurityCliBackend()
    elif sys.platform == "win32":
        b = DpapiBackend()
    elif sys.platform.startswith("linux") and shutil.which("secret-tool") and os.environ.get("DBUS_SESSION_BUS_ADDRESS"):
        b = SecretToolBackend()
    if b is not None and getattr(b, "name", "keychain") in _failed:
        return None
    return b


def note_store(backend: Backend | None, ok: bool) -> None:
    """Record which store holds the secrets (node status `secret_store`). A failed store is not asked again this run."""
    name = getattr(backend, "name", "keychain") if backend is not None else None
    if backend is not None and not ok:
        _failed.add(name)  # type: ignore[arg-type]
    if backend is not None and ok:
        _status.update(store=name, warning=None)
    else:
        _status.update(store="file", warning=FILE_WARNING)


def storage_status() -> dict[str, Any]:
    """{store: keychain|dpapi|libsecret|file|None, warning: one line or None}: where this node keeps its secrets."""
    return dict(_status)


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
                    note_store(be, True)
                    return d
            raw = read_json(path)
            if raw:
                be.set(acct, _enc(raw))
                if _dec(be.get(acct) or "") == raw:  # read back before destroying the file
                    _mark_paired(home, raw.get("deviceId"))
                    secure_delete(path)
                    note_store(be, True)
                else:
                    note_store(be, False)
                return raw
            note_store(be, True)
            return None
        except KeychainError:
            note_store(be, False)  # locked / headless: use the 0600 file below
    else:
        note_store(None, False)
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
                note_store(be, True)
                return
            note_store(be, False)
        except KeychainError:
            note_store(be, False)
    else:
        note_store(None, False)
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

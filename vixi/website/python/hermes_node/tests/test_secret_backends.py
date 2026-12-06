"""S2 (md-sec): tokens and the device key go to the OS secret store on Windows (DPAPI) and Linux (libsecret via
secret-tool), with a 0600-file fallback the node status warns about; one key item per node home (legacy homes keep theirs)."""
from __future__ import annotations

import json
import stat
import subprocess
from types import SimpleNamespace

import pytest

from hermes_node import keys, secretstore
from hermes_node.secretstore import DpapiBackend, KeychainError, SecretToolBackend


@pytest.fixture(autouse=True)
def _reset(monkeypatch):
    secretstore._failed.clear()
    secretstore._status.update(store=None, warning=None)
    yield
    secretstore.set_backend(None)
    secretstore._failed.clear()


class XorCrypt:
    """Stands in for CryptProtectData: reversible, never the plaintext."""
    def protect(self, b: bytes) -> bytes:
        return b"DPAPI" + bytes(x ^ 0x5A for x in b)

    def unprotect(self, b: bytes) -> bytes:
        if not b.startswith(b"DPAPI"):
            raise OSError("bad blob")
        return bytes(x ^ 0x5A for x in b[5:])


def test_dpapi_backend_stores_only_ciphertext_0600(tmp_path):
    be = DpapiBackend(tmp_path / "secrets", crypt=XorCrypt())
    be.set("tokens-abc", "c2VjcmV0LXRva2Vu")
    blob = (tmp_path / "secrets" / "tokens-abc.dpapi").read_bytes()
    assert b"c2VjcmV0LXRva2Vu" not in blob
    assert stat.S_IMODE((tmp_path / "secrets" / "tokens-abc.dpapi").stat().st_mode) == 0o600
    assert be.get("tokens-abc") == "c2VjcmV0LXRva2Vu"
    assert be.get("absent") is None
    be.delete("tokens-abc")
    assert be.get("tokens-abc") is None


def test_dpapi_unreadable_blob_is_an_error_not_a_secret(tmp_path):
    be = DpapiBackend(tmp_path, crypt=XorCrypt())
    (tmp_path / "x.dpapi").write_bytes(b"garbage")
    with pytest.raises(KeychainError):
        be.get("x")


def test_secret_tool_backend_value_on_stdin_never_argv():
    calls = []
    store: dict[str, str] = {}

    def run(argv, input=None, **kw):
        calls.append((argv, input))
        acct = argv[argv.index("account") + 1]
        if argv[1] == "store":
            store[acct] = input
            return SimpleNamespace(returncode=0, stdout="", stderr="")
        if argv[1] == "lookup":
            return SimpleNamespace(returncode=0 if acct in store else 1, stdout=store.get(acct, ""), stderr="")
        store.pop(acct, None)
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    be = SecretToolBackend(run=run)
    be.set("tokens-1", "dG9rZW4")
    assert all("dG9rZW4" not in " ".join(a) for a, _ in calls)
    assert calls[0][1] == "dG9rZW4" and calls[0][0][:2] == ["secret-tool", "store"]
    assert be.get("tokens-1") == "dG9rZW4"
    be.delete("tokens-1")
    assert be.get("tokens-1") is None


def test_secret_tool_without_a_session_bus_is_an_error():
    be = SecretToolBackend(run=lambda argv, **kw: SimpleNamespace(returncode=1, stdout="", stderr="Cannot autolaunch D-Bus"))
    with pytest.raises(KeychainError):
        be.get("tokens-1")


def test_platform_default_backends(monkeypatch):
    monkeypatch.delenv("HERMES_NODE_KEYCHAIN", raising=False)
    import shutil
    import sys
    monkeypatch.setattr(sys, "platform", "win32")
    assert isinstance(secretstore.default_backend(), DpapiBackend)
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(shutil, "which", lambda n: "/usr/bin/secret-tool" if n == "secret-tool" else None)
    monkeypatch.setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/x")
    assert isinstance(secretstore.default_backend(), SecretToolBackend)
    monkeypatch.delenv("DBUS_SESSION_BUS_ADDRESS")
    assert secretstore.default_backend() is None              # headless server: the 0600 file
    monkeypatch.setattr(shutil, "which", lambda n: None)
    monkeypatch.setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/x")
    assert secretstore.default_backend() is None


def test_plaintext_tokens_migrate_into_dpapi_on_first_read(tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    secretstore.set_backend(DpapiBackend(tmp_path / "secrets", crypt=XorCrypt()))
    data = {"deviceId": "d1", "accessToken": "a", "refreshToken": "r-plain"}
    (home / "tokens.json").write_text(json.dumps(data))
    assert secretstore.load_tokens(home) == data
    assert not (home / "tokens.json").exists()
    assert secretstore.storage_status() == {"store": "dpapi", "warning": None}
    assert all(b"r-plain" not in p.read_bytes() for p in (tmp_path / "secrets").iterdir())
    assert secretstore.load_tokens(home) == data


def test_store_failure_falls_back_to_file_with_a_status_warning(tmp_path):
    class Broken:
        name = "libsecret"
        def get(self, a): raise KeychainError("locked")
        def set(self, a, v): raise KeychainError("locked")
        def delete(self, a): pass
    secretstore.set_backend(Broken())
    secretstore.save_tokens(tmp_path, {"deviceId": "d", "accessToken": "a", "refreshToken": "r"})
    assert stat.S_IMODE((tmp_path / "tokens.json").stat().st_mode) == 0o600
    st = secretstore.storage_status()
    assert st["store"] == "file" and st["warning"] and "\n" not in st["warning"]


def test_new_homes_get_their_own_key_item(tmp_path, monkeypatch):
    store: dict[str, str] = {}
    monkeypatch.setattr(keys, "_keychain_get", lambda a: store.get(a))
    monkeypatch.setattr(keys, "_keychain_set", lambda v, a: store.__setitem__(a, v))
    a, b = tmp_path / "a", tmp_path / "b"
    a.mkdir(); b.mkdir()
    ka, kb = keys.load_or_create(a, use_keychain=True), keys.load_or_create(b, use_keychain=True)
    assert ka.public_key != kb.public_key                      # two homes on one computer are two devices
    assert keys.KEYCHAIN_ACCOUNT not in store and len(store) == 2
    assert keys.load_or_create(a, use_keychain=True).public_key == ka.public_key


def test_a_paired_legacy_home_keeps_the_shared_key_item(tmp_path, monkeypatch):
    seed = keys.b64url(bytes(range(32)))
    store: dict[str, str] = {keys.KEYCHAIN_ACCOUNT: seed}
    monkeypatch.setattr(keys, "_keychain_get", lambda a: store.get(a))
    monkeypatch.setattr(keys, "_keychain_set", lambda v, a: store.__setitem__(a, v))
    home = tmp_path / "paired"
    home.mkdir()
    (home / "paired.json").write_text('{"paired": true}')
    k = keys.load_or_create(home, use_keychain=True)
    assert k.public_key == keys.DeviceKey(bytes(range(32))).public_key     # no re-key of a paired node
    assert (home / "key.account").read_text().strip() == keys.KEYCHAIN_ACCOUNT
    assert len(store) == 1
    # a second, new home on the same computer does not adopt it
    other = tmp_path / "new"
    other.mkdir()
    assert keys.load_or_create(other, use_keychain=True).public_key != k.public_key

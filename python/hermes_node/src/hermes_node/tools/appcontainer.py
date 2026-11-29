"""Windows AppContainer box for the on-device runner's gateway (pure ctypes, no pywin32).

What the boxed process gets (docs/handoffs/multi-device.md section 5):

* an AppContainer token (low integrity, its own package SID). With no ACE for that SID a file or folder is closed to it,
  so the person's profile, the node home and its secrets are unreadable by default. The system folders (Windows,
  Program Files) grant ALL APPLICATION PACKAGES read+execute, so the interpreter and DLLs load.
* capability `internetClient` only (outbound internet; no LAN, no inbound). `VIXI_BOX_CAPS` can add
  `privateNetworkClientServer` if the in-box loopback (gateway API server <-> its own pipe bridge) turns out to need it.
* ACEs (inherited by everything below) on the write roots: full access + a Low mandatory label (an AppContainer
  token is low integrity, and an unlabeled object counts as Medium with no-write-up), and read+execute on the pack.
* a Job Object with KILL_ON_JOB_CLOSE: the box and everything it starts die with the node.
* only the handles in PROC_THREAD_ATTRIBUTE_HANDLE_LIST are inherited (the secrets pipe, the stop event, std handles).

AppContainers cannot use loopback to reach processes outside the container (or be reached from them) without an
admin-only exemption, so the gateway talks to the (unboxed) sidecar and node over named pipes whose DACL names the
container SID (`hermes_node.winlink`).

Everything here imports on macOS/Linux: the Win32 calls go through `Win32` (loaded on first use), which tests replace
with a fake. Structures and the pure builders (`env_block`, `command_line`, `capability_sids`, ...) are plain ctypes.
"""

from __future__ import annotations

import ctypes
import hashlib
import json
import logging
import os
import subprocess
import threading
import time
from ctypes import POINTER, Structure, byref, c_int, c_int64, c_size_t, c_uint16, c_uint32, c_void_p, c_wchar_p, sizeof
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable

log = logging.getLogger(__name__)

# ---------------------------------------------------------------- constants
CAPABILITY_SIDS = {
    "internetClient": "S-1-15-3-1",
    "internetClientServer": "S-1-15-3-2",
    "privateNetworkClientServer": "S-1-15-3-3",
}
DEFAULT_CAPS = ("internetClient",)
ALL_APP_PACKAGES = "S-1-15-2-1"

SE_GROUP_ENABLED = 0x4
PROC_THREAD_ATTRIBUTE_HANDLE_LIST = 0x00020002
PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = 0x00020009
EXTENDED_STARTUPINFO_PRESENT = 0x00080000
CREATE_UNICODE_ENVIRONMENT = 0x00000400
CREATE_SUSPENDED = 0x00000004
CREATE_NEW_PROCESS_GROUP = 0x00000200
CREATE_NO_WINDOW = 0x08000000
STARTF_USESTDHANDLES = 0x00000100
JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000
JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION = 0x00000400
JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS = 9
SE_FILE_OBJECT = 1
DACL_SECURITY_INFORMATION = 0x4
LABEL_SECURITY_INFORMATION = 0x10
GRANT_ACCESS = 1
REVOKE_ACCESS = 4
NO_INHERITANCE = 0
SUB_CONTAINERS_AND_OBJECTS_INHERIT = 0x3
TRUSTEE_IS_SID = 0
TRUSTEE_IS_WELL_KNOWN_GROUP = 5
FILE_ALL_ACCESS = 0x001F01FF
FILE_GENERIC_READ_EXECUTE = 0x001200A9
WAIT_OBJECT_0 = 0
WAIT_TIMEOUT = 0x102
INFINITE = 0xFFFFFFFF
STILL_ACTIVE = 259
SDDL_REVISION_1 = 1
HRESULT_ALREADY_EXISTS = 0x800700B7 - (1 << 32)   # HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS) as a signed 32-bit value
LOW_LABEL_DIR = "S:(ML;OICI;NW;;;LW)"
LOW_LABEL_FILE = "S:(ML;;NW;;;LW)"
MEDIUM_LABEL_DIR = "S:(ML;OICI;NW;;;ME)"     # what an ordinary user folder is: undoes LOW_LABEL_* on revoke
MEDIUM_LABEL_FILE = "S:(ML;;NW;;;ME)"


# ---------------------------------------------------------------- structures (valid on every OS)
class SID_AND_ATTRIBUTES(Structure):
    _fields_ = [("Sid", c_void_p), ("Attributes", c_uint32)]


class SECURITY_CAPABILITIES(Structure):
    _fields_ = [("AppContainerSid", c_void_p), ("Capabilities", POINTER(SID_AND_ATTRIBUTES)),
                ("CapabilityCount", c_uint32), ("Reserved", c_uint32)]


class STARTUPINFOW(Structure):
    _fields_ = [("cb", c_uint32), ("lpReserved", c_wchar_p), ("lpDesktop", c_wchar_p), ("lpTitle", c_wchar_p),
                ("dwX", c_uint32), ("dwY", c_uint32), ("dwXSize", c_uint32), ("dwYSize", c_uint32),
                ("dwXCountChars", c_uint32), ("dwYCountChars", c_uint32), ("dwFillAttribute", c_uint32),
                ("dwFlags", c_uint32), ("wShowWindow", c_uint16), ("cbReserved2", c_uint16), ("lpReserved2", c_void_p),
                ("hStdInput", c_void_p), ("hStdOutput", c_void_p), ("hStdError", c_void_p)]


class STARTUPINFOEXW(Structure):
    _fields_ = [("StartupInfo", STARTUPINFOW), ("lpAttributeList", c_void_p)]


class PROCESS_INFORMATION(Structure):
    _fields_ = [("hProcess", c_void_p), ("hThread", c_void_p), ("dwProcessId", c_uint32), ("dwThreadId", c_uint32)]


class SECURITY_ATTRIBUTES(Structure):
    _fields_ = [("nLength", c_uint32), ("lpSecurityDescriptor", c_void_p), ("bInheritHandle", c_int)]


class TRUSTEE_W(Structure):
    _fields_ = [("pMultipleTrustee", c_void_p), ("MultipleTrusteeOperation", c_int), ("TrusteeForm", c_int),
                ("TrusteeType", c_int), ("ptstrName", c_void_p)]


class EXPLICIT_ACCESS_W(Structure):
    _fields_ = [("grfAccessPermissions", c_uint32), ("grfAccessMode", c_int), ("grfInheritance", c_uint32),
                ("Trustee", TRUSTEE_W)]


class IO_COUNTERS(Structure):
    _fields_ = [(n, ctypes.c_uint64) for n in ("ReadOperationCount", "WriteOperationCount", "OtherOperationCount",
                                                "ReadTransferCount", "WriteTransferCount", "OtherTransferCount")]


class JOBOBJECT_BASIC_LIMIT_INFORMATION(Structure):
    _fields_ = [("PerProcessUserTimeLimit", c_int64), ("PerJobUserTimeLimit", c_int64), ("LimitFlags", c_uint32),
                ("MinimumWorkingSetSize", c_size_t), ("MaximumWorkingSetSize", c_size_t), ("ActiveProcessLimit", c_uint32),
                ("Affinity", c_size_t), ("PriorityClass", c_uint32), ("SchedulingClass", c_uint32)]


class JOBOBJECT_EXTENDED_LIMIT_INFORMATION(Structure):
    _fields_ = [("BasicLimitInformation", JOBOBJECT_BASIC_LIMIT_INFORMATION), ("IoInfo", IO_COUNTERS),
                ("ProcessMemoryLimit", c_size_t), ("JobMemoryLimit", c_size_t), ("PeakProcessMemoryUsed", c_size_t),
                ("PeakJobMemoryUsed", c_size_t)]


# ---------------------------------------------------------------- the Win32 surface (one object, faked in tests)
class Win32:
    """The handful of Win32 calls the box needs, with argtypes set. Loaded on first use (Windows only)."""

    def __init__(self) -> None:
        k = ctypes.WinDLL("kernel32", use_last_error=True)          # type: ignore[attr-defined]
        a = ctypes.WinDLL("advapi32", use_last_error=True)          # type: ignore[attr-defined]
        u = ctypes.WinDLL("userenv", use_last_error=True)           # type: ignore[attr-defined]
        u32 = ctypes.WinDLL("user32", use_last_error=True)          # type: ignore[attr-defined]
        self.k, self.a, self.u = k, a, u
        P, D, B, W = c_void_p, c_uint32, c_int, c_wchar_p
        sig = {
            (u, "CreateAppContainerProfile"): (ctypes.c_long, [W, W, W, P, D, POINTER(P)]),
            (u, "DeriveAppContainerSidFromAppContainerName"): (ctypes.c_long, [W, POINTER(P)]),
            (u, "DeleteAppContainerProfile"): (ctypes.c_long, [W]),
            (a, "ConvertSidToStringSidW"): (B, [P, POINTER(W)]),
            (a, "ConvertStringSidToSidW"): (B, [W, POINTER(P)]),
            (a, "FreeSid"): (P, [P]),
            (a, "GetNamedSecurityInfoW"): (D, [W, c_int, D, P, P, POINTER(P), POINTER(P), POINTER(P)]),
            (a, "SetNamedSecurityInfoW"): (D, [W, c_int, D, P, P, P, P]),
            (a, "SetEntriesInAclW"): (D, [D, POINTER(EXPLICIT_ACCESS_W), P, POINTER(P)]),
            (a, "ConvertStringSecurityDescriptorToSecurityDescriptorW"): (B, [W, D, POINTER(P), P]),
            (a, "GetSecurityDescriptorSacl"): (B, [P, POINTER(B), POINTER(P), POINTER(B)]),
            (a, "OpenProcessToken"): (B, [P, D, POINTER(P)]),
            (a, "GetTokenInformation"): (B, [P, c_int, P, D, POINTER(D)]),
            (k, "LocalFree"): (P, [P]),
            (k, "InitializeProcThreadAttributeList"): (B, [P, D, D, POINTER(c_size_t)]),
            (k, "UpdateProcThreadAttribute"): (B, [P, D, c_size_t, P, c_size_t, P, P]),
            (k, "DeleteProcThreadAttributeList"): (None, [P]),
            (k, "CreateProcessW"): (B, [W, W, P, P, B, D, W, W, POINTER(STARTUPINFOEXW), POINTER(PROCESS_INFORMATION)]),
            (k, "CreateJobObjectW"): (P, [P, W]),
            (k, "SetInformationJobObject"): (B, [P, c_int, P, D]),
            (k, "AssignProcessToJobObject"): (B, [P, P]),
            (k, "TerminateJobObject"): (B, [P, D]),
            (k, "ResumeThread"): (D, [P]),
            (k, "TerminateProcess"): (B, [P, D]),
            (k, "WaitForSingleObject"): (D, [P, D]),
            (k, "GetExitCodeProcess"): (B, [P, POINTER(D)]),
            (k, "CloseHandle"): (B, [P]),
            (k, "CreateEventW"): (P, [P, B, B, W]),
            (k, "SetEvent"): (B, [P]),
            (k, "GetCurrentProcess"): (P, []),
            (k, "SetHandleInformation"): (B, [P, D, D]),
            (k, "GetCurrentThreadId"): (D, []),
            (a, "GetSecurityInfo"): (D, [P, c_int, D, P, P, POINTER(P), P, POINTER(P)]),
            (a, "SetSecurityInfo"): (D, [P, c_int, D, P, P, P, P]),
            (u32, "GetProcessWindowStation"): (P, []),
            (u32, "GetThreadDesktop"): (P, [D]),
            (u32, "GetUserObjectInformationW"): (B, [P, c_int, P, D, POINTER(D)]),
            (k, "GetCurrentProcessId"): (D, []),
            (k, "ProcessIdToSessionId"): (B, [D, POINTER(D)]),
            (k, "WTSGetActiveConsoleSessionId"): (D, []),
        }
        for (dll, name), (res, args) in sig.items():
            fn = getattr(dll, name)
            fn.restype, fn.argtypes = res, args
            setattr(self, name, fn)
        try:   # Windows 10 1607+; optional
            self.GetAppContainerFolderPath = u.GetAppContainerFolderPath
        except AttributeError:
            pass

    @staticmethod
    def last_error() -> int:
        return ctypes.get_last_error()   # type: ignore[attr-defined]


_api: Any = None


def api() -> Any:
    global _api
    if _api is None:
        _api = Win32()
    return _api


def set_api(fake: Any) -> None:
    """Tests: replace the Win32 surface."""
    global _api
    _api = fake


def _fail(what: str, code: int | None = None) -> OSError:
    code = api().last_error() if code is None else code
    return OSError(code, f"{what} failed (Windows error {code})")


# ---------------------------------------------------------------- pure builders
def profile_name(node_home: str | os.PathLike[str]) -> str:
    """One AppContainer per node home (two node homes on one machine, as the tests use, never share a box)."""
    h = hashlib.sha256(os.path.normcase(os.path.abspath(str(node_home))).encode()).hexdigest()[:10]
    return f"vixi.runtime.{h}"


def requested_caps(env: dict[str, str] | None = None) -> tuple[str, ...]:
    raw = (env if env is not None else os.environ).get("VIXI_BOX_CAPS", "")
    caps = [c.strip() for c in raw.split(",") if c.strip()] or list(DEFAULT_CAPS)
    unknown = [c for c in caps if c not in CAPABILITY_SIDS]
    if unknown:
        raise ValueError(f"unknown AppContainer capability: {', '.join(unknown)}")
    return tuple(dict.fromkeys(caps))


def capability_sids(caps: Iterable[str]) -> list[str]:
    return [CAPABILITY_SIDS[c] for c in caps]


def env_block(env: dict[str, str]) -> str:
    """CreateProcessW's Unicode environment: `k=v\\0` per variable, sorted case-insensitively, ending in an extra NUL."""
    items = sorted(((str(k), str(v)) for k, v in env.items() if k and "=" not in str(k)[1:] and "\0" not in f"{k}{v}"),
                   key=lambda kv: kv[0].upper())
    return "".join(f"{k}={v}\0" for k, v in items) + "\0"


def command_line(argv: list[str]) -> str:
    return subprocess.list2cmdline([str(a) for a in argv])


def creation_flags() -> int:
    return (EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED | CREATE_NEW_PROCESS_GROUP
            | CREATE_NO_WINDOW)


def kill_on_close_limits() -> JOBOBJECT_EXTENDED_LIMIT_INFORMATION:
    info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION
    return info


def pipe_sddl(user_sid: str, container_sid: str) -> str:
    """A named pipe the node serves to the box: SYSTEM + the person full, the container read/write, Low label so a
    low-integrity (AppContainer) client may write. `P` = protected: nothing inherited."""
    return f"D:P(A;;GA;;;SY)(A;;GA;;;{user_sid})(A;;GRGW;;;{container_sid})S:(ML;;NW;;;LW)"


# ---------------------------------------------------------------- SIDs
def _sid_to_str(psid: Any) -> str:
    s = c_wchar_p()
    if not api().ConvertSidToStringSidW(psid, byref(s)):
        raise _fail("ConvertSidToStringSid")
    try:
        return str(s.value)
    finally:
        api().LocalFree(ctypes.cast(s, c_void_p))


def _str_to_sid(text: str) -> c_void_p:
    """A SID from its string form; free with LocalFree."""
    p = c_void_p()
    if not api().ConvertStringSidToSidW(text, byref(p)):
        raise _fail(f"ConvertStringSidToSid({text})")
    return p


def ensure_profile(name: str) -> str:
    """The AppContainer's SID string; the profile is created on first use (per user, no admin)."""
    w = api()
    psid = c_void_p()
    hr = w.CreateAppContainerProfile(name, "Vixi runtime", "Vixi AI on-device runner sandbox", None, 0, byref(psid))
    if hr == HRESULT_ALREADY_EXISTS or (hr & 0xFFFFFFFF) == 0x800700B7:
        psid = c_void_p()
        hr = w.DeriveAppContainerSidFromAppContainerName(name, byref(psid))
    if hr != 0:
        raise OSError(hr & 0xFFFFFFFF, f"AppContainer profile {name}: HRESULT {hr & 0xFFFFFFFF:#010x}")
    try:
        return _sid_to_str(psid)
    finally:
        w.FreeSid(psid)


def current_user_sid() -> str:
    w = api()
    tok = c_void_p()
    if not w.OpenProcessToken(w.GetCurrentProcess(), 0x0008, byref(tok)):   # TOKEN_QUERY
        raise _fail("OpenProcessToken")
    try:
        need = c_uint32()
        w.GetTokenInformation(tok, 1, None, 0, byref(need))   # TokenUser
        buf = ctypes.create_string_buffer(max(need.value, 64))
        if not w.GetTokenInformation(tok, 1, buf, need, byref(need)):
            raise _fail("GetTokenInformation")
        return _sid_to_str(ctypes.cast(buf, POINTER(SID_AND_ATTRIBUTES))[0].Sid)
    finally:
        w.CloseHandle(tok)


# ---------------------------------------------------------------- ACLs
def grant(path: str, sid: str, *, write: bool) -> None:
    """Add an inherited ACE for `sid` on `path` (read+write+delete, or read+execute) and propagate it to what is
    already inside; for a write root also set a Low mandatory label so the low-integrity box can write."""
    w = api()
    is_dir = os.path.isdir(path)
    psid = _str_to_sid(sid)
    old, sd, new = c_void_p(), c_void_p(), c_void_p()
    try:
        rc = w.GetNamedSecurityInfoW(path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, None, None, byref(old), None, byref(sd))
        if rc:
            raise _fail(f"GetNamedSecurityInfo({path})", rc)
        ea = EXPLICIT_ACCESS_W(FILE_ALL_ACCESS if write else FILE_GENERIC_READ_EXECUTE, GRANT_ACCESS,
                               SUB_CONTAINERS_AND_OBJECTS_INHERIT if is_dir else NO_INHERITANCE,
                               TRUSTEE_W(None, 0, TRUSTEE_IS_SID, TRUSTEE_IS_WELL_KNOWN_GROUP, psid))
        rc = w.SetEntriesInAclW(1, byref(ea), old, byref(new))
        if rc:
            raise _fail("SetEntriesInAcl", rc)
        rc = w.SetNamedSecurityInfoW(path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, None, None, new, None)
        if rc:
            raise _fail(f"SetNamedSecurityInfo({path})", rc)
        if write:
            set_low_label(path, is_dir)
    finally:
        for p in (new, sd, psid):
            if p:
                w.LocalFree(p)


def revoke(path: str, sid: str, *, write: bool) -> None:
    """Undo `grant`: drop every ACE for `sid` (and what it propagated inside), and for a write root put the folder back
    to Medium integrity. A removed workspace must not keep a FullControl ACE for the box and a Low label (Windows then
    shows 'Open File - Security Warning' for the person's own Desktop shortcuts)."""
    w = api()
    is_dir = os.path.isdir(path)
    psid = _str_to_sid(sid)
    old, sd, new = c_void_p(), c_void_p(), c_void_p()
    try:
        rc = w.GetNamedSecurityInfoW(path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, None, None, byref(old), None, byref(sd))
        if rc:
            raise _fail(f"GetNamedSecurityInfo({path})", rc)
        ea = EXPLICIT_ACCESS_W(0, REVOKE_ACCESS, NO_INHERITANCE, TRUSTEE_W(None, 0, TRUSTEE_IS_SID, TRUSTEE_IS_WELL_KNOWN_GROUP, psid))
        rc = w.SetEntriesInAclW(1, byref(ea), old, byref(new))
        if rc:
            raise _fail("SetEntriesInAcl", rc)
        rc = w.SetNamedSecurityInfoW(path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, None, None, new, None)
        if rc:
            raise _fail(f"SetNamedSecurityInfo({path})", rc)
        if write:
            set_label(path, MEDIUM_LABEL_DIR if is_dir else MEDIUM_LABEL_FILE)
    finally:
        for p in (new, sd, psid):
            if p:
                w.LocalFree(p)


def revoke_all(node_home: Path) -> list[str]:
    """Sign-out / uninstall: revoke every path appcontainer.json says was granted. Returns the paths that could not be."""
    state = Path(node_home) / "appcontainer.json"
    try:
        saved = json.loads(state.read_text())
    except (OSError, ValueError):
        return []
    left = {}
    for key, mode in (saved.get("granted") or {}).items():
        if not os.path.exists(key):
            continue
        try:
            revoke(key, saved["sid"], write=mode == "rw")
        except OSError as e:
            log.warning("AppContainer: could not revoke %s: %s", key, e)
            left[key] = mode
    saved["granted"] = left
    state.write_text(json.dumps(saved, indent=1))
    return list(left)


SE_WINDOW_OBJECT = 7
WINSTA_ACCESSGLOBALATOMS = 0x20
DESKTOP_READOBJECTS = 0x1


UOI_NAME = 2


def interactive_station() -> bool:
    """True when this process runs on the person's interactive window station (WinSta0: the console or an RDP session).
    Its DACL must never be rewritten: every Chromium/WebView2 app started later in the session (Vixi itself, Edge) then
    fails its GPU process and renders black until logoff. Unknown counts as interactive (leave the session alone)."""
    w = api()
    try:
        name = ctypes.create_unicode_buffer(256)
        need = c_uint32()
        if w.GetUserObjectInformationW(w.GetProcessWindowStation(), UOI_NAME, name, ctypes.sizeof(name), byref(need)):
            if name.value.lower() == "winsta0":
                return True
        sess = c_uint32()
        if w.ProcessIdToSessionId(w.GetCurrentProcessId(), byref(sess)) and sess.value == w.WTSGetActiveConsoleSessionId():
            return True
        return not name.value
    except (AttributeError, OSError):
        return True


def grant_window_station(sid: str) -> None:
    """Let the box open our window station and desktop. user32.dll's DllMain connects to both, and without an ACE for
    the box every DLL that imports user32 (OpenSSL's libcrypto, ole32 under _ctypes, Git's msys) fails to load with
    ERROR_DLL_INIT_FAILED / 0xC0000142. Seen on the window station sshd gives a session (its DACL names only the
    user); granted the least that works there (global atoms on the station, read objects on the desktop, measured).
    The ACEs live on the session's objects until logoff; re-adding the same ACE is a no-op.
    Never on the interactive WinSta0/Default (interactive_station): there the box's user32 already initialises and a
    rebuilt DACL breaks the GPU process of every Chromium app started afterwards in the session."""
    if interactive_station():
        return
    w = api()
    psid = _str_to_sid(sid)
    try:
        for h, mask in ((w.GetProcessWindowStation(), WINSTA_ACCESSGLOBALATOMS),
                        (w.GetThreadDesktop(w.GetCurrentThreadId()), DESKTOP_READOBJECTS)):
            old, sd, new = c_void_p(), c_void_p(), c_void_p()
            try:
                rc = w.GetSecurityInfo(h, SE_WINDOW_OBJECT, DACL_SECURITY_INFORMATION, None, None, byref(old), None, byref(sd))
                if rc:
                    raise _fail("GetSecurityInfo(window station/desktop)", rc)
                ea = EXPLICIT_ACCESS_W(mask, GRANT_ACCESS, NO_INHERITANCE,
                                       TRUSTEE_W(None, 0, TRUSTEE_IS_SID, TRUSTEE_IS_WELL_KNOWN_GROUP, psid))
                rc = w.SetEntriesInAclW(1, byref(ea), old, byref(new))
                if rc:
                    raise _fail("SetEntriesInAcl", rc)
                rc = w.SetSecurityInfo(h, SE_WINDOW_OBJECT, DACL_SECURITY_INFORMATION, None, None, new, None)
                if rc:
                    raise _fail("SetSecurityInfo(window station/desktop)", rc)
            finally:
                for x in (new, sd):
                    if x:
                        w.LocalFree(x)
    finally:
        w.LocalFree(psid)


def set_low_label(path: str, is_dir: bool) -> None:
    set_label(path, LOW_LABEL_DIR if is_dir else LOW_LABEL_FILE)


def set_label(path: str, sddl: str) -> None:
    w = api()
    sd, sacl = c_void_p(), c_void_p()
    present, defaulted = c_int(), c_int()
    if not w.ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, SDDL_REVISION_1, byref(sd), None):
        raise _fail("ConvertStringSecurityDescriptorToSecurityDescriptor")
    try:
        if not w.GetSecurityDescriptorSacl(sd, byref(present), byref(sacl), byref(defaulted)):
            raise _fail("GetSecurityDescriptorSacl")
        rc = w.SetNamedSecurityInfoW(path, SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION, None, None, None, sacl)
        if rc:
            raise _fail(f"SetNamedSecurityInfo(label, {path})", rc)
    finally:
        w.LocalFree(sd)


def security_attributes(sddl: str, inherit: bool = False) -> tuple[SECURITY_ATTRIBUTES, c_void_p]:
    """SECURITY_ATTRIBUTES from SDDL; LocalFree the returned descriptor when done."""
    sd = c_void_p()
    if not api().ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, SDDL_REVISION_1, byref(sd), None):
        raise _fail("ConvertStringSecurityDescriptorToSecurityDescriptor")
    return SECURITY_ATTRIBUTES(sizeof(SECURITY_ATTRIBUTES), sd, 1 if inherit else 0), sd


# ---------------------------------------------------------------- processes
def new_job() -> Any:
    w = api()
    job = w.CreateJobObjectW(None, None)
    if not job:
        raise _fail("CreateJobObject")
    info = kill_on_close_limits()
    if not w.SetInformationJobObject(job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS, byref(info), sizeof(info)):
        err = w.last_error()
        w.CloseHandle(job)
        raise _fail("SetInformationJobObject", err)
    return job


def new_event() -> int:
    """An inheritable manual-reset event: the node sets it to ask a child to stop (there is no SIGTERM on Windows and a
    windowless child has no console for CTRL_BREAK)."""
    w = api()
    sa = SECURITY_ATTRIBUTES(sizeof(SECURITY_ATTRIBUTES), None, 1)
    h = w.CreateEventW(byref(sa), 1, 0, None)
    if not h:
        raise _fail("CreateEvent")
    return int(h)


def adopt(pid_handle: int) -> Any:
    """Put an already-started (unboxed) child, e.g. the sidecar, in its own kill-on-close job; returns the job."""
    job = new_job()
    if not api().AssignProcessToJobObject(job, c_void_p(pid_handle)):
        err = api().last_error()
        api().CloseHandle(job)
        raise _fail("AssignProcessToJobObject", err)
    return job


class BoxedProcess:
    """The subset of subprocess.Popen the runner uses, for a process started by `launch`."""

    def __init__(self, pid: int, hprocess: Any, job: Any, stop_event: int | None) -> None:
        self.pid = pid
        self._h = hprocess
        self._job = job
        self.stop_event = stop_event
        self.returncode: int | None = None
        self._lock = threading.Lock()

    def poll(self) -> int | None:
        if self.returncode is None:
            w = api()
            if w.WaitForSingleObject(self._h, 0) == WAIT_OBJECT_0:
                code = c_uint32()
                w.GetExitCodeProcess(self._h, byref(code))
                self.returncode = int(code.value)
        return self.returncode

    def wait(self, timeout: float | None = None) -> int:
        ms = INFINITE if timeout is None else max(0, int(timeout * 1000))
        if self.returncode is None and api().WaitForSingleObject(self._h, ms) == WAIT_TIMEOUT:
            raise subprocess.TimeoutExpired("boxed", timeout or 0)
        rc = self.poll()
        return -1 if rc is None else rc

    def request_stop(self) -> bool:
        """Graceful: set the stop event the child watches (the launcher turns it into SIGTERM for upstream)."""
        if self.stop_event:
            return bool(api().SetEvent(c_void_p(self.stop_event)))
        return False

    def terminate(self) -> None:
        self.kill()

    def kill(self) -> None:
        """The whole box: every process in the job."""
        with self._lock:
            if self._job:
                api().TerminateJobObject(self._job, 1)

    def close(self) -> None:
        with self._lock:
            w = api()
            for h in (self._job, self._h, self.stop_event):
                if h:
                    w.CloseHandle(c_void_p(h) if isinstance(h, int) else h)
            self._job = self._h = self.stop_event = None


def launch(argv: list[str], *, env: dict[str, str], cwd: str, container_sid: str, caps: Iterable[str],
           stdout_handle: int, stdin_handle: int, inherit: Iterable[int] = (), stop_event: int | None = None) -> BoxedProcess:
    """CreateProcessW in the AppContainer, suspended; into a kill-on-close job; resumed. Only `inherit` (+ std handles +
    the stop event) cross into the child, each must already be inheritable."""
    w = api()
    caps = list(caps)
    handles = list(dict.fromkeys([stdin_handle, stdout_handle, *inherit, *([stop_event] if stop_event else [])]))
    sids = [_str_to_sid(s) for s in [container_sid, *capability_sids(caps)]]
    attr_list = None
    job = None
    try:
        cap_arr = (SID_AND_ATTRIBUTES * max(1, len(caps)))(*[SID_AND_ATTRIBUTES(s, SE_GROUP_ENABLED) for s in sids[1:]])
        sc = SECURITY_CAPABILITIES(sids[0], cap_arr if caps else None, len(caps), 0)
        handle_arr = (c_void_p * len(handles))(*handles)
        size = c_size_t(0)
        w.InitializeProcThreadAttributeList(None, 2, 0, byref(size))
        attr_list = ctypes.create_string_buffer(size.value or 64)
        if not w.InitializeProcThreadAttributeList(attr_list, 2, 0, byref(size)):
            raise _fail("InitializeProcThreadAttributeList")
        if not w.UpdateProcThreadAttribute(attr_list, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, byref(sc), sizeof(sc), None, None):
            raise _fail("UpdateProcThreadAttribute(SECURITY_CAPABILITIES)")
        if not w.UpdateProcThreadAttribute(attr_list, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handle_arr, sizeof(handle_arr), None, None):
            raise _fail("UpdateProcThreadAttribute(HANDLE_LIST)")
        si = STARTUPINFOEXW()
        si.StartupInfo.cb = sizeof(STARTUPINFOEXW)
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES
        si.StartupInfo.hStdInput = stdin_handle
        si.StartupInfo.hStdOutput = stdout_handle
        si.StartupInfo.hStdError = stdout_handle
        si.lpAttributeList = ctypes.addressof(attr_list)
        pi = PROCESS_INFORMATION()
        job = new_job()
        if not w.CreateProcessW(None, command_line(argv), None, None, 1, creation_flags(), env_block(env), cwd, byref(si), byref(pi)):
            raise _fail(f"CreateProcess in AppContainer ({argv[0]})")
        if not w.AssignProcessToJobObject(job, pi.hProcess):
            err = w.last_error()
            w.TerminateProcess(pi.hProcess, 1)
            w.CloseHandle(pi.hThread)
            w.CloseHandle(pi.hProcess)
            raise _fail("AssignProcessToJobObject", err)
        w.ResumeThread(pi.hThread)
        w.CloseHandle(pi.hThread)
        proc, job = BoxedProcess(int(pi.dwProcessId), pi.hProcess, job, stop_event), None
        return proc
    finally:
        if attr_list is not None:
            w.DeleteProcThreadAttributeList(attr_list)
        for s in sids:
            w.LocalFree(s)
        if job is not None:
            w.CloseHandle(job)


# ---------------------------------------------------------------- the runner's box
@dataclass
class Box:
    """A prepared AppContainer: profile exists, ACEs granted. `prepare` is idempotent and cheap after the first time
    (granted paths are remembered in `<state>/appcontainer.json`; a changed SID re-grants everything)."""
    name: str
    sid: str
    caps: tuple[str, ...]
    granted: dict[str, str] = field(default_factory=dict)

    @classmethod
    def prepare(cls, node_home: Path, write: list[str], read: list[str], *, caps: tuple[str, ...] | None = None) -> "Box":
        name = profile_name(node_home)
        sid = ensure_profile(name)
        state = node_home / "appcontainer.json"
        try:
            saved = json.loads(state.read_text())
        except (OSError, ValueError):
            saved = {}
        granted: dict[str, str] = saved.get("granted", {}) if saved.get("sid") == sid else {}
        t0 = time.monotonic()
        wanted = {os.path.normcase(os.path.abspath(p)) for p in (*write, *read) if p}
        for key in [k for k in granted if k not in wanted]:
            # no longer requested (a workspace the person removed, an old pack): take the box's access back
            if os.path.exists(key):
                try:
                    revoke(key, sid, write=granted[key] == "rw")
                except OSError as e:
                    log.warning("AppContainer: could not revoke %s: %s", key, e)
                    continue
            del granted[key]
        for mode, paths in (("rw", write), ("rx", read)):
            for p in paths:
                if not p or not os.path.exists(p):
                    continue
                key = os.path.normcase(os.path.abspath(p))
                if granted.get(key) == mode or (mode == "rx" and granted.get(key) == "rw"):
                    continue
                grant(p, sid, write=mode == "rw")
                granted[key] = mode
        try:
            grant_window_station(sid)
        except OSError as e:   # the box still runs; only user32-linked DLLs (TLS, ctypes) would fail to load
            log.warning("AppContainer: could not grant the window station/desktop: %s", e)
        tmp = state.with_suffix(".tmp")
        tmp.write_text(json.dumps({"name": name, "sid": sid, "granted": granted}, indent=1))
        os.replace(tmp, state)
        box = cls(name, sid, caps or requested_caps(), granted)
        box.prepare_s = time.monotonic() - t0   # type: ignore[attr-defined]
        return box

    def spawn(self, argv: list[str], *, env: dict[str, str], cwd: str, log_path: Path, inherit: Iterable[int] = ()) -> BoxedProcess:
        """Start `argv` in the box. The child finds its stop event in VIXI_STOP_EVENT (the launcher watches it)."""
        import msvcrt   # noqa: PLC0415 - Windows only
        inherit = list(inherit)
        out = open(log_path, "ab")
        nul = open(os.devnull, "rb")
        try:
            hout, hin = msvcrt.get_osfhandle(out.fileno()), msvcrt.get_osfhandle(nul.fileno())   # type: ignore[attr-defined]
            for h in (hout, hin, *inherit):
                os.set_handle_inheritable(h, True)   # type: ignore[attr-defined]
            ev = new_event()
            env = {**env, "VIXI_STOP_EVENT": str(ev)}
            try:
                return launch(argv, env=env, cwd=cwd, container_sid=self.sid, caps=self.caps, stdout_handle=hout,
                              stdin_handle=hin, inherit=inherit, stop_event=ev)
            except BaseException:
                api().CloseHandle(c_void_p(ev))
                raise
        finally:
            out.close()
            nul.close()

"""The user's Windows PC (winos.py) with user32/kernel32/dwmapi faked, and the node keeping the user's foreground window on Windows:
cua-driver 0.72 answers set_value on a Chromium field by activating Edge (measured on Windows 11, dec02c-drv)."""

from __future__ import annotations

import ctypes
import sys
import types

import pytest

from hermes_node.tools import ToolError
from hermes_node.tools.computer import session as session_mod, winos
from test_computer import make, run


class FakeWin:
    """A tiny window manager: windows in z-order (front first), one foreground window, a foreground lock that SetForegroundWindow
    honours only while the caller's input queue is attached to the foreground thread."""

    def __init__(self):
        # hwnd -> (pid, thread, visible, exstyle, cloaked, rect)
        self.wins = {
            0x10: (700, 7, True, 0, False, (0, 0, 800, 600)),           # Notepad (the user's)
            0x20: (900, 9, True, 0, False, (50, 50, 850, 650)),         # Edge
            0x21: (900, 9, True, 0x80, False, (0, 0, 10, 10)),          # Edge tool window
            0x30: (300, 3, True, 0x8, False, (0, 0, 100, 40)),          # always-on-top
            0x40: (400, 4, True, 0, True, (0, 0, 300, 300)),            # cloaked: another virtual desktop
            0x50: (500, 5, False, 0, False, (0, 0, 300, 300)),          # hidden
            0x60: (600, 6, True, 0x80 | 0x8, False, (0, 0, 32, 32)),    # agent cursor (tool window anyway)
            0x70: (601, 8, True, 0, False, (0, 0, 32, 32)),             # agent cursor overlay
        }
        self.order = [0x30, 0x20, 0x21, 0x10, 0x40, 0x50, 0x60, 0x70]
        self.exe = {700: r"C:\Windows\System32\notepad.exe", 900: r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                    300: r"C:\x\pin.exe", 400: r"C:\x\other.exe", 601: r"C:\Vixi\cua-driver.exe"}
        self.aumid = {700: "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App"}
        self.fg = 0x20
        self.me = 42
        self.attached: set[int] = set()
        self.log: list[str] = []
        self.tick, self.last_input = 5000, 2000

    # user32
    def GetForegroundWindow(self):
        return self.fg

    def GetAncestor(self, h, flag):
        return h

    def GetWindow(self, h, cmd):
        return 0

    def GetWindowThreadProcessId(self, h, ref):
        pid, thread = self.wins[h][:2]
        if ref is not None:
            ref._obj.value = pid
        return thread

    def IsWindow(self, h):
        return h in self.wins

    def IsWindowVisible(self, h):
        return self.wins[h][2]

    def IsIconic(self, h):
        return False

    def GetWindowLongW(self, h, idx):
        return self.wins[h][3]

    def AllowSetForegroundWindow(self, pid):
        self.log.append(f"allow {pid}")
        return True

    def AttachThreadInput(self, a, b, on):
        assert a == self.me
        (self.attached.add if on else self.attached.discard)(b)
        self.log.append(f"attach {b} {on}")
        return True

    def BringWindowToTop(self, h):
        return True

    def ShowWindow(self, h, cmd):
        return True

    def SetForegroundWindow(self, h):
        if self.wins[self.fg][1] in self.attached:
            self.fg = h
            return True
        return False

    def EnumWindows(self, proc, lp):
        for h in self.order:
            if not proc(h, lp):
                break
        return True

    def GetWindowRect(self, h, ref):
        ref._obj.left, ref._obj.top, ref._obj.right, ref._obj.bottom = self.wins[h][5]
        return True

    def GetLastInputInfo(self, ref):
        ref._obj.dwTime = self.last_input
        return True

    # kernel32
    def OpenProcess(self, access, inherit, pid):
        return pid if pid in self.exe else 0

    def CloseHandle(self, h):
        return True

    def QueryFullProcessImageNameW(self, h, flags, buf, n):
        buf.value = self.exe[h]
        return True

    def GetApplicationUserModelId(self, h, n, buf):
        if h in self.aumid:
            buf.value = self.aumid[h]
            return 0
        return 15703       # APPMODEL_ERROR_NO_APPLICATION

    def GetCurrentThreadId(self):
        return self.me

    def GetTickCount(self):
        return self.tick

    # dwmapi
    def DwmGetWindowAttribute(self, h, attr, ref, size):
        if attr == winos.DWMWA_CLOAKED:
            ref._obj.value = 2 if self.wins[h][4] else 0
            return 0
        return -1          # no DWM frame: the window rect is used


@pytest.fixture()
def win(monkeypatch):
    w = FakeWin()
    monkeypatch.setattr(winos, "_DLLS", {"user32": w, "kernel32": w, "dwmapi": w})
    monkeypatch.setattr(winos, "_front_hwnd", {})
    return w


def test_front_is_the_foreground_windows_app(win):
    assert winos.frontmost() == (900, "msedge.exe")
    win.fg = 0x10
    assert winos.frontmost() == (700, "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App")     # packaged: its AUMID, as xplat.app_id
    assert winos._front_hwnd == {900: 0x20, 700: 0x10}


def test_the_users_window_gets_the_front_back_through_the_foreground_threads_input_queue(win):
    win.fg = 0x10
    winos.frontmost()                 # what the user had in front before the step
    win.fg = 0x20                     # Edge took it
    winos.frontmost()                 # (the node reads the front again before giving it back)
    win.order = [0x20, 0x11, 0x10]    # a second Notepad window is above the one the user was in
    win.wins[0x11] = (700, 7, True, 0, False, (0, 0, 10, 10))
    assert winos.activate_pid(700) is True and win.fg == 0x10
    assert win.log == ["allow 700", "attach 9 True", "attach 9 False"] and not win.attached


def test_activate_says_false_when_windows_refuses(win, monkeypatch):
    monkeypatch.setattr(win, "SetForegroundWindow", lambda h: False)
    assert winos.activate_pid(700) is False and win.fg == 0x20
    assert winos.activate_pid(12345) is False            # no window of that pid


def test_idle_time_survives_the_tick_count_wrapping(win):
    assert winos.user_idle_s() == 3.0
    win.tick, win.last_input = 500, 0xFFFFFFFF - 499     # 49.7 days of uptime: GetTickCount wrapped
    assert winos.user_idle_s() == 1.0


def test_onscreen_windows_are_what_the_user_can_see(win):
    ws = winos.onscreen_windows()
    assert [(w["window_id"], w["layer"], w["owner"]) for w in ws] == [(0x30, 1, "pin.exe"), (0x20, 0, "msedge.exe"), (0x10, 0, "notepad.exe")]
    assert ws[1] == {"window_id": 0x20, "pid": 900, "layer": 0, "owner": "msedge.exe", "x": 50, "y": 50, "w": 800, "h": 600}


def test_off_windows_every_answer_is_the_safe_unknown(monkeypatch):
    monkeypatch.setattr(winos, "_DLLS", {"user32": None, "kernel32": None, "dwmapi": None})
    assert winos.frontmost() == (None, None) and winos.activate_pid(1) is False and winos.user_idle_s() == 0.0
    assert winos.onscreen_windows() is None and winos.ram_bytes() == 0 and winos.power()["percent"] is None


# ------------------------------------------------------------------ the node on the user's PC
NOTEPAD, EDGE, OTHER = 700, 1, 333


def _pc(tmp_path, monkeypatch, *, raise_on=("set_value",), idle=999.0):
    """The node on a Windows host: Notepad in front, Edge (pid 1) in the background; the driver brings Edge to the front for `raise_on`."""
    monkeypatch.setattr(session_mod, "sys", types.SimpleNamespace(platform="win32"))     # only the node's choice, not the stdlib's
    c, d, _ = make(tmp_path, apps=("msedge.exe",))
    c.set_approval(False)
    c.mem.targets[("pid", "1")] = ("msedge.exe", "Edge")
    c.mem.targets[("window_id", "11")] = ("msedge.exe", "Edge")
    c.mem.pid_bundle["1"] = "msedge.exe"
    front = {"pid": NOTEPAD}
    given: list[int] = []
    c.host.front = lambda: (front["pid"], "x")
    c.host.idle = lambda: idle

    def activate(pid):
        given.append(pid)
        front["pid"] = pid
        return True
    c.host.activate = activate
    d.window = {"pid": 1, "window_id": 11, "elements": [
        {"element_index": 3, "element_token": "s1:3", "role": "Edit", "label": "City", "value": "", "frame": {"x": 10, "y": 10, "w": 200, "h": 20}},
        {"element_index": 4, "element_token": "s1:4", "role": "Button", "label": "Send", "frame": {"x": 10, "y": 40, "w": 60, "h": 20}}]}
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 11}))
    real = d.call

    async def call(tool, args, timeout):
        if tool in raise_on:
            front["pid"] = EDGE
        return await real(tool, args, timeout)
    d.call = call
    return c, d, front, given


def test_set_value_in_edge_is_a_short_hand_off_and_the_users_window_gets_the_front_back(tmp_path, monkeypatch):
    c, d, front, given = _pc(tmp_path, monkeypatch)
    out = run(c.invoke("set_value", {"pid": 1, "window_id": 11, "element_token": "s1:3", "value": "London"}))["result"]
    assert front["pid"] == NOTEPAD and given == [NOTEPAD]
    assert out["handoff"]["reason"] == "set_value:raises_window" and ("set_value", ) == tuple(t for t, _ in d.calls if t == "set_value")


def test_set_value_in_edge_is_refused_when_hand_offs_are_off(tmp_path, monkeypatch):
    c, d, front, given = _pc(tmp_path, monkeypatch)
    c.set_handoff("never")
    with pytest.raises(ToolError) as e:
        run(c.invoke("set_value", {"pid": 1, "window_id": 11, "element_token": "s1:3", "value": "London"}))
    assert e.value.code == "needs_own_desktop" and not any(t == "set_value" for t, _ in d.calls) and front["pid"] == NOTEPAD


def test_set_value_in_edge_waits_for_a_busy_user(tmp_path, monkeypatch):
    c, d, front, given = _pc(tmp_path, monkeypatch, idle=0.0)
    c.host.wait_s = 0.2
    with pytest.raises(ToolError) as e:
        run(c.invoke("set_value", {"pid": 1, "window_id": 11, "element_token": "s1:3", "value": "London"}))
    assert e.value.code == "user_busy" and not any(t == "set_value" for t, _ in d.calls)


def test_any_step_that_raised_its_app_gives_the_front_back(tmp_path, monkeypatch):
    c, d, front, given = _pc(tmp_path, monkeypatch, raise_on=("click",))
    out = run(c.invoke("click", {"pid": 1, "window_id": 11, "element_token": "s1:4"}))["result"]
    assert out["front_given_back"] is True and given == [NOTEPAD] and front["pid"] == NOTEPAD and "handoff" not in out


def test_a_user_who_switched_to_another_app_is_left_there(tmp_path, monkeypatch):
    c, d, front, given = _pc(tmp_path, monkeypatch, raise_on=())
    real = d.call

    async def call(tool, args, timeout):
        if tool == "click":
            front["pid"] = OTHER          # the user clicked into another app while the step ran
        return await real(tool, args, timeout)
    d.call = call
    out = run(c.invoke("click", {"pid": 1, "window_id": 11, "element_token": "s1:4"}))["result"]
    assert given == [] and front["pid"] == OTHER and "front_given_back" not in out


def test_the_mac_keeps_its_own_route(tmp_path, monkeypatch):
    c, d, front, given = _pc(tmp_path, monkeypatch)
    monkeypatch.setattr(session_mod, "sys", types.SimpleNamespace(platform="darwin"))
    out = run(c.invoke("set_value", {"pid": 1, "window_id": 11, "element_token": "s1:3", "value": "London"}))["result"]
    assert given == [] and "handoff" not in out and "front_given_back" not in out


def test_ctypes_prototypes_load_only_on_windows():
    assert winos._dll("user32") is None if sys.platform != "win32" else winos._dll("user32") is not None
    assert ctypes.sizeof(winos._LastInput) == 8

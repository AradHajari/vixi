"""Computer use v2 (docs/COMPUTER-USE-V2.md): the host is background-only, foreground steps go through the hand-off gate, several agents
work at once with window leases. The fakes model what cua-driver 0.44 did on the Mac (evals/cu_probe.py, 2026-11-08)."""

from __future__ import annotations

import asyncio

import pytest

from hermes_node.tools import ToolError
from hermes_node.tools.computer.actions import needs_front
from hermes_node.tools.computer.handoff import Desk
from hermes_node.tools.computer.leases import WindowLeases
from test_computer import make, run

DOC = 31207


# ------------------------------------------------------------------ the hand-off gate
class FakeMac:
    def __init__(self, idle=10.0, front=(500, "dev.warp.Warp-Stable")):
        self.t = 0.0
        self.idle_at = idle         # the user's idle time at t=0; grows with t
        self.front_now = front
        self.activated: list[int] = []
        self.touch_at: float | None = None      # the user touches the Mac at this time

    def clock(self):
        return self.t

    async def sleep(self, s):
        self.t += s

    def idle(self):
        if self.touch_at is not None and self.t >= self.touch_at:
            return self.t - self.touch_at
        return self.idle_at + self.t

    def front(self):
        return self.front_now

    def activate(self, pid):
        self.activated.append(pid)
        self.front_now = (pid, "back")
        return True


def desk(mac, **kw):
    return Desk(idle=mac.idle, front=mac.front, activate=mac.activate, clock=mac.clock, sleep=mac.sleep, **kw)


def test_a_burst_waits_for_the_user_to_be_idle_and_gives_their_app_the_front_back():
    mac = FakeMac(idle=0.0)
    d = desk(mac)

    async def go():
        async with d.foreground("save") as b:
            mac.front_now = (77, "com.apple.TextEdit")        # the driver fronted TextEdit for the step
            mac.t += 0.2
        return b
    b = run(go())
    assert b.waited_s >= 1.5 and mac.activated == [500] and b.restored and not b.interrupted


def test_a_busy_user_is_never_interrupted():
    mac = FakeMac(idle=0.0)
    mac.touch_at = 0.0
    d = desk(mac)

    async def go():
        mac.idle_at = 0.0
        # the user keeps typing: idle never reaches the threshold
        d.idle = lambda: 0.1
        async with d.foreground("save"):
            raise AssertionError("must not run")
    with pytest.raises(ToolError) as e:
        run(go())
    assert e.value.code == "user_busy"


def test_another_space_and_never_mode_are_refused_before_anything_happens():
    mac = FakeMac()

    async def go(d, here):
        async with d.foreground("save", on_current_space=here):
            raise AssertionError("must not run")
    with pytest.raises(ToolError) as e:
        run(go(desk(mac), False))
    assert e.value.code == "other_space"
    with pytest.raises(ToolError) as e:
        run(go(desk(mac, mode="never"), True))
    assert e.value.code == "needs_own_desktop" and mac.activated == []


def test_the_user_coming_back_mid_burst_is_reported():
    mac = FakeMac(idle=5.0)
    d = desk(mac)

    async def go():
        async with d.foreground("save") as b:
            mac.touch_at = mac.t + 0.05
            mac.t += 0.3
        return b
    assert run(go()).interrupted


def test_a_vm_desk_needs_no_idle_user():
    mac = FakeMac(idle=0.0)
    d = desk(mac, id="vm-1", kind="vm")

    async def go():
        async with d.foreground("drag") as b:
            return b
    assert run(go()).waited_s == 0 and mac.activated == []


@pytest.mark.parametrize("res,want", [
    ({"status": "refused", "refusal": {"code": "background_unavailable", "message": "x"}}, True),
    ({"refusal": {"code": "element_disabled", "message": "AXEnabled=false ... If the app is in the background, which disables"}}, True),
    ({"refusal": {"code": "element_disabled", "message": "the button is disabled"}}, False),
    ({"refusal": {"code": "driver_error", "driver_code": "window_not_key", "message": "x"}}, True),
    ({"ok": True}, False),
])
def test_what_counts_as_needing_the_front(res, want):
    assert needs_front(res) is want


# ------------------------------------------------------------------ window leases
def test_two_agents_share_a_desktop_but_not_a_window():
    t = [0.0]
    L = WindowLeases(clock=lambda: t[0], idle_s=20, wait_s=0.2)

    async def go():
        a = await L.acquire("host", 1, 7, "chat-a")
        b = await L.acquire("host", 2, 9, "chat-b")          # another window: at the same time
        with pytest.raises(ToolError) as e:
            await L.acquire("host", 1, 7, "chat-b")          # a's window, a still acting
        await L.done(a)
        await L.done(b)
        t[0] += 25                                           # a's lease lapses after its idle time
        c = await L.acquire("host", 1, 7, "chat-b")
        await L.done(c)
        return e.value.code
    assert run(go()) == "window_busy"


def test_release_frees_every_window_of_an_agent():
    L = WindowLeases(wait_s=0.1)

    async def go():
        k = await L.acquire("host", 1, 7, "a")
        await L.done(k)
        assert L.holder("host", 1, 7) == "a"
        await L.release_agent("a")
        return L.holder("host", 1, 7)
    assert run(go()) is None


# ------------------------------------------------------------------ agents on the node
def test_each_agent_has_its_own_memory_link_and_cursor(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    run(c.invoke("list_apps", {"agent": "chat-a"}))
    run(c.invoke("list_apps", {"agent": "chat-b"}))
    names = {a["agent"]: a for a in c.agents()}
    assert {"chat-a", "chat-b"} <= set(names) and names["chat-a"]["cursor"] != names["chat-b"]["cursor"]
    ctx_a, ctx_b = c._ctxs[("host", "chat-a")], c._ctxs[("host", "chat-b")]
    assert ctx_a.mem is not ctx_b.mem and ctx_a.link != ctx_b.link != "main"
    sessions = [a["session"] for t, a in d.calls if t == "start_session"]
    assert ctx_a.label in sessions and ctx_b.label in sessions


def test_a_full_desk_makes_room_by_dropping_the_least_recently_used_idle_helper(tmp_path):
    c, d, _ = make(tmp_path)
    for i in range(6):
        run(c.invoke("list_apps", {"agent": f"h{i}"}))
    run(c.invoke("list_apps", {"agent": "h7"}))
    names = {a["agent"] for a in c.agents()}
    assert "h7" in names and "h0" not in names and len([n for n in names if n.startswith("h")]) == 6


def test_a_desk_where_every_helper_is_acting_refuses_one_more(tmp_path):
    c, d, _ = make(tmp_path)
    for i in range(6):
        run(c.invoke("list_apps", {"agent": f"h{i}"}))

    async def go():
        held = [c._ctxs[("host", f"h{i}")].lock for i in range(6)]
        for lk in held:
            await lk.acquire()
        try:
            await c.invoke("list_apps", {"agent": "h7"})
        finally:
            for lk in held:
                lk.release()
    with pytest.raises(ToolError) as e:
        run(go())
    assert e.value.code == "agents_busy"


def test_an_unknown_desktop_is_named(tmp_path):
    c, d, _ = make(tmp_path)
    with pytest.raises(ToolError) as e:
        run(c.invoke("list_apps", {"desktop": "vm-zz"}))
    assert e.value.code == "unknown_desktop"


def test_old_clouds_get_the_default_agent(tmp_path):
    c, d, _ = make(tmp_path)
    run(c.invoke("list_apps", {}))
    assert list(c._ctxs) == [("host", "default")]


# ------------------------------------------------------------------ the host is background-only
class HostSheet:
    """TextEdit with a Save sheet as cua-driver 0.44 answers on the host: the sheet's elements are in the document window's tree,
    value writes work in the background, the Save button is refused while TextEdit is not the active app (AppKit disables it)."""

    def __init__(self, tmp_path):
        self.c, self.d, _ = make(tmp_path)
        self.c.set_approval(False)
        self.c.mem.targets[("window_id", str(DOC))] = ("com.apple.calculator", "TextEdit")
        self.name, self.open = "Untitled 4", True
        self.sent: list[tuple[str, dict]] = []
        self.d.call = self.call
        self.clip_touched = False

    def state(self):
        els = [{"depth": 1, "element_index": 1, "element_token": "s1:1", "role": "AXTextArea", "value": "hello", "frame": {"x": 0, "y": 60, "w": 400, "h": 300}}]
        if self.open:
            els += [{"depth": 1, "element_index": 47, "element_token": "s1:47", "role": "AXSheet", "label": "save"},
                    {"depth": 2, "element_index": 50, "element_token": "s1:50", "role": "AXTextField", "label": "Save As:", "value": self.name,
                     "frame": {"x": 120, "y": 90, "w": 220, "h": 22}},
                    {"depth": 2, "element_index": 54, "element_token": "s1:54", "role": "AXButton", "label": "Save", "frame": {"x": 300, "y": 190, "w": 60, "h": 22}}]
        return {"pid": 1, "window_id": DOC, "elements": els, "screenshot_scale": 2.0, "window_bounds": {"x": 0, "y": 0}}

    async def call(self, tool, args, timeout):
        self.d.calls.append((tool, args))
        self.sent.append((tool, args))
        fg = args.get("delivery_mode") == "foreground"
        if tool in ("clipboard_read", "clipboard_write"):
            self.clip_touched = True
            return {"ok": True}
        if tool == "list_windows":
            wins = [{"window_id": DOC, "pid": 1, "title": "Untitled 4", "is_on_screen": True, "on_current_space": True,
                     "bounds": {"x": 0, "y": 0, "width": 700, "height": 500}}]
            if self.open:
                wins.append({"window_id": 31300, "pid": 1, "title": "Save", "is_on_screen": True, "on_current_space": True,
                             "bounds": {"x": 150, "y": 30, "width": 390, "height": 218}})
            return {"windows": wins}
        if tool == "get_window_state":
            return self.state()
        if tool == "set_value" and args.get("element_token") == "s1:50" and args.get("window_id") == DOC:
            self.name = args["value"]
            return {"ok": True, "effect": "confirmed"}
        if tool == "click" and args.get("element_token") == "s1:54":
            if not fg:
                return {"status": "refused", "refusal": {"code": "element_disabled", "message": "refusing AXPress: the target reports "
                                                         "AXEnabled=false ... If the app is in the background, which disables"}}
            self.open = False
            return {"ok": True, "effect": "unverifiable"}
        if args.get("scope") == "desktop" or tool == "bring_to_front":
            raise AssertionError(f"the host got a desktop-scope / activation call: {tool} {args}")
        return {"ok": True}


def _host_sheet(tmp_path):
    t = HostSheet(tmp_path)
    run(t.c.invoke("list_windows", {"pid": 1}))
    run(t.c.invoke("get_window_state", {"pid": 1, "window_id": DOC}))
    return t


def test_the_host_names_a_file_in_a_save_sheet_in_the_background(tmp_path):
    t = _host_sheet(tmp_path)
    out = run(t.c.invoke("set_value", {"pid": 1, "window_id": DOC, "element_token": "s1:50", "value": "groceries"}))["result"]
    assert out["ok"] and t.name == "groceries" and "lane" not in out
    assert not any(a.get("delivery_mode") == "foreground" for _, a in t.sent) and "handoff" not in out


def test_save_needs_the_front_and_takes_one_short_hand_off(tmp_path):
    t = _host_sheet(tmp_path)
    out = run(t.c.invoke("click", {"pid": 1, "window_id": DOC, "element_token": "s1:54"}))["result"]
    fg = [a for tl, a in t.sent if tl == "click" and a.get("delivery_mode") == "foreground"]
    assert not t.open and out.get("sheet_closed") is True and len(fg) == 1 and "handoff" in out


def test_save_is_refused_not_forced_when_the_user_is_busy(tmp_path):
    t = _host_sheet(tmp_path)
    t.c.host.idle = lambda: 0.0
    t.c.host.wait_s = 0.2
    with pytest.raises(ToolError) as e:
        run(t.c.invoke("click", {"pid": 1, "window_id": DOC, "element_token": "s1:54"}))
    assert e.value.code == "user_busy" and t.open
    assert not any(a.get("delivery_mode") == "foreground" for _, a in t.sent)


def test_hand_offs_switched_off_mean_the_step_is_refused(tmp_path):
    t = _host_sheet(tmp_path)
    t.c.set_handoff("never")
    with pytest.raises(ToolError) as e:
        run(t.c.invoke("click", {"pid": 1, "window_id": DOC, "element_token": "s1:54"}))
    assert e.value.code == "needs_own_desktop" and t.open


def test_long_text_on_the_host_never_uses_the_clipboard(tmp_path):
    t = _host_sheet(tmp_path)
    t.open = False
    run(t.c.invoke("get_window_state", {"pid": 1, "window_id": DOC}))
    out = run(t.c.invoke("paste_text", {"pid": 1, "window_id": DOC, "element_token": "s1:1", "text": "x" * 500}))["result"]
    assert not t.clip_touched and out["via"] == "type_text"


def test_focus_window_is_not_used_on_the_host(tmp_path):
    t = _host_sheet(tmp_path)
    with pytest.raises(ToolError) as e:
        run(t.c.invoke("focus_window", {"pid": 1, "window_id": DOC}))
    assert e.value.code == "not_on_host"


def test_a_window_on_another_space_takes_background_input_on_the_host(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    c.mem.targets[("window_id", "7")] = ("com.apple.calculator", "Calculator")
    real = d.call

    async def call(tool, args, timeout):
        if tool == "get_window_state":
            d.calls.append((tool, args))
            return {"pid": 1, "window_id": 7, "on_current_space": False, "elements": [
                {"element_index": 1, "element_token": "s1:1", "role": "AXButton", "label": "7", "frame": {"x": 1, "y": 1, "w": 9, "h": 9}}]}
        return await real(tool, args, timeout)
    d.call = call
    st = run(c.invoke("get_window_state", {"pid": 1, "window_id": 7}))["result"]
    assert "off_space" not in st
    out = run(c.invoke("click", {"pid": 1, "window_id": 7, "element_token": "s1:1"}))["result"]
    assert out.get("ok") is not False
    assert not any(t == "bring_to_front" for t, _ in d.calls)


def test_settings_keep_the_handoff_choice(tmp_path):
    from hermes_node.tools.computer import Computer
    c, d, _ = make(tmp_path)
    c.set_handoff("never")
    assert Computer(tmp_path, driver=d).host.mode == "never"
    with pytest.raises(ToolError):
        c.set_handoff("sometimes")


def test_bring_to_front_is_not_used_on_the_host(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    c.mem.targets[("window_id", "2")] = ("com.apple.calculator", "Calculator")
    with pytest.raises(ToolError) as e:
        run(c.invoke("bring_to_front", {"pid": 1, "window_id": 2}))
    assert e.value.code == "not_on_host" and not any(t == "bring_to_front" for t, _ in d.calls)


def test_a_keypad_gets_its_text_as_background_keys(tmp_path):
    """Driver 0.44 refuses type_text where no text field has focus (Calculator); the node presses the keys instead, in the background."""
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    c.mem.targets[("window_id", "2")] = ("com.apple.calculator", "Calculator")
    real = d.call

    async def call(tool, args, timeout):
        if tool == "type_text":
            d.calls.append((tool, args))
            return {"status": "refused", "refusal": {"code": "driver_error", "driver_code": "no_focused_text_input", "message": "x"}}
        return await real(tool, args, timeout)
    d.call = call
    out = run(c.invoke("type_text", {"pid": 1, "window_id": 2, "text": "7*6="}))["result"]
    sent = [(t, a.get("key") or a.get("keys")) for t, a in d.calls if t in ("press_key", "hotkey")]
    assert out["ok"] and out["via"] == "keys" and sent == [("press_key", "7"), ("hotkey", ["shift", "8"]), ("press_key", "6"), ("press_key", "=")]
    assert not any(a.get("delivery_mode") == "foreground" or a.get("scope") == "desktop" for _, a in d.calls)

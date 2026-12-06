"""screen.frame (tools/screen.py): the live screens pane's picture of the whole display (docs/SCREEN-VIEW.md)."""
from __future__ import annotations

import asyncio
import base64
import struct
import zlib

import pytest

from hermes_node.config import Config
from hermes_node.hnp import Dispatcher
from hermes_node.tools import ToolError
from hermes_node.tools.computer.constants import MANIFEST_TOOLS, TOOLS
from hermes_node.tools.screen import ScreenView, image_size


def png(w: int, h: int) -> bytes:
    def chunk(t: bytes, d: bytes) -> bytes:
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    raw = b"".join(b"\x00" + b"\x00\x00\x00" * w for _ in range(h))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


def jpeg_header(w: int, h: int) -> bytes:
    """Enough of a JPEG for image_size (SOI, APP0, SOF0)."""
    app0 = b"\xff\xe0" + struct.pack(">H", 16) + b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
    sof = b"\xff\xc0" + struct.pack(">HBHHB", 11, 8, h, w, 1) + b"\x01\x11\x00"
    return b"\xff\xd8" + app0 + sof + b"\xff\xd9"


def fake_encode(raw: bytes, max_w: int, quality: int) -> bytes:
    w, h = image_size(raw) or (100, 100)
    if w > max_w:
        w, h = max_w, round(h * max_w / w)
    return jpeg_header(w, h)


class FakeDriver:
    def __init__(self, *, desktop=None, cursor=None, agent=None, refuse_desktop=False):
        self.calls: list[tuple[str, dict]] = []
        self.desktop = desktop if desktop is not None else {
            "screen_width": 1512, "screen_height": 982, "scale_factor": 2.0, "screenshot_width": 1280, "screenshot_height": 831,
            "screenshot_png_b64": base64.b64encode(png(1280, 831)).decode()}
        self.cursor = cursor if cursor is not None else {"x": 756, "y": 491}
        self.agent = agent if agent is not None else {"visible": True, "position": {"x": 151.2, "y": 98.2}}
        self.refuse_desktop = refuse_desktop

    def running(self): return True

    async def call(self, tool, args, timeout):
        self.calls.append((tool, dict(args)))
        if tool == "get_desktop_state":
            if self.refuse_desktop:
                return {"refusal": {"code": "driver_error", "message": "tool is outside the capability manifest"}}
            return dict(self.desktop)
        if tool == "get_cursor_position":
            return dict(self.cursor)
        if tool == "get_agent_cursor_state":
            return dict(self.agent)
        raise AssertionError(tool)


class FakeComputer:
    def __init__(self, driver=None):
        self.d = driver

    def live_driver(self):
        return (self.d, "Vixi") if self.d else None


def view(driver=None, os_shot=None) -> ScreenView:
    return ScreenView(FakeComputer(driver), os_capture=lambda: os_shot, encode=fake_encode, clock=lambda: 1700000000.5,
                      platform="darwin")


def test_frame_from_the_running_driver_scales_cursors_into_frame_pixels():
    d = FakeDriver()
    out = asyncio.run(view(d).frame({}))
    assert (out["w"], out["h"], out["screen_w"], out["screen_h"]) == (1280, 831, 1512, 982)
    assert out["cursor"] == {"x": round(756 * 1280 / 1512, 1), "y": round(491 * 831 / 982, 1)}
    assert out["agent_cursor"] == {"x": round(151.2 * 1280 / 1512, 1), "y": round(98.2 * 831 / 982, 1)}
    assert out["at"] == 1700000000500
    assert base64.b64decode(out["data"])[:2] == b"\xff\xd8"
    # the desktop capture uses the driver's implicit session (never the agent's), capped at max_w
    assert d.calls[0] == ("get_desktop_state", {"max_image_dimension": 1280})
    assert ("get_agent_cursor_state", {"session": "Vixi"}) in d.calls


def test_max_w_downscales_and_hidden_agent_cursor_is_null():
    d = FakeDriver(agent={"visible": False, "position": {"x": 1, "y": 1}})
    out = asyncio.run(view(d).frame({"max_w": 640, "quality": 50}))
    assert out["w"] == 640 and out["h"] == round(831 * 640 / 1280)
    assert out["agent_cursor"] is None and out["cursor"]["x"] == round(756 * 640 / 1512, 1)


def test_refused_driver_capture_falls_back_to_the_os_capture():
    d = FakeDriver(refuse_desktop=True)
    out = asyncio.run(view(d, os_shot=png(3024, 1964)).frame({"max_w": 1280}))
    assert (out["w"], out["screen_w"], out["screen_h"]) == (1280, 3024, 1964)
    assert out["cursor"] is None and out["agent_cursor"] is None


def test_no_driver_session_uses_the_os_capture_and_fails_cleanly_without_one():
    out = asyncio.run(view(None, os_shot=png(800, 600)).frame({}))
    assert (out["w"], out["h"]) == (800, 600)
    with pytest.raises(ToolError) as e:
        asyncio.run(view(None, os_shot=None).frame({}))
    assert e.value.code == "capture_failed"


def test_headless_session_is_an_environment_problem(monkeypatch):
    from hermes_node.tools.computer import xplat
    monkeypatch.setattr(xplat, "linux_session", lambda: "none")
    v = ScreenView(FakeComputer(FakeDriver()), os_capture=lambda: png(10, 10), encode=fake_encode, platform="linux")
    with pytest.raises(ToolError) as e:
        asyncio.run(v.frame({}))
    assert e.value.code == "environment_problem"


def test_manifest_lists_the_capture_tools_but_the_agent_cannot_name_them():
    for t in ("get_desktop_state", "get_cursor_position", "get_agent_cursor_state"):
        assert t in MANIFEST_TOOLS and t not in TOOLS


def _dispatcher(tmp_path, live_view=True):
    cfg = Config(home=tmp_path, use_keychain=False, live_view=live_view)

    async def notify(m, p): pass

    disp = Dispatcher(cfg, notify)
    disp.screen = view(FakeDriver())
    disp.computer_ready = True
    return disp


def test_dispatch_cap_and_live_view_switch(tmp_path):
    disp = _dispatcher(tmp_path)
    assert "screen.view" in disp.caps()
    res = asyncio.run(disp.invoke({"call_id": "c1", "tool": "screen.frame", "args": {"max_w": 640}}))
    assert res["ok"] and res["result"]["w"] == 640
    disp.cfg.live_view = False
    assert "screen.view" not in disp.caps()
    res = asyncio.run(disp.invoke({"call_id": "c2", "tool": "screen.frame", "args": {}}))
    assert not res["ok"] and res["result"]["error"]["code"] == "screen_view_off"
    disp.cfg.live_view, disp.computer_ready = True, False
    assert "screen.view" not in disp.caps()


def test_live_view_setting_is_reloaded(tmp_path):
    cfg = Config(home=tmp_path, use_keychain=False)
    cfg.save()
    other = Config.load(tmp_path)
    other.live_view = False
    other.save()
    assert cfg.live_view is True and cfg.refresh() is True and cfg.live_view is False


class StoppedDriver(FakeDriver):
    """A driver that is not running until started (the computer-use session is idle)."""

    def __init__(self):
        super().__init__()
        self.up, self.starts, self.stops = False, 0, 0

    def running(self): return self.up

    async def start(self, manifest_path):
        self.up, self.starts = True, self.starts + 1
        assert manifest_path.read_text()

    async def stop(self):
        self.up, self.stops = False, self.stops + 1


class IdleComputer:
    def __init__(self, tmp_path, driver, apps=("com.apple.TextEdit",)):
        import types
        self.driver, self.home, self._lock = driver, tmp_path, asyncio.Lock()
        self.state = types.SimpleNamespace(apps=list(apps), stopped=False, session=None)

    def live_driver(self):
        return None


def test_view_driver_starts_for_frames_and_stops_when_idle(tmp_path, monkeypatch):
    import hermes_node.tools.screen as screen
    monkeypatch.setattr(screen, "VIEW_IDLE_S", 0.05)
    d = StoppedDriver()
    v = ScreenView(IdleComputer(tmp_path, d), os_capture=lambda: None, encode=fake_encode, platform="darwin")

    async def go():
        out = await v.frame({})
        assert out["cursor"] is not None and d.starts == 1 and d.up
        assert not any(c[0] == "get_agent_cursor_state" for c in d.calls)   # no agent session: no agent cursor asked
        await asyncio.sleep(1.3)
        assert d.stops == 1 and not d.up
    asyncio.run(go())


def test_view_driver_is_left_to_the_agent_session_and_never_started_when_stopped(tmp_path, monkeypatch):
    import hermes_node.tools.screen as screen
    monkeypatch.setattr(screen, "VIEW_IDLE_S", 0.05)
    d = StoppedDriver()
    c = IdleComputer(tmp_path, d)
    v = ScreenView(c, os_capture=lambda: None, encode=fake_encode, platform="darwin")

    async def go():
        await v.frame({})
        c.state.session = "Vixi"            # the agent started computer use on the view's driver
        await asyncio.sleep(1.3)
        assert d.stops == 0 and d.up
    asyncio.run(go())
    d2 = StoppedDriver()
    c2 = IdleComputer(tmp_path, d2, apps=())
    c2.state.stopped = True                 # the user pressed Stop on computer use
    v2 = ScreenView(c2, os_capture=lambda: png(800, 600), encode=fake_encode, platform="darwin")
    out = asyncio.run(v2.frame({}))
    assert d2.starts == 0 and out["cursor"] is None


def test_screen_view_cap_needs_screen_recording_only(tmp_path):
    disp = _dispatcher(tmp_path)
    disp.computer_ready = False
    assert "screen.view" not in disp.caps()
    disp.screen_ready = True                 # driver installed + Screen Recording, no Accessibility / allowed app
    assert "screen.view" in disp.caps() and "computer_use" not in disp.caps()


def test_several_agents_on_the_host_each_get_a_cursor_hidden_and_vm_ones_left_out():
    class Multi(FakeComputer):
        def now(self):
            return {"agents": [
                {"desktop": "host", "session": "Vixi", "verb": "Clicking", "app": "com.apple.mail", "x": 151.2, "y": 98.2, "busy": True, "cursor_visible": True},
                {"desktop": "host", "session": "Vixi 2", "verb": "Typing", "x": 756, "y": 491, "busy": True, "cursor_visible": True},
                {"desktop": "host", "session": "Vixi 3", "verb": "Scrolling", "x": 10, "y": 10, "busy": True, "cursor_visible": False},
                {"desktop": "vm-main", "session": "Vixi 4", "verb": "Typing", "x": 10, "y": 10, "busy": True, "cursor_visible": True},
                {"desktop": "host", "session": "Vixi 5", "verb": "Looking", "x": None, "y": None, "busy": True}]}
    v = ScreenView(Multi(FakeDriver()), os_capture=lambda: None, encode=fake_encode, clock=lambda: 1.0, platform="darwin")
    out = asyncio.run(v.frame({}))
    assert [(a["label"], a["verb"], a["busy"]) for a in out["agents"]] == [("Vixi", "Clicking", True), ("Vixi 2", "Typing", True)]
    assert out["agents"][0]["x"] == round(151.2 * 1280 / 1512, 1)
    assert out["agent_cursor"] is None          # the per-agent list replaces the single cursor


def test_a_broken_activity_feed_never_fails_a_frame():
    class Broken(FakeComputer):
        def now(self):
            raise RuntimeError("boom")
    out = asyncio.run(ScreenView(Broken(FakeDriver()), os_capture=lambda: None, encode=fake_encode, platform="darwin").frame({}))
    assert out["agents"] == [] and out["agent_cursor"] is not None


def test_viewers_at_the_same_moment_share_one_capture():
    class SlowDriver(FakeDriver):
        async def call(self, tool, args, timeout_s):
            if tool == "get_desktop_state":
                await asyncio.sleep(0.05)
            return await super().call(tool, args, timeout_s)

    d = SlowDriver()
    v = view(d)

    async def go():
        a, b, c = await asyncio.gather(v.frame({}), v.frame({}), v.frame({}))
        assert a is b is c
        assert sum(1 for t in d.calls if t[0] == "get_desktop_state") == 1
        assert await v.frame({}) is a                    # within the 300 ms frame cache
        assert sum(1 for t in d.calls if t[0] == "get_desktop_state") == 1
        await asyncio.sleep(0.35)
        await v.frame({})                                # a later viewer gets a new picture
        assert sum(1 for t in d.calls if t[0] == "get_desktop_state") == 2
    asyncio.run(go())


def test_viewing_is_recorded_without_frames_and_ends_after_the_quiet_window(caplog):
    """S3 (md-sec): the node knows when its screen is watched (local status `screen_viewing`, the desktop tray) and logs the
    start and end of a viewing, never frame data."""
    import logging
    from hermes_node.tools import screen as sm
    t = [1000.0]
    v = ScreenView(FakeComputer(None), os_capture=lambda: png(64, 48), encode=fake_encode, clock=lambda: t[0], platform="darwin")
    assert v.viewing() == {"active": False, "viewer": None, "since": None, "last_frame_at": None}

    async def go():
        with caplog.at_level(logging.INFO, logger="hermes_node.screen"):
            out = await v.frame({"viewer": "Phone"})
            st = v.viewing()
            assert st == {"active": True, "viewer": "Phone", "since": 1000.0, "last_frame_at": 1000.0}
            t[0] += 4
            await v.frame({"max_w": 640})                 # no viewer name sent: "Vixi"
            assert v.viewing()["active"] and v.viewing()["since"] == 1000.0 and v.viewing()["viewer"] == "Vixi"
            t[0] += sm.VIEWING_ACTIVE_S + 1
            assert v.viewing()["active"] is False and v.viewing()["last_frame_at"] == 1004.0
            await asyncio.sleep(1.1)                      # the watcher notices the quiet window and logs the end
            if v._view_watch:
                v._view_watch.cancel()
            return out
        return None
    out = asyncio.run(go())
    text = caplog.text
    assert "being viewed" in text and "viewing stopped" in text
    assert out["data"] not in text and "data" not in text.lower().replace("metadata", "")


def test_status_reports_screen_viewing_and_secret_store(tmp_path):
    from hermes_node.local_api import LocalApi, LocalApprovals
    from hermes_node.tools.computer import Computer

    class D:
        screen = ScreenView(FakeComputer(None), os_capture=lambda: png(8, 8), encode=fake_encode, clock=lambda: 5.0, platform="darwin")
    api = LocalApi(tmp_path, Computer(tmp_path), LocalApprovals())
    api.dispatcher = D()

    async def go():
        await D.screen.frame({})
        st = await api.handle({"op": "status", "fresh": False})
        if D.screen._view_watch:
            D.screen._view_watch.cancel()
        return st
    st = asyncio.run(go())
    assert st["screen_viewing"]["active"] is True and st["screen_viewing"]["viewer"] == "Vixi"
    assert set(st["secret_store"]) == {"store", "warning"}

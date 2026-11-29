"""Safari gaps closed by lane safari-chrome-gaps (docs/BROWSER-PARITY.md): a real wheel, full-page screenshots, hover, tab groups.

Everything runs against fakes (osascript, screencapture, sips, the posted pointer events): nothing here ever touches the real Safari
(the owner's GUI-safety rule). The one live thing is `sips` on synthetic images in a temp dir (the stitch test)."""

import base64
import json
import re
import shutil
import struct
import subprocess
import sys
import zlib
from pathlib import Path

import pytest

from hermes_node.tools import ToolError
from hermes_node.tools import image_stitch as st
from hermes_node.tools import safari as sf
from hermes_node.tools import safari_input as si

from test_safari import ShotMac, _nosleep, clock  # noqa: F401  (clock is a fixture)


class FakePointer:
    """Stands in for safari_input.RealInput: what Safari does with a posted wheel is chosen by `mode`."""

    def __init__(self, mac, mode="works"):
        self.mac, self.mode, self.wheels, self.moves = mac, mode, [], []
        self.have_pid = True

    def pid(self):
        return 4242 if self.have_pid else None

    def wheel(self, pid, window_id, x, y, dx, dy):
        self.wheels.append((pid, window_id, x, y, dx, dy))
        if self.mode == "works":
            self.mac.scroll_y = max(0, min(self.mac.max_y, self.mac.scroll_y + dy))
        elif self.mode == "inverted":
            self.mac.scroll_y = max(0, min(self.mac.max_y, self.mac.scroll_y - dy))
        elif self.mode == "page_handles":
            self.mac.wheel_n += 1
        return True

    def move(self, pid, window_id, x, y):
        self.moves.append((pid, window_id, x, y))
        return True


class ScrollMac(ShotMac):
    """ShotMac whose page scrolls: the page agent's `scroll` moves `scroll_y`, a posted wheel moves it too (FakePointer)."""

    def __init__(self):
        super().__init__()
        self.scroll_y, self.max_y, self.ch = 0, 4000, 740
        self.wheel_n = 0
        self.agent_scrolls: list[dict] = []
        self.hover_result = {"hovered": True, "x": 300, "y": 200, "popups": []}
        self.scroll_events = []

    def _pos(self):
        y = round(self.scroll_y)
        return {"scroll_y": y, "scroll_x": 0, "scroll_height": self.max_y + self.ch, "client_height": self.ch, "client_width": 1200,
                "at_top": y <= 0, "at_bottom": y >= self.max_y, "at_left": True, "at_right": True, "target": "window"}

    def js(self, loc, code):
        if "__vixiWheel" in code and "addEventListener" in code:
            return "1"
        if code == "JSON.stringify(window.__vixiWheel||null)":
            return json.dumps({"n": self.wheel_n, "p": 0})
        if code == sf.FP_STATE_JS or "window.scrollTo({top:" in code:
            m = re.search(r"top:(\d+),left:(\d+)", code)
            if m:
                self.scroll_y = min(int(m.group(1)), self.max_y)
            return json.dumps({"x": 0, "y": self.scroll_y, "h": self.max_y + self.ch, "vh": self.ch})
        if 'w.__hermesAgent["scroll"]' in code:
            args = json.loads(json.loads(re.search(r'\["scroll"\]\((.*?)\);function pack', code).group(1)))
            self.agent_scrolls.append(args)
            if args.get("amount") and args.get("direction") in ("down", "up"):      # like the real agent: ticks of 100 px
                args = {**args, "dy": args["amount"] * 100 * (1 if args["direction"] == "down" else -1), "direction": None}
                self.agent_scrolls[-1] = args
            if args.get("dy"):
                self.scroll_y = max(0, min(self.max_y, self.scroll_y + args["dy"]))
            elif args.get("direction") == "down":
                self.scroll_y = min(self.max_y, self.scroll_y + self.ch * 0.85)
            elif args.get("direction") == "bottom":
                self.scroll_y = self.max_y
            return json.dumps({"r": json.dumps({**self._pos(), "moved": True}), "m": {"u": "https://mail.google.com/", "t": "Inbox"}})
        if 'w.__hermesAgent["hover"]' in code:
            return json.dumps({"r": json.dumps(self.hover_result), "m": {}})
        return super().js(loc, code)


def make(mac, clock, **kw):
    pointer = kw.pop("pointer", None) or FakePointer(mac)
    kw.setdefault("idle", lambda: 99.0)
    kw.setdefault("front", lambda: (None, None))
    b = sf.SafariBrowser(runner=mac, page_js="window.__hermesAgent={};", hooks_js_src="window.__vixiHooks={};",
                         overlay_js_src="window.__vixiOverlay={};", sleep=_nosleep, clock=clock, keeper=False, pointer=pointer, **kw)
    return b, pointer


@pytest.fixture
def smac():
    return ScrollMac()


# ------------------------------------------------------------------ (1) scroll
async def test_scroll_uses_a_real_wheel_posted_to_safari_and_measures_it(smac, clock):
    b, ptr = make(smac, clock)
    r = await b.invoke("scroll", {"tab": "111:1", "x": 300, "y": 200, "amount": 3, "direction": "down"})
    assert r["wheel"] == "real" and r["trusted"] is True and r["scroll_y"] == 300 and r["moved"] is True
    pid, win, sx, sy, dx, dy = ptr.wheels[0]
    assert (pid, win, dx, dy) == (4242, 111, 0, 300)                  # to Safari's pid and the tab's window (its CGWindowID)
    assert (sx, sy) == (300, 200 + 60)                                  # screen point = window origin + toolbar (800 - 740) + viewport y
    assert not [s for s in smac.agent_scrolls if s.get("dy")]           # the page agent never had to scroll
    assert smac.windows[111]["cur"] == 1                                # nothing was switched or activated
    assert not [c for c in smac.calls if c[0] == "osascript" and c[4] == sf.JXA_ACTIVATE]


async def test_scroll_direction_without_amount_is_a_page_step_at_the_centre(smac, clock):
    b, ptr = make(smac, clock)
    r = await b.invoke("scroll", {"tab": "111:1", "direction": "down"})
    assert r["wheel"] == "real" and r["scroll_y"] == round(740 * 0.85)
    assert ptr.wheels[0][2:4] == (600, 370 + 60)                        # the middle of the viewport


async def test_a_wheel_that_does_nothing_falls_back_to_the_page_agent_with_wheel_events(smac, clock):
    b, ptr = make(smac, clock, pointer=None)
    ptr = b.pointer = FakePointer(smac, "ignored")                      # no Accessibility permission: the event is dropped silently
    r = await b.invoke("scroll", {"tab": "111:1", "direction": "down", "amount": 2})
    assert ptr.wheels and r["wheel"] == "synthetic" and r["trusted"] is False and r["scroll_y"] == 200
    real = [s for s in smac.agent_scrolls if s.get("dy") == 200]
    assert real and real[0]["wheel_events"] is True                     # the agent dispatches the WheelEvent for maps / virtual lists


async def test_a_wheel_in_the_wrong_direction_is_undone_then_the_agent_scrolls(smac, clock):
    b, _ = make(smac, clock)
    b.pointer = FakePointer(smac, "inverted")
    smac.scroll_y = 1000
    r = await b.invoke("scroll", {"tab": "111:1", "dy": 300})
    assert r["wheel"] == "synthetic" and r["scroll_y"] == 1300          # back to 1000 (undo), then +300 once


async def test_a_page_that_handles_the_wheel_itself_is_not_scrolled_twice(smac, clock):
    b, _ = make(smac, clock)
    b.pointer = FakePointer(smac, "page_handles")                       # a map: the wheel arrives, scrollTop never changes
    r = await b.invoke("scroll", {"tab": "111:1", "x": 400, "y": 300, "dy": 120})
    assert r["wheel"] == "real" and r["moved"] is False and r["wheel_received"] is True
    assert not [s for s in smac.agent_scrolls if s.get("dy")]


async def test_scroll_at_the_end_of_the_page_does_not_post_anything(smac, clock):
    b, ptr = make(smac, clock)
    smac.scroll_y = smac.max_y
    r = await b.invoke("scroll", {"tab": "111:1", "direction": "down", "amount": 1})
    assert r["moved"] is False and r["at_bottom"] is True and ptr.wheels == []


@pytest.mark.parametrize("args", [{"direction": "bottom"}, {"direction": "top"}, {"ref": "e5"}, {"ref": "f2:e5", "direction": "down"}])
async def test_positions_and_refs_go_through_the_page_agent_not_the_wheel(smac, clock, args):
    b, ptr = make(smac, clock)
    r = await b.invoke("scroll", {"tab": "111:1", **args})
    assert ptr.wheels == [] and r["wheel"] == "synthetic"


async def test_only_safaris_front_window_gets_a_wheel(smac, clock):
    smac.windows[222] = {"tabs": [["https://a.com/", "A"]], "cur": 1}      # JXA_TABS names 111 as the focused window
    b, ptr = make(smac, clock)
    r = await b.invoke("scroll", {"tab": "222:1", "direction": "down"})
    assert ptr.wheels == [] and r["wheel"] == "synthetic"


async def test_a_background_tab_or_no_safari_pid_never_gets_a_wheel(smac, clock):
    b, ptr = make(smac, clock)
    await b.invoke("scroll", {"tab": "111:2", "direction": "down"})   # tab 2 is behind tab 1: Safari draws only the selected one
    assert ptr.wheels == []
    ptr.have_pid = False
    await b.invoke("scroll", {"tab": "111:1", "direction": "down"})
    assert ptr.wheels == []


def test_wheel_plan():
    plan = sf.SafariBrowser._wheel_plan
    assert plan({"direction": "up", "amount": 2}) == {"dx": 0.0, "dy": -200.0, "page": False}
    assert plan({"direction": "left"})["axis"] == "x" and plan({"direction": "left"})["sign"] == -1
    assert plan({"dx": 50, "dy": -20}) == {"dx": 50.0, "dy": -20.0, "page": False}
    assert plan({"ref": "e1"}) is None and plan({"direction": "bottom"}) is None and plan({"ref": "e1", "dy": 10}) is not None


def test_real_input_never_posts_under_pytest():
    assert si.RealInput().pid() is None


def test_wheel_event_creation_smoke():
    """CoreGraphics event objects are created (not posted) with the target window and the sign convention set."""
    if sys.platform != "darwin" or not si.available():
        pytest.skip("macOS only")
    ev = si.make_wheel(100, 200, 0, 300, 777)      # scroll down 300 px
    assert ev
    cg = si._lib()
    assert cg.CGEventGetIntegerValueField(ev, 96) == -300     # kCGScrollWheelEventPointDeltaAxis1: CoreGraphics counts up as positive
    loc = cg.CGEventGetLocation(ev)
    assert (loc.x, loc.y) == (100.0, 200.0)
    si.release(ev)
    mv = si.make_move(10, 20, 555)
    assert mv and cg.CGEventGetIntegerValueField(mv, si._F_WINDOW_UNDER_POINTER) == 555
    si.release(mv)


# ------------------------------------------------------------------ (3) hover
async def test_hover_without_a_real_pointer_says_css_only(smac, clock):
    b, ptr = make(smac, clock)         # Safari is not the front app (front() = None)
    r = await b.invoke("hover", {"tab": "111:1", "selector": "#menu", "duration_ms": 0})
    assert r["hover_css_only"] is True and r["hover_real"] is False and "not the app in front" in r["hover_why"]
    assert "click the menu's trigger" in r["hint"] and ptr.moves == []


async def test_hover_moves_the_real_pointer_only_when_safari_is_front_and_the_user_is_idle(smac, clock):
    b, ptr = make(smac, clock, front=lambda: (4242, "com.apple.Safari"))
    r = await b.invoke("hover", {"tab": "111:1", "selector": "#menu", "duration_ms": 0})
    assert r["hover_real"] is True and "hover_css_only" not in r and ptr.moves == [(4242, 111, 300, 200 + 60)]
    b2, ptr2 = make(smac, clock, front=lambda: (4242, "com.apple.Safari"), idle=lambda: 0.2)    # the user is typing
    r2 = await b2.invoke("hover", {"tab": "111:1", "selector": "#menu", "duration_ms": 0})
    assert r2["hover_css_only"] is True and "using the Mac" in r2["hover_why"] and ptr2.moves == []
    b3, ptr3 = make(smac, clock, front=lambda: (999, "com.other"))                                 # another app is in front
    assert (await b3.invoke("hover", {"tab": "111:1", "selector": "#menu", "duration_ms": 0}))["hover_css_only"] is True
    assert ptr3.moves == []


# ------------------------------------------------------------------ (4) groups
async def test_tabs_report_vixi_groups_and_the_group_window(smac, clock):
    b, _ = make(smac, clock)
    await b.invoke("open", {"url": "https://example.com/a"})
    r = await b.invoke("tabs", {})
    rows = {t["tab"]: t for t in r["tabs"]}
    assert rows["111:3"]["group"] == "Vixi" and rows["111:3"]["hermes"] is True and rows["111:1"]["group"] is None
    assert r["groups"] == [{"name": "Vixi", "tabs": ["111:3"]}]


async def test_open_with_group_uses_a_window_of_its_own_and_window_new_is_the_vixi_group(smac, clock, monkeypatch):
    b, _ = make(smac, clock)
    orig = smac.osa

    def osa(argv):
        script = argv[4]
        a = json.loads(argv[5]) if len(argv) > 5 else None
        if script == sf.JXA_WINDOW_NEW:
            smac.windows[222] = {"tabs": [[a.get("url") or "about:blank", "New"]], "cur": 1}
            return 0, json.dumps({"window": "222", "tab": "222:1"}), ""
        return orig(argv)
    monkeypatch.setattr(smac, "osa", osa)
    r = await b.invoke("open", {"url": "https://example.com/r", "group": "Research"})
    assert r["window"] == "222" and r["group"] == "Research" and r["new_window"] is True
    t = await b.invoke("tabs", {})
    g = {x["name"]: x for x in t["groups"]}
    assert g["Research"]["window"] == "222" and g["Research"]["tabs"] == ["222:1"]
    assert b.session.group_windows == {"Research": "222"}
    # a second tab in the same group goes to that window (JXA_OPEN with window=222), not a new one
    smac.windows[222]["tabs"].append(["x", "x"])
    seen = []
    orig2 = smac.osa

    def osa2(argv):
        if argv[4] == sf.JXA_OPEN:
            seen.append(json.loads(argv[5])["window"])
            smac.windows[222]["tabs"].append(["https://example.com/2", "L"])
            return 0, json.dumps({"tab": f"222:{len(smac.windows[222]['tabs'])}", "window": "222"}), ""
        return orig2(argv)
    monkeypatch.setattr(smac, "osa", osa2)
    await b.invoke("open", {"url": "https://example.com/2", "group": "Research"})
    assert seen == ["222"]
    # the user closes the window: the group's window is forgotten
    del smac.windows[222]
    t = await b.invoke("tabs", {})
    assert "Research" not in b.session.group_windows


async def test_tab_action_group_labels_vixi_tabs_only(smac, clock):
    b, _ = make(smac, clock)
    await b.invoke("open", {"url": "https://example.com/a"})
    r = await b.invoke("tab_action", {"tab": "111:3", "action": "group", "title": "Shopping", "color": "blue"})
    assert r["group"] == "Shopping" and r["emulated"] is True and r["color"] == "blue"
    t = await b.invoke("tabs", {})
    assert {x["name"]: x for x in t["groups"]}["Shopping"] == {"name": "Shopping", "tabs": ["111:3"], "color": "blue"}
    with pytest.raises(ToolError) as e:
        await b.invoke("tab_action", {"tab": "111:1", "action": "group", "title": "x"})    # the user's own tab
    assert e.value.code == "not_allowed"
    r = await b.invoke("tab_action", {"tab": "111:3", "action": "ungroup"})
    assert r["group"] is None
    assert [x for x in (await b.invoke("tabs", {}))["tabs"] if x["tab"] == "111:3"][0]["group"] is None


# ------------------------------------------------------------------ (2) full page
def test_plan_crops_keeps_consecutive_rows_and_clips_the_clamped_last_slice():
    # viewport 740, page 2000: scrolls 0, 740, 1260 (the last one is clamped at 2000 - 740)
    assert st.plan_crops([0, 740, 1260], 740, 2000) == [(0.0, 740), (0.0, 740), (220.0, 520)]
    assert sum(h for _o, h in st.plan_crops([0, 740, 1260], 740, 2000)) == 2000
    assert st.plan_crops([0, 0], 740, 1000) == [(0.0, 740), (0.0, 0.0)]      # a slice that did not move adds nothing


def _bmp(w, h, rows, top_down=True, bpp=24):
    stride = ((w * bpp + 31) // 32) * 4
    body = b"".join((bytes(r) + b"\0" * (stride - len(r))) for r in (rows if top_down else rows[::-1]))
    head = b"BM" + struct.pack("<IHHI", 54 + len(body), 0, 0, 54) + struct.pack("<IiiHHIIiiII", 40, w, -h if top_down else h, 1, bpp, 0, len(body), 0, 0, 0, 0)
    return head + body


@pytest.mark.parametrize("top_down", [True, False])
def test_stitch_bmps_concatenates_rows(tmp_path, top_down):
    a = [[1, 2, 3] * 2, [4, 5, 6] * 2]          # 2 px wide, 2 rows
    b = [[7, 8, 9] * 2]
    (tmp_path / "a.bmp").write_bytes(_bmp(2, 2, a, top_down))
    (tmp_path / "b.bmp").write_bytes(_bmp(2, 1, b, top_down))
    w, h = st.stitch_bmps([tmp_path / "a.bmp", tmp_path / "b.bmp"], tmp_path / "o.bmp")
    assert (w, h) == (2, 3)
    data = (tmp_path / "o.bmp").read_bytes()
    off = struct.unpack_from("<I", data, 10)[0]
    assert struct.unpack_from("<i", data, 22)[0] == (-3 if top_down else 3)
    stride = 8
    rows = [data[off + i * stride: off + i * stride + 6] for i in range(3)]
    expect = [bytes(r) for r in a + b]
    assert rows == (expect if top_down else expect[::-1])
    assert struct.unpack_from("<I", data, 2)[0] == len(data)


def test_stitch_rejects_mismatched_slices(tmp_path):
    (tmp_path / "a.bmp").write_bytes(_bmp(2, 1, [[0] * 6]))
    (tmp_path / "b.bmp").write_bytes(_bmp(3, 1, [[0] * 9]))
    with pytest.raises(st.StitchError):
        st.stitch_bmps([tmp_path / "a.bmp", tmp_path / "b.bmp"], tmp_path / "o.bmp")
    with pytest.raises(st.StitchError):
        st.stitch_bmps([], tmp_path / "o.bmp")


class FullMac(ScrollMac):
    """ScrollMac that also plays sips/screencapture on synthetic data: each capture is a 2400 x 1600 'window' (2x of 1200 x 800), the
    page area starts 120 px down; every sips crop writes a real BMP whose rows are filled with the slice's page position."""

    def __init__(self):
        super().__init__()
        self.max_y = 1500
        self.page_px = {}          # bmp path -> (rows, scroll)
        self.fail_bmp = False

    async def __call__(self, argv, timeout):
        if argv[0] == "screencapture":
            Path(argv[-1]).write_bytes(b"PNG:%d" % self.scroll_y)
            self.calls.append(argv)
            self.shots.append(argv)
            return 0, "", ""
        if argv[0] == "sips" and "-c" in argv and "bmp" in argv:
            self.calls.append(argv)
            src = Path(argv[argv.index("--out") - 1])
            sy = int(src.read_bytes().split(b":")[1])
            h = int(argv[argv.index("-c") + 1])
            w = int(argv[argv.index("-c") + 2])
            top = int(argv[argv.index("--cropOffset") + 1])
            rows = [[(sy + (top - 120 + i) // 2) % 251] * 3 * w for i in range(h)]     # the value = the page row (css px) of this pixel row
            data = b"JUNK" if self.fail_bmp else _bmp(w, h, rows)
            Path(argv[argv.index("--out") + 1]).write_bytes(data)
            return 0, "", ""
        if argv[0] == "sips" and "--resampleWidth" in argv:
            self.calls.append(argv)
            self.final_args = argv
            Path(argv[argv.index("--out") + 1]).write_bytes(b"JPEG" * 100)
            return 0, "", ""
        return await super().__call__(argv, timeout)


async def test_full_page_scrolls_stitches_and_restores_the_scroll_position(clock):
    mac = FullMac()
    mac.scroll_y = 300                                      # where the user was
    b, _ = make(mac, clock)
    r = await b.invoke("screenshot", {"tab": "111:1", "full_page": True})
    assert r["full_page"] is True and r["mime"] == "image/jpeg" and r["data"] and r["scroll_restored"] is True
    # page = 1500 + 740 = 2240 css px, viewport 740: screens at 0, 740, 1480 and the clamped last one (scrollY 1500, 20 css px new)
    assert r["page_height"] == 2240 and r["slice_count"] == 4 and "truncated" not in r
    assert mac.scroll_y == 300                              # put back
    assert all("-l" in c and c[c.index("-l") + 1] == "111" for c in mac.shots) and len(mac.shots) == 4
    assert mac.windows[111]["cur"] == 1 and not [c for c in mac.calls if c[0] == "osascript" and c[4] == sf.JXA_ACTIVATE]
    crops = [c for c in mac.calls if c[0] == "sips" and "-c" in c]
    assert [int(c[c.index("-c") + 1]) for c in crops] == [1480, 1480, 1480, 40]          # device px (2x), the toolbar is cut off
    assert [int(c[c.index("--cropOffset") + 1]) for c in crops] == [120, 120, 120, 120 + 1440]   # the last one skips the rows already kept
    assert "--resampleWidth" in mac.final_args and mac.final_args[mac.final_args.index("--resampleWidth") + 1] == "1280"


async def test_full_page_slice_rows_cover_the_page_exactly_once(clock, monkeypatch):
    mac = FullMac()
    b, _ = make(mac, clock)
    kept = {}
    real = st.stitch_bmps

    def spy(parts, out):
        kept["parts"] = [p.read_bytes() for p in parts]
        return real(parts, out)
    monkeypatch.setattr(st, "stitch_bmps", spy)
    await b.invoke("screenshot", {"tab": "111:1", "full_page": True})
    heights = [abs(struct.unpack_from("<i", p, 22)[0]) for p in kept["parts"]]
    assert heights == [1480, 1480, 1480, 40] and sum(heights) == 2240 * 2


async def test_full_page_on_a_page_that_fits_is_the_ordinary_screenshot(clock):
    mac = FullMac()
    mac.max_y = 0
    b, _ = make(mac, clock)
    r = await b.invoke("screenshot", {"tab": "111:1", "full_page": True})
    assert "full_page" not in r and "fits one screen" in r["note"]


async def test_full_page_is_capped_at_16000_px_and_says_so(clock):
    mac = FullMac()
    mac.max_y = 60000
    b, _ = make(mac, clock)
    r = await b.invoke("screenshot", {"tab": "111:1", "full_page": True})
    assert r["truncated"] is True and r["page_height"] <= sf.FULL_PAGE_MAX_CSS and "16000" in r["note"]
    assert mac.scroll_y == 0


async def test_full_page_refuses_a_background_tab_and_never_switches(clock):
    mac = FullMac()
    b, _ = make(mac, clock)
    with pytest.raises(ToolError) as e:
        await b.invoke("screenshot", {"tab": "111:2", "full_page": True})
    assert e.value.code == "background_tab" and mac.shots == [] and mac.windows[111]["cur"] == 1


async def test_full_page_falls_back_to_numbered_slices_when_they_cannot_be_joined(clock):
    mac = FullMac()
    mac.fail_bmp = True
    b, _ = make(mac, clock)
    r = await b.invoke("screenshot", {"tab": "111:1", "full_page": True})
    assert "data" not in r and r["slice_count"] == len(r["slices"]) >= 2 and r["slices"][0]["index"] == 1 and "could not be joined" in r["slices_note"]


@pytest.mark.skipif(sys.platform != "darwin" or not shutil.which("sips"), reason="needs macOS sips")
def test_stitch_with_the_real_sips(tmp_path):
    """sips really writes the BMP that image_stitch joins, and reads the joined file back: no Pillow involved."""
    def png(w, h, v):
        raw = b"".join(b"\x00" + bytes([v, y % 256, 9] * w) for y in range(h))
        def ch(t, d):
            c = struct.pack(">I", len(d)) + t + d
            return c + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
        return b"\x89PNG\r\n\x1a\n" + ch(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + ch(b"IDAT", zlib.compress(raw)) + ch(b"IEND", b"")
    parts = []
    for i, v in enumerate((10, 20, 30)):
        (tmp_path / f"s{i}.png").write_bytes(png(120, 80, v))
        out = tmp_path / f"p{i}.bmp"
        subprocess.run(["sips", "-s", "format", "bmp", "-c", "60", "100", "--cropOffset", "10", "5", str(tmp_path / f"s{i}.png"), "--out", str(out)],
                       check=True, capture_output=True)
        parts.append(out)
    w, h = st.stitch_bmps(parts, tmp_path / "full.bmp")
    assert (w, h) == (100, 180)
    jpg = tmp_path / "full.jpg"
    subprocess.run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "60", "--resampleWidth", "50", str(tmp_path / "full.bmp"), "--out", str(jpg)],
                   check=True, capture_output=True)
    info = subprocess.run(["sips", "-g", "pixelWidth", "-g", "pixelHeight", str(jpg)], capture_output=True, text=True).stdout
    assert "pixelWidth: 50" in info and "pixelHeight: 90" in info

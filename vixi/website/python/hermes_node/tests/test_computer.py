"""computer.* tool: manifest, permissions, allowed apps, approvals, secret fields, stop, local API, capability."""

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest

from hermes_node.config import Config
from hermes_node.hnp import Dispatcher
from hermes_node.local_api import LocalApi, LocalApprovals
from hermes_node.tools import ToolError
from hermes_node.tools.computer import Computer, manifest_text, valid_bundle_id, describe
from hermes_node.tools.computer.guard import is_risky

PERMS_OK = {"accessibility": True, "screen_recording": True}


class FakeDriver:
    def __init__(self, perms=None):
        self.perms = dict(perms or PERMS_OK)
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.up = False
        self.perm_calls: list[bool] = []
        self.starts = 0
        self.manifest: str | None = None
        self.window = {"elements": [{"element_index": 1, "role": "AXButton", "label": "5"},
                                    {"element_index": 2, "role": "AXSecureTextField", "label": "Password"},
                                    {"element_index": 3, "role": "AXTextField", "label": "Name", "focused": True}],
                       "screenshot": "A" * 5000}

    def running(self): return self.up
    async def start(self, manifest_path: Path):
        self.up = True; self.starts += 1; self.manifest = manifest_path.read_text()
    async def stop(self): self.up = False
    async def permissions(self, fresh=False):
        self.perm_calls.append(fresh)
        return self.perms
    def forget_permissions(self): pass
    async def call(self, tool, args, timeout):
        self.calls.append((tool, args))
        if tool == "list_windows" and getattr(self, "windows", None) is not None:
            return {"windows": [dict(w) for w in self.windows]}
        return self.window if tool == "get_window_state" else {"ok": True}


def make(tmp_path, driver=None, allow=True, apps=("com.apple.calculator",)):
    d = driver or FakeDriver()
    asked: list[str] = []

    async def approval(summary, kind, t):
        asked.append(summary)
        return allow

    c = Computer(tmp_path, driver=d, approval=approval)
    quiet_host(c)
    c.state.apps = list(apps)
    c.mem.targets[("pid", "1")] = ("com.apple.calculator", "Calculator")  # as if list_windows had shown it
    return c, d, asked


def quiet_host(c, idle=999.0):
    """The host desk reads the real Mac (idle time, front app): in tests the user is idle and nothing is in front."""
    c.host.idle = lambda: idle
    c.host.front = lambda: (None, None)
    c.host.activate = lambda pid: True
    c.host.windows = lambda: None          # the on-screen window stack: unknown (the cursor is left as it is)
    return c


def make_vm(tmp_path, *a, **kw):
    """The same Computer acting as one of Vixi's own desktops (foreground is free there): the measured foreground protocols."""
    c, d, asked = make(tmp_path, *a, **kw)
    c.host.kind = "vm"
    return c, d, asked


from hermes_node.tools.computer.actions import Actions as _A
_REAL_LIVE_APP = _A.live_app      # (an autouse fixture stubs it; these tests restore the real one)


def run(coro):
    return asyncio.run(coro)


def test_manifest_is_deny_by_default_and_filters_bad_ids():
    m = manifest_text(["com.apple.calculator", "dev.tavix.mac", "bad id", "com.apple.calculator"])
    assert "version: 3" in m and "expires_after: 8h" in m and "idle_timeout: 30m" in m
    assert m.count('bundle_id: "com.apple.calculator"') == 1
    assert "dev.tavix.mac" not in m and "bad id" not in m
    assert "browser" not in m and "- wait" not in m
    # the full-screen capture is in the manifest for the user's live view only (screen.frame); the agent can never name it
    from hermes_node.tools.computer.constants import TOOLS
    assert "get_desktop_state" in m and "get_desktop_state" not in TOOLS
    assert "kill_app" in m and "terminate: driver_launched" in m   # only apps Vixi launched itself
    assert "apps: []" in manifest_text([])


def test_the_clipboard_is_in_the_manifest_and_the_agents_own_calls_always_ask(tmp_path):
    c, d, asked = make(tmp_path)
    c.set_approval(True)
    for tool in ("clipboard_read", "clipboard_write"):
        assert f"- {tool}" in manifest_text(["com.apple.calculator"])
    run(c.invoke("clipboard_read", {}))
    run(c.invoke("clipboard_write", {"text": "x"}))
    assert len(asked) == 2        # the clipboard can hold what the user never showed Vixi: asked every time (tests/test_computer_abilities.py)


def test_valid_bundle_id():
    assert valid_bundle_id("com.apple.TextEdit")
    assert not valid_bundle_id("dev.tavix.mac") and not valid_bundle_id("a b") and not valid_bundle_id(5)


def test_requires_allowed_apps_and_permissions(tmp_path):
    c, d, _ = make(tmp_path, apps=())
    with pytest.raises(ToolError) as e:
        run(c.invoke("list_apps", {}))
    assert e.value.code == "no_apps_allowed"
    c, d, _ = make(tmp_path, driver=FakeDriver({"accessibility": True, "screen_recording": False}))
    with pytest.raises(ToolError) as e:
        run(c.invoke("list_apps", {}))
    assert e.value.code == "permission_missing" and "Screen Recording" in e.value.message and d.calls == []


def test_not_installed(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    c = Computer(tmp_path / "h")
    c.state.apps = ["com.apple.calculator"]
    with pytest.raises(ToolError) as e:
        run(c.invoke("list_apps", {}))
    assert e.value.code == "not_installed"
    assert run(c.capable()) is False


def test_read_only_needs_no_approval_and_starts_bounded_session(tmp_path):
    c, d, asked = make(tmp_path)
    r = run(c.invoke("list_apps", {}))
    assert r == {"result": {"ok": True}} and asked == []
    assert d.starts == 1 and "com.apple.calculator" in (d.manifest or "")
    assert [t for t, _ in d.calls] == ["start_session", "check_permissions", "set_agent_cursor_motion", "list_apps"]
    assert d.calls[3][1]["session"] == "Vixi"       # shown beside the agent cursor: a name, never an id or the old brand
    assert d.calls[2][1]["glide_duration_ms"] <= 300 and d.calls[2][1]["idle_hide_ms"] == 3000 and "set_agent_cursor_motion" in (d.manifest or "")      # a fast, still visible cursor


def test_mutating_asks_and_denied_never_reaches_driver(tmp_path):
    c, d, asked = make(tmp_path, allow=False)
    with pytest.raises(ToolError) as e:
        run(c.invoke("click", {"element_index": 1}))
    assert e.value.code == "denied_locally" and asked and "click" in asked[0]
    assert all(t != "click" for t, _ in d.calls)
    assert c.activity()[-1]["outcome"] == "denied"


def test_mutating_approved_runs(tmp_path):
    c, d, asked = make(tmp_path)
    run(c.invoke("click", {"element_index": 1}))
    assert d.calls[-1][0] == "click" and len(asked) == 1


def test_approval_off_skips_prompt(tmp_path):
    c, d, asked = make(tmp_path)
    c.set_approval(False)
    run(c.invoke("get_window_state", {"pid": 1}))
    run(c.invoke("press_key", {"key": "return", "element_index": 3}))
    assert asked == [] and d.calls[-1][0] == "press_key"
    assert json.loads((tmp_path / "computer.json").read_text())["approval"] is False


def test_no_approver_denies(tmp_path):
    d = FakeDriver()
    c = Computer(tmp_path, driver=d, approval=None)
    c.state.apps = ["com.apple.calculator"]
    c.mem.targets[("pid", "1")] = ("com.apple.calculator", "Calculator")
    run(c.invoke("get_window_state", {"pid": 1}))
    with pytest.raises(ToolError) as e:
        run(c.invoke("hotkey", {"keys": ["cmd", "c"], "element_index": 3}))
    assert e.value.code == "denied_locally"


def test_launch_only_allowed_apps(tmp_path):
    c, d, _ = make(tmp_path)
    with pytest.raises(ToolError) as e:
        run(c.invoke("launch_app", {"bundle_id": "com.apple.Terminal"}))
    assert e.value.code == "app_not_allowed"
    run(c.invoke("launch_app", {"bundle_id": "com.apple.calculator"}))
    assert d.calls[-1][0] == "launch_app"


def test_secret_fields_blocked_and_screenshots_stripped(tmp_path):
    c, d, _ = make(tmp_path)
    r = run(c.invoke("get_window_state", {"pid": 1}))
    assert "A" * 100 not in json.dumps(r["result"]) and "<image attached>" in json.dumps(r["result"])
    assert [i["data"] for i in r["images"]] == ["A" * 5000]          # the screenshot comes back as an image, not as text
    with pytest.raises(ToolError) as e:
        run(c.invoke("type_text", {"element_index": 2, "text": "hunter2"}))
    assert e.value.code == "secret_field" and all(t != "type_text" for t, _ in d.calls)
    with pytest.raises(ToolError):
        run(c.invoke("set_value", {"element_index": 2, "value": "x"}))
    run(c.invoke("type_text", {"element_index": 3, "text": "hello"}))
    assert d.calls[-1][0] == "type_text"
    assert c.activity()[-1]["summary"].startswith("type text")


def test_focused_password_blocks_untargeted_typing(tmp_path):
    d = FakeDriver()
    d.window["elements"][1]["focused"] = True
    d.window["elements"][2]["focused"] = False
    c, d, _ = make(tmp_path, driver=d)
    run(c.invoke("get_window_state", {"pid": 1}))
    with pytest.raises(ToolError) as e:
        run(c.invoke("type_text", {"text": "secret"}))
    assert e.value.code == "secret_field"


def test_describe_shows_length_and_hash_of_long_text():
    s = describe("type_text", {"text": "x" * 500, "element_index": 3})
    assert "500 characters" in s and "sha256" in s and "+300 more characters" in s and len(s) < 450


def test_emergency_stop_kills_driver_and_blocks_until_resume(tmp_path):
    c, d, _ = make(tmp_path)
    run(c.invoke("list_apps", {}))
    assert d.up
    run(c.emergency_stop())
    assert not d.up and c.state.stopped
    with pytest.raises(ToolError) as e:
        run(c.invoke("list_apps", {}))
    assert e.value.code == "stopped"
    # stop survives a restart of the daemon
    assert Computer(tmp_path, driver=FakeDriver()).state.stopped is True
    c.resume()
    run(c.invoke("list_apps", {}))
    assert d.up


def test_session_expires_and_idles_out(tmp_path):
    now = [1000.0]
    d = FakeDriver()
    c = Computer(tmp_path, driver=d, approval=None, clock=lambda: now[0])
    c.state.apps = ["com.apple.calculator"]
    run(c.invoke("list_apps", {}))
    now[0] += 31 * 60
    run(c.invoke("list_apps", {}))
    assert d.starts == 2  # idle timeout: a fresh bounded daemon + session
    now[0] += 8 * 3600 + 1
    run(c.invoke("list_apps", {}))
    assert d.starts == 3


def test_changing_apps_restarts_with_new_manifest(tmp_path):
    c, d, _ = make(tmp_path)
    run(c.invoke("list_apps", {}))
    run(c.set_apps(["com.apple.calculator", "com.apple.TextEdit", "dev.tavix.mac"]))
    assert not d.up and c.state.apps == ["com.apple.calculator", "com.apple.TextEdit"]
    run(c.invoke("list_apps", {}))
    assert "com.apple.TextEdit" in (d.manifest or "")


def test_capability_advertised_only_when_ready(tmp_path):
    d = FakeDriver({"accessibility": False, "screen_recording": True})
    c, d, _ = make(tmp_path, driver=d)
    disp = Dispatcher(Config(home=tmp_path), notify=None, computer=c)  # type: ignore[arg-type]
    assert "computer_use" not in disp.caps()
    d.perms = dict(PERMS_OK)
    assert run(disp.refresh_computer()) is True
    assert "computer_use" in disp.caps() and run(disp.refresh_computer()) is False


def test_hnp_invoke_routes_computer_tools(tmp_path):
    c, d, _ = make(tmp_path)
    disp = Dispatcher(Config(home=tmp_path), notify=None, computer=c)  # type: ignore[arg-type]
    res = run(disp.invoke({"call_id": "c1", "tool": "computer.list_apps", "args": {}}))
    assert res["ok"] is True
    res = run(disp.invoke({"call_id": "c2", "tool": "computer.shell", "args": {}}))
    assert res["ok"] is False and res["result"]["error"]["code"] == "unknown_tool"


def test_local_api_status_apps_approvals_and_stop():
    import tempfile
    tmp_path = Path(tempfile.mkdtemp(prefix="hn"))  # unix socket paths are limited to ~100 characters

    async def go():
        approvals = LocalApprovals()
        c = Computer(tmp_path, driver=FakeDriver(), approval=approvals.ask)
        api = LocalApi(tmp_path, c, approvals)
        await api.start()
        try:
            r, w = await asyncio.open_unix_connection(str(api.path))

            async def rpc(**req):
                req.setdefault("token", api.token)
                w.write((json.dumps(req) + "\n").encode()); await w.drain()
                return json.loads(await r.readline())

            assert (await rpc(id=1, op="ping"))["ok"]
            assert (await rpc(id=2, op="apps.set", apps=["com.apple.calculator"]))["result"]["apps"] == ["com.apple.calculator"]
            st = (await rpc(id=3, op="status"))["result"]["computer"]
            assert st["ready"] is True and st["permissions"] == PERMS_OK
            # the app is polling, so a mutating action is queued for it; the user allows
            await rpc(id=4, op="approvals.list")
            c.mem.targets[("pid", "1")] = ("com.apple.calculator", "Calculator")
            await c.invoke("get_window_state", {"pid": 1})
            task = asyncio.create_task(c.invoke("click", {"element_index": 1}))
            for _ in range(50):
                pend = (await rpc(id=5, op="approvals.list"))["result"]
                if pend:
                    break
                await asyncio.sleep(0.02)
            assert pend and "click" in pend[0]["summary"]
            assert (await rpc(id=6, op="approvals.resolve", approval_id=pend[0]["id"], nonce=pend[0]["nonce"], allow=True))["result"]["resolved"]
            assert (await task) == {"result": {"ok": True}}
            # emergency stop denies anything pending and stops the driver
            await rpc(id=7, op="approvals.list")
            task = asyncio.create_task(c.invoke("click", {"element_index": 1}))
            await asyncio.sleep(0.2)
            assert (await rpc(id=8, op="stop"))["result"]["stopped"] is True
            with pytest.raises(ToolError):
                await task
            assert (await rpc(id=9, op="bogus"))["ok"] is False
            w.close()
        finally:
            await api.close()
    run(go())


def test_no_ui_connected_denies_immediately(tmp_path):
    a = LocalApprovals()
    assert run(a.ask("click", "computer", 60)) is False
    assert (tmp_path / "x").exists() is False


def test_approval_summary_names_the_element(tmp_path):
    c, d, asked = make(tmp_path)
    run(c.invoke("get_window_state", {"pid": 1}))
    run(c.invoke("click", {"element_index": 1}))
    assert asked[-1] == "click element_index=1 | AXButton, the page calls it “5”"


def test_desktop_listing_allowed_but_every_other_call_must_name_an_allowed_window(tmp_path):
    # The driver may list the whole desktop (display: true); the node filters that and refuses anything un-named.
    assert "display: true" in manifest_text(["com.apple.calculator"])
    c, d, _ = make(tmp_path)
    for tool, args in (("get_window_state", {}), ("get_window_state", {"pid": 999}), ("press_key", {"key": "return"}),
                       ("click", {"x": 5, "y": 5})):
        with pytest.raises(ToolError) as e:
            run(c.invoke(tool, args))
        assert e.value.code in ("needs_target", "stale_snapshot"), (tool, args)  # typing is also gated on a fresh read
    assert all(t not in ("get_window_state", "press_key", "click") for t, _ in d.calls)
    run(c.invoke("list_windows", {}))  # untargeted listing is the way in
    run(c.invoke("get_window_state", {"pid": 1}))


def test_window_listing_shows_only_allowed_apps_and_registers_their_windows(tmp_path):
    class Desktop(FakeDriver):
        async def call(self, tool, args, timeout):
            self.calls.append((tool, args))
            if tool == "list_apps":
                return {"apps": [{"bundle_id": "com.apple.calculator", "name": "Calculator", "pid": 70},
                                 {"bundle_id": "com.google.Chrome", "name": "Google Chrome", "pid": 80}]}
            if tool == "list_windows":
                return {"windows": [{"app_name": "Calculator", "pid": 70, "window_id": 700, "title": "Calculator", "space_ids": [1, 2]},
                                    {"app_name": "Google Chrome", "pid": 80, "window_id": 800, "title": "Bank - Inbox"},
                                    {"app_name": "Mystery", "pid": 99, "window_id": 900, "title": "?"}]}
            return self.window if tool == "get_window_state" else {"ok": True}

    c, d, _ = make(tmp_path, driver=Desktop())
    out = run(c.invoke("list_windows", {}))["result"]["windows"]
    assert [w["window_id"] for w in out] == [700] and out[0]["space_ids"] == [1, 2]
    assert "Bank" not in json.dumps(out) and "Mystery" not in json.dumps(out)
    run(c.invoke("get_window_state", {"pid": 70, "window_id": 700}))  # now a known, allowed window
    for pid in (80, 99):  # listed by the driver but not allowed / not tied to an app
        with pytest.raises(ToolError):
            run(c.invoke("get_window_state", {"pid": pid}))


def _asker(tmp_path, answer=True, always=False):
    from hermes_node.tools import computer as cm
    now = [1000.0]
    d = FakeDriver()
    asked: list[tuple[str, dict]] = []

    async def approval(summary, kind, t):
        asked.append((summary, dict(cm.APPROVAL_DETAIL.get() or {})))
        if answer and always:
            cm.APPROVAL_ALWAYS.set(True)           # what LocalApprovals.ask does when the sheet chose "Always allow"
        return answer

    c = Computer(tmp_path, driver=d, approval=approval, clock=lambda: now[0])
    c.state.apps = ["com.apple.calculator", "com.apple.TextEdit"]
    c.mem.targets[("pid", "1")] = ("com.apple.calculator", "Calculator")
    c.mem.targets[("pid", "2")] = ("com.apple.TextEdit", "TextEdit")
    return c, d, asked, now


def test_one_approval_covers_the_app_for_the_whole_session_but_risky_calls_still_ask(tmp_path):
    c, d, asked, now = _asker(tmp_path)
    run(c.invoke("get_window_state", {"pid": 1}))
    run(c.invoke("click", {"pid": 1, "element_index": 1}))
    assert len(asked) == 1 and "until you stop it" in asked[0][0] and asked[0][1]["grant"] == "session"
    run(c.invoke("get_window_state", {"pid": 1}))
    run(c.invoke("type_text", {"pid": 1, "element_index": 3, "text": "hi"}))
    now[0] += 25 * 60                                               # well past the old 10-minute timer, inside the 30-minute idle limit
    c.mem.snap_at = now[0]
    run(c.invoke("get_window_state", {"pid": 1}))
    run(c.invoke("type_text", {"pid": 1, "element_index": 3, "text": "again"}))
    assert len(asked) == 1
    run(c.invoke("hotkey", {"pid": 1, "keys": ["cmd", "q"], "element_index": 3}))
    assert len(asked) == 2 and "grant" not in asked[1][1]           # quitting always asks, and is not offered as a grant
    run(c.invoke("get_window_state", {"pid": 2}))
    run(c.invoke("click", {"pid": 2, "element_index": 1}))
    assert len(asked) == 3                                           # another app asks for itself
    run(c.emergency_stop())
    assert c._grants == set()                                        # a stop ends every session grant


def test_always_allow_is_remembered_across_sessions_and_can_be_taken_back(tmp_path):
    c, d, asked, now = _asker(tmp_path, always=True)
    run(c.invoke("get_window_state", {"pid": 1}))
    run(c.invoke("click", {"pid": 1, "element_index": 1}))
    assert len(asked) == 1 and c.state.trusted_apps == ["com.apple.calculator"]
    c2 = Computer(tmp_path, driver=FakeDriver(), approval=None)       # a new run of the node reads it back from disk
    assert c2.state.trusted_apps == ["com.apple.calculator"]
    run(c.emergency_stop()); c.resume()                               # session grants are gone, the trust is not
    c.mem.targets[("pid", "1")] = ("com.apple.calculator", "Calculator")  # (a stop also forgets which windows were listed)
    run(c.invoke("get_window_state", {"pid": 1}))
    run(c.invoke("click", {"pid": 1, "element_index": 1}))
    run(c.invoke("hotkey", {"pid": 1, "keys": ["cmd", "w"], "element_index": 1}))
    assert len(asked) == 2                                            # only the risky one asked again
    assert run(c.untrust("com.apple.calculator")) == [] and c.state.trusted_apps == []
    c.state.trusted_apps = ["com.apple.calculator"]                   # removing an allowed app also removes its trust
    run(c.set_apps(["com.apple.TextEdit"]))
    assert c.state.trusted_apps == []


def test_the_chats_mode_decides_who_is_asked(tmp_path):
    c, d, asked, now = _asker(tmp_path)
    run(c.invoke("get_window_state", {"pid": 1}))
    run(c.invoke("click", {"pid": 1, "element_index": 1, "approval_mode": "auto"}))
    assert asked == []                                                # auto: nothing routine is asked
    assert all("approval_mode" not in a for _, a in d.calls)          # and the mode is never forwarded to the driver
    run(c.invoke("get_window_state", {"pid": 1}))
    run(c.invoke("hotkey", {"pid": 1, "keys": ["cmd", "q"], "element_index": 1, "approval_mode": "auto"}))
    assert len(asked) == 1                                            # ...except what can not be undone
    for mode in ("manual", "smart", None, "bogus"):                  # manual / smart / unknown: asked once per app
        c2, d2, asked2, _ = _asker(tmp_path / mode if mode else tmp_path / "none")
        run(c2.invoke("get_window_state", {"pid": 1}))
        run(c2.invoke("click", {"pid": 1, "element_index": 1, **({"approval_mode": mode} if mode else {})}))
        assert len(asked2) == 1, mode
    c.set_approval(False)                                             # the Mac's own master switch still wins
    run(c.invoke("get_window_state", {"pid": 1}))
    run(c.invoke("hotkey", {"pid": 1, "keys": ["cmd", "q"], "element_index": 1}))
    assert len(asked) == 1


def test_agent_cursor_is_moved_to_the_element_before_typing(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    d.window = {"pid": 1, "window_id": 5, "window_bounds": {"x": 0.0, "y": 0.0, "width": 400.0, "height": 300.0},
                "screenshot_scale": 2.0, "screenshot_width": 800, "screenshot_height": 600,
                "elements": [{"element_index": 3, "role": "AXTextField", "label": "Name",
                              "focused": True, "frame": {"x": 10.0, "y": 20.0, "w": 100.0, "h": 40.0}}]}
    run(c.invoke("get_window_state", {"pid": 1}))
    run(c.invoke("type_text", {"pid": 1, "element_index": 3, "text": "hi"}))
    tools = [t for t, _ in d.calls]
    assert tools[-3:] == ["move_cursor", "type_text", "get_window_state"]      # ... and then looks again
    mv = d.calls[-3][1]
    # a window target takes the window's picture pixels: the field's centre (60, 40) pt at 2 px per point
    assert (mv["x"], mv["y"]) == (120.0, 80.0) and mv["target"] == {"kind": "window", "pid": 1, "window_id": 5}


def test_agent_cursor_shows_only_where_the_person_can_see_the_window(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    d.window = {"pid": 1, "window_id": 5, "window_bounds": {"x": 0.0, "y": 0.0, "width": 400.0, "height": 300.0},
                "screenshot_scale": 2.0, "screenshot_width": 800, "screenshot_height": 600,
                "elements": [{"element_index": 3, "role": "AXTextField", "label": "Name",
                              "focused": True, "frame": {"x": 10.0, "y": 20.0, "w": 100.0, "h": 40.0}}]}
    stack = [{"window_id": 5, "pid": 1, "layer": 0, "x": 0, "y": 0, "w": 400, "h": 300}]
    c.host.windows = lambda: stack
    run(c.invoke("get_window_state", {"pid": 1}))
    # the user's own window (another app) in front of the field: the cursor is hidden, nothing glides over their window
    stack.insert(0, {"window_id": 9, "pid": 77, "layer": 0, "x": 0, "y": 0, "w": 300, "h": 200})
    run(c.invoke("type_text", {"pid": 1, "element_index": 3, "text": "a"}))
    en = [a for t, a in d.calls if t == "set_agent_cursor_enabled"]
    assert en[-1]["enabled"] is False and "move_cursor" not in [t for t, _ in d.calls]
    now = c.now()
    assert now and now[0]["verb"] == "Typing" and now[0]["cursor_visible"] is False and now[0]["session"] == "Vixi"
    # the user moved their window away: shown again and glides to the field
    stack.pop(0)
    run(c.invoke("type_text", {"pid": 1, "element_index": 3, "text": "b"}))
    en = [a for t, a in d.calls if t == "set_agent_cursor_enabled"]
    assert en[-1]["enabled"] is True and "move_cursor" in [t for t, _ in d.calls]
    assert c.now()[0]["cursor_visible"] is True and c.now()[0]["x"] == 60.0


def test_spot_visible_rules():
    from hermes_node.tools.computer.hostos import spot_visible
    me = {"window_id": 5, "pid": 1, "layer": 0, "x": 0, "y": 0, "w": 400, "h": 300}
    assert spot_visible([me], 5, 1, 10, 10)
    assert not spot_visible([me], 6, 1)                                                     # not on screen / other Space
    assert not spot_visible([{**me, "window_id": 9, "pid": 2}, me], 5, 1, 10, 10)           # another app in front
    assert spot_visible([{**me, "window_id": 9, "pid": 1, "w": 50, "h": 50}, me], 5, 1, 10, 10)   # its own sheet in front
    assert spot_visible([{**me, "window_id": 9, "pid": 2, "w": 50, "h": 50}, me], 5, 1, 200, 200)  # other app, not over the spot
    assert spot_visible([{**me, "window_id": 9, "pid": 2, "layer": 25}, me], 5, 1, 10, 10)  # menu bar / system overlay
    assert not spot_visible([me], 5, 1, 900, 900)                                           # spot outside the window


def test_every_action_comes_back_with_a_fresh_look_and_a_screenshot(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    d.window = {"pid": 1, "window_id": 5, "screenshot_png_b64": "B" * 400,
                "elements": [{"element_index": i, "element_token": f"t{i}", "role": "AXButton", "label": str(i)} for i in range(200)]}
    run(c.invoke("get_window_state", {"pid": 1}))
    r = run(c.invoke("click", {"pid": 1, "element_index": 3}))
    assert [t for t, _ in d.calls if t != "list_windows"][-2:] == ["click", "get_window_state"]
    assert len(r["after"]["elements"]) == 120 and r["after"]["total_elements"] == 200 and "showing 120 of 200" in r["after"]["note"]
    assert r["images"] and r["images"][0]["data"] == "B" * 400 and "B" * 100 not in json.dumps(r["result"]) + json.dumps(r["after"])
    # the look-after refreshed the snapshot, so typing straight after a click is not "stale"
    run(c.invoke("type_text", {"pid": 1, "element_index": 3, "text": "x"}))
    # a refused action shows nothing new
    d.window = {"refusal": {"code": "nope"}}
    async def refuse(tool, args, timeout):
        d.calls.append((tool, args)); return {"refusal": {"code": "nope"}, "status": "refused"}
    d.call = refuse
    n = len(d.calls)
    r = run(c.invoke("click", {"pid": 1, "element_index": 3}))
    assert "after" not in r and [t for t, _ in d.calls][n:] == ["move_cursor", "click"] or "after" not in r


def test_big_screenshots_are_shrunk_to_fit_a_device_frame(tmp_path, monkeypatch):
    import base64
    from hermes_node.tools.computer import view as cm
    from hermes_node.tools.computer.constants import IMAGE_MAX_B64
    big = base64.b64encode(b"\x89PNG" + b"x" * 900_000).decode()
    monkeypatch.setattr(cm, "sips_jpeg", lambda raw, dim, q: b"\xff\xd8" + b"j" * 1000)
    img = cm.fit_image(big)
    assert img["mime"] == "image/jpeg" and len(img["data"]) < IMAGE_MAX_B64
    monkeypatch.setattr(cm, "sips_jpeg", lambda raw, dim, q: None)          # no converter: too big to send, so dropped
    assert cm.fit_image(big) is None
    r, imgs = cm.take_images({"screenshot_png_b64": big})
    assert imgs == [] and "too large" in r["screenshot_png_b64"]


def test_new_actions_drag_front_frame_and_cursor(tmp_path):
    c, d, asked = make(tmp_path, allow=True)
    run(c.invoke("get_window_state", {"pid": 1}))
    run(c.invoke("move_cursor", {"pid": 1, "x": 5, "y": 5}))                 # looks only: no approval
    assert asked == []
    run(c.invoke("drag", {"pid": 1, "from_x": 1, "from_y": 1, "to_x": 9, "to_y": 9}))
    assert asked and "drag" in asked[0]
    with pytest.raises(ToolError) as e:
        run(c.invoke("drag", {"from_x": 1, "from_y": 1, "to_x": 9, "to_y": 9}))   # no window named
    assert e.value.code == "needs_target"


def test_pictures_of_one_result_stay_under_one_device_frame(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    big = "C" * 500_000
    d.window = {"pid": 1, "window_id": 5, "screenshot_png_b64": big, "elements": [{"element_index": 3, "role": "AXTextField", "label": "n"}]}
    run(c.invoke("get_window_state", {"pid": 1}))
    r = run(c.invoke("click", {"pid": 1, "element_index": 3}))     # the shot itself + the look-after shot: only one fits
    assert sum(len(i["data"]) for i in r["images"]) <= 850_000 and len(r["images"]) == 1


def test_wait_pauses_in_the_node_and_kill_app_always_asks(tmp_path):
    c, d, asked = make(tmp_path)
    r = run(c.invoke("wait", {"seconds": 0}))
    assert r == {"result": {"waited_seconds": 0.0}} and all(t != "wait" for t, _ in d.calls)
    run(c.invoke("get_window_state", {"pid": 1}))
    run(c.invoke("click", {"pid": 1, "element_index": 1}))          # first ask: grants the app
    n = len(asked)
    run(c.invoke("kill_app", {"pid": 1}))
    assert len(asked) == n + 1                                      # a grant never covers a force-quit


def test_a_request_while_not_ready_is_remembered_so_the_app_can_open_the_missing_pane(tmp_path):
    d = FakeDriver(perms={"accessibility": True, "screen_recording": False})
    c = Computer(tmp_path, driver=d)
    c.state.apps = ["com.apple.calculator"]
    assert run(c.status())["attention"] is None
    with pytest.raises(ToolError) as e:
        run(c.invoke("launch_app", {"bundle_id": "com.apple.calculator"}))
    assert e.value.code == "permission_missing"
    a = run(c.status())["attention"]
    assert a["missing"] == ["screen_recording"] and a["no_apps"] is False and a["at"] > 0
    c.state.apps = []
    c.need_attention()                                   # what node.attention does when the cloud asks
    assert run(c.status())["attention"]["no_apps"] is True


def test_permissions_are_asked_by_a_fresh_process_so_a_change_shows_without_a_restart(monkeypatch):
    import sys
    from hermes_node.tools.computer import driver as cm
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(cm, "_tcc_here", lambda: {"accessibility": True, "screen_recording": False})
    # the child process runs the real module code; off a real Mac it falls back to this process's answer, never raises
    got = run(cm._tcc_fresh())
    assert got is None or set(got) == {"accessibility", "screen_recording"}


def test_launch_approval_names_the_app_not_its_bundle_id(tmp_path):
    c, d, asked, now = _asker(tmp_path)
    run(c.invoke("launch_app", {"bundle_id": "com.apple.calculator"}))
    assert asked[0][1]["app"] == "Calculator" and asked[0][1]["bundle_id"] == "com.apple.calculator"


def test_batch_runs_the_steps_in_one_call_with_one_picture_at_the_end(tmp_path):
    c, d, asked, now = _asker(tmp_path)
    run(c.invoke("get_window_state", {"pid": 1}))
    n0 = len(d.calls)
    steps = [{"action": "click", "args": {"pid": 1, "element_index": 1}}, {"action": "click", "args": {"pid": 1, "element_index": 1}},
             {"action": "type_text", "args": {"pid": 1, "element_index": 3, "text": "7"}}]
    out = run(c.invoke("batch", {"steps": steps, "approval_mode": "auto"}))
    assert out["result"]["completed"] == 3 and out["result"]["of"] == 3 and all(s["ok"] for s in out["result"]["steps"])
    assert "after" in out and "images" in out               # only the last step looks again
    tools = [t for t, _ in d.calls[n0:]]
    assert tools.count("click") == 2 and tools.count("type_text") == 1
    assert tools.count("get_window_state") == 2             # one silent read before typing (focus moved) + the final look
    assert asked == []                                      # auto mode flows into every step
    assert all("approval_mode" not in a and "steps" not in a for _, a in d.calls)


def test_batch_stops_at_the_first_refused_step_and_never_skips_the_rules(tmp_path):
    c, d, asked, now = _asker(tmp_path, answer=False)
    run(c.invoke("get_window_state", {"pid": 1}))
    out = run(c.invoke("batch", {"steps": [{"action": "click", "args": {"pid": 1, "element_index": 1}},
                                           {"action": "click", "args": {"pid": 1, "element_index": 1}}]}))
    assert out["result"]["completed"] == 0 and out["result"]["steps"][0]["error"]["code"] == "denied_locally"
    assert len(out["result"]["steps"]) == 1 and len(asked) == 1       # the second click never ran, never asked
    out = run(c.invoke("batch", {"steps": [{"action": "launch_app", "args": {"bundle_id": "com.evil.app"}}]}))
    assert out["result"]["steps"][0]["error"]["code"] == "app_not_allowed"
    import pytest
    from hermes_node.tools import ToolError
    for bad in ({}, {"steps": []}, {"steps": "click"}, {"steps": [{"action": "click"}] * 26}):
        with pytest.raises(ToolError) as ei:
            run(c.invoke("batch", bad))
        assert ei.value.code == "invalid_args"
    with pytest.raises(ToolError):
        run(c.invoke("batch", {"steps": [{"action": "batch", "args": {}}]}))      # no nesting


def test_launch_returns_the_window_and_the_agent_can_act_without_listing_first(tmp_path):
    from hermes_node.tools.computer import Computer
    d = FakeDriver()
    real = d.call

    async def call(tool, args, timeout):
        if tool == "launch_app":
            d.calls.append((tool, args))
            return {"bundle_id": "com.apple.calculator", "name": "Calculator", "pid": 77, "launch_state": {"window_ready": True},
                    "windows": [{"pid": 77, "window_id": 5, "is_on_screen": False, "bounds": {"width": 1470, "height": 33}},
                                {"pid": 77, "window_id": 6, "is_on_screen": True, "bounds": {"width": 230, "height": 408}}]}
        return await real(tool, args, timeout)
    d.call = call
    c = Computer(tmp_path, driver=d, approval=None)
    c.state.apps, c.state.approval = ["com.apple.calculator"], False
    out = run(c.invoke("launch_app", {"bundle_id": "com.apple.calculator"}))
    assert out["after"]["elements"] and ("get_window_state", {"pid": 77, "window_id": 6, "timeout_ms": 3000, "session": c.state.session}) in d.calls
    run(c.invoke("click", {"pid": 77, "window_id": 6, "element_index": 1}))      # no list_windows needed first


def test_a_burst_of_calls_costs_one_picture_and_typing_is_still_checked(tmp_path):
    c, d, asked, now = _asker(tmp_path)
    run(c.invoke("get_window_state", {"pid": 1}))

    async def burst():
        calls = [c.invoke("click", {"pid": 1, "element_index": 1, "approval_mode": "auto"}) for _ in range(4)]
        calls.append(c.invoke("type_text", {"pid": 1, "element_index": 3, "text": "7", "approval_mode": "auto"}))
        return await asyncio.gather(*calls)
    n0 = len(d.calls)
    out = run(burst())
    reads = [t for t, _ in d.calls[n0:]].count("get_window_state")
    assert reads <= 2, reads                      # was one per call (5); now one before typing plus the last call's picture
    assert "after" in out[-1] and all(o["result"] is not None for o in out)
    assert asked == []


def test_typing_in_a_burst_still_stops_at_a_password_field(tmp_path):
    from hermes_node.tools import ToolError
    c, d, asked, now = _asker(tmp_path)
    run(c.invoke("get_window_state", {"pid": 1}))

    async def burst():
        return await asyncio.gather(c.invoke("click", {"pid": 1, "element_index": 1, "approval_mode": "auto"}),
                                    c.invoke("type_text", {"pid": 1, "element_index": 2, "text": "hunter2", "approval_mode": "auto"}),
                                    return_exceptions=True)
    out = run(burst())
    assert isinstance(out[1], ToolError) and out[1].code == "secret_field"
    assert all(t != "type_text" for t, _ in d.calls)


def test_a_restart_ends_the_old_driver_daemon_on_our_socket_and_nobody_elses(tmp_path):
    import os, subprocess, time
    from hermes_node.tools.computer import CliDriver
    sock = tmp_path / "computer" / "cua.sock"
    other = tmp_path / "other" / "cua.sock"
    fake = tmp_path / "fake-driver"
    fake.write_text("#!/bin/sh\nexec sleep 60\n")
    fake.chmod(0o755)
    # `sleep` replaces the shell: name the command line like the real daemon (argv[0] is ignored by sleep, the rest is not)
    mine = subprocess.Popen(["/bin/bash", "-c", f"exec -a 'cua-driver serve --socket {sock} --permission-mode bounded' sleep 60"], start_new_session=True)
    theirs = subprocess.Popen(["/bin/bash", "-c", f"exec -a 'cua-driver serve --socket {other} --permission-mode bounded' sleep 60"], start_new_session=True)
    try:
        time.sleep(0.5)
        run(CliDriver(fake, sock)._kill_stale())
        mine.wait(timeout=5)                                   # ours is gone
        assert theirs.poll() is None                           # another socket's daemon is left alone
    finally:
        for p in (mine, theirs):
            if p.poll() is None:
                p.kill()


def test_an_app_that_launches_on_another_space_is_brought_here_and_read(tmp_path):
    d = FakeDriver()
    real = d.call
    state = {"here": False}

    def win(here):
        return {"pid": 77, "window_id": 6, "is_on_screen": here, "on_current_space": here, "bounds": {"width": 230, "height": 408}}

    async def call(tool, args, timeout):
        d.calls.append((tool, args))
        if tool == "launch_app":
            return {"bundle_id": "com.apple.calculator", "name": "Calculator", "pid": 77, "windows": [win(False)]}
        if tool == "bring_to_front":
            state["here"] = True
            return {"activated": True}
        if tool == "list_windows":
            return {"windows": [win(state["here"])]}
        if tool == "get_window_state":
            if not state["here"]:
                return {"elements": [], "degraded": True, "degraded_reason": "ax_window_unresolved: none of the 0 AXWindow element(s)"}
            return d.window
        return {"ok": True}
    d.call = call
    c = Computer(tmp_path, driver=d, approval=None)
    quiet_host(c).host.kind = "vm"
    c.state.apps, c.state.approval = ["com.apple.calculator"], False
    out = run(c.invoke("launch_app", {"bundle_id": "com.apple.calculator"}))
    assert ("bring_to_front", {"pid": 77, "window_id": 6, "session": c.state.session}) in d.calls
    assert out["result"]["moved_to_this_space"] and out["after"]["elements"]          # read straight away, on this Space
    # a later read that lands on another Space does NOT switch the user's Space: it says so, with the way on
    state["here"] = False
    before = [t for t, _ in d.calls].count("bring_to_front")
    out = run(c.invoke("get_window_state", {"pid": 77, "window_id": 6}))
    assert out["result"]["off_space"] and "focus_window" in out["result"]["note"]
    assert [t for t, _ in d.calls].count("bring_to_front") == before


def test_the_window_list_is_lean_menu_bar_is_titles_only_and_long_text_is_capped(tmp_path):
    from hermes_node.tools.computer.view import compact_state as _compact_state
    els = [
        {"depth": 0, "element_index": 0, "element_token": "s1:0", "role": "AXWindow", "label": "Notes"},
        {"depth": 1, "element_index": 1, "element_token": "s1:1", "role": "AXGroup"},                                   # bare structure
        {"depth": 2, "element_index": 2, "element_token": "s1:2", "role": "AXButton", "label": "New", "enabled": True, "selected": False,
         "frame": {"x": 10.4, "y": 20.6, "width": 30.2, "height": 12.0}},
        {"depth": 2, "element_index": 3, "element_token": "s1:3", "role": "AXTextArea", "label": "Body", "focused": True, "value": "x" * 5000},
        {"depth": 2, "element_index": 4, "element_token": "s1:4", "role": "AXSecureTextField", "label": "Password", "value": "hunter2"},
        {"depth": 0, "element_index": 5, "element_token": "s1:5", "role": "AXMenuBar"},
        {"depth": 1, "element_index": 6, "element_token": "s1:6", "role": "AXMenuBarItem", "label": "Apple"},
        {"depth": 2, "element_index": 7, "element_token": "s1:7", "role": "AXMenu"},
        {"depth": 3, "element_index": 8, "element_token": "s1:8", "role": "AXMenuItem", "label": "Recent Items"},
        {"depth": 4, "element_index": 9, "element_token": "s1:9", "role": "AXMenuItem", "label": "secret-plans.pdf"},
        {"depth": 1, "element_index": 10, "element_token": "s1:10", "role": "AXMenuBarItem", "label": "File"},
        {"depth": 2, "element_index": 11, "element_token": "s1:11", "role": "AXMenu"},
        {"depth": 3, "element_index": 12, "element_token": "s1:12", "role": "AXMenuItem", "label": "New Note"},
    ]
    st = _compact_state({"elements": els, "pid": 5, "window_id": 9})
    toks = [e["element_token"] for e in st["elements"]]
    assert toks == ["s1:0", "s1:2", "s1:3", "s1:4"]                       # no bare group, no menu bar
    assert st["menus"] == ["Apple", "File"] and "menu_items" not in st
    btn = st["elements"][1]
    assert btn == {"element_token": "s1:2", "role": "Button", "label": "New", "frame": [10, 21, 30, 12]}     # no enabled/selected noise
    assert st["elements"][2]["focused"] is True and st["elements"][2]["value"].endswith("(+1000 more characters)")
    assert "value" not in st["elements"][3]                               # a password field's value is never sent
    full = _compact_state({"elements": els}, include_menus=True)
    labels = [m.get("label") for m in full["menu_items"]]
    assert "New Note" in labels and "secret-plans.pdf" not in labels and "Recent Items" not in labels    # the Apple menu stays private


def test_a_step_the_driver_refuses_fails_the_batch_and_stops_it(tmp_path):
    c, d, asked, now = _asker(tmp_path)
    real = d.call
    n = {"clicks": 0}

    async def call(tool, args, timeout):
        if tool == "click":
            n["clicks"] += 1
            if n["clicks"] == 2:
                d.calls.append((tool, args))
                return {"refusal": "element_token is from an older snapshot", "status": "refused"}
        return await real(tool, args, timeout)
    d.call = call
    run(c.invoke("get_window_state", {"pid": 1}))
    steps = [{"action": "click", "args": {"pid": 1, "element_index": 1}} for _ in range(4)]
    out = run(c.invoke("batch", {"steps": steps, "approval_mode": "auto"}))
    assert out["result"]["completed"] == 1 and len(out["result"]["steps"]) == 2
    bad = out["result"]["steps"][1]
    assert bad["ok"] is False and bad["error"]["code"] == "refused" and "older snapshot" in bad["error"]["message"]
    assert n["clicks"] == 2                                  # the third and fourth never ran


def test_a_stale_token_is_healed_by_finding_the_same_element_again(tmp_path):
    d = FakeDriver()
    state = {"snap": 1}
    real = d.call

    def els(n):
        return {"pid": 1, "window_id": 2, "elements": [
            {"element_index": 1, "element_token": f"s{n}:1", "role": "AXButton", "label": "7", "frame": {"x": 10, "y": 10, "width": 20, "height": 20}},
            {"element_index": 2, "element_token": f"s{n}:2", "role": "AXButton", "label": "8", "frame": {"x": 40, "y": 10, "width": 20, "height": 20}}], "screenshot": "A" * 100}

    async def call(tool, args, timeout):
        d.calls.append((tool, args))
        if tool == "get_window_state":
            state["snap"] += 1
            return els(state["snap"])
        if tool == "click":
            if args.get("element_token", "").split(":")[0] != f"s{state['snap']}":
                return {"refusal": {"code": "stale_element_token", "message": "element_token is stale; call get_window_state again to refresh"}, "status": "refused"}
            return {"ok": True, "clicked": args["element_token"]}
        return await real(tool, args, timeout)
    d.call = call
    c = Computer(tmp_path, driver=d, approval=None)
    c.state.apps, c.state.approval = ["com.apple.calculator"], False
    c.mem.targets[("pid", "1")] = c.mem.targets[("window_id", "2")] = ("com.apple.calculator", "Calculator")
    first = run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    old = first["result"]["elements"][1]["element_token"]                                   # "8" of the first picture
    run(c.invoke("click", {"pid": 1, "window_id": 2, "element_token": first["result"]["elements"][0]["element_token"]}))   # makes picture 2 (look-after)
    out = run(c.invoke("click", {"pid": 1, "window_id": 2, "element_token": old}))
    assert out["result"]["ok"] is True                                                # same button, found again and clicked (before the call)
    assert out["result"]["clicked"].endswith(":2") and out["result"]["clicked"] != old
    # a token it never saw stays a refusal (no guessing)
    out = run(c.invoke("click", {"pid": 1, "window_id": 2, "element_token": "s1:99"}))
    assert out["result"].get("refusal") and not out["result"].get("healed")


def test_typing_refused_for_a_second_window_goes_to_the_focused_field_by_token(tmp_path):
    d = FakeDriver()
    d.window = {"elements": [{"element_index": 1, "element_token": "s1:1", "role": "AXTextArea", "label": "Body", "focused": True},
                              {"element_index": 2, "element_token": "s1:2", "role": "AXButton", "label": "Save"}], "screenshot": "A" * 50}
    real = d.call

    async def call(tool, args, timeout):
        if tool == "type_text":
            d.calls.append((tool, args))
            if not args.get("element_token"):
                return {"code": "same_pid_keyboard_ambiguity", "effect": "refused", "reason": "pid owns 1 other eligible top-level window(s)"}
            return {"effect": "confirmed", "route": "accessibility"}
        return await real(tool, args, timeout)
    d.call = call
    c = Computer(tmp_path, driver=d, approval=None)
    c.state.apps, c.state.approval = ["com.apple.calculator"], False
    c.mem.targets[("pid", "1")] = ("com.apple.calculator", "Calculator")
    run(c.invoke("get_window_state", {"pid": 1}))
    out = run(c.invoke("type_text", {"pid": 1, "text": "milk"}))
    assert out["result"] == {"ok": True, "confirmed": True, "via": "focused_element"}
    assert [a.get("element_token") for t, a in d.calls if t == "type_text"] == [None, "s1:1"]     # tried plainly, then by token
    # nothing focused / a secret field focused: the refusal stands (the model can choose another way)
    d.window = {"elements": [{"element_index": 1, "element_token": "s2:1", "role": "AXSecureTextField", "label": "Password", "focused": True}], "screenshot": "A" * 50}
    run(c.invoke("get_window_state", {"pid": 1}))
    import pytest
    from hermes_node.tools import ToolError
    with pytest.raises(ToolError):
        run(c.invoke("type_text", {"pid": 1, "text": "x"}))                           # secret focus is blocked before it gets that far


def test_a_click_by_picture_pixels_becomes_a_click_on_the_element_under_it(tmp_path):
    d = FakeDriver()
    d.window = {"pid": 1, "window_id": 2, "window_bounds": {"x": 285, "y": 455, "width": 230, "height": 408}, "screenshot_scale": 2.0,
                "elements": [
                    {"element_index": 0, "element_token": "s1:0", "role": "AXWindow", "label": "Calc", "frame": {"x": 285, "y": 455, "w": 230, "h": 408}},
                    {"element_index": 1, "element_token": "s1:1", "role": "AXButton", "label": "2", "frame": {"x": 349, "y": 642, "w": 48, "h": 48}},
                    {"element_index": 2, "element_token": "s1:2", "role": "AXButton", "label": "3", "frame": {"x": 403, "y": 642, "w": 48, "h": 48}}],
                "screenshot": "A" * 50}
    c = Computer(tmp_path, driver=d, approval=None)
    c.state.apps, c.state.approval = ["com.apple.calculator"], False
    c.mem.targets[("pid", "1")] = c.mem.targets[("window_id", "2")] = ("com.apple.calculator", "Calculator")
    st = run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    assert st["result"]["elements"][1]["frame"] == [349, 642, 48, 48]               # the driver's {x,y,w,h} frames reach the model
    # picture pixel (176, 638) = screen point (285+88, 455+319) = (373, 774)?  no: (176/2+285, 638/2+455) = (373, 774) is outside -> uses y inside the button:
    out = run(c.invoke("click", {"pid": 1, "window_id": 2, "x": 2 * (373 - 285), "y": 2 * (660 - 455), "delivery_mode": "foreground"}))
    clicks = [a for t, a in d.calls if t == "click"]
    assert clicks[-1].get("element_token") == "s1:1" and "x" not in clicks[-1] and "delivery_mode" not in clicks[-1]
    assert out["result"]["via"] == "element_at_point"
    # a pixel with nothing clickable under it goes through as a pixel click
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 2}))
    run(c.invoke("click", {"pid": 1, "window_id": 2, "x": 5, "y": 5}))
    assert [a for t, a in d.calls if t == "click"][-1].get("x") == 5


def test_a_driver_that_did_not_start_embedded_is_refused_with_its_own_message(tmp_path):
    d = FakeDriver()
    real = d.call

    async def call(tool, args, timeout):
        if tool == "check_permissions":
            d.calls.append((tool, args))
            return {"accessibility": True, "screen_recording": True, "source": {"attribution": "caller", "embedded": False, "disclaim_env": True}}
        return await real(tool, args, timeout)
    d.call = call
    c = Computer(tmp_path, driver=d, approval=None)
    c.state.apps = ["com.apple.calculator"]
    with pytest.raises(ToolError) as e:
        run(c.invoke("list_apps", {}))
    assert e.value.code == "driver_identity" and "Vixi AI" in str(e.value)
    assert d.up is False and c.state.session is None                      # the blind daemon is not left running
    assert c.state.attention_at == 0.0                                    # the Privacy pages would not fix it: no panes are opened
    st = run(c.status())
    assert st["attention"] is None                                        # and status never starts a process (no probe loop)
    assert d.starts == 1


def test_an_embedded_driver_passes_and_the_env_is_not_optional(tmp_path, monkeypatch):
    import sys
    from hermes_node.tools.computer import driver as cm
    d = FakeDriver()
    real = d.call

    async def call(tool, args, timeout):
        if tool == "check_permissions":
            return {"accessibility": True, "screen_recording": True, "source": {"attribution": "host", "embedded": True, "disclaim_env": False}}
        return await real(tool, args, timeout)
    d.call = call
    c = Computer(tmp_path, driver=d, approval=None)
    c.state.apps = ["com.apple.calculator"]
    assert run(c.invoke("list_apps", {})) == {"result": {"ok": True}}
    monkeypatch.setenv("HERMES_NODE_DRIVER_EMBEDDED", "0")                 # the old escape hatch no longer does anything
    monkeypatch.setattr(sys, "platform", "darwin")
    env = cm._driver_env()
    assert env["CUA_DRIVER_EMBEDDED"] == "1" and env["CUA_DRIVER_HOST_BUNDLE_ID"] == "dev.tavix.mac.computeruse"
    assert env["CUA_DRIVER_RS_TELEMETRY_ENABLED"] == "0" and env["CUA_DRIVER_RS_UPDATE_CHECK"] == "0"


def test_menu_names_on_the_way_are_not_risky_only_the_chosen_item_is(tmp_path):
    c, d, asked, now = _asker(tmp_path)
    risky = lambda path: is_risky("invoke_menu", {"path": path}, None, None)
    assert not risky(["Format", "Shapes and Lines"])             # a drawing menu (the word "Format" in it is not a disk format)
    assert not risky(["Arrange", "Send to Back"]) and not risky(["Arrange", "Send Backward"])
    assert not risky(["File", "New Board"]) and not risky(["Edit", "Select All"])
    assert risky(["File", "Close"]) and risky(["Calculator", "Quit Calculator"]) and risky(["Apple", "Shut Down…"])
    assert risky(["Edit", "Delete"]) and risky(["Finder", "Empty Trash…"]) and risky(["File", "Send Message"])
    assert risky(["Utilities", "Format Disk"]) and not risky([])


# ------------------------------------------------------------ click latency
def test_permissions_checked_once_for_a_run_of_clicks(tmp_path):
    c, d, asked, now = _asker(tmp_path)
    run(c.invoke("get_window_state", {"pid": 1}))
    d.perm_calls.clear()
    steps = [{"action": "click", "args": {"pid": 1, "element_index": 1}}] * 9
    out = run(c.invoke("batch", {"steps": steps, "approval_mode": "auto"}))
    assert out["result"]["completed"] == 9
    assert d.perm_calls == []                       # the live session is not re-checked per step
    run(c.status())
    assert d.perm_calls == [True]                   # the app's Computer page always reads fresh


def test_granted_permissions_are_cached_a_missing_one_is_not(monkeypatch):
    from hermes_node.tools.computer import driver as cm
    asked = []
    answers = [{"accessibility": True, "screen_recording": False}, {"accessibility": True, "screen_recording": True}]

    async def fake(*a):
        asked.append(1)
        return answers[min(len(asked) - 1, 1)]

    d = cm.CliDriver(Path("/none"), Path("/none.sock"))
    monkeypatch.setattr(d, "_ask_permissions", fake)
    assert run(d.permissions())["screen_recording"] is False
    assert run(d.permissions())["screen_recording"] is True      # a missing permission was not remembered
    run(d.permissions()); run(d.permissions())
    assert len(asked) == 2                                       # the granted answer is reused
    run(d.permissions(fresh=True))
    assert len(asked) == 3
    d.forget_permissions()
    run(d.permissions())
    assert len(asked) == 4


def test_silent_reads_ask_for_no_screenshot_the_final_look_keeps_it(tmp_path):
    c, d, asked, now = _asker(tmp_path)
    run(c.invoke("get_window_state", {"pid": 1}))
    n0 = len(d.calls)
    c.mem.focus_dirty = True
    run(c.invoke("type_text", {"pid": 1, "element_index": 3, "text": "7"}))
    reads = [a for t, a in d.calls[n0:] if t == "get_window_state"]
    assert reads[0].get("include_screenshot") is False          # the node's own read before typing
    assert "include_screenshot" not in reads[-1]                # the look the model sees keeps its picture


def test_a_read_without_a_picture_forgets_the_older_one(tmp_path):
    c, d, asked, now = _asker(tmp_path)
    c.mem.remember("get_window_state", {"pid": 1, "window_id": 2, "elements": [], "screenshot": "A" * 5000})
    assert c.mem.last_shot
    c.mem.remember("get_window_state", {"pid": 1, "window_id": 2, "elements": []})
    assert not c.mem.last_shot


def _record_sleeps(monkeypatch):
    from hermes_node.tools.computer import actions as am
    slept: list[float] = []
    real = asyncio.sleep

    async def fake(t, *a, **k):
        slept.append(t)
        return await real(0, *a, **k)

    monkeypatch.setattr(am.asyncio, "sleep", fake)
    return slept


def test_settle_is_shorter_when_the_driver_confirmed_the_effect(tmp_path, monkeypatch):
    from hermes_node.tools.computer.constants import LOOK_SETTLE_CONFIRMED_S, LOOK_SETTLE_S
    c, d, asked, now = _asker(tmp_path)
    run(c.invoke("get_window_state", {"pid": 1}))
    slept = _record_sleeps(monkeypatch)
    run(c.actions.look_after("click", {"pid": 1, "element_index": 1}, {"ok": True, "effect": "confirmed"}))
    run(c.actions.look_after("click", {"pid": 1, "element_index": 1}, {"ok": True}))
    run(c.actions.look_after("launch_app", {"pid": 1}, {"ok": True, "pid": 1}))
    assert LOOK_SETTLE_CONFIRMED_S in slept and LOOK_SETTLE_S in slept
    assert slept.index(LOOK_SETTLE_CONFIRMED_S) < slept.index(LOOK_SETTLE_S) and len(slept) == 2     # a launch does not settle


def test_batch_gap_only_between_input_steps(tmp_path, monkeypatch):
    from hermes_node.tools.computer import session as sm
    from hermes_node.tools.computer.constants import BATCH_STEP_GAP_S
    c, d, asked, now = _asker(tmp_path)
    run(c.invoke("get_window_state", {"pid": 1}))
    gaps: list[float] = []
    real = asyncio.sleep

    async def fake(t, *a, **k):
        if t == BATCH_STEP_GAP_S:
            gaps.append(t)
        return await real(0, *a, **k)

    monkeypatch.setattr(sm.asyncio, "sleep", fake)
    click = {"action": "click", "args": {"pid": 1, "element_index": 1}}
    read = {"action": "get_window_state", "args": {"pid": 1}}
    run(c.invoke("batch", {"steps": [click, read, click], "approval_mode": "auto"}))
    assert gaps == []
    run(c.invoke("batch", {"steps": [click, click, click], "approval_mode": "auto"}))
    assert len(gaps) == 2


def test_ledger_line_has_phases(tmp_path, caplog):
    import logging
    c, d, asked, now = _asker(tmp_path)
    run(c.invoke("get_window_state", {"pid": 1}))
    with caplog.at_level(logging.INFO, logger="hermes_node.computer"):
        run(c.invoke("click", {"pid": 1, "element_index": 1}))
    line = next(r.getMessage() for r in caplog.records if r.getMessage().startswith("computer.click"))
    import re
    m = re.search(r" phases=((?:\w+:\d+,?)+) calls=\d+ driver_ms=\d+$", line)
    assert m and {"session", "driver", "look"} <= {p.split(":")[0] for p in m.group(1).split(",")}


def test_warm_never_raises_or_prompts(tmp_path):
    c, d, asked = make(tmp_path, driver=FakeDriver({"accessibility": False, "screen_recording": True}))

    async def go():
        c.warm()
        await c._warming
    run(go())
    assert d.starts == 0 and c.state.attention_at == 0 and not c.state.session
    c2, d2, _ = make(tmp_path / "b")

    async def go2():
        c2.warm()
        await c2._warming
    run(go2())
    assert d2.starts == 1 and c2.state.session


# ---- node-state-and-registration: stale pid after launch, off-Space typing
def _launch_driver(tmp_path, windows, pid=1403):
    d = FakeDriver()
    real = d.call

    async def call(tool, args, timeout):
        if tool == "launch_app":
            d.calls.append((tool, args))
            return {"pid": pid, "name": "TextEdit", "bundle_id": "com.apple.TextEdit", "windows": []}
        if tool == "list_windows":
            d.calls.append((tool, args))
            return {"windows": windows if args.get("pid") == 5722 else []}
        return await real(tool, args, timeout)
    d.call = call
    c = Computer(tmp_path, driver=d, approval=None)
    c.state.apps, c.state.approval = ["com.apple.textedit"], False
    return c, d


def _live(monkeypatch, value):
    from hermes_node.tools.computer.actions import Actions

    async def live(self, bundle_id, claimed_pid, *aliases):
        return value, value is not None and value != claimed_pid
    monkeypatch.setattr(Actions, "live_app", live)


WIN = {"window_id": 9, "pid": 5722, "title": "Untitled", "bounds": {"x": 0, "y": 0, "width": 600, "height": 400}, "is_on_screen": True,
       "on_current_space": True}


def test_launch_corrects_a_stale_pid_from_the_driver(tmp_path, monkeypatch):
    c, d = _launch_driver(tmp_path, [WIN])
    _live(monkeypatch, 5722)
    out = run(c.invoke("launch_app", {"bundle_id": "com.apple.TextEdit"}))
    assert out["result"]["pid"] == 5722 and out["result"]["pid_corrected"]
    assert ("pid", "5722") in c.mem.targets and ("pid", "1403") not in c.mem.targets
    run(c.invoke("get_window_state", {"pid": 5722, "window_id": 9}))
    assert d.calls[-1][0] == "get_window_state"


def test_launch_without_a_window_says_so_and_names_the_next_step(tmp_path, monkeypatch):
    c, d = _launch_driver(tmp_path, [])
    _live(monkeypatch, 5722)
    out = run(c.invoke("launch_app", {"bundle_id": "com.apple.TextEdit"}))
    r = out["result"]
    assert r["window_ready"] is False and "File" in r["note"] and "New" in r["note"] and "5722" in r["note"]
    assert "after" not in out


def test_launch_of_an_app_that_did_not_start_remembers_nothing(tmp_path, monkeypatch):
    c, d = _launch_driver(tmp_path, [])
    _live(monkeypatch, None)
    before = dict(c.mem.targets)
    r = run(c.invoke("launch_app", {"bundle_id": "com.apple.TextEdit"}))["result"]
    assert r["pid"] is None and r["running"] is False and c.mem.targets == before


def _space_driver(tmp_path, vm=True):
    c, d, _ = (make_vm if vm else make)(tmp_path)
    c.set_approval(False)
    c.mem.targets[("window_id", "7")] = ("com.apple.calculator", "Doc")
    state = {"here": False}
    real = d.call

    async def call(tool, args, timeout):
        if tool == "get_window_state":
            d.calls.append((tool, args))
            if not state["here"]:
                return {"degraded": True, "degraded_reason": "ax_window_unresolved: x", "elements": [], "pid": 1, "window_id": 7}
            return {**d.window, "pid": 1, "window_id": 7}
        return await real(tool, args, timeout)
    d.call = call
    return c, d, state


def test_typing_into_a_window_on_another_space_is_off_space_not_stale_snapshot(tmp_path):
    c, d, state = _space_driver(tmp_path)
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 7}))
    assert "7" in c.mem.elsewhere
    n = len(d.calls)
    with pytest.raises(ToolError) as e:
        run(c.invoke("type_text", {"pid": 1, "window_id": 7, "text": "hi"}))
    assert e.value.code == "off_space" and "focus_window" in e.value.message
    assert "type_text" not in [t for t, _ in d.calls[n:]]
    state["here"] = True
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 7}))
    assert not c.mem.elsewhere
    run(c.invoke("type_text", {"pid": 1, "window_id": 7, "element_token": 3, "text": "hi"}))
    assert "type_text" in [t for t, _ in d.calls[n:]]


def test_a_fully_readable_window_on_another_space_is_off_space_too(tmp_path):
    """Driver 0.38 reads a window on another Space like any other (all elements) and only reports on_current_space false. Found live
    on the Mac: type_text into such a window was sent instead of refused."""
    c, d, state = _space_driver(tmp_path)
    real = d.call

    async def call(tool, args, timeout):
        if tool == "get_window_state":
            d.calls.append((tool, args))
            return {**d.window, "pid": 1, "window_id": 7, "on_current_space": state["here"]}
        return await real(tool, args, timeout)
    d.call = call
    out = run(c.invoke("get_window_state", {"pid": 1, "window_id": 7}))["result"]
    assert out["off_space"] is True and "focus_window" in out["note"] and "7" in c.mem.elsewhere
    n = len(d.calls)
    with pytest.raises(ToolError) as e:
        run(c.invoke("type_text", {"pid": 1, "window_id": 7, "text": "hi"}))
    assert e.value.code == "off_space"
    assert "type_text" not in [t for t, _ in d.calls[n:]]
    state["here"] = True
    out = run(c.invoke("get_window_state", {"pid": 1, "window_id": 7}))["result"]
    assert "off_space" not in out and not c.mem.elsewhere


def test_off_space_wins_over_stale_element(tmp_path):
    c, d, state = _space_driver(tmp_path)
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 7}))
    with pytest.raises(ToolError) as e:
        run(c.invoke("type_text", {"pid": 1, "window_id": 7, "element_token": "s9:1", "text": "hi"}))
    assert e.value.code == "off_space"


def test_a_panel_off_space_is_not_refused_by_the_document_gate(tmp_path):
    from hermes_node.tools.computer.guard import check_space
    c, d, state = _space_driver(tmp_path)
    c.mem.elsewhere["7"] = 1.0
    c.mem.kinds["7"] = "panel"
    check_space("type_text", {"pid": 1, "window_id": 7}, c.mem)      # panels keep the exact-window route


# ---------------------------------------------------------------- live pid lookup (real paths, no stub)
@pytest.fixture
def real_live(monkeypatch):
    from hermes_node.tools.computer import actions as A
    return A


class _Proc:
    def __init__(self, out: bytes):
        self.out = out

    async def communicate(self):
        return self.out, b""


def _fake_lsappinfo(monkeypatch, A, known: dict[str, int]):
    """lsappinfo is case-sensitive: only the exact spelling in `known` is found."""
    async def spawn(*argv, **kw):
        bid = argv[-1]
        return _Proc(f'"pid"={known[bid]}\n'.encode() if bid in known else b"")
    monkeypatch.setattr(A.asyncio, "create_subprocess_exec", spawn)


def test_lsappinfo_pid_parses_and_misses(monkeypatch, real_live):
    A = real_live
    _fake_lsappinfo(monkeypatch, A, {"com.apple.TextEdit": 777})
    assert run(A._lsappinfo_pid("com.apple.TextEdit")) == 777
    assert run(A._lsappinfo_pid("com.apple.textedit")) is None


def test_launch_uses_the_drivers_canonical_bundle_id_for_lsappinfo(tmp_path, monkeypatch, real_live):
    from hermes_node.tools.computer.actions import Actions
    A = real_live
    monkeypatch.setattr(Actions, "live_app", _REAL_LIVE_APP)
    import os
    monkeypatch.setattr(A, "_alive", lambda pid: True)
    _fake_lsappinfo(monkeypatch, A, {"com.apple.TextEdit": 5722})
    c, d = _launch_driver(tmp_path, [WIN])
    out = run(c.invoke("launch_app", {"bundle_id": "com.apple.textedit"}))     # lower case, as the allow-list spells it
    assert out["result"]["pid"] == 5722 and out["result"]["pid_corrected"]


def test_launch_keeps_the_drivers_pid_when_no_lookup_finds_the_app(tmp_path, monkeypatch, real_live):
    from hermes_node.tools.computer.actions import Actions
    A = real_live
    monkeypatch.setattr(Actions, "live_app", _REAL_LIVE_APP)
    _fake_lsappinfo(monkeypatch, A, {})
    monkeypatch.setattr(A, "_alive", lambda pid: pid == 1403)
    c, d = _launch_driver(tmp_path, [])
    r = run(c.invoke("launch_app", {"bundle_id": "com.apple.TextEdit"}))["result"]
    assert r["pid"] == 1403 and r.get("running") is not False


def test_list_apps_fallback_reads_the_drivers_listing(tmp_path, monkeypatch, real_live):
    A = real_live
    monkeypatch.setattr(A, "_alive", lambda pid: pid == 42)
    c, d, _ = make(tmp_path)

    async def call(tool, args, timeout):
        return {"apps": [{"bundle_id": "com.apple.TextEdit", "pid": 41, "running": False},
                         {"bundleId": "com.apple.textedit", "pid": 42, "running": True}]}
    d.call = call
    assert run(c.actions._list_apps_pid("com.apple.TextEdit")) == 42


def test_focus_window_without_a_space_field_keeps_the_off_space_mark(tmp_path):
    c, d, _ = make_vm(tmp_path)
    c.mem.elsewhere["9"] = 1.0
    d_call = d.call

    async def call(tool, args, timeout):
        if tool == "list_windows":
            return {"windows": [{"window_id": 9, "pid": 1, "bounds": {"x": 0, "y": 0, "width": 500, "height": 400}}]}
        if tool == "get_screen_size":
            return {"width": 1440, "height": 900}
        return await d_call(tool, args, timeout)
    d.call = call
    run(c.actions.focus_window({"pid": 1, "window_id": 9}))
    assert "9" in c.mem.elsewhere


def test_listed_panel_is_not_refused_as_off_space(tmp_path):
    from hermes_node.tools.computer.guard import check_space
    c, d, _ = make(tmp_path)
    c.mem.elsewhere["9"] = 1.0
    c.mem.kinds["9"] = "panel"
    check_space("click", {"pid": 1, "window_id": 9}, c.mem)          # a listed panel / popover: the "act in it anyway" route stays
    c.mem.kinds["9"] = "document"
    with pytest.raises(ToolError):
        check_space("click", {"pid": 1, "window_id": 9}, c.mem)


def test_vm_cursor_visibility_reads_the_driver_stack_largest_z_in_front():
    from hermes_node.tools.computer.hostos import spot_visible
    from hermes_node.tools.computer.session import driver_stack
    box = {"x": 0, "y": 0, "width": 400, "height": 300}
    lw = {"windows": [{"window_id": 5, "pid": 1, "bounds": box, "z_index": 3}, {"window_id": 9, "pid": 2, "bounds": box, "z_index": 1},
                      {"window_id": 8, "pid": 3, "bounds": box, "z_index": 9, "on_current_space": False}]}
    assert spot_visible(driver_stack(lw), 5, 1, 10, 10)              # ours has the larger z_index; the other Space's window does not count
    lw["windows"][1]["z_index"] = 7
    assert not spot_visible(driver_stack(lw), 5, 1, 10, 10)          # the other app came in front of it
    lw["windows"][0]["z_index"] = None
    assert driver_stack(lw) is None                                   # stacking unknown: no guess


def test_menu_item_with_an_ellipsis_is_found_from_the_driver_refusal(tmp_path):
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    orig = d.call

    async def call(tool, args, timeout):
        if tool == "invoke_menu" and args.get("path") == ["File", "Save"]:
            d.calls.append((tool, args))
            return {"refusal": {"code": "driver_error", "message": 'invoke_menu: path segment 1 "Save" was not found under "File". '
                                'Items there: "New", "Open…", "Save…", "Save As…", "Print…". No menu window this call opened is still on screen.'}}
        return await orig(tool, args, timeout)
    d.call = call
    d.window = {**d.window, "pid": 1, "window_id": 5}
    d.windows = [{"window_id": 5, "pid": 1, "app_name": "Calculator", "title": "Untitled", "bounds": {"x": 0, "y": 0, "width": 9, "height": 9},
                  "z_index": 1}]
    c.mem.targets[("window_id", "5")] = ("com.apple.calculator", "Calculator")      # as if list_windows had shown it
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 5}))
    r = run(c.invoke("invoke_menu", {"pid": 1, "window_id": 5, "path": ["File", "Save"]}))
    sent = [a["path"] for t, a in d.calls if t == "invoke_menu"]
    assert sent[-1] == ["File", "Save…"] and r["result"].get("resolved_path") == ["File", "Save…"]


def test_a_resolved_menu_item_is_what_the_in_front_retry_sends(tmp_path):
    c, d, _ = make_vm(tmp_path)
    c.set_approval(False)
    orig = d.call

    async def call(tool, args, timeout):
        if tool == "invoke_menu":
            d.calls.append((tool, args))
            if args.get("path") == ["File", "Save"]:
                return {"refusal": {"code": "driver_error", "message": 'invoke_menu: path segment 1 "Save" was not found under "File". '
                                    'Items there: "New", "Save…", "Save As…".'}}
            if not d.__dict__.get("fronted"):
                d.fronted = True
                return {"refusal": {"code": "background_unavailable", "message": "the app must be in front for this menu command"}}
            return {"ok": True}
        return await orig(tool, args, timeout)
    d.call = call
    d.window = {**d.window, "pid": 1, "window_id": 5}
    c.mem.targets[("window_id", "5")] = ("com.apple.calculator", "Calculator")
    run(c.invoke("get_window_state", {"pid": 1, "window_id": 5}))
    run(c.invoke("invoke_menu", {"pid": 1, "window_id": 5, "path": ["File", "Save"]}))
    sent = [a["path"] for t, a in d.calls if t == "invoke_menu"]
    assert sent[0] == ["File", "Save"] and all(p == ["File", "Save…"] for p in sent[1:]) and len(sent) >= 3


def test_pages_are_never_opened_on_the_users_screen(tmp_path):
    """An app handed a URL raises its window (Chrome switched the user's Space even through `open -g`): on the user's own desktop
    launch_app with urls is refused before anything is sent; the plain launch still works."""
    c, d, _ = make(tmp_path)
    c.set_approval(False)
    c.state.apps = ["com.google.chrome"]
    with pytest.raises(ToolError) as e:
        run(c.invoke("launch_app", {"bundle_id": "com.google.Chrome", "urls": ["https://example.com"]}))
    assert e.value.code == "needs_own_desktop" and "user_browser" in str(e.value)
    assert not [a for t, a in d.calls if t == "launch_app"]
    run(c.invoke("launch_app", {"bundle_id": "com.google.Chrome"}))
    assert [a for t, a in d.calls if t == "launch_app"]


def test_frozen_app_probes_permissions_with_its_own_subcommand_and_coalesces(monkeypatch):
    """The frozen vixi-node rejected `-I -c` ('invalid choice'): every poll spawned a 46 MB process for nothing and fell back
    to the stale in-process answer. It now runs `vixi-node _tcc-probe`, and one probe serves callers for a few seconds."""
    import asyncio
    import sys
    from hermes_node import cli
    from hermes_node.tools.computer import driver as cm
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    assert cm._tcc_probe_argv() == [sys.executable, "_tcc-probe"]
    monkeypatch.setattr(cm, "_tcc_here", lambda: {"accessibility": True, "screen_recording": False})
    assert cli.main(["_tcc-probe"]) == 0
    monkeypatch.delattr(sys, "frozen")
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(cm, "_tcc_cache", None)
    probes = []

    async def probe():
        probes.append(1)
        await asyncio.sleep(0.01)
        return {"accessibility": True, "screen_recording": True}
    monkeypatch.setattr(cm, "_tcc_probe", probe)

    async def many():
        return await asyncio.gather(*(cm._tcc_fresh() for _ in range(5)))
    got = run(many())
    assert probes == [1] and all(g == {"accessibility": True, "screen_recording": True} for g in got)
    run(cm._tcc_fresh())
    assert probes == [1]                         # cached for TCC_FRESH_TTL_S

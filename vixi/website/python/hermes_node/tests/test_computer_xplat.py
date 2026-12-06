"""Windows and Linux screen control: the cua-driver 0.44 daemon + per-agent links (driver.DirectDriver) behind the unchanged Computer.

Driven by a fake driver (tests/fakes/fake_cua_xplat.py) that answers from fixtures: tests/fixtures/cua_linux_recorded.json is a recording
of the REAL Linux driver 0.38.0 (Xvfb + AT-SPI + Mousepad); tests/fixtures/cua_windows.json is a contract fixture from the Windows
driver's own tool descriptions. Ported from rebuild/w7-winlinux (test_computer_xplat.py / test_computer_policy.py), adapted to this node.
"""

import asyncio
import json
import sys
from pathlib import Path

import pytest

from hermes_node.tools import ToolError
from hermes_node.tools.computer import Computer, manifest_text, valid_bundle_id
from hermes_node.tools.computer import xplat
from hermes_node.tools.computer.driver import DirectDriver, LocalDriver, find_driver_binary, is_protected, make_driver
from hermes_node.tools.computer.guard import is_risky, is_secret

HERE = Path(__file__).parent
FAKE = HERE / "fakes" / "fake_cua_xplat.py"
LINUX = HERE / "fixtures" / "cua_linux_recorded.json"
WINDOWS = HERE / "fixtures" / "cua_windows.json"
MOUSEPAD = "org.xfce.mousepad"
NOTEPAD = "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App"


def run(coro):
    return asyncio.run(coro)


@pytest.fixture
def linux(tmp_path, monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setenv("DISPLAY", ":99")
    monkeypatch.setenv("XDG_SESSION_TYPE", "x11")
    monkeypatch.setenv("FAKE_FIXTURE", str(LINUX))
    monkeypatch.setenv("FAKE_LOG", str(tmp_path / "fake.log"))
    monkeypatch.setenv("HERMES_NODE_CUA_DRIVER", str(FAKE))
    monkeypatch.delenv("FAKE_BG_REFUSE", raising=False)
    return tmp_path


@pytest.fixture
def windows(tmp_path, monkeypatch):
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setenv("FAKE_FIXTURE", str(WINDOWS))
    monkeypatch.setenv("FAKE_LOG", str(tmp_path / "fake.log"))
    monkeypatch.setenv("HERMES_NODE_CUA_DRIVER", str(FAKE))
    monkeypatch.delenv("FAKE_BG_REFUSE", raising=False)
    return tmp_path


def calls(home: Path) -> list[dict]:
    p = home / "fake.log"
    return [json.loads(x) for x in p.read_text().splitlines()] if p.exists() else []


def computer(home: Path, apps: list[str]) -> tuple[Computer, list[str]]:
    asked: list[str] = []

    async def approval(summary, kind, t):
        asked.append(summary)
        return True
    c = Computer(home, approval=approval)
    c.state.apps = apps
    c.mem.targets.clear()          # (conftest seeds pids 1 and 8 as Mac windows: not here)
    c.mem.pid_bundle.clear()
    return c, asked


# ---------------------------------------------------------------- driver selection, binary, supported
def test_the_driver_is_the_direct_stdio_driver_off_macos_and_unchanged_on_macos(tmp_path, monkeypatch):
    for plat, kind in (("linux", DirectDriver), ("win32", DirectDriver), ("darwin", LocalDriver)):
        monkeypatch.setattr(sys, "platform", plat)
        assert isinstance(make_driver(FAKE, tmp_path), kind)


def test_the_bundled_driver_is_found_next_to_the_app(tmp_path, monkeypatch):
    monkeypatch.delenv("HERMES_NODE_CUA_DRIVER", raising=False)
    monkeypatch.setattr(sys, "platform", "win32")
    app = tmp_path / "Vixi AI"
    (app / "node").mkdir(parents=True)
    (app / "cua-driver").mkdir()
    exe = app / "cua-driver" / "cua-driver.exe"
    exe.write_text("x")
    exe.chmod(0o755)
    monkeypatch.setattr(sys, "executable", str(app / "node" / "python.exe"))
    assert find_driver_binary(tmp_path / "home") == exe
    monkeypatch.setattr(sys, "platform", "linux")      # deb / AppImage: <prefix>/bin/vixi-node, <prefix>/lib/Vixi AI/cua-driver/
    lib = tmp_path / "usr" / "lib" / "Vixi AI" / "cua-driver"
    lib.mkdir(parents=True)
    (lib / "cua-driver").write_text("x")
    (lib / "cua-driver").chmod(0o755)
    monkeypatch.setattr(sys, "executable", str(tmp_path / "usr" / "bin" / "vixi-node"))
    monkeypatch.setattr(xplat.shutil, "which", lambda n: None)
    assert find_driver_binary(tmp_path / "home") == lib / "cua-driver"


def test_supported_needs_the_driver_and_a_desktop(tmp_path, monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.delenv("HERMES_NODE_CUA_DRIVER", raising=False)
    monkeypatch.setattr(xplat, "driver_candidates", lambda home, platform=None: [])
    assert Computer(tmp_path).supported() is False                  # no driver: hands.py says "not available on Linux yet"
    monkeypatch.setenv("HERMES_NODE_CUA_DRIVER", str(FAKE))
    monkeypatch.setattr(xplat, "driver_candidates", lambda home, platform=None: [FAKE])
    monkeypatch.setenv("DISPLAY", ":0")
    assert Computer(tmp_path).supported() is True
    monkeypatch.delenv("DISPLAY")
    monkeypatch.delenv("WAYLAND_DISPLAY", raising=False)
    monkeypatch.delenv("XDG_SESSION_TYPE", raising=False)
    assert Computer(tmp_path).supported() is False                  # a headless shell can never drive a screen
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(xplat, "windows_session_id", lambda: 0)
    assert Computer(tmp_path).supported() is False                  # a Windows service has no desktop
    monkeypatch.setattr(sys, "platform", "darwin")
    assert Computer(tmp_path).supported() is True


# ---------------------------------------------------------------- the real Linux driver's answers, end to end
def test_linux_flow_on_the_recorded_driver(linux):
    c, asked = computer(linux, [MOUSEPAD])

    async def go():
        st = await c.status()
        assert st["supported"] and st["ready"] and st["permissions"]["accessibility"]
        apps = await c.invoke("list_apps", {})
        names = [a.get("bundle_id") for a in apps["result"]["apps"]]
        assert names == [MOUSEPAD]                 # only the allowed app; the settings entry that claims the same pid is not it
        wins = await c.invoke("list_windows", {})
        assert [w["window_id"] for w in wins["result"]["windows"]] == [2097155]
        state = await c.invoke("get_window_state", {"pid": 25, "window_id": 2097155})
        assert state["images"] and state["images"][0]["mime"] == "image/png"
        text = next(e for e in c.mem.snapshots.values() if isinstance(e, dict) and e.get("role") == "text" and e.get("label") == "hello")
        await c.invoke("type_text", {"pid": 25, "window_id": 2097155, "element_token": text["element_token"], "text": " world"})
        await c.invoke("get_window_state", {"pid": 25, "window_id": 2097155})
        await c.invoke("hotkey", {"pid": 25, "window_id": 2097155, "keys": ["cmd", "a"]})
        await c.emergency_stop_driver()
    run(go())
    log = calls(linux)
    start = log[0]
    assert start["start"][:2] == ["serve", "--socket"]                      # the daemon, as on macOS; each agent links to it
    assert [x["start"][:2] for x in log if "start" in x][1] == ["mcp", "--socket"]
    assert start["env"]["CUA_DRIVER_PERMISSION_MODE"] == "bounded" and start["env"]["CUA_DRIVER_CAPABILITY_MANIFEST_APPROVED"] == "1"
    assert start["env"]["CUA_DRIVER_RS_TELEMETRY_ENABLED"] == "0"
    manifest = Path(start["env"]["CUA_DRIVER_CAPABILITY_MANIFEST_FILE"]).read_text()
    assert f'bundle_id: "{MOUSEPAD}"' in manifest and "expires_after: 8h" in manifest
    tools = [x["tool"] for x in log if "tool" in x]
    assert tools[0] == "health_report" and "start_session" in tools
    hot = [x["args"] for x in log if x.get("tool") == "hotkey"]
    assert hot and hot[-1]["keys"] == ["ctrl", "a"]                           # cmd is ctrl here
    assert asked                                                             # input asked on this computer first


def test_a_background_refusal_is_returned_never_pushed_to_the_foreground(linux, monkeypatch):
    """The driver never puts a window in front behind the session's back: background_unavailable comes back as it is, and the session
    decides (the hand-off gate on the user's desktop: only while the user is idle; straight to the foreground on Vixi's own)."""
    monkeypatch.setenv("FAKE_BG_REFUSE", "press_key,hotkey")
    d = DirectDriver(FAKE, "linux", sock=linux / "cua.sock")
    mp = linux / "m.yaml"
    mp.write_text(manifest_text([MOUSEPAD], platform="linux"))

    async def go():
        await d.start(mp)
        try:
            return await d.call("press_key", {"pid": 25, "window_id": 2097155, "key": "return"}, 10)
        finally:
            await d.stop()
    res = run(go())
    assert (res.get("refusal") or {}).get("driver_code") == "background_unavailable" and res.get("via") is None
    keys = [x["args"] for x in calls(linux) if x.get("tool") == "press_key"]
    assert [k.get("delivery_mode") for k in keys] == [None] and keys[0]["key"] == "enter"


def test_without_a_daemon_the_host_falls_back_to_one_stdio_driver(linux, monkeypatch):
    monkeypatch.setenv("FAKE_NO_DAEMON", "1")
    d = DirectDriver(FAKE, "linux", sock=linux / "cua.sock")
    mp = linux / "m.yaml"
    mp.write_text(manifest_text([MOUSEPAD], platform="linux"))

    async def go():
        await d.start(mp)
        try:
            return d.running(), d._daemon
        finally:
            await d.stop()
    up, daemon = run(go())
    assert up and daemon is None and [x["start"][0] for x in calls(linux) if "start" in x] == ["serve", "mcp"]


def test_a_desktop_driver_never_falls_back(linux, monkeypatch):
    monkeypatch.setenv("FAKE_NO_DAEMON", "1")
    d = DirectDriver(FAKE, "linux", sock=linux / "cua.sock", fallback=False, name="vixi-main")
    mp = linux / "m.yaml"
    mp.write_text(manifest_text([MOUSEPAD], platform="linux"))
    with pytest.raises(ToolError) as e:
        run(d.start(mp))
    assert e.value.code == "driver_failed"


def test_launching_a_running_single_instance_app_answers_its_window(linux, monkeypatch):
    """Real Linux 0.38: Mousepad already running -> D-Bus activation, no new window, launch_handoff_timeout. The running entry answers."""
    rec = next(c for c in json.loads(LINUX.read_text())["calls"] if c["tool"] == "launch_app")
    assert rec["structuredContent"]["code"] == "launch_handoff_timeout"
    monkeypatch.setenv("FAKE_ANSWERS", json.dumps({"launch_app": {"isError": True, "structuredContent": rec["structuredContent"], "text": rec["text"]}}))
    d = DirectDriver(FAKE, "linux")
    mp = linux / "m.yaml"
    mp.write_text(manifest_text([MOUSEPAD], platform="linux"))

    async def go():
        await d.start(mp)
        try:
            return await d.call("launch_app", {"bundle_id": MOUSEPAD}, 10)
        finally:
            await d.stop()
    res = run(go())
    assert res["pid"] == 25 and res["running"] and res["windows"][0]["window_id"] == 2097155 and res["bundle_id"] == MOUSEPAD
    assert [x["args"] for x in calls(linux) if x.get("tool") == "launch_app"] == [{"name": MOUSEPAD}]


def test_installed_apps_lists_desktop_entries_with_never_flags_before_any_app_is_allowed(linux):
    c, _ = computer(linux, [])
    apps = run(c.installed_apps())
    ids = {a["id"]: a for a in apps}
    assert MOUSEPAD in ids and ids[MOUSEPAD]["name"] == "Mousepad" and not ids[MOUSEPAD]["never"]
    assert "org.xfce.mousepad-settings" in ids                  # installed entries are listed too
    assert not c.driver.running()                              # started only for the listing, stopped again
    assert "sh" not in ids and "Xvfb" not in ids               # background processes are no apps


def test_linux_manifest_refusal_reaches_the_agent_as_a_refusal(linux):
    rec = json.loads(LINUX.read_text())["outside_manifest"]
    assert rec["isError"] and rec["structuredContent"]["refusal"]["code"] == "bounded_resource_outside_manifest"


# ---------------------------------------------------------------- Windows (contract fixture)
def test_windows_ids_launch_and_listing(windows):
    c, asked = computer(windows, [NOTEPAD])

    async def go():
        st = await c.status()
        assert st["supported"] and st["ready"]
        apps = (await c.invoke("list_apps", {}))["result"]["apps"]
        assert [a["bundle_id"] for a in apps] == [NOTEPAD]
        res = await c.invoke("launch_app", {"bundle_id": NOTEPAD})
        assert res["result"]["pid"] == 4120
        await c.invoke("list_windows", {})
        await c.invoke("get_window_state", {"pid": 4120, "window_id": 66001})
        with pytest.raises(ToolError) as e:        # the UIA Edit labelled Password is a secret field
            await c.invoke("type_text", {"pid": 4120, "window_id": 66001, "element_token": "s00000001:2", "text": "hunter2"})
        assert e.value.code == "secret_field"
        await c.invoke("type_text", {"pid": 4120, "window_id": 66001, "element_token": "s00000001:1", "text": "hello"})
        await c.emergency_stop_driver()
    run(go())
    log = calls(windows)
    launch = [x["args"] for x in log if x.get("tool") == "launch_app"]
    assert launch and launch[0].get("aumid") == NOTEPAD and "bundle_id" not in launch[0]
    assert not any(x.get("tool") == "type_text" and x["args"].get("text") == "hunter2" for x in log)


def test_windows_app_ids_from_list_apps_rows():
    rows = json.loads(WINDOWS.read_text())["answers"]["list_apps"]
    res, launch = xplat.canonical_apps(rows, set(), "win32")
    ids = [r["bundle_id"] for r in res["apps"]]
    assert ids == [NOTEPAD, "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App", "paintdotnet.exe", "regedit.exe", "cmd.exe", "bitwarden.exe", None]
    assert launch["paintdotnet.exe"] == '"C:\\Program Files\\paint.net\\paintdotnet.exe"'
    assert xplat.launch_args("paintdotnet.exe", launch, "win32") == {"launch_path": launch["paintdotnet.exe"]}
    assert xplat.launch_args("mspaint.exe", {}, "win32") == {"name": "mspaint"}
    assert xplat.launch_args("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App", launch, "win32") == {"aumid": "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"}
    assert xplat.launch_args("org.gnome.TextEditor", {}, "linux") == {"name": "org.gnome.TextEditor"}


def test_a_running_exe_the_driver_names_only_by_its_image_is_still_that_app():
    # recorded from cua-driver 0.72.0 on Windows 11 (Edge started with flags; its shortcut row is a separate, not-running row)
    rows = {"apps": [
        {"name": "msedge.exe", "pid": 4380, "running": True, "kind": "desktop", "bundle_id": None, "launch_path": None},
        {"name": "explorer.exe", "pid": 6064, "running": True, "kind": "desktop", "bundle_id": None, "launch_path": None},
        {"name": "Microsoft Edge", "pid": 0, "running": False, "kind": "desktop", "bundle_id": "msedge.exe",
         "launch_path": '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --source-shortcut-location=start-menu'},
        {"name": "svchost", "pid": 700, "running": True, "kind": None, "bundle_id": None, "launch_path": None},
        {"name": "C:\\x\\evil.exe", "pid": 701, "running": True, "kind": "desktop", "bundle_id": None, "launch_path": None}]}
    res, launch = xplat.canonical_apps(rows, set(), "win32")
    assert [r["bundle_id"] for r in res["apps"]] == ["msedge.exe", "explorer.exe", "msedge.exe", None, None]
    assert xplat.protected_xplat("explorer.exe")      # as before for any exe: allowable, every action asks
    assert launch["msedge.exe"].startswith('"C:\\Program Files (x86)')      # the shortcut's launcher, not the running row's nothing


def test_keys_translate_per_platform():
    assert xplat.translate_args("hotkey", {"keys": ["cmd", "shift", "s"]}, {}, "win32")["keys"] == ["ctrl", "shift", "s"]
    assert xplat.translate_args("hotkey", {"keys": ["command", "option", "super"]}, {}, "win32")["keys"] == ["ctrl", "alt", "win"]
    assert xplat.translate_args("hotkey", {"keys": ["win", "l"]}, {}, "linux")["keys"] == ["super", "l"]
    assert xplat.translate_args("press_key", {"key": "return", "modifiers": ["cmd"]}, {}, "linux") == {"key": "enter", "modifiers": ["ctrl"]}


# ---------------------------------------------------------------- policy floors (ported from W7's test_computer_policy.py)
@pytest.mark.parametrize("plat,app", [
    ("win32", "consent.exe"), ("win32", "CredentialUIBroker.exe"), ("win32", "regedit.exe"), ("win32", "SecHealthUI.exe"),
    ("win32", "1Password.exe"), ("win32", "KeePassXC.exe"), ("win32", "vixi-ai.exe"), ("win32", "cua-driver.exe"),
    ("win32", "Microsoft.SecHealthUI_8wekyb3d8bbwe!SecHealthUI"), ("win32", "AgileBits.1Password_abc123!App"),
    ("linux", "polkit-gnome-authentication-agent-1"), ("linux", "org.gnome.seahorse.Application"), ("linux", "pinentry-gnome3"),
    ("linux", "org.kde.kwalletmanager5"), ("linux", "org.keepassxc.KeePassXC"), ("linux", "com.bitwarden.desktop"), ("linux", "vixi-ai"),
    ("linux", "dev.tavix.desktop"), ("linux", "ssh-askpass"), ("linux", "com.1password.1password"),
])
def test_never_allowed_off_macos(plat, app):
    assert not valid_bundle_id(app, plat), app
    assert app.lower() not in manifest_text([app], platform=plat).lower()


@pytest.mark.parametrize("plat,app", [("win32", "notepad.exe"), ("win32", NOTEPAD), ("win32", "paintdotnet.exe"),
                                      ("linux", MOUSEPAD), ("linux", "org.gnome.TextEditor"), ("linux", "gnome-calculator")])
def test_ordinary_apps_are_allowable(plat, app):
    assert valid_bundle_id(app, plat), app


def test_protected_apps_ask_and_mac_floors_are_unchanged():
    for app in ("cmd.exe", "powershell.exe", "explorer.exe", "org.gnome.Terminal", "org.gnome.Nautilus", "gnome-control-center"):
        assert is_protected(app), app
        assert is_risky("click", {"pid": 1}, None, app)
    # macOS keeps its own rules: password managers stay protected (allowable, always asking), our own ids are refused
    assert valid_bundle_id("com.1password.1password", "darwin") and is_protected("com.1password.1password")
    assert not valid_bundle_id("dev.tavix.mac", "darwin") and not valid_bundle_id("com.trycua.driver", "darwin")
    assert not valid_bundle_id("dev.tavix.desktop", "linux") and not valid_bundle_id("dev.tavix.x_abc!App", "win32")


def test_windows_and_linux_chords_ask_only_off_macos(monkeypatch):
    for chord in (["alt", "f4"], ["ctrl", "w"], ["ctrl", "alt", "delete"], ["ctrl", "shift", "esc"], ["win", "l"], ["super", "l"],
                  ["ctrl", "alt", "backspace"], ["ctrl", "alt", "f3"], ["shift", "delete"]):
        monkeypatch.setattr(sys, "platform", "win32")
        assert is_risky("hotkey", {"keys": chord}, None, "notepad.exe"), chord
        monkeypatch.setattr(sys, "platform", "darwin")
        assert not is_risky("hotkey", {"keys": chord}, None, "com.apple.TextEdit"), chord
    monkeypatch.setattr(sys, "platform", "linux")
    assert not is_risky("hotkey", {"keys": ["ctrl", "a"]}, None, MOUSEPAD)
    assert is_risky("hotkey", {"keys": ["cmd", "w"]}, None, MOUSEPAD)        # the Mac spelling still counts


def test_secret_fields_on_uia_and_atspi():
    assert is_secret({"role": "password text", "label": ""})            # AT-SPI
    assert is_secret({"role": "Edit", "label": "Password"})             # UIA, by label
    assert is_secret({"role": "Edit", "label": "x", "is_password": True})
    assert not is_secret({"role": "text", "label": "a letter about my password"})     # a Linux document's text is not a field
    assert not is_secret({"role": "push button", "label": "Show password"})


def test_health_report_is_the_permission_answer():
    rec = next(c for c in json.loads(LINUX.read_text())["calls"] if c["tool"] == "health_report")["structuredContent"]
    h = xplat.read_health(rec)
    assert h["accessibility"] and h["screen_recording"] and h["version"] == "0.38.0"      # (the recording is 0.38's)
    bad = {**rec, "overall": "degraded", "checks": [{"name": "ax_capability", "status": "fail", "message": "org.a11y.Bus not reachable"},
                                                    {"name": "screen_capture_capability", "status": "pass"}]}
    h = xplat.read_health(bad)
    assert not h["accessibility"] and h["screen_recording"] and "a11y" in h["hint"]
    assert not xplat.version_ok("0.38.0") and xplat.version_ok("0.44.0") and xplat.version_ok("1.0.0")


def test_the_computer_package_runs_no_shell_off_macos():
    """No shell, PowerShell or script host in the Windows/Linux path (W7 TST-WIN-002): every action is a driver tool call."""
    src = (HERE.parent / "src" / "hermes_node" / "tools" / "computer" / "xplat.py").read_text()
    for bad in ("import subprocess", "os.system", "-Command", "shell=True", "create_subprocess"):
        assert bad not in src, bad


def test_a_failed_start_is_not_retried_in_a_storm(linux, monkeypatch):
    """Every driver start is a new accessibility client on the user's desktop: a driver that dies at once must not be restarted on
    every call (GNOME Shell 46 crashed under such a storm). The same error comes back until the cool-down ends; a changed manifest
    (an app allowed or removed) may try again at once."""
    monkeypatch.setenv("FAKE_NO_DAEMON", "1")
    d = DirectDriver(FAKE, "linux", sock=linux / "cua.sock", fallback=False, name="vixi-main")
    mp = linux / "m.yaml"
    mp.write_text(manifest_text([MOUSEPAD], platform="linux"))

    def starts() -> int:
        return len([x for x in calls(linux) if "start" in x])

    async def go():
        errs = []
        for _ in range(5):
            with pytest.raises(ToolError) as e:
                await d.start(mp)
            errs.append(e.value.code)
        n = starts()
        mp.write_text(manifest_text([MOUSEPAD, "org.gnome.Calculator"], platform="linux"))
        with pytest.raises(ToolError):
            await d.start(mp)
        return errs, n, starts()
    errs, n, after = run(go())
    assert errs == ["driver_failed"] * 5 and n == 1 and after == 2

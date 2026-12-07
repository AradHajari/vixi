"""``vixi desktop`` finds the app a Vixi build writes: ``Vixi Dev.app``, ``Vixi Dev.exe``, ``linux-unpacked/Vixi Dev``.

Upstream's CLI resolves its desktop app by the literal name ``Hermes`` (main_desktop, doctor, the GUI uninstaller, the
Linux launcher entry, the macOS cache sweep, install.ps1 ``-IncludeDesktop``); a Vixi build never writes that name, so
``vixi desktop`` rebuilt every time, the installer failed with "desktop build produced no Hermes.exe", and the
uninstaller missed the app. vixi/backend/desktop_names.py holds the names, from apps/desktop/product-identity.cjs.

The per-OS resolution tests run on their own host (``platforms(...)``; CI runs all three): the layout is the one
electron-builder writes there, and ``sys.platform`` is never faked.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from vixi.backend import desktop_names

REPO = Path(__file__).resolve().parents[2]
WINDOWS_DIRS = ("win-unpacked", "win-ia32-unpacked", "win-arm64-unpacked")


def _identity(variant: str) -> dict:
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed")
    script = ("const f = require.resolve(process.argv[1]); const i = require(f);"
              " console.log(JSON.stringify({displayName: i.displayName, appId: i.appId,"
              " windowsExecutableName: i.windowsExecutableName}))")
    env = {k: v for k, v in os.environ.items() if k not in ("HERMES_PAYLOAD_TAG", "HERMES_BUILD_COMMIT")}
    env["HERMES_DESKTOP_VARIANT"] = variant
    out = subprocess.run([node, "-e", script, str(REPO / "apps/desktop/product-identity.cjs")], env=env,
                         capture_output=True, text=True, timeout=60, check=True).stdout
    return json.loads(out)


def test_the_names_are_product_identitys():
    """Each variant's displayName and appId, as electron-builder names the artifacts."""
    for variant, name, app_id in (("", desktop_names.SOURCE_BUILD, desktop_names.APP_IDS[0]),
                                  ("bundled", desktop_names.RELEASE, desktop_names.APP_IDS[1]),
                                  ("light", desktop_names.LIGHT, desktop_names.APP_IDS[2])):
        identity = _identity(variant)
        assert identity["displayName"] == name, variant
        assert identity["windowsExecutableName"] == name, variant  # win.executableName outside commit builds
        assert identity["appId"] == app_id, variant
    tokens = json.loads((REPO / "vixi/brand/tokens.json").read_text(encoding="utf-8"))["identity"]
    assert desktop_names.RELEASE == tokens["pascal"] and desktop_names.APP_IDS[1] == tokens["appId"]


def test_the_name_helpers():
    assert desktop_names.SOURCE_BUILD == "Vixi Dev" and desktop_names.APP_NAMES[0] == "Vixi Dev"
    assert desktop_names.windows_executables() == ("Vixi Dev.exe", "Vixi.exe", "Vixi Light.exe")
    assert desktop_names.mac_bundles() == ("Vixi Dev.app", "Vixi.app", "Vixi Light.app")
    assert desktop_names.mac_executable(Path("/Applications/Vixi Dev.app")) == Path(
        "/Applications/Vixi Dev.app/Contents/MacOS/Vixi Dev")
    assert "/Vixi.app/Contents/MacOS/Vixi" in desktop_names.mac_executable_suffixes()
    assert desktop_names.linux_executables()[:2] == ("Vixi Dev", "vixi dev")
    assert not any("Hermes" in name or "hermes" in name for name in desktop_names.linux_executables())


def _touch(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"")
    return path


@pytest.mark.platforms("macos")
def test_vixi_desktop_finds_the_mac_build(tmp_path):
    from hermes_cli.main_desktop import _desktop_packaged_executable_in

    _touch(tmp_path / "mac-arm64" / "Hermes.app" / "Contents" / "MacOS" / "Hermes")  # an upstream build: not ours
    assert _desktop_packaged_executable_in(tmp_path) is None
    exe = _touch(tmp_path / "mac-arm64" / "Vixi Dev.app" / "Contents" / "MacOS" / "Vixi Dev")
    assert _desktop_packaged_executable_in(tmp_path) == exe


@pytest.mark.platforms("windows")
def test_vixi_desktop_finds_the_windows_build(tmp_path):
    from hermes_cli.main_desktop import _desktop_packaged_executable_in

    _touch(tmp_path / "win-unpacked" / "Hermes.exe")
    assert _desktop_packaged_executable_in(tmp_path) is None
    exe = _touch(tmp_path / "win-unpacked" / "Vixi Dev.exe")
    assert _desktop_packaged_executable_in(tmp_path) == exe


@pytest.mark.platforms("linux")
def test_vixi_desktop_finds_the_linux_build(tmp_path):
    from hermes_cli.linux_desktop_entry import _desktop_argv_tail  # the persisted launcher's skip-build check
    from hermes_cli.main_desktop import _desktop_packaged_executable_in

    _touch(tmp_path / "linux-unpacked" / "hermes")
    assert _desktop_packaged_executable_in(tmp_path) is None
    exe = _touch(tmp_path / "linux-unpacked" / "Vixi Dev")
    assert _desktop_packaged_executable_in(tmp_path) == exe
    root = tmp_path / "checkout"
    _touch(root / "apps" / "desktop" / "release" / "linux-unpacked" / "Vixi Dev")
    assert _desktop_argv_tail(root) == ["desktop", "--skip-build"]


@pytest.mark.platforms("macos")
def test_the_installed_mac_app_is_vixis(tmp_path, monkeypatch):
    """``vixi desktop`` launches an installed ``/Applications/Vixi.app``; the doctor's TCC probe and a running app's
    bundle are the checkout's ``Vixi Dev.app``; the uninstaller knows both, and Vixi's caches."""
    from hermes_cli import doctor_platform, gui_uninstall, uninstall

    monkeypatch.setenv("HOME", str(tmp_path))
    apps = gui_uninstall.packaged_gui_app_paths()
    assert Path("/Applications/Vixi.app") in apps and tmp_path / "Applications" / "Vixi Dev.app" in apps
    assert not any("Hermes" in str(app) for app in apps)
    assert gui_uninstall.desktop_userdata_dir() == tmp_path / "Library" / "Application Support" / "Vixi"
    caches = [path.name for path in uninstall._macos_cache_leftover_dirs()]
    assert {"Vixi Dev", "Vixi", "dev.tavix.vixi", "dev.tavix.vixi-dev"} <= set(caches)
    assert "Hermes" not in caches and "com.nousresearch.hermes" not in caches
    bundle = tmp_path / "release" / "mac-arm64" / "Vixi Dev.app"
    bundle.mkdir(parents=True)
    monkeypatch.setattr(doctor_platform, "project_root_str", lambda: str(tmp_path / "x"))
    (tmp_path / "x" / "apps" / "desktop").mkdir(parents=True)
    (tmp_path / "x" / "apps" / "desktop" / "release").symlink_to(tmp_path / "release")
    assert doctor_platform._desktop_app_bundle() == tmp_path / "x" / "apps" / "desktop" / "release" / "mac-arm64" / "Vixi Dev.app"


@pytest.mark.platforms("windows")
def test_the_uninstaller_knows_the_windows_install(tmp_path, monkeypatch):
    from hermes_cli import gui_uninstall

    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    monkeypatch.setenv("APPDATA", str(tmp_path / "Roaming"))
    apps = gui_uninstall.packaged_gui_app_paths()
    assert tmp_path / "Programs" / "Vixi" in apps and tmp_path / "Programs" / "Vixi Dev" in apps
    assert gui_uninstall.desktop_userdata_dir() == tmp_path / "Roaming" / "Vixi"


@pytest.mark.platforms("linux")
def test_the_uninstaller_knows_the_linux_entries(tmp_path, monkeypatch):
    from hermes_cli import gui_uninstall

    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    names = [path.name for path in gui_uninstall.packaged_gui_app_paths()]
    assert {"dev.tavix.vixi-dev.desktop", "Vixi.desktop", "Vixi Dev.desktop"} <= set(names)
    assert gui_uninstall.desktop_userdata_dir() == tmp_path / "config" / "Vixi"


# ── install.ps1 -IncludeDesktop, as tavix.dev serves it ──────────────────────────────────────────────


def _served_ps1() -> str:
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed")
    script = ("import(process.argv[1]).then(m => process.stdout.write(m.servedInstaller('install.ps1')))")
    return subprocess.run([node, "-e", script, str(REPO / "vixi/site/scripts/sync-installers.mjs")],
                          capture_output=True, text=True, timeout=60, check=True).stdout


def test_install_ps1_include_desktop_probes_and_links_the_vixi_build():
    ps1 = _served_ps1()
    start = ps1.index("function Confirm-DesktopArtifact")
    confirm = ps1[start:ps1.index("\nfunction ", start + 1)]
    for unpacked in WINDOWS_DIRS:  # the same candidates main_desktop resolves
        assert f'"release\\{unpacked}\\Vixi Dev.exe"' in confirm
    assert "desktop build produced no Vixi Dev.exe" in confirm
    assert "'Vixi Dev.lnk'" in ps1
    assert "Hermes.exe" not in ps1 and "Hermes.lnk" not in ps1
    # Same name as product-identity's default variant writes, on the Python side too.
    assert f"{desktop_names.SOURCE_BUILD}.exe" == _identity("")["windowsExecutableName"] + ".exe"


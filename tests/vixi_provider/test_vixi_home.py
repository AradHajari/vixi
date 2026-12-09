"""The ``vixi`` command's home is Vixi's own (``vixi/backend/home.py``), never a Hermes install's ``~/.hermes``."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path, PurePosixPath, PureWindowsPath

import pytest

from vixi.backend import home

POSIX_HOME = PurePosixPath("/home/test")
WIN_HOME = PureWindowsPath("C:/Users/test")
WIN_LOCAL = WIN_HOME / "AppData" / "Local"


def resolve(env: dict[str, str], platform: str) -> str:
    user = WIN_HOME if platform == "win32" else POSIX_HOME
    return home.resolve_vixi_home(env, platform, lambda: user)


@pytest.mark.parametrize("platform", ["darwin", "linux"])
def test_posix_default_and_hermes_homes(platform):
    vixi = str(POSIX_HOME / ".vixi")
    assert resolve({}, platform) == vixi
    for inherited in ("/home/test/.hermes", "/home/test/.hermes/profiles/work", "~/.hermes"):
        assert resolve({"HERMES_HOME": inherited}, platform) == vixi, inherited
    assert resolve({"HERMES_HOME": "/srv/dev-home"}, platform) == "/srv/dev-home"  # explicit, not Hermes's
    assert resolve({"HERMES_HOME": "/home/test/.vixi/profiles/work"}, platform) == "/home/test/.vixi/profiles/work"
    assert resolve({"VIXI_HOME": "/data/vixi", "HERMES_HOME": "/home/test/.hermes"}, platform) == "/data/vixi"
    assert resolve({"HERMES_DATA_DIR_SUFFIX": "-canary"}, platform) == vixi + "-canary"


def test_windows_default_registry_home_and_legacy():
    env = {"LOCALAPPDATA": str(WIN_LOCAL)}
    vixi = str(WIN_LOCAL / "vixi")
    assert resolve(env, "win32") == vixi
    # setx HERMES_HOME by a Hermes install (default location, any case), and the legacy ~/.hermes.
    for inherited in (str(WIN_LOCAL / "hermes"), str(WIN_LOCAL / "HERMES" / "profiles" / "x"), str(WIN_HOME / ".hermes")):
        assert resolve({**env, "HERMES_HOME": inherited}, "win32") == vixi, inherited
    assert resolve({**env, "VIXI_HOME": "D:/vixi"}, "win32") == str(PureWindowsPath("D:/vixi"))


@pytest.mark.parametrize("argv0, expected", [
    ("/usr/local/bin/vixi", True), ("C:/x/vixi.exe", True), ("vixi-acp", True), ("vixi-canary", True),
    ("/x/vixi-script.py", True), ("/usr/local/bin/hermes", False), ("-c", False), ("vixit", False),
])
def test_vixi_command_names(argv0, expected, monkeypatch):
    monkeypatch.delattr(sys, home.COMMAND_FLAG, raising=False)
    assert home.is_vixi_command([argv0]) is expected


def test_hermes_command_keeps_upstreams_default(monkeypatch):
    monkeypatch.delattr(sys, home.COMMAND_FLAG, raising=False)
    env = {"HERMES_HOME": str(Path.home() / ".hermes")}
    home.pin_for_command(["/usr/local/bin/hermes"], env)
    assert env == {"HERMES_HOME": str(Path.home() / ".hermes")}


def test_launchers_mark_only_vixi_commands():
    from hermes_cli._launchers import _launcher_script

    root = Path(__file__).resolve().parents[2]
    vixi, hermes = _launcher_script("vixi", root, None), _launcher_script("hermes", root, None)
    assert "sys._vixi_command = True" in vixi and "pin_for_command" in vixi
    assert "_vixi_command" not in hermes and "vixi.backend.home" not in hermes
    assert vixi.index("sys._vixi_command = True\nsys._hermes_pin_default_home") > 0  # before hermes_bootstrap


def _bootstrap_home(tmp_path: Path, *, vixi: bool, hermes_home: str | None) -> str:
    """HERMES_HOME after ``import hermes_bootstrap`` in a fresh process, as a launcher runs it."""
    root = Path(__file__).resolve().parents[2]
    env = {k: v for k, v in os.environ.items() if k not in ("HERMES_HOME", "VIXI_HOME", "HERMES_DATA_DIR_SUFFIX")}
    env.update(HOME=str(tmp_path), USERPROFILE=str(tmp_path), PYTHONPATH=str(root))
    if hermes_home is not None:
        env["HERMES_HOME"] = hermes_home
    flag = "sys._vixi_command = True; " if vixi else ""
    code = f"import os, sys; {flag}sys._hermes_pin_default_home = True; import hermes_bootstrap; print(os.environ['HERMES_HOME'])"
    out = subprocess.run([sys.executable, "-c", code], env=env, cwd=root, capture_output=True, text=True, timeout=60, check=False)
    assert out.returncode == 0, out.stderr
    return out.stdout.strip().splitlines()[-1]


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX home layout")
def test_vixi_launcher_never_runs_on_a_hermes_home(tmp_path):
    vixi = str(tmp_path / ".vixi")
    assert _bootstrap_home(tmp_path, vixi=True, hermes_home=None) == vixi
    assert _bootstrap_home(tmp_path, vixi=True, hermes_home=str(tmp_path / ".hermes")) == vixi
    assert _bootstrap_home(tmp_path, vixi=False, hermes_home=None) == str(tmp_path / ".hermes")  # `hermes` unchanged
    assert not (tmp_path / ".hermes").exists()

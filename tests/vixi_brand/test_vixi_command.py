"""``vixi`` runs everywhere ``hermes`` does, and every process-identity check knows it.

Every launcher is published under both names (pyproject scripts, source-install launchers, desktop
payload, Docker). A process started as ``vixi`` must count as this CLI wherever upstream matches its
own name: gateway liveness, profile ownership, the SQLite holder scan, the Windows updater and
migrator, the container argv reader. vixi/UPSTREAM-EDITS.md lists each edit.
"""

from __future__ import annotations

import tomllib
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]


def test_pyproject_publishes_vixi_for_the_same_entry_points():
    scripts = tomllib.loads((REPO / "pyproject.toml").read_text(encoding="utf-8"))["project"]["scripts"]
    assert scripts["vixi"] == scripts["hermes"] == "hermes_cli.main:main"
    assert scripts["vixi-acp"] == scripts["hermes-acp"]


def test_source_launchers_publish_vixi_beside_hermes():
    from hermes_cli import _install_repair, _launchers

    assert _launchers.ENTRY_POINTS["vixi"] == _launchers.ENTRY_POINTS["hermes"]
    assert _launchers.ENTRY_POINTS["vixi-acp"] == _launchers.ENTRY_POINTS["hermes-acp"]
    assert set(_launchers.WINDOWS_BIN_LAUNCHERS) == {"hermes", "hermes-acp", "vixi", "vixi-acp"}
    # Every published command has an entry point, and the repair list stays in lockstep.
    assert set(_launchers.WINDOWS_BIN_LAUNCHERS) == set(_launchers.ENTRY_POINTS)
    assert _install_repair._WINDOWS_BIN_LAUNCHERS == _launchers.WINDOWS_BIN_LAUNCHERS


def test_a_vixi_source_launcher_runs_the_cli_and_is_ours(tmp_path):
    from hermes_cli import _launchers

    script = _launchers._launcher_script("vixi", REPO, None)
    assert "from hermes_cli.main import main" in script
    # A user-bin convenience forwarding to the checkout's vixi launcher is recognised as this install's.
    convenience = tmp_path / "vixi"
    convenience.write_text(f"#!/bin/sh\nexec {REPO / '.hermes/bin/vixi'} \"$@\"\n", encoding="utf-8")
    assert _launchers._owns_launcher(convenience, REPO)


def test_a_payload_vixi_launcher_is_read_as_the_hermes_cli():
    """The bundled/Docker launcher (scripts/build/launchers.py) sets argv[0] to its own name; the gateway's
    process reader maps its inline source to ``-m hermes_cli.main`` either way."""
    import shlex

    from gateway.status import looks_like_gateway_command_line
    from gateway.status_inline_source import inline_bootstrap_argv
    from scripts.build.launchers import posix_launcher

    text = posix_launcher("vixi", "hermes_cli.main:main", python="py/bin/python", repo="code", site="site",
                          target="darwin-arm64")
    source = shlex.split(text.rsplit("exec \"$PYTHON\" -P -c ", 1)[1])[0]
    assert "sys.argv[0]='vixi'" in source
    tokens = ["/p/python", "-P", "-c", source, "gateway", "run"]
    assert inline_bootstrap_argv(tokens) == ["/p/python", "-m", "hermes_cli.main", "gateway", "run"]
    assert looks_like_gateway_command_line(" ".join(tokens))


@pytest.mark.parametrize("own", ["hermes", "hermes-canary"])
def test_cli_launcher_names_include_vixi(monkeypatch, own):
    from pm import environments

    monkeypatch.setattr(environments, "own_cli_command_name", lambda: own)
    environments.cli_launcher_names.cache_clear()
    try:
        names = environments.cli_launcher_names()
    finally:
        environments.cli_launcher_names.cache_clear()
    vixi = own.replace("hermes", "vixi", 1)
    assert {"hermes", "hermes.exe", "vixi", "vixi.exe", own, f"{own}.exe", vixi, f"{vixi}.exe"} == set(names)


@pytest.mark.parametrize("argv", [["/home/u/.local/bin/vixi", "gateway", "run"],
                                  ["C:/Users/u/AppData/Local/hermes/bin/vixi.exe", "gateway", "run"]])
def test_a_vixi_gateway_process_is_a_gateway(argv):
    from gateway.status import _gateway_command_subcommand

    assert _gateway_command_subcommand(" ".join(argv)) == "run"


def test_profile_ownership_counts_a_vixi_process():
    from hermes_cli.profiles import _is_hermes_argv

    assert _is_hermes_argv(["/usr/local/bin/vixi", "-p", "work", "gateway", "run"])
    assert _is_hermes_argv(["/usr/bin/python3", "/home/u/.local/bin/vixi-acp"])
    assert not _is_hermes_argv(["/usr/bin/python3", "/home/u/vixi-notes.py"])


def test_sqlite_holder_scan_counts_a_vixi_process():
    from persistence.sqlite._state.holders import _looks_like_hermes

    assert _looks_like_hermes(["/home/u/.local/bin/vixi", "chat"])
    assert _looks_like_hermes(["/mnt/c/bin/vixi-acp.exe"])
    assert not _looks_like_hermes(["/usr/bin/vixie"])


def test_windows_updater_and_migrator_find_a_vixi_entry():
    from hermes_cli.gateway_migrate_backends_windows import _entry_index

    assert _entry_index(["C:\\Users\\u\\bin\\vixi.exe", "gateway", "run"]) == 0


def test_container_argv_reader_strips_vixi_like_hermes():
    from hermes_cli.container_boot import _strip_container_argv_prefix

    assert _strip_container_argv_prefix(["/init", "/opt/hermes/docker/main-wrapper.sh", "vixi", "gateway", "run"]) == [
        "gateway", "run"]

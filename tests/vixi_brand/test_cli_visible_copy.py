"""Guard: what the install and update flow prints says Vixi and `vixi`, never Hermes or `hermes`.

Three layers, each run for real in an isolated HOME and HERMES_HOME:

- the CLI's text streams (vixi/backend/cli_stdio.py, installed by ``hermes_cli.main.main``'s stdio setup) and argparse's own
  messages (``HermesArgumentParser._print_message``): ``vixi --version``, ``update --check``, ``doctor``,
  ``setup --help``, ``--help``, an unknown command, and the gateway's start banner;
- the installers the site serves (vixi/site/scripts/sync-installers.mjs): every string they print, and a run of the
  served ``install.sh`` (``--help``, ``--manifest``). ``VIXI_INSTALL_E2E=1`` adds a real local install from this
  tree (minutes: it downloads uv, Python and the dependencies);
- the agent image's provenance marker (vixi/cloud/images/agent/provenance.py).

Allowed, because nobody reads them as the product's name (:func:`offending` strips them before it looks):

- the credit line, "Vixi is based on Hermes Agent by Nous Research (MIT)";
- paths and URLs (any word with a ``/``, and ``~/.hermes``-style dot names), since they name real files;
- identifiers: ``HERMES_*`` env var names, ``hermes_cli``-style module names, ``hermes-*`` package, skill, flag
  and ref names (``--hermes-home``, ``hermes-agent-dev``), the ``hermes.service`` unit and ``hermes.exe`` process
  names, the ``hermes:<subcommand>`` process kind ``update --help`` lists, the Nous Hermes 3/4 models.
"""

from __future__ import annotations

import io
import json
import os
import re
import shutil
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

from vixi.backend import brand, cli_stdio

REPO = Path(__file__).resolve().parents[2]
CREDIT = "Vixi is based on Hermes Agent by Nous Research (MIT)"
_ALLOWED = (
    re.compile(re.escape(CREDIT)),
    re.compile(r"\S*/\S*"),  # paths and URLs
    re.compile(r"(?<![\w])\.hermes\b"),  # ~/.hermes, .hermes/bin
    re.compile(r"\bHERMES_\w+"),  # env var names
    re.compile(r"\b\w+_hermes\b|\bhermes_\w+"),  # module and key names
    re.compile(r"[\w.-]*\bhermes-[\w.-]+|[\w.-]+-hermes\b"),  # package, skill, flag and ref names
    re.compile(r"\bhermes\.(?:service|exe)\b|\bhermes:<"),  # unit and process names, a process-kind value
    re.compile(r"\bHermes[- ]?\d"),  # the Nous Hermes 3/4 models
)
_BRAND = re.compile(r"\bhermes\b|\bHermes\b", re.ASCII)


def offending(text: str) -> list[str]:
    """Lines that still say Hermes or `hermes` once the allowed names above are taken out."""
    out = []
    for line in text.splitlines():
        stripped = line
        for pattern in _ALLOWED:
            stripped = pattern.sub(" ", stripped)
        if _BRAND.search(stripped):
            out.append(line)
    return out


def test_the_allowlist_keeps_names_and_catches_copy():
    kept = [CREDIT, "Inspect ~/.hermes/checkpoints/", "set HERMES_HOME", "vixi -s hermes-agent-dev,github-auth",
            "[--dir PATH] [--hermes-home PATH]", "Nous Research Hermes 3 & 4 models", "the hermes_cli package"]
    caught = ["Run `hermes update` to install it.", "Reload your shell to use hermes", "🩺 Hermes Doctor",
              "hermes: 'x' is not a command"]
    assert [line for line in kept if offending(line)] == []
    assert [line for line in caught if not offending(line)] == []


# ── the CLI's streams ─────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(("argv", "branded"), [
    (["update", "--check"], True),
    (["doctor"], True),
    (["setup"], True),
    (["gateway", "run"], True),
    (["-p", "work", "status"], True),
    (["--version"], True),
    ([], False),  # chat: the agent's replies
    (["chat", "-q", "hi"], False),
    (["-z", "hi"], False),
    (["sessions", "export", "-"], False),  # stored conversations
    (["config", "get", "model"], False),  # the user's own values
    (["skills", "list"], False),  # third-party text
    (["mcp", "serve"], False),  # a wire protocol
    (["acp"], False),
    (["gateway", "ensure", "--json"], False),  # machine output the desktop app parses
    (["some-plugin-command"], False),  # a plugin's own output
])
def test_which_commands_are_branded(argv, branded):
    from hermes_cli._parser import command_argv
    from hermes_cli.main import _BUILTIN_SUBCOMMANDS

    assert cli_stdio.should_brand(command_argv(argv), argv, _BUILTIN_SUBCOMMANDS) is branded


def test_the_stream_brands_each_write_and_passes_the_rest_through():
    sink = io.StringIO()
    stream = cli_stdio.BrandingStream(sink)
    print("  Run `hermes update` to install it.", file=stream)
    print("│                 🩺 Hermes Doctor                        │", file=stream)
    print("see ~/.hermes/config.yaml and HERMES_HOME", file=stream)
    stream.writelines(["Hermes says hi\n"])
    assert sink.getvalue().splitlines() == [
        "  Run `vixi update` to install it.",
        "│                 🩺 Vixi Doctor                          │",
        "see ~/.hermes/config.yaml and HERMES_HOME",
        "Vixi says hi",
    ]
    assert stream.getvalue() == sink.getvalue()  # everything else is the wrapped stream's


def test_a_command_after_a_label_keeps_the_label_column():
    """The curator notice (update_cmd_maint.py): only the gap after the command takes up the shorter name."""
    rows = ["  Preview now:  hermes curator run --dry-run", "  Docs:         https://tavix.dev/docs"]
    assert [brand.rebrand_text(row) for row in rows] == ["  Preview now:  vixi curator run --dry-run", rows[1]]
    assert brand.rebrand_text("    hermes chat -q x   Single query") == "    vixi chat -q x     Single query"


def test_a_failing_rule_never_breaks_a_write(monkeypatch):
    sink = io.StringIO()
    monkeypatch.setattr(cli_stdio, "rebrand_text", lambda _text: 1 / 0)
    cli_stdio.BrandingStream(sink).write("Run `hermes update`")
    assert sink.getvalue() == "Run `hermes update`"


def test_argparse_usage_keeps_its_wrapped_lines_under_the_prog():
    upstream = "usage: hermes [-h] [--version]\n              [--cpu-profile PATH]\n\nhermes: error: bad\n"
    assert brand.rebrand_argparse(upstream) == "usage: vixi [-h] [--version]\n            [--cpu-profile PATH]\n\nvixi: error: bad\n"


def _env(tmp_path: Path) -> dict[str, str]:
    home, user = tmp_path / "hermes-home", tmp_path / "user"
    home.mkdir(exist_ok=True)
    user.mkdir(exist_ok=True)
    env = {k: v for k, v in os.environ.items() if not k.startswith(("HERMES_", "VIXI_"))}
    env.update(HERMES_HOME=str(home), HOME=str(user), PYTHONIOENCODING="utf-8", COLUMNS="100", NO_COLOR="1")
    return env


def _cli(tmp_path: Path, *argv: str, timeout: float = 180) -> str:
    result = subprocess.run([sys.executable, "-m", "hermes_cli.main", *argv], cwd=REPO, env=_env(tmp_path),
                            stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8",
                            errors="replace", timeout=timeout, check=False)
    return result.stdout + result.stderr


@pytest.mark.parametrize("argv", [
    ["--version"], ["doctor"], ["setup", "--help"], ["--help"],
    # Help only (argparse exits before the update runs); the guard refuses any `update` spawn by its words.
    pytest.param(["update", "--help"], marks=pytest.mark.live_system_guard_bypass),
    ["gateway", "--help"], ["status"], ["not-a-command"], ["--not-a-flag"],
], ids=lambda argv: " ".join(argv))
def test_cli_output_says_vixi(tmp_path, argv):
    text = _cli(tmp_path, *argv)
    assert text.strip(), argv
    assert offending(text) == [], text[-4000:]


_UPDATE_CHECK_DRIVER = textwrap.dedent("""
    import subprocess, sys
    from pathlib import Path
    from types import SimpleNamespace

    from hermes_cli import source_releases, update_channel, update_cmd, update_cmd_check
    from hermes_cli.main import _BUILTIN_SUBCOMMANDS
    from vixi.backend.cli_stdio import brand_cli_stdio

    assert brand_cli_stdio(["update", "--check"], _BUILTIN_SUBCOMMANDS)
    # Every verdict `update --check` prints, without a fetch into this checkout: git and the release lookup answer
    # from here.
    update_channel.channel_record = lambda *a, **k: {}
    update_channel.read_channel_config = lambda *a, **k: {}
    update_channel.rides_default_channel = lambda *a, **k: True
    update_cmd._capture_head_sha = lambda *a, **k: "head"
    update_cmd_check._git = lambda *a, **k: subprocess.CompletedProcess([], 0, "3", "")
    for ahead, commit, refuses, local in ((True, "c", False, False), (False, "head", False, False),
                                          (False, "c", True, False), (False, "c", False, True),
                                          (False, "c", False, False)):
        target = SimpleNamespace(commit=commit, branch="main", retired=False, ahead=ahead, label="v9.9.9",
                                 repository="AradHajari/vixi", channel="stable")
        source_releases.resolve_source_target = lambda *a, _t=target, **k: _t
        source_releases._commit_is_local = lambda *a, _l=local, **k: _l
        update_cmd_check._refuses = lambda *a, _r=refuses, **k: _r
        update_cmd_check.channel_compare_branch("stable", ["git"], Path("."))
    update_cmd_check.report_rev_list_verdict(["git"], Path("."), "origin/main")
""")


def test_update_check_verdicts_say_vixi(tmp_path):
    """Each verdict ``vixi update --check`` prints (update_cmd_check.py), through the branded stream. A real
    ``update --check`` fetches into the checkout it runs from: the real-install test runs it on its own copy."""
    driver = tmp_path / "drive_update_check.py"
    driver.write_text(_UPDATE_CHECK_DRIVER, encoding="utf-8")
    result = subprocess.run([sys.executable, str(driver)], cwd=REPO, env={**_env(tmp_path), "PYTHONPATH": str(REPO)},
                            stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8",
                            errors="replace", timeout=180, check=False)
    text = result.stdout + result.stderr
    assert result.returncode == 0, text[-4000:]
    assert "Run `vixi update` to install it." in text and "`vixi update` moves it back" in text, text
    assert "Run 'vixi update' to install." in text, text
    assert offending(text) == [], text


def test_cli_hints_name_the_vixi_command(tmp_path):
    assert "Run `vixi --help` to see all commands." in _cli(tmp_path, "not-a-command")
    assert "Vixi Doctor" in _cli(tmp_path, "doctor")


_GATEWAY_DRIVER = textwrap.dedent("""
    import asyncio, sys
    import gateway.run

    async def _started(*args, **kwargs):  # the banner is what this checks, not a gateway's life
        return True

    gateway.run.start_gateway = _started
    sys.argv = ["vixi", "gateway", "run", "--force"]
    from hermes_cli.main import main
    main()
""")


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX gateway guards; the banner literal is covered on every OS")
def test_gateway_start_banner_says_vixi(tmp_path):
    """``vixi gateway run`` through ``main``, with the gateway's own start replaced (the live-system guard refuses a
    real CLI gateway spawn from a test): the banner and everything printed before the start."""
    driver = tmp_path / "drive_banner.py"
    driver.write_text(_GATEWAY_DRIVER, encoding="utf-8")
    result = subprocess.run([sys.executable, str(driver)], cwd=REPO, env={**_env(tmp_path), "PYTHONPATH": str(REPO)},
                            stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8",
                            errors="replace", timeout=180, check=False)
    text = result.stdout + result.stderr
    assert "☤ Vixi Gateway Starting..." in text, text[-4000:]
    assert offending(text) == [], text[-4000:]


# ── the installers the site serves ────────────────────────────────────────────────────────────────────

_PRINTED = re.compile(
    r"(?:^|[\s;&|(){])(?:echo|printf|log|log_success|log_warn|log_error|fail|run_logged|Log|Write-Ok|Write-Warn|"
    r"Write-Err|Write-Host|Write-Verbose|Fail|Invoke-Logged|\[Console\]::Error\.WriteLine\()\s*(?=[\"'])")
_QUOTED = re.compile(r"\"(?:[^\"\\`]|[\\`].)*\"|'[^']*'")
# Printed on purpose: Termux's own package is named hermes-agent (an identifier above).


def _served(tmp_path: Path) -> Path:
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed")
    out = tmp_path / "served"
    out.mkdir()
    script = ("const [mod, out] = process.argv.slice(1); import(mod).then(m => { const fs = require('fs');"
              " for (const n of m.INSTALLERS) fs.writeFileSync(out + '/' + n, m.servedInstaller(n)); })")
    subprocess.run([node, "-e", script, str(REPO / "vixi/site/scripts/sync-installers.mjs"), str(out)],
                   check=True, timeout=60)
    return out


@pytest.fixture(scope="module")
def served(tmp_path_factory) -> Path:
    return _served(tmp_path_factory.mktemp("installers"))


@pytest.mark.parametrize("name", ["install.sh", "install.ps1", "install.cmd"])
def test_every_string_a_served_installer_prints_says_vixi(served, name):
    printed = []
    for number, line in enumerate((served / name).read_text(encoding="utf-8").splitlines(), 1):
        if line.lstrip().startswith("#") or not (call := _PRINTED.search(line)):
            continue
        for text in _QUOTED.findall(line[call.end():]):
            if offending(text):
                printed.append(f"{name}:{number}: {line.strip()}")
    assert printed == []


def test_served_installer_strings_that_changed(served):
    sh = (served / "install.sh").read_text(encoding="utf-8")
    assert 'log "Reload your shell to use vixi: open a new terminal, or run: $rc"' in sh
    assert 'log_success "app products and vixi command ready"' in sh
    # Code is untouched: the launcher the installer runs, its env vars and flags.
    assert '"$INSTALL_DIR/.hermes/bin/hermes" setup' in sh and '--hermes-home|-HermesHome)' in sh
    ps1 = (served / "install.ps1").read_text(encoding="utf-8")
    assert 'Write-Ok "app products and vixi command ready"' in ps1
    assert "hermes_cli/_launchers.py" in ps1


def _installer_env(tmp_path: Path) -> dict[str, str]:
    home = tmp_path / "user"
    home.mkdir(exist_ok=True)
    return {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": str(home), "TERM": "dumb", "SHELL": "/bin/bash"}


@pytest.mark.skipif(sys.platform == "win32", reason="install.sh is the POSIX installer")
@pytest.mark.parametrize("flag", ["--help", "--manifest"])
def test_the_served_install_sh_runs_and_says_vixi(served, tmp_path, flag):
    result = subprocess.run(["bash", str(served / "install.sh"), flag], env=_installer_env(tmp_path),
                            stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    assert offending(result.stdout + result.stderr) == []


@pytest.mark.skipif(os.environ.get("VIXI_INSTALL_E2E") != "1", reason="a real install: set VIXI_INSTALL_E2E=1")
def test_a_real_install_from_this_tree_says_vixi(served, tmp_path):
    """The served install.sh, non-interactive, from a snapshot of this tree (a local file:// repository), into an
    isolated HOME; then the installed ``vixi`` answers ``--version`` and ``update --check``."""
    source = tmp_path / "source"
    source.mkdir()
    archive = subprocess.run(["git", "-C", str(REPO), "archive", "HEAD"], check=True, capture_output=True).stdout
    subprocess.run(["tar", "-x", "-C", str(source)], input=archive, check=True)
    for args in (["init", "-q", "-b", "main"], ["add", "-A"],
                 ["-c", "user.name=vixi", "-c", "user.email=vixi@localhost", "commit", "-qm", "snapshot"]):
        subprocess.run(["git", "-C", str(source), *args], check=True, capture_output=True)
    env = {**_installer_env(tmp_path), "HERMES_REPO_URL": source.as_uri()}
    result = subprocess.run(["bash", str(served / "install.sh"), "--branch", "main", "--non-interactive",
                             "--skip-browser", "--skip-computer-use"], env=env, stdin=subprocess.DEVNULL,
                            capture_output=True, text=True, timeout=3600, check=False)
    text = result.stdout + result.stderr
    assert result.returncode == 0, text[-4000:]
    assert offending(text) == [], text[-4000:]
    vixi = Path(env["HOME"]) / ".hermes/hermes-agent/.hermes/bin/vixi"
    for argv in (["--version"], ["update", "--check"]):
        run = subprocess.run([str(vixi), *argv], env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                             timeout=300, check=False)
        assert offending(run.stdout + run.stderr) == [], run.stdout + run.stderr


# ── the agent image's provenance marker ───────────────────────────────────────────────────────────────


def _provenance_module():
    import importlib.util

    spec = importlib.util.spec_from_file_location("vixi_image_provenance", REPO / "vixi/cloud/images/agent/provenance.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_agent_image_names_itself_and_its_release(tmp_path):
    provenance = _provenance_module()
    marker, stamp = tmp_path / "image-provenance.json", tmp_path / "install-stamp.json"
    upstream = {"deployment_kind": "image", "image": "nousresearch/hermes-agent", "manager": "docker",
                "revision": "a" * 40, "schema": 1, "version": "0.0.0"}
    marker.write_text(json.dumps(upstream), encoding="utf-8")
    marker.chmod(0o444)
    stamp.write_text(json.dumps({"baseVersion": "0.24.0", "displayVersion": "0.24.0"}), encoding="utf-8")
    written = provenance.stamp_provenance(marker, stamp, "ghcr.io/aradhajari/vixi-agent")
    assert written == {**upstream, "image": "ghcr.io/aradhajari/vixi-agent", "version": "0.24.0"}
    assert marker.stat().st_mode & 0o777 == 0o444

    from hermes_cli.image_provenance import read_image_provenance

    read = read_image_provenance(marker)
    assert read.valid and read.image == "ghcr.io/aradhajari/vixi-agent" and read.version == "0.24.0"


def test_a_stamp_without_a_release_keeps_upstreams_version(tmp_path):
    provenance = _provenance_module()
    marker = tmp_path / "image-provenance.json"
    marker.write_text(json.dumps({"schema": 1, "image": "nousresearch/hermes-agent", "version": "0.0.0"}))
    written = provenance.stamp_provenance(marker, tmp_path / "missing.json", "ghcr.io/x/vixi-agent")
    assert written["version"] == "0.0.0" and written["image"] == "ghcr.io/x/vixi-agent"


def test_the_agent_dockerfile_runs_it():
    dockerfile = (REPO / "vixi/cloud/images/agent/Dockerfile").read_text(encoding="utf-8")
    assert "provenance.py /opt/vixi/" in dockerfile
    assert 'VIXI_IMAGE="$VIXI_IMAGE" /opt/hermes/.venv/bin/python3 /opt/vixi/provenance.py' in dockerfile


def test_served_installers_install_into_vixis_own_home(served):
    """A Vixi install never lands in (or updates) a Hermes install's home: ~/.vixi, %LOCALAPPDATA%\\vixi or VIXI_HOME."""
    sh = (served / "install.sh").read_text(encoding="utf-8")
    ps1 = (served / "install.ps1").read_text(encoding="utf-8")
    assert 'HERMES_HOME="${VIXI_HOME:-$HOME/.vixi}"' in sh
    assert "$HOME/.hermes" not in sh and "${HERMES_HOME:-" not in sh
    assert "LOCALAPPDATA\\vixi" in ps1 and "LOCALAPPDATA\\hermes" not in ps1
    assert "if ($env:HERMES_HOME)" not in ps1

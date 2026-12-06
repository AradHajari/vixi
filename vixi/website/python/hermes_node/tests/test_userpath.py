from pathlib import Path

from hermes_node.userpath import extend_path, user_bin_dirs


def test_adds_existing_user_install_dirs_after_the_short_path(tmp_path: Path):
    (tmp_path / ".local/bin").mkdir(parents=True)
    (tmp_path / ".opencode/bin").mkdir(parents=True)
    env = {"PATH": "/usr/bin:/bin"}
    out = extend_path(env, tmp_path)
    parts = out.split(":")
    assert parts[:2] == ["/usr/bin", "/bin"]
    assert str(tmp_path / ".local/bin") in parts and str(tmp_path / ".opencode/bin") in parts
    assert str(tmp_path / ".bun/bin") not in parts   # folders that do not exist are not added


def test_never_duplicates_and_is_idempotent(tmp_path: Path):
    (tmp_path / ".local/bin").mkdir(parents=True)
    env = {"PATH": f"{tmp_path}/.local/bin:/usr/bin"}
    once = extend_path(env, tmp_path)
    assert extend_path(env, tmp_path) == once
    assert once.split(":").count(str(tmp_path / ".local/bin")) == 1


def test_finds_a_cli_installed_under_home_with_a_launchd_path(tmp_path: Path, monkeypatch):
    import shutil
    d = tmp_path / ".local/bin"; d.mkdir(parents=True)
    exe = d / "claude"; exe.write_text("#!/bin/sh\n"); exe.chmod(0o755)
    env = {"PATH": "/usr/bin:/bin"}
    assert shutil.which("claude", path=env["PATH"]) is None
    extend_path(env, tmp_path)
    assert shutil.which("claude", path=env["PATH"]) == str(exe)
    assert user_bin_dirs(tmp_path)

"""Workspace confinement, file tools and coder detection."""

import os
import stat
import textwrap

import pytest

from hermes_node.config import Config
from hermes_node.hnp import Dispatcher
from hermes_node.tools import ToolError
from hermes_node.tools.coder import coder_caps, detect
from hermes_node.tools.files import file_list, file_read, file_write
from hermes_node.tools.paths import Workspaces


@pytest.fixture
def ws(workspace, tmp_path):
    (workspace / "inside.txt").write_text("ok")
    secret = tmp_path / "secret.txt"
    secret.write_text("top secret")
    (workspace / "link_out").symlink_to(secret)
    (workspace / "dir_out").symlink_to(tmp_path)
    (workspace / "link_in").symlink_to(workspace / "inside.txt")
    return Workspaces([str(workspace)])


@pytest.mark.parametrize("path", [
    "../secret.txt", "sub/../../secret.txt", "/etc/passwd", "link_out", "dir_out/secret.txt", "dir_out", "~/.ssh/id_rsa",
])
def test_escapes_rejected_for_read(ws, path):
    with pytest.raises(ToolError) as e:
        file_read(ws, {"path": path}, None)
    assert e.value.code == "path_outside_workspace"


@pytest.mark.parametrize("path", ["../evil.txt", "/tmp/evil-hermes-node.txt", "link_out", "dir_out/new.txt"])
def test_escapes_rejected_for_write(ws, path, tmp_path):
    before = (tmp_path / "secret.txt").read_text()
    with pytest.raises(ToolError) as e:
        file_write(ws, {"path": path, "content": "pwned"}, None)
    assert e.value.code == "path_outside_workspace"
    assert (tmp_path / "secret.txt").read_text() == before
    assert not (tmp_path / "evil.txt").exists() and not (tmp_path / "new.txt").exists()


def test_escapes_rejected_for_list_and_cwd(ws, tmp_path):
    for p in ("..", "/", "dir_out"):
        with pytest.raises(ToolError):
            file_list(ws, {"path": p}, None)
    for cwd in ("/", "..", "dir_out", str(tmp_path)):
        with pytest.raises(ToolError):
            ws.resolve_dir(cwd)


def test_nul_and_no_workspaces():
    with pytest.raises(ToolError) as e:
        Workspaces([]).resolve("a")
    assert e.value.code == "no_workspaces"
    with pytest.raises(ToolError):
        Workspaces(["/tmp"]).resolve("a\x00b")


def test_prefix_sibling_is_not_inside(tmp_path):
    a = tmp_path / "proj"
    b = tmp_path / "proj-evil"
    a.mkdir()
    b.mkdir()
    (b / "x").write_text("x")
    with pytest.raises(ToolError):
        file_read(Workspaces([str(a)]), {"path": str(b / "x")}, None)


def test_inside_paths_allowed(ws, workspace):
    assert file_read(ws, {"path": "inside.txt"}, None)[0]["content"] == "ok"
    assert file_read(ws, {"path": str(workspace / "inside.txt")}, None)[0]["content"] == "ok"  # absolute inside
    assert file_read(ws, {"path": "link_in"}, None)[0]["content"] == "ok"  # symlink staying inside
    r, trunc = file_write(ws, {"path": "deep/er/f.bin", "content": "/wAB", "encoding": "base64", "mkdirs": True}, None)
    assert r["bytes"] == 3 and not trunc
    rr = file_read(ws, {"path": "deep/er/f.bin"}, None)[0]
    assert rr["encoding"] == "base64" and rr["content"] == "/wAB"
    file_write(ws, {"path": "inside.txt", "content": "+", "append": True}, None)
    assert (workspace / "inside.txt").read_text() == "ok+"


def test_bad_base64_is_refused_and_never_truncates_the_file(ws, workspace):
    # TST-multi0-w-002: "not base64!!" used to decode to nothing (or crash after the file was opened with O_TRUNC)
    for bad in ("not base64!!", "abc", "/wA"):
        with pytest.raises(ToolError, match="not valid base64"):
            file_write(ws, {"path": "inside.txt", "content": bad, "encoding": "base64"}, None)
    assert (workspace / "inside.txt").read_text() == "ok"


def test_read_chunking(ws, workspace):
    (workspace / "big.txt").write_text("x" * 1000)
    r, truncated = file_read(ws, {"path": "big.txt", "length": 400}, None)
    assert r["bytes"] == 400 and truncated and not r["eof"]
    r, truncated = file_read(ws, {"path": "big.txt", "offset": 800, "length": 400}, None)
    assert r["bytes"] == 200 and not truncated and r["eof"]


def test_list_does_not_follow_symlinks(ws):
    entries = {e["path"]: e["type"] for e in file_list(ws, {"recursive": True}, None)[0]["entries"]}
    assert entries["dir_out"] == "symlink" and entries["link_out"] == "symlink"
    assert not any(p.startswith("dir_out" + os.sep) for p in entries)


def test_workspace_config_rejects_root_and_home(home):
    c = Config(home=home)
    with pytest.raises(ValueError):
        c.add_workspace("/")
    with pytest.raises(ValueError):
        c.add_workspace(str(home))
    with pytest.raises(ValueError):
        c.add_workspace(str(home / "missing"))


# ---------------------------------------------------------------- coder detection

def _fake_bin(d, name, body):
    p = d / name
    p.write_text("#!/bin/sh\n" + textwrap.dedent(body))
    p.chmod(p.stat().st_mode | stat.S_IXUSR)


async def test_coder_detection_with_fake_binaries(tmp_path):
    bindir = tmp_path / "bin"
    bindir.mkdir()
    _fake_bin(bindir, "claude", """
        case "$1" in
          --version) echo "2.1.301 (Claude Code)";;
          auth) echo '{"loggedIn": true, "authMethod": "claude.ai", "email": "someone@example.com", "orgId": "org-SECRET", "subscriptionType": "max"}';;
        esac
    """)
    _fake_bin(bindir, "codex", """
        case "$1" in
          --version) echo "codex-cli 0.162.0";;
          login) echo "Not logged in"; exit 1;;
        esac
    """)
    d = await detect({"PATH": str(bindir)})
    assert d["claude_code"]["installed"] and d["claude_code"]["logged_in"]
    assert d["claude_code"]["version"] == "2.1.301" and d["claude_code"]["auth_method"] == "claude.ai"
    assert d["codex"]["installed"] and not d["codex"]["logged_in"] and d["codex"]["version"] == "0.162.0"
    assert coder_caps(d) == ["coder.claude_code"]
    # nothing secret or identifying from the CLI output is forwarded
    flat = repr(d)
    assert "someone@example.com" not in flat and "org-SECRET" not in flat


async def test_coder_detection_codex_logged_in_claude_logged_out(tmp_path):
    bindir = tmp_path / "bin"
    bindir.mkdir()
    _fake_bin(bindir, "claude", """
        case "$1" in
          --version) echo "2.0.0";;
          auth) echo '{"loggedIn": false}'; exit 1;;
        esac
    """)
    _fake_bin(bindir, "codex", """
        case "$1" in
          --version) echo "codex-cli 0.1.0";;
          login) echo "Logged in using ChatGPT";;
        esac
    """)
    d = await detect({"PATH": str(bindir)})
    assert coder_caps(d) == ["coder.codex"] and d["codex"]["auth_method"] == "chatgpt"


async def test_no_coders_and_register_caps(tmp_path, cfg):
    d = await detect({"PATH": str(tmp_path)})
    assert not d["claude_code"]["installed"] and not d["codex"]["installed"] and coder_caps(d) == []
    bindir = tmp_path / "bin"
    bindir.mkdir()
    _fake_bin(bindir, "codex", """
        case "$1" in
          --version) echo "0.2.0";;
          login) echo "Logged in using an API key";;
        esac
    """)
    disp = Dispatcher(cfg, notify=None, coder_env={"PATH": str(bindir)})  # type: ignore[arg-type]
    await disp.detect_coders()
    p = disp.register_params()
    assert "coder.codex" in p["caps"] and "coder.claude_code" not in p["caps"]
    assert p["coders"]["codex"]["auth_method"] == "api_key"


def test_register_reports_the_desktop_app_version_only_when_the_app_set_it(cfg, monkeypatch):
    disp = Dispatcher(cfg, notify=None)  # type: ignore[arg-type]
    monkeypatch.delenv("VIXI_APP_VERSION", raising=False)
    assert "app_version" not in disp.register_params()      # the CLI, or an app from before in-app updates
    monkeypatch.setenv("VIXI_APP_VERSION", "26.1109.1430")
    assert disp.register_params()["app_version"] == "26.1109.1430"


def test_no_workspaces_message_points_at_the_app_first():
    from hermes_node.tools.paths import NO_WORKSPACES_MSG
    assert NO_WORKSPACES_MSG.index("open Vixi AI") < NO_WORKSPACES_MSG.index("vixi-node")


def test_protected_folder_message_is_actionable(tmp_path):
    from hermes_node.config import Config, PROTECTED_FOLDER_MSG
    assert "Choose a different folder" in PROTECTED_FOLDER_MSG and "node's own" not in PROTECTED_FOLDER_MSG


def test_credential_dirs_inside_a_workspace_are_never_readable_or_writable(tmp_path):
    # the workspace may be the user's home folder: .ssh / .gnupg / .aws stay out of every file tool
    for d in (".ssh", ".gnupg", ".aws"):
        (tmp_path / d).mkdir()
        (tmp_path / d / "key").write_text("secret")
    (tmp_path / "ok.txt").write_text("fine")
    ws = Workspaces([str(tmp_path)])
    assert file_read(ws, {"path": "ok.txt"}, None)[0]["content"] == "fine"
    for d in (".ssh", ".gnupg", ".aws"):
        with pytest.raises(ToolError) as e:
            ws.resolve(f"{d}/key")
        assert e.value.code == "protected_path"
        with pytest.raises(ToolError):
            file_read(ws, {"path": f"{d}/key"}, None)
        with pytest.raises(ToolError):
            file_write(ws, {"path": f"{d}/new", "content": "x"}, None)

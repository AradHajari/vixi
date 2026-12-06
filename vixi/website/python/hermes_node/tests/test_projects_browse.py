from __future__ import annotations

import os
import subprocess

import pytest

from hermes_node import projects_browse as PB
from hermes_node.config import Config
from hermes_node.factory_bridge import Bridge
from hermes_node.tools import ToolError


@pytest.fixture()
def env(tmp_path, monkeypatch):
    home = tmp_path / "home"
    (home / "dev" / "app").mkdir(parents=True)
    (home / "dev" / "app" / "package.json").write_text('{"dependencies":{"next":"1"}}')
    (home / "dev" / "app" / "pnpm-lock.yaml").write_text("")
    (home / "dev" / "plain").mkdir()
    (home / "dev" / "plain" / "secret.txt").write_text("nope")
    (home / ".ssh").mkdir()
    (home / ".hidden").mkdir()
    (home / "Library").mkdir()
    (tmp_path / "outside").mkdir()
    (tmp_path / "outside" / "x").mkdir()
    os.symlink(tmp_path / "outside", home / "dev" / "escape")
    os.symlink(home / "dev" / "app", home / "dev" / "alias")
    node = tmp_path / "node"
    node.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    return home, node


def names(r):
    return [d["name"] for d in r["dirs"]]


def test_browse_needs_a_grant(env):
    _, node = env
    with pytest.raises(ToolError) as e:
        PB.browse(node)
    assert e.value.code == "not_granted"


def test_browse_lists_directories_only_hidden_off_and_no_symlink_escape(env):
    home, node = env
    PB.grant(node)
    r = PB.browse(node)
    assert r["path"] == os.path.realpath(home) and r["parent"] is None
    assert names(r) == ["dev"]                       # no .ssh, .hidden, Library at home
    r = PB.browse(node, str(home / "dev"))
    assert names(r) == ["alias", "app", "plain"]     # the link that leaves the grant is not shown, files are not shown
    assert PB.browse(node, str(home), hidden=True)["dirs"][0]["name"] != ".ssh"
    assert ".ssh" not in names(PB.browse(node, str(home), hidden=True))
    assert names(PB.browse(node, str(home / "dev"), q="pl")) == ["plain"]
    assert [c["name"] for c in r["crumbs"]] == ["~", "dev"]


def test_cannot_browse_outside_the_grant(env, tmp_path):
    home, node = env
    PB.grant(node, str(home / "dev"))
    with pytest.raises(ToolError) as e:
        PB.browse(node, str(home))
    assert e.value.code == "outside_root"
    with pytest.raises(ToolError):
        PB.browse(node, str(tmp_path / "outside"))
    with pytest.raises(ToolError):
        PB.browse(node, str(home / "dev" / "escape"))   # symlink out of the root
    with pytest.raises(ToolError):
        PB.browse(node, str(home / "dev" / ".." / ".."))


def test_grant_is_limited_to_home_and_not_the_node_folder(env, tmp_path):
    home, node = env
    with pytest.raises(ToolError) as e:
        PB.grant(node, str(tmp_path / "outside"))
    assert e.value.code == "outside_home"
    with pytest.raises(ToolError):
        PB.grant(node, "/")


def test_inspect_names_the_stack_and_git(env):
    home, node = env
    PB.grant(node)
    r = PB.inspect(node, str(home / "dev" / "app"), [])
    assert r["vcs"] == "none" and any("pnpm" in s for s in r["stacks"]) and not r["empty"]
    subprocess.run(["git", "init", "-q", "-b", "main", str(home / "dev" / "plain")], check=True)
    assert PB.inspect(node, str(home / "dev" / "plain"), [])["vcs"] == "git"


def test_mkdir_validates_name_and_stays_in_grant(env):
    home, node = env
    PB.grant(node, str(home / "dev"))
    for bad in ("../x", "a/b", "", "..", " x"):
        with pytest.raises(ToolError):
            PB.mkdir(node, str(home / "dev"), bad, False, [])
    with pytest.raises(ToolError) as e:
        PB.mkdir(node, str(home / "dev"), "app", False, [])
    assert e.value.code == "exists"
    with pytest.raises(ToolError):
        PB.mkdir(node, str(home), "new", False, [])
    r = PB.mkdir(node, str(home / "dev"), "fresh", True, [])
    assert os.path.isdir(os.path.join(r["path"], ".git"))
    r2 = PB.mkdir(node, str(home / "dev"), "nogit", False, [])
    assert not os.path.exists(os.path.join(r2["path"], ".git"))


def test_adopt_adds_exactly_the_picked_folder_and_refuses_others(env, tmp_path):
    home, node = env
    PB.grant(node)
    b = Bridge([str(home / "dev" / "plain")], [], "t", None, node)
    assert b.op({"op": "projects.adopt", "path": str(home / "dev" / "app")})["path"] == os.path.realpath(home / "dev" / "app")
    assert os.path.realpath(home / "dev" / "app") in Config.load(node).workspaces
    assert b.op({"op": "projects.detect", "path": str(home / "dev" / "app")})["vcs"] == "none"   # now confined-in
    with pytest.raises(ToolError):
        b.op({"op": "projects.adopt", "path": str(tmp_path / "outside")})
    with pytest.raises(ToolError):
        b.op({"op": "projects.detect", "path": str(home / ".hidden")})


def test_clone_into_a_granted_place_adopts_it(env, tmp_path):
    home, node = env
    src = tmp_path / "src"
    src.mkdir()
    subprocess.run(["git", "init", "-q", "-b", "main", str(src)], check=True)
    subprocess.run(["git", "-C", str(src), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "i"], check=True)
    b = Bridge([str(home / "dev" / "plain")], [], "t", None, node)
    with pytest.raises(ToolError) as e:
        b.op({"op": "projects.clone", "url": "https://x/y.git", "dest": str(home / "dev" / "zed")})
    assert e.value.code == "not_granted"
    PB.grant(node, str(home / "dev"))
    with pytest.raises(ToolError):
        b.op({"op": "projects.clone", "url": "https://x/y.git", "dest": str(tmp_path / "zed")})   # outside every grant


def test_clone_success_adopts_the_new_folder(env, tmp_path, monkeypatch):
    home, node = env
    src = tmp_path / "src"
    src.mkdir()
    subprocess.run(["git", "init", "-q", "-b", "main", str(src)], check=True)
    subprocess.run(["git", "-C", str(src), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "i"], check=True)
    monkeypatch.setenv("GIT_CONFIG_COUNT", "1")
    monkeypatch.setenv("GIT_CONFIG_KEY_0", f"url.{src}.insteadOf")
    monkeypatch.setenv("GIT_CONFIG_VALUE_0", "https://github.com/me/src.git")
    PB.grant(node, str(home / "dev"))
    b = Bridge([str(home / "dev" / "plain")], [], "t", None, node)
    r = b.op({"op": "projects.clone", "url": "https://github.com/me/src.git", "dest": "~/dev/src"})
    assert r["path"] == os.path.realpath(home / "dev" / "src") and r["branch"] == "main"
    assert r["path"] in Config.load(node).workspaces
    assert b.op({"op": "projects.detect", "path": r["path"]})["vcs"] == "git"
    with pytest.raises(ToolError) as e:   # folder exists: the page offers to open it instead
        b.op({"op": "projects.clone", "url": "https://github.com/me/src.git", "dest": "~/dev/src"})
    assert e.value.code == "exists"


def test_bridge_starts_with_zero_workspaces_and_the_first_pick_enables_it(env):
    home, node = env
    b = Bridge([], [], "t", None, node)
    with pytest.raises(ToolError) as e:
        b.op({"op": "projects.detect", "path": str(home / "dev" / "app")})
    assert e.value.code == "no_workspaces"
    PB.grant(node)
    assert b.op({"op": "projects.adopt", "path": str(home / "dev" / "app")})["path"] == os.path.realpath(home / "dev" / "app")
    assert b.op({"op": "projects.detect", "path": str(home / "dev" / "app")})["vcs"] == "none"


def test_factory_bridge_op_works_with_no_folders(tmp_path):
    import asyncio
    from hermes_node import factory_bridge
    out = asyncio.run(asyncio.to_thread(factory_bridge.ensure, [], ["http://localhost:3000"], tmp_path))
    assert out["url"].startswith("http://127.0.0.1:") and out["token"]
    factory_bridge._RUNNING["srv"].shutdown()
    factory_bridge._RUNNING.clear()


def test_bridge_coder_detect_reports_agents(tmp_path, monkeypatch):
    """The Coding agents card asks the bridge live: {agents: {id: {installed, loggedIn}}} in the control report shape."""
    from hermes_node import factory_bridge
    from hermes_node.coders import registry
    from hermes_node.tools import coder as coder_mod

    async def fake_detect(env=None):
        return {"claude_code": {"installed": True, "logged_in": True, "version": "1"}}

    async def fake_more(env=None):
        return {"opencode": {"installed": False, "logged_in": False}}

    monkeypatch.setattr(coder_mod, "detect", fake_detect)
    monkeypatch.setattr(registry, "detect_all", fake_more)
    b = factory_bridge.Bridge([str(tmp_path)], [], "t", home=tmp_path)
    out = b.op({"op": "coder.detect"})["agents"]
    assert out["claude-code"]["installed"] and out["claude-code"]["loggedIn"]
    assert out["opencode"]["installed"] is False


def test_bridge_usage_meters_op_answers_without_folders(env, monkeypatch):
    from hermes_node import usage_meter
    seen = []
    monkeypatch.setattr(usage_meter, "warm_async", lambda: None)
    monkeypatch.setattr(usage_meter, "meters", lambda probe=False, now=None: seen.append(probe) or {"meters": [{"agent": "claude-code", "windows": []}], "asOf": None})
    _home, node = env
    assert Bridge([], [], "t", None, node).op({"op": "usage.meters"})["meters"][0]["agent"] == "claude-code"
    assert seen == [False]   # the menu answers from the cache (never waits on the probe); warm_async refreshes it in the background


def test_bridge_keeps_its_port_and_token_across_a_node_restart(tmp_path):
    """Every app install restarts the node; the window's saved bridge address must keep working (owner, 2026-11-25: 'This computer is not reachable right now')."""
    from hermes_node import factory_bridge as FB
    FB._RUNNING.clear()
    a = FB.ensure([str(tmp_path)], ["tauri://localhost"], tmp_path)
    FB._RUNNING["srv"].shutdown(); FB._RUNNING["srv"].server_close()
    FB._RUNNING.clear()                       # the node process restarted
    b = FB.ensure([str(tmp_path)], ["tauri://localhost"], tmp_path)
    try:
        assert b == a                          # same url (port) and same token
    finally:
        FB._RUNNING["srv"].shutdown(); FB._RUNNING["srv"].server_close(); FB._RUNNING.clear()

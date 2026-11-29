from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from hermes_node import projects as P
from hermes_node.tools import ToolError


@pytest.fixture(autouse=True)
def _home(tmp_path, monkeypatch):
    monkeypatch.setenv("VIXI_PROJECTS_HOME", str(tmp_path / "state"))


def sh(cwd, *a):
    subprocess.run(a, cwd=cwd, check=True, capture_output=True,
                   env={"PATH": "/usr/bin:/bin:/opt/homebrew/bin", "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t", "HOME": str(cwd)})


def repo(tmp_path, name="app"):
    r = tmp_path / name
    r.mkdir()
    (r / "a.txt").write_text("one\n")
    sh(r, "git", "init", "-q", "-b", "main")
    sh(r, "git", "add", "-A")
    sh(r, "git", "commit", "-qm", "init")
    return r


def test_detect_node_python_and_plain(tmp_path):
    n = tmp_path / "n"; n.mkdir()
    (n / "package.json").write_text('{"scripts":{"dev":"vite","test":"vitest","lint":"eslint ."},"dependencies":{"react":"1"}}')
    (n / "pnpm-lock.yaml").write_text("")
    d = P.detect_stack(str(n))
    assert d["vcs"] == "none" and d["commands"]["test"] == "pnpm run test" and d["commands"]["install"] == "pnpm install"
    assert "react" in d["stacks"][0]["name"] and "## Stack" in d["memory"] and "git init is offered" in d["memory"]
    p = tmp_path / "p"; p.mkdir()
    (p / "pyproject.toml").write_text("[tool.uv]\n[tool.ruff]\n"); (p / "uv.lock").write_text("")
    assert P.detect_stack(str(p))["commands"]["lint"] == "uv run ruff check ."
    s = tmp_path / "s"; s.mkdir(); (s / "analyze.py").write_text("print(1)")
    assert P.detect_stack(str(s))["commands"]["run"] == "python3 analyze.py"


def test_worktree_lifecycle_and_cleanup(tmp_path):
    r = repo(tmp_path)
    w = P.worktree_create(str(r), "chat-1")
    assert Path(w["path"]).is_dir() and w["branch"] == "vixi/chat-1" and not w["reused"]
    assert P.worktree_create(str(r), "chat-1")["reused"]
    # work in the worktree does not touch the main folder
    (Path(w["path"]) / "b.txt").write_text("x")
    assert not (r / "b.txt").exists()
    lst = P.worktree_list(str(r))["worktrees"]
    assert len(lst) == 1 and lst[0]["dirty"] and lst[0]["chatId"] == "chat-1"
    # dirty is kept; cleanup keeps it, dry run reports nothing removable
    assert P.worktree_remove(str(r), "chat-1")["kept"]
    assert P.worktree_cleanup(str(r), [])["kept"][0]["reason"] == "uncommitted changes"
    # commit -> unmerged commits are kept; merged work is removed
    sh(w["path"], "git", "add", "-A"); sh(w["path"], "git", "commit", "-qm", "work")
    assert "not merged" in P.worktree_remove(str(r), "chat-1")["reason"]
    sh(r, "git", "merge", "-q", "vixi/chat-1")
    assert P.worktree_cleanup(str(r), ["chat-1"])["removed"] == []      # live chat is never touched
    res = P.worktree_cleanup(str(r), [])
    assert [x["chatId"] for x in res["removed"]] == ["chat-1"] and not Path(w["path"]).exists()
    assert P.worktree_list(str(r))["worktrees"] == []
    # force removes dirty work
    w2 = P.worktree_create(str(r), "c2"); (Path(w2["path"]) / "z").write_text("1")
    assert P.worktree_remove(str(r), "c2", force=True)["removed"]


def test_guard(tmp_path):
    r = repo(tmp_path)
    assert P.guard_claim(str(r), "a", "shared")["ok"]
    c = P.guard_claim(str(r), "b", "shared")
    assert not c["ok"] and c["conflict"]["chatId"] == "a" and "worktree" in c["advice"]
    assert P.guard_claim(str(r), "b", "worktree")["ok"]
    P.guard_release(str(r), "a")
    assert P.guard_claim(str(r), "b", "shared")["ok"]


def test_checkpoint_no_git(tmp_path):
    f = tmp_path / "plain"; f.mkdir()
    (f / "x.txt").write_text("v1"); (f / "node_modules").mkdir(); (f / "node_modules" / "big").write_text("n")
    c1 = P.checkpoint_create(str(f), label="start")
    assert not (f / ".git").exists() and c1["files"] == 1
    (f / "x.txt").write_text("v2"); (f / "new.txt").write_text("n")
    P.checkpoint_create(str(f))
    r = P.checkpoint_restore(str(f), c1["id"])
    assert (f / "x.txt").read_text() == "v1" and not (f / "new.txt").exists() and not (f / ".git").exists()
    assert (f / "node_modules" / "big").exists()
    cps = P.checkpoint_list(str(f))["checkpoints"]
    assert cps[0]["label"].startswith("before restoring") and len(cps) >= 3
    # the safety checkpoint can undo the restore
    P.checkpoint_restore(str(f), r["saved_before"])
    assert (f / "x.txt").read_text() == "v2"
    assert P.git_init(str(f))["ok"] and (f / ".git").exists()


def test_clone_local_and_refusals(tmp_path):
    r = repo(tmp_path, "src")
    with pytest.raises(ToolError):
        P.clone(str(r), str(tmp_path / "d"))          # local paths are not allowed urls
    with pytest.raises(ToolError):
        P.clone("https://127.0.0.1:1/x.git", str(tmp_path / "d2"), auth_header="Authorization: secret-token")
    assert not (tmp_path / "d2").exists()


def test_dispatch_confines_paths(tmp_path):
    from hermes_node.tools.paths import Workspaces
    r = repo(tmp_path)
    ok = P.dispatch("projects.detect", {"path": str(r)}, Workspaces([str(r)]).resolve)
    assert ok["vcs"] == "git"
    with pytest.raises(ToolError):
        P.dispatch("projects.detect", {"path": str(tmp_path)}, Workspaces([str(r)]).resolve)

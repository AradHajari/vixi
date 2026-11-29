"""projects.git.* ops on real throwaway repos ."""
import subprocess

import pytest

from hermes_node import projects
from hermes_node.tools import ToolError


def sh(cwd, *a):
    subprocess.run(["git", "-C", str(cwd), "-c", "user.name=t", "-c", "user.email=t@t", *a], check=True, capture_output=True)


def op(name, repo, **kw):
    return projects.dispatch(f"projects.git.{name}", {"repo": str(repo), **kw}, confine=lambda p: p)


@pytest.fixture()
def repo(tmp_path):
    r = tmp_path / "app"
    r.mkdir()
    sh(r, "init", "-q", "-b", "main")
    (r / "a.txt").write_text("".join(f"line {i}\n" for i in range(1, 21)))
    (r / "b.txt").write_text("b\n")
    sh(r, "add", "-A")
    sh(r, "commit", "-q", "-m", "init")
    return r


def test_status_diff_stage_commit(repo):
    (repo / "a.txt").write_text("".join(f"line {i}\n" for i in range(1, 21)).replace("line 2\n", "two\n").replace("line 19\n", "nineteen\n"))
    (repo / "new.txt").write_text("hi\n")
    st = op("status", repo)
    by = {f["path"]: f for f in st["files"]}
    assert by["a.txt"]["unstaged"] and not by["a.txt"]["staged"] and by["a.txt"]["additions"] == 2
    assert by["new.txt"]["change"] == "untracked"
    d = op("diff", repo, file="a.txt")["diff"]
    assert d.count("@@ ") >= 2 and "+two" in d
    assert "+hi" in op("diff", repo, file="new.txt")["diff"]
    # stage one hunk only
    first = d.split("\n@@")[0] + "\n@@" + d.split("\n@@")[1]
    op("apply", repo, patch=first + "\n")
    st = op("status", repo)
    f = {x["path"]: x for x in st["files"]}["a.txt"]
    assert f["staged"] and f["unstaged"]
    op("stage", repo, paths=["new.txt"])
    assert "two" in op("diff", repo, file="a.txt", staged=True)["diff"]
    assert "nineteen" not in op("diff", repo, file="a.txt", staged=True)["diff"]
    c = op("commit", repo, message="Add things")
    assert c["subject"] == "Add things" and len(c["sha"]) == 40
    assert op("log", repo)["commits"][0]["subject"] == "Add things"
    op("unstage", repo, paths=["a.txt"])


def test_branches_push_pull_merge_stash_discard(repo, tmp_path):
    bare = tmp_path / "remote.git"
    subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(bare)], check=True)
    sh(repo, "remote", "add", "origin", str(bare))
    op("push", repo, setUpstream=True)
    op("checkout", repo, branch="feat/x", create=True)
    (repo / "x.txt").write_text("x\n")
    op("stage", repo, paths=["x.txt"])
    op("commit", repo, message="x")
    op("push", repo, setUpstream=True)
    bs = {b["name"]: b for b in op("branches", repo)["branches"]}
    assert bs["feat/x"]["current"] and "origin/feat/x" in bs
    op("checkout", repo, branch="main")
    op("merge", repo, branch="feat/x")
    assert (repo / "x.txt").exists()
    (repo / "b.txt").write_text("changed\n")
    op("stash", repo, message="wip")
    assert op("stashes", repo)["stashes"][0]["files"] == 1 and (repo / "b.txt").read_text() == "b\n"
    op("stash_apply", repo, id="stash@{0}", drop=True)
    op("discard", repo, paths=["b.txt"])
    assert (repo / "b.txt").read_text() == "b\n"
    op("delete_branch", repo, branch="feat/x")
    op("pull", repo)


def test_conflict_and_abort(repo):
    op("checkout", repo, branch="o", create=True)
    (repo / "b.txt").write_text("o\n"); sh(repo, "commit", "-q", "-am", "o")
    op("checkout", repo, branch="main")
    (repo / "b.txt").write_text("m\n"); sh(repo, "commit", "-q", "-am", "m")
    with pytest.raises(ToolError):
        op("merge", repo, branch="o")
    st = op("status", repo)
    assert st["operation"] == "merge" and st["conflicts"] == 1
    op("abort", repo)
    assert op("status", repo)["operation"] is None


def test_tree_read_and_confinement(repo):
    names = [e["name"] for e in op("tree", repo)["entries"]]
    assert "a.txt" in names and ".git" not in names
    assert op("read_file", repo, file="b.txt")["text"] == "b\n"
    for bad in ("../x", "/etc/passwd"):
        with pytest.raises(ToolError):
            op("read_file", repo, file=bad)
        with pytest.raises(ToolError):
            op("stage", repo, paths=[bad])
    with pytest.raises(ToolError):
        op("status", repo.parent / "nope")

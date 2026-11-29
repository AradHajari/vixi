import subprocess
import pathlib
import pytest

from hermes_cloud import cloud_projects as C
from hermes_cloud.factory_node.compat import ToolError


def g(*a, cwd=None):
    subprocess.run(["git", *a], cwd=cwd, check=True, capture_output=True, env={"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t", "PATH": "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", "HOME": str(pathlib.Path.home())})


def test_sync_copies_are_fresh():
    import runpy, sys
    sys.argv = ["x", "--check"]
    root = pathlib.Path(__file__).resolve().parents[3]
    with pytest.raises(SystemExit) as e:
        runpy.run_path(str(root / "scripts/sync-cloud-factory.py"), run_name="__main__")
    assert e.value.code == 0


def test_browse_is_rooted_and_dirs_only(tmp_path):
    (tmp_path / "workspaces" / "a").mkdir(parents=True)
    (tmp_path / "workspaces" / "f.txt").write_text("x")
    (tmp_path / "workspaces" / ".hermes-cloud").mkdir()
    r = C.handle("projects.browse", {}, tmp_path)
    assert [d["name"] for d in r["dirs"]] == ["a"] and r["parent"] is None
    for bad in ("/etc", "../..", str(tmp_path)):
        with pytest.raises(ToolError):
            C.handle("projects.browse", {"path": bad}, tmp_path)


def test_mkdir_clone_and_git_flow(tmp_path):
    home = tmp_path / "h"
    root = C.root_of(home)
    bare = tmp_path / "remote.git"
    seed = tmp_path / "seed"
    g("init", "--bare", "-b", "main", str(bare))
    seed.mkdir(); g("init", "-b", "main", cwd=seed); (seed / "a.txt").write_text("1\n"); g("add", ".", cwd=seed); g("commit", "-m", "i", cwd=seed)
    g("remote", "add", "origin", str(bare), cwd=seed); g("push", "origin", "main", cwd=seed)
    # file:// is refused (https/ssh only); an outside dest is refused
    with pytest.raises(ToolError):
        C.handle("projects.clone", {"url": f"file://{bare}", "dest": root + "/r"}, home)
    with pytest.raises(ToolError):
        C.handle("projects.clone", {"url": "https://github.com/a/b.git", "dest": "/tmp/x"}, home)
    m = C.handle("projects.mkdir", {"parent": root, "name": "new", "git": True}, home)
    assert (pathlib.Path(m["path"]) / ".git").exists()
    with pytest.raises(ToolError):
        C.handle("projects.mkdir", {"parent": root, "name": "../x"}, home)
    st = C.handle("projects.git.status", {"repo": m["path"]}, home)
    assert st["branch"] == "main"
    i = C.handle("projects.inspect", {"path": m["path"]}, home)
    assert i["vcs"] == "git" and i["empty"] is False


def test_clone_local_dev_flag_cancel_and_cleanup(tmp_path, monkeypatch):
    import threading, time
    home = tmp_path / "h"
    root = C.root_of(home)
    bare = tmp_path / "remote.git"
    seed = tmp_path / "seed"
    g("init", "--bare", "-b", "main", str(bare))
    seed.mkdir(); g("init", "-b", "main", cwd=seed); (seed / "a.txt").write_text("1\n"); g("add", ".", cwd=seed); g("commit", "-m", "i", cwd=seed)
    g("remote", "add", "origin", str(bare), cwd=seed); g("push", "origin", "main", cwd=seed)
    with pytest.raises(ToolError):   # local remotes are refused unless the dev flag is set
        C.handle("projects.clone", {"url": str(bare), "dest": root + "/r"}, home)
    monkeypatch.setenv("VIXI_DEV_ALLOW_LOCAL_CLONE", "1")
    r = C.handle("projects.clone", {"url": str(bare), "dest": root + "/r"}, home)
    assert r["branch"] == "main" and (pathlib.Path(root) / "r" / "a.txt").exists()
    with pytest.raises(ToolError) as e:   # a non-empty folder is never touched
        C.handle("projects.clone", {"url": str(bare), "dest": root + "/r"}, home)
    assert e.value.code == "exists" and (pathlib.Path(root) / "r" / "a.txt").exists()
    # a failing clone removes the folder it created, and a cancel kills a running one
    with pytest.raises(ToolError):
        C.handle("projects.clone", {"url": str(tmp_path / "nope.git"), "dest": root + "/bad"}, home)
    assert not (pathlib.Path(root) / "bad").exists()
    import subprocess as sp
    real_popen = sp.Popen
    def slow(argv, **k):
        return real_popen(["sh", "-c", f"mkdir -p '{argv[-1]}'; echo partial > '{argv[-1]}/x'; sleep 30"], **k)
    monkeypatch.setattr(C.subprocess, "Popen", slow)
    out = {}
    def run():
        try: C.handle("projects.clone", {"url": str(bare), "dest": root + "/slow"}, home)
        except ToolError as ex: out["code"] = ex.code
    th = threading.Thread(target=run); th.start()
    for _ in range(50):
        if C._CLONES: break
        time.sleep(0.05)
    assert C.handle("projects.clone.cancel", {"dest": root + "/slow"}, home)["cancelled"] is True
    th.join(10)
    assert out["code"] == "cancelled" and not (pathlib.Path(root) / "slow").exists()

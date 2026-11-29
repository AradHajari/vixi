import importlib, time
def test_diff(tmp_path, monkeypatch):
    root = tmp_path/"ws"; root.mkdir()
    monkeypatch.setenv("VIXI_CHANGES_ROOT", str(root)); monkeypatch.setenv("VIXI_CHANGES_STORE", str(tmp_path/"st"))
    from hermes_cloud.hermes_plugin import changes as c; importlib.reload(c)
    big = "".join(f"line {i}\n" for i in range(200000))
    (root/"b.txt").write_text(big)
    tr = c.Tracker(); tr.begin("s","t","x"); tr.before_tool("s","write_file",{"path":"b.txt"})
    (root/"b.txt").write_text(big.replace("line 5\n","line five\n")); (root/"n.txt").write_text("new\n")
    rec = tr.finish("s")
    t0=time.time(); st, d = c.diff("s", rec["id"], "b.txt"); dt=time.time()-t0
    assert st == 200 and "-line 5\n+line five" in d["diff"] and d["diff"].startswith("--- a/b.txt\n+++ b/b.txt\n@@"), d["diff"][:200]
    assert dt < 3, dt
    st, d = c.diff("s", rec["id"], "n.txt")
    assert d["diff"].startswith("--- /dev/null\n+++ b/n.txt\n@@") and "+new" in d["diff"], d


def test_outside_numstat(tmp_path, monkeypatch):
    root = tmp_path/"ws"; root.mkdir(); out = tmp_path/"else"; out.mkdir()
    monkeypatch.setenv("VIXI_CHANGES_ROOT", str(root)); monkeypatch.setenv("VIXI_CHANGES_STORE", str(tmp_path/"st"))
    from hermes_cloud.hermes_plugin import changes as c; importlib.reload(c)
    f = out/"x.py"; f.write_text("a\nb\nc\n")
    tr = c.Tracker(); tr.begin("s","t","x"); tr.before_tool("s","write_file",{"path": str(f)})
    f.write_text("a\nB\nc\nd\n")
    rec = tr.finish("s")
    x = rec["files"][0]
    assert (x["path"], x["added"], x["removed"], x["binary"], x["outside"]) == (str(f), 2, 1, False, True)


def test_store_without_refs_is_repaired(tmp_path, monkeypatch):
    """A sweep of empty folders removes refs/ of the object-only store: git then says "not a git repository" (18 warnings
    in one night on a Mac). The next snapshot restores it."""
    import shutil
    root = tmp_path/"ws"; root.mkdir(); (root/"a.txt").write_text("a\n")
    monkeypatch.setenv("VIXI_CHANGES_ROOT", str(root)); monkeypatch.setenv("VIXI_CHANGES_STORE", str(tmp_path/"st"))
    from hermes_cloud.hermes_plugin import changes as c; importlib.reload(c)
    with c.locked():
        assert "tree" in c.snapshot()
    shutil.rmtree(tmp_path/"st"/"git"/"refs")
    with c.locked():
        assert "tree" in c.snapshot()

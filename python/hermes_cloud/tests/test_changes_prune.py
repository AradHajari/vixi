import json, os, time, importlib
from pathlib import Path

def test_prune(tmp_path, monkeypatch):
    root = tmp_path / "ws"; root.mkdir(); st = tmp_path / "store"
    monkeypatch.setenv("VIXI_CHANGES_ROOT", str(root)); monkeypatch.setenv("VIXI_CHANGES_STORE", str(st))
    from hermes_cloud.hermes_plugin import changes as c
    importlib.reload(c)
    # finish() starts the 6-hourly gc on a background thread; racing this test's own prune it could rewrite the aged
    # record file after the test aged it (flaky under parallel load, item 63). The test runs the prune itself.
    monkeypatch.setattr(c, "_maybe_gc", lambda: None)
    tr = c.Tracker()
    # old chat with one record
    tr.begin("old", "t1", "make a"); tr.before_tool("old", "write_file", {"path": "a.txt"})
    (root / "a.txt").write_text("a" * 1000); tr.finish("old")
    # running turn in another chat: before-tree must survive gc
    tr.begin("live", "t2", "make b"); tr.before_tool("live", "write_file", {"path": "b.txt"})
    p = next((st / "sessions").glob("*.json")); recs = json.loads(p.read_text())
    recs[0]["endedAt"] = int((time.time() - 40 * 86400) * 1000); p.write_text(json.dumps(recs))
    with c.locked():
        c._prune_store()
    assert not p.exists()                                   # aged out
    (root / "b.txt").write_text("b"); rec = tr.finish("live")
    assert rec and [f["path"] for f in rec["files"]] == ["b.txt"]   # open turn's snapshot survived gc
    assert c.undo_redo("live", rec["id"], True)[0] == 200
    assert not (root / "b.txt").exists()

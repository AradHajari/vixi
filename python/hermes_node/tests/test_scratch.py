from __future__ import annotations

import subprocess
import sys
from pathlib import Path



def test_scratch_made_under_home_vixi_with_diff(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    from hermes_node.coders import scratch
    r = scratch.make("Chat 1")
    assert r["folder"] == str(Path(tmp_path).resolve() / "Vixi/scratch/chat-1") and scratch.inside_scratch(r["folder"])
    assert not scratch.inside_scratch(str(tmp_path))
    (Path(r["folder"]) / "is_prime.py").write_text("def is_prime(n): return n > 1\n")
    st = scratch.make("Chat 1", status=True)
    assert "is_prime.py" in st["changes"]
    assert subprocess.run(["git", "log", "--oneline"], cwd=r["folder"], capture_output=True, text=True).stdout.strip()

"""The fast-start runtime for coding runs (coders/runtime.py): unpacked once from the app's zip, used when ready, else the
onefile (sys.executable); a broken zip falls back."""
from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from hermes_node.coders import durable, runtime


def make_zip(tmp: Path, ok: bool = True) -> Path:
    src = tmp / "src" / runtime.DIR_NAME
    src.mkdir(parents=True)
    exe = src / runtime.DIR_NAME
    exe.write_text("#!/bin/sh\n" + ("echo vixi-node 9\n" if ok else "exit 3\n"))
    exe.chmod(0o755)
    (src / "_internal").mkdir()
    (src / "_internal" / "lib.txt").write_text("x")
    z = tmp / runtime.ZIP_NAME
    subprocess.run(["/usr/bin/ditto", "-c", "-k", "--keepParent", str(src), str(z)], check=True)
    return z


@pytest.fixture(autouse=True)
def _clean():
    runtime._ready.clear(); runtime._started.clear()
    yield
    runtime._ready.clear(); runtime._started.clear()


@pytest.mark.skipif(sys.platform != "darwin" or not shutil.which("ditto"), reason="ditto is macOS only")
def test_unpacks_once_and_frozen_argv_uses_it(tmp_path, monkeypatch):
    z = make_zip(tmp_path)
    home = tmp_path / "home"
    exe = runtime.ensure(home, z)
    assert exe is not None and exe.is_file() and exe.parent.parent.parent == home / "coder-runtime"
    assert runtime.ensure(home, z) == exe                       # second call: already there, no unpack
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    d = home / "coder-runs" / "cr1"
    assert durable.frozen_argv("coder-host", str(d), home=d.parent.parent) == [str(exe), "coder-host", str(d)]
    # an older runtime beyond KEEP is pruned
    for i in range(3):
        (home / "coder-runtime" / f"old{i}").mkdir()
    runtime._prune(home / "coder-runtime", keep_name=exe.parent.parent.name)
    assert len([d for d in (home / "coder-runtime").iterdir()]) == runtime.KEEP


@pytest.mark.skipif(sys.platform != "darwin" or not shutil.which("ditto"), reason="ditto is macOS only")
def test_broken_runtime_falls_back_to_the_onefile(tmp_path, monkeypatch):
    z = make_zip(tmp_path, ok=False)
    home = tmp_path / "home"
    assert runtime.ensure(home, z) is None
    assert not [d for d in (home / "coder-runtime").iterdir() if not d.name.startswith(".tmp-")]
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(runtime, "bundled_zip", lambda: None)
    assert durable.frozen_argv("coder-host", "x", home=home) == [sys.executable, "coder-host", "x"]

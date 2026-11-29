"""scratch/factory-c-*: mock tasks for the orchestration brain (section 0b of the factory handoff). Each check fails on the
unsolved fixture and passes after its known solution, so a real agent run is judged by the same check."""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3] / "scratch"
SINGLE = ["factory-c-data", "factory-c-shell-ci", "factory-c-notebook", "factory-c-nogit", "factory-c-scratch-chat"]


def sh(*a, cwd=None):
    return subprocess.run(list(a), cwd=cwd, capture_output=True, text=True, timeout=60)


@pytest.mark.parametrize("name", SINGLE)
def test_fixture_check_fails_then_passes(name, tmp_path):
    d = tmp_path / name
    shutil.copytree(ROOT / name, d)
    assert (d / "task.md").read_text().strip()
    if name != "factory-c-scratch-chat":     # the scratch chat's check is the expected behaviour, true from the start
        assert sh("sh", str(d / "check.sh")).returncode != 0
    assert sh("sh", str(d / "solution.sh")).returncode == 0
    r = sh("sh", str(d / "check.sh"))
    assert r.returncode == 0, r.stderr


def test_multipart_is_two_disjoint_parts(tmp_path):
    m = ROOT / "factory-c-multipart"
    repo = tmp_path / "repo"
    assert sh("sh", str(m / "make.sh"), str(repo)).returncode == 0
    assert sh("sh", str(m / "check.sh"), str(repo)).returncode != 0
    sh("git", "worktree", "add", "-q", "-b", "p1", str(tmp_path / "w1"), cwd=repo)
    sh("git", "worktree", "add", "-q", "-b", "p2", str(tmp_path / "w2"), cwd=repo)
    # each part alone does not pass; merged both do
    sol = (m / "solution.sh").read_text()
    api = sol.split("cat > api.py <<'PY'\n")[1].split("PY\n")[0]
    cli = sol.split("cat > cli.py <<'PY'\n")[1].split("PY\n")[0]
    (tmp_path / "w1" / "api.py").write_text(api)
    (tmp_path / "w2" / "cli.py").write_text(cli)
    for w, b in (("w1", "p1"), ("w2", "p2")):
        sh("git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", b, cwd=tmp_path / w)
        assert sh("sh", str(m / "check.sh"), str(tmp_path / w)).returncode != 0
    assert sh("git", "-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "p1", "p2", "-m", "merge", cwd=repo).returncode == 0
    assert sh("sh", str(m / "check.sh"), str(repo)).returncode == 0

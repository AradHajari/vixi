"""p57: a bare terminal `cat <path>` that showed the whole file is a full read for write_file's stale-write guard.

    python -m pytest images/hermes-user/patches/test_read_guard_terminal_cat.py
    VIXI_P57_TREE=<hermes tree with p01..p57 applied> VIXI_P57_PY=<its venv python> python -m pytest ...   (end to end)

The parser tests need nothing. The end-to-end test runs the real terminal_tool + write_file_tool (local backend) in a
patched tree: full cat (absolute and relative) -> write allowed; head, pipe, no read, and an external change after the
cat -> still refused. 2026-11-20 on the vixi-cli runtime rt-2bd378e + p57: all as expected; the unpatched tree refuses
every case.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from vixi_cat_read import cat_target  # noqa: E402


@pytest.mark.parametrize("cmd,want", [
    ("cat solution.py", "solution.py"), ("cat /testbed/a b.py", None), ("cat '/testbed/a b.py'", "/testbed/a b.py"),
    ("cat -- x.py", "x.py"), ("  cat x.py  ", "x.py"), ("cat -n x.py", None), ("cat a.py b.py", None),
    ("cat x.py | head", None), ("cat x.py > y", None), ("cd d && cat x.py", None), ("cat $F", None),
    ("cat *.py", None), ("cat ~/x.py", None), ("head x.py", None), ("cat", None), ("cat x.py; rm x.py", None),
    ("cat x.py\nrm x.py", None), ("cat $(echo x)", None), ("cat x.py # c", None),
])
def test_cat_target(cmd, want):
    assert cat_target(cmd) == want


SCRIPT = r'''
import json, os, sys, tempfile
work = tempfile.mkdtemp(prefix="p57-")
os.environ["HERMES_HOME"] = os.path.join(work, "home"); os.makedirs(os.environ["HERMES_HOME"])
os.environ["TERMINAL_ENV"] = "local"; os.environ["TERMINAL_CWD"] = work
os.chdir(work)
from tools.terminal_tool import terminal_tool
from tools.file_tools import write_file_tool
res = {}
for case, cmd in [("cat", "cat {p}"), ("cat_rel", "cat {n}"), ("head", "head -n 2 {p}"), ("pipe", "cat {p} | head -1"), ("none", None)]:
    n = case + ".py"; p = os.path.join(work, n)
    open(p, "w").write("def f():\n    return 1\n" + "".join("# line %d\n" % i for i in range(5)))
    if cmd:
        assert json.loads(terminal_tool(cmd.format(p=p, n=n), task_id="t-" + case))["exit_code"] == 0
    res[case] = "refused" if json.loads(write_file_tool(p, "x = 2\n", task_id="t-" + case)).get("error") else "written"
p = os.path.join(work, "drift.py"); open(p, "w").write("x = 1\n")
terminal_tool("cat " + p, task_id="t-drift"); open(p, "w").write("x = 2  # external\n")
res["drift"] = "refused" if json.loads(write_file_tool(p, "x = 3\n", task_id="t-drift")).get("error") else "written"
print(json.dumps(res))
'''


def test_end_to_end():
    tree, py = os.environ.get("VIXI_P57_TREE"), os.environ.get("VIXI_P57_PY")
    if not tree or not py:
        pytest.skip("VIXI_P57_TREE / VIXI_P57_PY not set")
    assert "Vixi p57" in (Path(tree) / "tools/terminal_tool_result.py").read_text()
    with tempfile.TemporaryDirectory() as d:
        r = subprocess.run([py, "-c", SCRIPT], cwd=d, env={**os.environ, "PYTHONPATH": tree, "TMPDIR": d},
                           capture_output=True, text=True, timeout=300)
    assert r.returncode == 0, r.stderr[-2000:]
    got = json.loads(r.stdout.strip().splitlines()[-1])
    assert got == {"cat": "written", "cat_rel": "written", "head": "refused", "pipe": "refused", "none": "refused",
                   "drift": "refused"}

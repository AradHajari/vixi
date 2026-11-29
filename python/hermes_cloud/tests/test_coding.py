"""File change history (changes.py), code_outline and the verify nudge (coding.py); docs/CODING.md."""
import json
import subprocess

import pytest

from hermes_cloud.hermes_plugin import changes, coding


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setenv("VIXI_CHANGES_ROOT", str(tmp_path / "workspaces"))
    monkeypatch.setenv("VIXI_CHANGES_STORE", str(tmp_path / "store"))
    monkeypatch.setattr(coding, "_root", lambda sid: (str(sid or ""), True))
    (tmp_path / "workspaces").mkdir()
    return tmp_path / "workspaces"


def turn(sid, text, fn, tool="terminal", args=None):
    coding.pre_llm_call(session_id=sid, turn_id="t", user_message=text)
    coding.pre_tool_call(tool_name=tool, session_id=sid, args=args or {})
    fn()
    coding.post_llm_call(session_id=sid)


def test_records_undo_cascade_redo_and_nested_repo(env):
    proj = env / "app"
    proj.mkdir()
    subprocess.run(["git", "init", "-q", str(proj)], check=True)
    (proj / "a.py").write_text("x = 1\n")
    (proj / "node_modules").mkdir()
    turn("s", "edit a", lambda: (proj / "a.py").write_text("x = 2\n"))
    turn("s", "add b", lambda: ((proj / "b.py").write_text("b\n"), (proj / "a.py").write_text("x = 3\n")))
    turn("s", "nothing", lambda: None)
    recs = changes.list_changes("s")
    assert [r["userText"] for r in recs] == ["edit a", "add b"]
    assert recs[1]["files"] == [{"path": "app/a.py", "status": "modified", "added": 1, "removed": 1, "binary": False},
                                {"path": "app/b.py", "status": "added", "added": 1, "removed": 0, "binary": False}]
    st, body = changes.undo_redo("s", recs[0]["id"], True)
    assert st == 409 and body["error"]["code"] == "conflict" and body["error"]["later"] == [recs[1]["id"]]
    st, body = changes.undo_redo("s", recs[0]["id"], True, cascade=True)
    assert st == 200 and (proj / "a.py").read_text() == "x = 1\n" and not (proj / "b.py").exists()
    assert (proj / ".git").is_dir()  # the project's own git is untouched
    st, _ = changes.undo_redo("s", recs[0]["id"], False)
    assert st == 200 and (proj / "a.py").read_text() == "x = 2\n"
    # the next turn hears about it once
    out = coding.pre_llm_call(session_id="s", turn_id="t2", user_message="next")
    assert "undid" in out["context"] and coding.pre_llm_call(session_id="s", turn_id="t3", user_message="x") is None


def test_changed_since_force_and_keep_five(env):
    turn("s", "one", lambda: (env / "f.txt").write_text("1"))
    rid = changes.list_changes("s")[0]["id"]
    (env / "f.txt").write_text("by hand")
    st, body = changes.undo_redo("s", rid, True)
    assert st == 409 and body["error"]["code"] == "changed_since"
    assert changes.undo_redo("s", rid, True, force=True)[0] == 200 and not (env / "f.txt").exists()
    for i in range(7):
        turn("s", f"t{i}", lambda i=i: (env / f"g{i}").write_text(str(i)))
    assert len(changes.list_changes("s")) == changes.KEEP
    assert changes.undo_redo("s", rid, True)[0] == 404


def test_stopped_turn_closed_by_next_turn_and_tool(env):
    coding.pre_llm_call(session_id="s", turn_id="t", user_message="stopped one")
    coding.pre_tool_call(tool_name="write_file", session_id="s", args={"path": "x.py"})
    (env / "x.py").write_text("print(1)\n")
    assert changes.finish_open("s")["userText"] == "stopped one"
    res = json.loads(coding.file_changes({"action": "undo"}, session_id="s"))
    assert res["ok"] and not (env / "x.py").exists()


def test_code_outline_python_and_ts(env):
    (env / "m.py").write_text("import os\n\nLIMIT = 3\n\nclass Cart:\n    def total(self):\n        return 1\n\n\ndef main():\n    pass\n")
    out = json.loads(coding.code_outline({"path": "m.py"}))
    assert out["via"] == "python-ast" and "5-7 class Cart" in out["symbols"] and any("method Cart.total" in s for s in out["symbols"])
    assert json.loads(coding.code_outline({"path": "m.py", "symbol": "total"}))["matches"][0]["line"] == 6
    (env / "a.ts").write_text("export function add(a: number, b: number) {\n  return a + b;\n}\n\nexport const App = () => {\n  return 1;\n};\n")
    syms = json.loads(coding.code_outline({"path": "a.ts"}))["symbols"]
    assert any(s.startswith("1-3") and "add" in s for s in syms) and any("App" in s for s in syms)


def test_verify_nudge_once_after_unchecked_code_edit(env):
    coding.pre_llm_call(session_id="v", turn_id="t", user_message="fix")
    coding.post_tool_call(tool_name="patch", session_id="v", args={"path": "a.py"})
    out = coding.pre_verify(session_id="v", changed_paths=["a.py"], attempt=0)
    assert out and out["action"] == "continue"
    assert coding.pre_verify(session_id="v", changed_paths=["a.py"], attempt=0) is None  # once per turn
    coding.pre_llm_call(session_id="v", turn_id="t2", user_message="again")
    coding.post_tool_call(tool_name="patch", session_id="v", args={"path": "a.py"})
    coding.post_tool_call(tool_name="terminal", session_id="v", args={"command": "pytest"})
    assert coding.pre_verify(session_id="v", changed_paths=["a.py"], attempt=0) is None
    assert coding.pre_verify(session_id="v", changed_paths=["README.md"], attempt=0) is None


# ----------------------------------------------------------------------------------- shell edits (opt-in verify nudge)
POSITIVE = [
    ("sed -i 's/a/b/' django/db/models/fields/__init__.py", ["django/db/models/fields/__init__.py"]),
    ("cd /testbed && sed -i -e 's/a/b/' -e 's/c/d/' src/a.py src/b.py", ["src/a.py", "src/b.py"]),
    ("sed -i.bak 's/a/b/' a.py", ["a.py"]),
    ("sed -Ei 's/(a)/\\1/' lib/x.js", ["lib/x.js"]),
    ("perl -pi -e 's/foo/bar/' pkg/mod.py", ["pkg/mod.py"]),
    ("perl -i.orig -pe 's/foo/bar/g' a.rb b.rb", ["a.rb", "b.rb"]),
    ("cat > src/new.py <<'EOF'\nimport os\nprint('a > b')\nEOF", ["src/new.py"]),
    ("cat >> src/mod.py <<EOF\nx = 1\nEOF", ["src/mod.py"]),
    ("echo 'x = 1' > pkg/conf.py", ["pkg/conf.py"]),
    ("printf 'x' | tee -a pkg/util.ts", ["pkg/util.ts"]),
    ("tee app/main.go < /tmp/patched.go", ["app/main.go"]),
    ("cp /tmp/fixed.py django/utils/x.py", ["django/utils/x.py"]),
    ("mv /tmp/fixed.py pkg/x.py", ["pkg/x.py"]),
    ("python - <<'PY'\nimport re\np = 'pkg/m.py'\ns = open(p).read().replace('a', 'b')\nopen(p, 'w').write(s)\nPY", ["pkg/m.py"]),
    ("python3 -c \"open('pkg/m.py', 'a').write('x')\"", ["pkg/m.py"]),
    ("python3 - <<'EOF'\nfrom pathlib import Path\nPath('src/q.py').write_text('x')\nEOF", ["src/q.py"]),
    ("python - <<'EOF'\npath = 'sympy/core/expr.py'\nt = open(path).read()\nwith open(path, 'w') as f:\n    f.write(t)\nEOF", ["sympy/core/expr.py"]),
    ("node -e \"require('fs').writeFileSync('lib/a.js', 'x')\"", ["lib/a.js"]),
    ("git apply <<'EOF'\n--- a/pkg/a.py\n+++ b/pkg/a.py\n@@ -1 +1 @@\n-a\n+b\nEOF", ["pkg/a.py"]),
    ("git apply fix.diff", [coding._shell.PATCH_SENTINEL]),
    ("patch -p1 < fix.diff", [coding._shell.PATCH_SENTINEL]),
    ("bash -c \"sed -i 's/a/b/' pkg/a.py\"", ["pkg/a.py"]),
    ("cd /tmp/t && cd /testbed && sed -i 's/a/b/' a.py", ["a.py"]),
    ("cd /testbed; sed -i 's/a/b/' a.py && grep -n b a.py", ["a.py"]),
]
NEGATIVE = [
    "cat django/db/models/fields/__init__.py > /dev/null",
    "grep -rn 'foo' . 2>&1 | head",
    "git diff",
    "git diff > /tmp/out.diff",
    "git diff > fix.patch",
    "sed -n '1,20p' pkg/a.py",
    "sed 's/a/b/' pkg/a.py > /tmp/a.py",
    "sed -i 's/a/b/' /tmp/scratch.py",
    "pytest tests/ > test_output.txt 2>&1",
    "python -m pytest tests/ > /tmp/log.txt 2>&1",
    "python script.py > run.log",
    "echo done > /tmp/marker.py",
    "ls -la 2>/dev/null",
    "python -c \"print(open('pkg/a.py').read())\"",
    "python - <<'EOF'\nprint(open('pkg/a.py').read())\nEOF",
    "python -c \"open('/tmp/out.py', 'w').write('x')\"",
    "python -c \"import sys; print(1 > 0)\"",
    "git apply --check fix.diff",
    "git apply --stat fix.diff",
    "patch --dry-run -p1 < fix.diff",
    "tee /tmp/x.py < a.py",
    "cp pkg/a.py /tmp/a.py",
    "cat a.py | wc -l",
    "grep -n '=>' a.py",
    "echo 'unbalanced",
    "cd /tmp/t && printf 'x' > conf.py && python -m sphinx . _build",
    "cd /tmp && mkdir -p r/pkg && echo 'x' > r/pkg/__init__.py",
    "",
]


@pytest.mark.parametrize("cmd,want", POSITIVE)
def test_shell_edit_detected(cmd, want):
    assert coding.shell_edits(cmd).paths == want


@pytest.mark.parametrize("cmd", NEGATIVE)
def test_shell_edit_not_detected(cmd):
    assert coding.shell_edits(cmd).paths == []


def test_shell_edit_then_run_in_the_same_command():
    assert coding.shell_edits("sed -i 's/a/b/' a.py && pytest -x tests").ran_after
    assert not coding.shell_edits("sed -i 's/a/b/' a.py && git diff").ran_after
    assert not coding.shell_edits("sed -i 's/a/b/' a.py").ran_after
    assert coding.shell_edits("cat > t.py <<'EOF'\nx\nEOF\npython t.py").ran_after


def test_shell_edit_nudge_default_on_and_explicit_off(env, monkeypatch):
    monkeypatch.delenv("VIXI_SHELL_EDIT_NUDGE", raising=False)
    assert coding.shell_edit_enabled() is True   # default ON (M2.6)
    for off in ("0", "false", "no", "off"):
        monkeypatch.setenv("VIXI_SHELL_EDIT_NUDGE", off)
        assert coding.shell_edit_enabled() is False
    monkeypatch.setenv("VIXI_SHELL_EDIT_NUDGE", "0")
    monkeypatch.setattr(coding, "_root", lambda sid: (str(sid or ""), True))
    coding.pre_llm_call(session_id="sh", turn_id="t", user_message="fix")
    coding.post_tool_call(tool_name="terminal", session_id="sh", args={"command": "sed -i 's/a/b/' a.py"})
    assert coding.pre_verify(session_id="sh", changed_paths=[], attempt=0) is None
    monkeypatch.delenv("VIXI_SHELL_EDIT_NUDGE")   # default (on)
    assert coding.shell_edit_enabled()
    coding.pre_llm_call(session_id="sh2", turn_id="t", user_message="fix")
    coding.post_tool_call(tool_name="terminal", session_id="sh2", args={"command": "cat > pkg/a.py <<'EOF'\nx = 1\nEOF"})
    out = coding.pre_verify(session_id="sh2", changed_paths=[], attempt=0)   # core passes no paths for a shell-only edit
    assert out and out["action"] == "continue" and "a.py" in out["message"]
    assert coding.pre_verify(session_id="sh2", changed_paths=[], attempt=0) is None   # once per turn
    # a check after the edit silences it; a scratch write or a read never starts it
    coding.pre_llm_call(session_id="sh3", turn_id="t", user_message="fix")
    coding.post_tool_call(tool_name="terminal", session_id="sh3", args={"command": "sed -i 's/a/b/' a.py"})
    coding.post_tool_call(tool_name="terminal", session_id="sh3", args={"command": "pytest -x"})
    assert coding.pre_verify(session_id="sh3", changed_paths=[], attempt=0) is None
    coding.pre_llm_call(session_id="sh4", turn_id="t", user_message="look")
    coding.post_tool_call(tool_name="terminal", session_id="sh4", args={"command": "git diff > /tmp/d.diff; cat a.py > /dev/null"})
    assert coding.pre_verify(session_id="sh4", changed_paths=[], attempt=0) is None
    coding.pre_llm_call(session_id="sh5", turn_id="t", user_message="fix")
    coding.post_tool_call(tool_name="terminal", session_id="sh5", args={"command": "sed -i 's/a/b/' a.py && pytest -q"})
    assert coding.pre_verify(session_id="sh5", changed_paths=[], attempt=0) is None   # edit and check in one call
def test_review_gate_flag_and_message(env, monkeypatch):
    monkeypatch.delenv("VIXI_CODE_REVIEW", raising=False)
    assert coding.review_enabled() is False
    coding.pre_llm_call(session_id="r", turn_id="t", user_message="Fix: DecimalField.to_python must raise ValidationError")
    coding.post_tool_call(tool_name="patch", session_id="r", args={"path": "a.py"})
    coding.post_tool_call(tool_name="terminal", session_id="r", args={"command": "python -m pytest -q x | tail -3"},
                          result=json.dumps({"output": "1 failed, 4 passed", "exit_code": 0}))
    # flag off: a check ran after the edit -> no nudge (unchanged behaviour)
    assert coding.pre_verify(session_id="r", changed_paths=["a.py"], attempt=0) is None
    monkeypatch.setenv("VIXI_CODE_REVIEW", "1")
    assert coding.review_enabled() is True
    coding.pre_llm_call(session_id="r", turn_id="t2", user_message="Fix: DecimalField.to_python must raise ValidationError")
    coding.post_tool_call(tool_name="patch", session_id="r", args={"path": "a.py"})
    coding.post_tool_call(tool_name="terminal", session_id="r", args={"command": "python -m pytest -q x | tail -3"},
                          result=json.dumps({"output": "1 failed, 4 passed", "exit_code": 0}))
    out = coding.pre_verify(session_id="r", changed_paths=["a.py"], attempt=0)
    assert out and out["action"] == "continue"
    m = out["message"]
    assert "DecimalField.to_python" in m and "git diff" in m and "git stash" in m
    assert "python -m pytest -q x | tail -3" in m and "output shows failures" in m and "looks red" in m
    assert coding.pre_verify(session_id="r", changed_paths=["a.py"], attempt=0) is None   # once per turn
    # an edit after a check clears the check list: the message says nothing was run
    coding.pre_llm_call(session_id="r", turn_id="t3", user_message="again")
    coding.post_tool_call(tool_name="terminal", session_id="r", args={"command": "pytest"}, result=json.dumps({"output": "ok", "exit_code": 0}))
    coding.post_tool_call(tool_name="write_file", session_id="r", args={"path": "b.py"})
    assert "have not run anything" in coding.pre_verify(session_id="r", changed_paths=["b.py"], attempt=0)["message"]
    coding.pre_llm_call(session_id="r", turn_id="t4", user_message="docs")
    assert coding.pre_verify(session_id="r", changed_paths=["README.md"], attempt=0) is None   # prose-only: no review


def test_review_gate_config_key(env, monkeypatch):
    monkeypatch.delenv("VIXI_CODE_REVIEW", raising=False)
    import sys, types
    mod = types.ModuleType("hermes_cli.config")
    mod.load_config_readonly = lambda: {"hermes_cloud": {"code_review": True}}
    monkeypatch.setitem(sys.modules, "hermes_cli", types.ModuleType("hermes_cli"))
    monkeypatch.setitem(sys.modules, "hermes_cli.config", mod)
    assert coding.review_enabled() is True
    monkeypatch.setenv("VIXI_CODE_REVIEW", "0")
    assert coding.review_enabled() is False   # env wins over config


def test_shell_edit_nudge_cannot_fire_without_a_shell_edit_and_never_loops(env, monkeypatch):
    monkeypatch.delenv("VIXI_SHELL_EDIT_NUDGE", raising=False)
    monkeypatch.setattr(coding, "_root", lambda sid: (str(sid or ""), True))
    # non-coding chat: no terminal edit of a source file -> never nudges, whatever tools ran
    coding.pre_llm_call(session_id="n1", turn_id="t", user_message="what is the weather")
    coding.post_tool_call(tool_name="terminal", session_id="n1", args={"command": "curl -s wttr.in > /tmp/w.txt; ls -la"})
    coding.post_tool_call(tool_name="terminal", session_id="n1", args={"command": "echo hi > notes.txt"})
    for attempt in range(3):
        assert coding.pre_verify(session_id="n1", changed_paths=[], attempt=attempt) is None
    # a real shell edit nudges once per turn at most (no loop), then stays quiet
    coding.pre_llm_call(session_id="n2", turn_id="t", user_message="fix")
    coding.post_tool_call(tool_name="terminal", session_id="n2", args={"command": "sed -i 's/a/b/' pkg/a.py"})
    assert coding.pre_verify(session_id="n2", changed_paths=[], attempt=0)
    for attempt in range(1, 4):
        assert coding.pre_verify(session_id="n2", changed_paths=[], attempt=attempt) is None

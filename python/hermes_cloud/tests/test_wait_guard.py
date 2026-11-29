"""wait_guard.py: a helper's sleep/polling loop is refused with what to do instead; everything else runs."""
from hermes_cloud.hermes_plugin import delegation_ext, wait_guard

LOOP = "cd /w && for i in $(seq 1 20); do test -f duration.py && break; sleep 5; done; python -m pytest -q"


def test_polling_loop_shapes():
    yes = [LOOP, "for i in 1 2 3 4 5 6; do [ -f duration.py ] && break; sleep 10; done",
           "until [ -f build.log ]; do sleep 3; done; cat build.log", "while ! grep -q ready log; do\n  sleep 2\ndone"]
    no = ["sleep 100 && echo BUILD OK > build.log",            # the person's own pretend build: not a loop
          "for f in *.py; do python -m py_compile $f; done",   # a loop without sleeping
          "until curl -sf localhost:8000; do sleep 1; done",    # a 1 s readiness retry
          "python3 -c 'import time\nwhile True: time.sleep(5)'", "echo sleepy && sleep 9"]
    assert all(wait_guard.polling_loop(c) for c in yes)
    assert not any(wait_guard.polling_loop(c) for c in no)
    assert wait_guard.check({"command": "pytest -q"}) is None and wait_guard.check("oops") is None


def test_only_helpers_are_refused(monkeypatch):
    """Through delegation_ext.pre_tool_call (the helpers' hook): a helper's loop is blocked, the main chat's is not."""
    class M:
        node, run, tool_count, wrap_up_at = None, None, 0, None
    monkeypatch.setattr(delegation_ext, "member_for", lambda sid: M() if sid == "child" else None)
    monkeypatch.setattr(delegation_ext, "budget_gate", lambda m, tool: None)
    monkeypatch.setattr(delegation_ext, "progress", lambda *a: None)
    out = delegation_ext.pre_tool_call(tool_name="terminal", session_id="child", args={"command": LOOP})
    assert out["action"] == "block" and "wait_for_message" in out["message"] and "member_done" in out["message"]
    assert delegation_ext.pre_tool_call(tool_name="terminal", session_id="root", args={"command": LOOP}) is None
    assert delegation_ext.pre_tool_call(tool_name="terminal", session_id="child", args={"command": "pytest -q"}) is None
    assert delegation_ext.pre_tool_call(tool_name="write_file", session_id="child", args={"command": LOOP}) is None

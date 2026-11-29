"""browser_exec primitives (hermes_plugin/browser_prims.py + browser_exec_runtime.py): saved Python state between calls,
failed calls flagged as errors, the wrapper on upstream's CLI runner, and the helpers' self-reports (fake CDP)."""
from __future__ import annotations

import json
import subprocess
import sys
import types

import pytest

from hermes_cloud.hermes_plugin import browser, browser_prims

# A stand-in for the browser-harness CLI: helpers in globals, then exec(stdin) like run.py does.
FAKE_CLI = ("import sys\n"
            "def js(e): return None\n"
            "def cdp(m, **k): return {}\n"
            "def click_at_xy(x, y, button='left', clicks=1): pass\n"
            "def fill_input(selector, text, clear_first=True, timeout=0.0): pass\n"
            "code = sys.stdin.read()\n"
            "exec(code, globals())\n")


def run_call(code: str, ws, key="s1"):
    return subprocess.run([sys.executable, "-c", FAKE_CLI], input=browser_prims.wrap_code(code, key), text=True,
                          capture_output=True, env={"BH_AGENT_WORKSPACE": str(ws), "PATH": "/usr/bin:/bin"}, timeout=60)


def test_python_state_persists_between_calls(tmp_path):
    r = run_call("import re\nclass Box:\n    def __init__(self, v): self.v = v\n"
                 "def helper(x):\n    return x * 2\nrows = [1, 2]\nb = Box(5)\nsq = lambda n: n * n\n", tmp_path)
    assert r.returncode == 0, r.stderr
    r = run_call("rows.append(helper(3))\nprint(rows, b.v, sq(4), re.sub('a', 'b', 'aa'))", tmp_path)
    assert r.returncode == 0, r.stderr
    assert r.stdout.strip() == "[1, 2, 6] 5 16 bb"
    # another session starts empty
    r = run_call("print(rows)", tmp_path, key="other")
    assert r.returncode == 1 and "NameError" in r.stderr


def test_state_kept_after_an_error_and_traceback_shows_only_the_model_code(tmp_path):
    r = run_call("done = ['a']\nraise ValueError('boom')", tmp_path)
    assert r.returncode == 1
    assert "ValueError: boom" in r.stderr and "_vx_main" not in r.stderr and '"<browser_exec>", line 2' in r.stderr
    assert run_call("print(done)", tmp_path).stdout.strip() == "['a']"


def test_unpicklable_values_are_named_not_fatal(tmp_path):
    r = run_call("gen = (i for i in range(3))\nok = 1", tmp_path)
    assert r.returncode == 0 and "not kept for the next call" in r.stderr and "gen" in r.stderr
    assert run_call("print(ok)", tmp_path).stdout.strip() == "1"


def test_runtime_helpers_override_the_harness_ones(tmp_path):
    r = run_call("print(click.__module__ if hasattr(click, '__module__') else '', drag.__name__,"
                 " 'Set an input' in fill_input.__doc__, 'Refuses points' in click_at_xy.__doc__)", tmp_path)
    assert r.returncode == 0, r.stderr
    assert r.stdout.split()[-3:] == ["drag", "True", "True"]


@pytest.mark.parametrize("result,reason", [
    ({"success": False, "exit_code": 1, "output": "", "stderr": "Traceback ...\nNameError: name 'x' is not defined"},
     "NameError: name 'x' is not defined"),
    ({"success": True, "exit_code": 0, "output": "RuntimeError('Runtime.evaluate timed out after 5s waiting for the daemon')"},
     "Runtime.evaluate timed out after 5s waiting for the daemon (the step may not have happened)"),
    ({"success": False, "exit_code": 2, "output": "", "stderr": ""}, "exit code 2"),
])
def test_failed_calls_are_errors(result, reason):
    out = json.loads(browser_prims.mark_failed(json.dumps(result)))
    assert list(out)[0] == "error" and out["error"] == "FAILED: " + reason
    # the full transform keeps the mark (and the page-state lookups fail soft outside the gateway)
    full = browser.transform_tool_result(tool_name="browser_exec", args={}, result=json.dumps(result))
    assert json.loads(full)["error"].startswith("FAILED: ")


def test_successes_and_own_errors_are_left_alone():
    assert browser_prims.mark_failed(json.dumps({"success": True, "exit_code": 0, "output": "ok"})) is None
    assert browser_prims.mark_failed(json.dumps({"success": False, "error": "No code provided."})) is None
    assert browser_prims.mark_failed("plain text") is None


def test_wrapper_wraps_upstream_runner_once(monkeypatch):
    seen = {}

    def runner(cmd, code, env, timeout):
        seen["code"] = code
        return "proc"

    mod = types.ModuleType("tools.browser_use_cli")
    mod._run_cli_killing_process_group = runner
    pkg = types.ModuleType("tools")
    pkg.browser_use_cli = mod
    monkeypatch.setitem(sys.modules, "tools", pkg)
    monkeypatch.setitem(sys.modules, "tools.browser_use_cli", mod)
    assert browser_prims.install_exec_wrapper() and browser_prims.install_exec_wrapper()
    assert mod._run_cli_killing_process_group(["bh"], "print(1)", {"BU_NAME": "vxabc"}, 5) == "proc"
    assert seen["code"].endswith("_vx_main('print(1)', 'vxabc')\n") and "def fill_input" in seen["code"]


def test_exec_description_lists_new_helpers_and_persistence():
    assert "your Python variables persist between calls" in browser.EXEC_HEADER
    for name in ("click(selector_or_text)", "drag(x1, y1, x2, y2)", "fill_input(selector, text)", "click_at_xy(x, y)"):
        assert name in browser.EXEC_HELPERS


# ---------------------------------------------------------------------------------------------- helpers on a fake page
class FakePage:
    """Answers the runtime's js() calls by keyword and records CDP calls."""

    def __init__(self, w=1280, h=900):
        self.w, self.h, self.calls, self.js_answers = w, h, [], []

    def js(self, expr):
        if expr.startswith("[innerWidth"):
            return [self.w, self.h]
        for key, val in self.js_answers:
            if key in expr:
                return val(expr) if callable(val) else val
        return None

    def cdp(self, method, **kw):
        self.calls.append((method, kw))
        if method == "Page.captureScreenshot":
            return {"data": "AAAA"}
        return {}


def runtime(page):
    g = {"js": page.js, "cdp": page.cdp, "press_key": lambda k, modifiers=0: page.calls.append(("key", k)),
         "drain_events": lambda: [], "click_at_xy": None}
    exec(compile(browser_prims.runtime_source(), "<rt>", "exec"), g)
    g["_vx_time"] = types.SimpleNamespace(time=__import__("time").time, sleep=lambda s: None)
    return g


def test_click_at_xy_refuses_off_screen_points():
    g = runtime(FakePage())
    with pytest.raises(ValueError, match=r"outside the 1280x900 viewport"):
        g["click_at_xy"](-128, 40)


def test_click_uses_the_mouse_when_the_element_is_on_top_else_element_click():
    page = FakePage()
    page.js_answers = [("__vxTarget = el", {"found": True, "x": 100, "y": 50, "clear": True, "el": {"tag": "button", "text": "Go"}}),
                       ("location.href, window.__vxMut", ["http://a/", 3]), ("return location.href", "http://a/")]
    g = runtime(page)
    out = g["click"]("Go")
    assert out["method"] == "mouse" and out["dom_changed"] and not out["url_changed"]
    assert [c[1]["type"] for c in page.calls if c[0] == "Input.dispatchMouseEvent"] == ["mouseMoved", "mousePressed", "mouseReleased"]
    page.calls.clear()
    page.js_answers[0] = ("__vxTarget = el", {"found": True, "x": 100, "y": 50, "clear": False, "top": {"tag": "div"}})
    out = g["click"]("#go")
    assert out["method"].startswith("element.click (covered by div")
    assert not [c for c in page.calls if c[0] == "Input.dispatchMouseEvent"]


def test_click_not_found_raises():
    page = FakePage()
    page.js_answers = [("__vxTarget = el", {"found": False})]
    with pytest.raises(RuntimeError, match="no visible element"):
        runtime(page)["click"]("Nope")


def test_fill_input_reports_value_and_react_sync():
    page = FakePage()
    page.js_answers = [("desc.set.call", {"found": True, "value": "42", "react": True}),
                       ("return e.isContentEditable ? e.innerText : e.value", "42")]
    out = runtime(page)["fill_input"]("#n", 42)
    assert out == {"ok": True, "value_after": "42", "react_synced": True, "method": "value-setter"}
    # value did not stick: falls back to typing, and says so when it still differs
    page.js_answers = [("desc.set.call", {"found": True, "value": "", "react": False}),
                       ("return e.isContentEditable ? e.innerText : e.value", "4-2")]
    out = runtime(page)["fill_input"]("#n", "42")
    assert out["method"] == "insertText" and out["ok"] is False and "note" in out
    assert ("Input.insertText", {"text": "42"}) in page.calls


def test_fill_input_select_uses_the_keyboard():
    page = FakePage()
    def selected(_):
        return 2
    page.js_answers = [("desc.set.call", {"found": True, "select": True, "index": 2, "current": 0}),
                       ("return e ? e.selectedIndex", selected), ("o.text.trim()", "Ohio"),
                       ("location.href, window.__vxMut", ["http://a/", 0]), ("return location.href", "http://a/")]
    out = runtime(page)["fill_input"]("select#state", "Ohio")
    assert out["ok"] and out["value_after"] == "Ohio" and out["method"] == "select"
    assert [c for c in page.calls if c[0] == "key"] == [("key", "ArrowDown"), ("key", "ArrowDown")]


def test_drag_steps_and_reports_no_change():
    page = FakePage()
    page.js_answers = [("draggable", {"hit": {"tag": "canvas"}, "canvas": True, "draggable": False})]
    out = runtime(page)["drag"](10, 10, 200, 10, steps=5, hold_ms=0)
    moves = [c[1] for c in page.calls if c[0] == "Input.dispatchMouseEvent"]
    assert [m["type"] for m in moves] == ["mouseMoved", "mousePressed"] + ["mouseMoved"] * 5 + ["mouseReleased"]
    assert moves[-2]["x"] == 200 and moves[3]["buttons"] == 1
    assert out["changed_ratio"] == 0.0 and out["ok"] is False and "nothing on screen changed" in out["note"]
    with pytest.raises(ValueError):
        runtime(page)["drag"](10, 10, 2000, 10)


def test_exec_description_carries_the_page_rules_not_the_global_prompt():
    """Option and evidence rules live in browser_exec's own text (scoped), never in the system-prompt sections."""
    from hermes_cloud.hermes_plugin import prompt
    assert browser.EXEC_HEADER.endswith(browser.EXEC_PAGE_RULES)
    for needle in ("most literal label", "never a default", "scroll each reported fact into view", "cookie banners",
                   "page's own controls", "Finish check", "try another route", "twice"):
        assert needle in browser.EXEC_HEADER, needle
    # interactive chats see this text too: no "never end with a question" style rule (measured +0.00 on WebVoyager test)
    low = (browser.EXEC_HEADER + browser.EXEC_HELPERS).lower()
    assert "never end" not in low and "end by asking" not in low and "with a question" not in low
    assert not hasattr(prompt, "AUTONOMY_RULES") and not hasattr(prompt, "unattended")

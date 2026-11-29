import json

from hermes_cloud.hermes_plugin import privacy_denied as pd

DENIED = [
    '{"output": "ls: /Users/a/Downloads: Operation not permitted", "exit_code": 1}',
    '{"output": "find: /Users/a: Operation not permitted", "exit_code": 1}',
    '{"output": "63:87: execution error: Finder got an error: A privilege violation occurred. (-10004)", "exit_code": 1}',
]


def run(text, sid="s1"):
    return pd.transform_tool_result(tool_name="terminal", result=text, session_id=sid)


def test_first_denial_gets_one_plain_instruction():
    pd._counts.clear()
    out = json.loads(run(DENIED[0]))
    assert "System Settings > Privacy & Security > Files and Folders" in out["next_step"]
    assert "Downloads" in out["next_step"] and "Do NOT" not in out["next_step"]


def test_second_denial_is_a_hard_stop_and_other_sessions_are_independent():
    pd._counts.clear()
    run(DENIED[0])
    assert "Do NOT try another command" in json.loads(run(DENIED[1]))["next_step"]
    assert "Do NOT" in json.loads(run(DENIED[2]))["next_step"]
    assert "Do NOT" not in json.loads(run(DENIED[0], "other"))["next_step"]


def test_ordinary_results_and_other_tools_are_untouched():
    pd._counts.clear()
    assert run('{"output": "ok", "exit_code": 0}') is None
    assert run("ls: nothing.txt: No such file or directory") is None
    assert pd.transform_tool_result(tool_name="web_search", result=DENIED[0], session_id="s") is None


def test_the_count_restarts_after_a_pause(monkeypatch):
    pd._counts.clear()
    t = [1000.0]
    monkeypatch.setattr(pd.time, "monotonic", lambda: t[0])
    run(DENIED[0])
    t[0] += pd.WINDOW_S + 1
    assert "Do NOT" not in json.loads(run(DENIED[1]))["next_step"]

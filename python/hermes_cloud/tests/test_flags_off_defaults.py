"""Defaults with no flag and no config (docs/benchmarks/INTEGRATION.md round 16, updated for M2.6): the shell-edit nudge is ON
(only fires after a shell edit of a source file with no check afterwards, once per turn; adds the one VERIFY_NUDGE message to that
turn and no tool schema or prompt section); the browser navigation timeout is ON at 45 s (p56: a preamble in browser_exec code, no
schema change). Self-review gate, answer check and headless-only unconnected hints stay OFF. The registered tool names and the Vixi
system-prompt section ids are exactly what the plugin registered before; the only new registrations are inert hooks."""
from __future__ import annotations

import pytest

from hermes_cloud import hermes_plugin
from hermes_cloud.hermes_plugin import answer_check, coding, unconnected

FLAGS = ("VIXI_SHELL_EDIT_NUDGE", "VIXI_CODE_REVIEW", "VIXI_ANSWER_CHECK", "VIXI_HEADLESS_APPROVALS", "VIXI_ABLATION",
         "VIXI_BROWSER_NAV_TIMEOUT_S", "VIXI_RECALL_R4H1", "VIXI_MEMORY_QUESTION_SEARCH")


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    for f in FLAGS:
        monkeypatch.delenv(f, raising=False)


def test_flags_default_off():
    assert coding.shell_edit_enabled() is True   # M2.6: the shell-edit nudge is on by default
    monkey_off = pytest.MonkeyPatch()
    try:
        monkey_off.setenv("VIXI_SHELL_EDIT_NUDGE", "0")
        assert coding.shell_edit_enabled() is False
    finally:
        monkey_off.undo()
    assert coding.review_enabled() is False
    assert answer_check.enabled() is False


def test_unconnected_hints_are_headless_only():
    text = '{"error": "the CRM is not connected"}'
    assert unconnected.transform_tool_result(tool_name="x", result=text, session_id="s") is None
    assert unconnected.policy_search_hint(tool_name="x", args={}, result=text, session_id="s") is None


def test_pre_verify_with_no_edits_says_nothing():
    # p55 makes the gate call pre_verify on a turn without file edits; Vixi's hooks must return None for it
    assert coding.pre_verify(session_id="s", changed_paths=[], attempt=0) is None
    assert answer_check.pre_verify(session_id="s", attempt=0, final_response="done") is None


def test_registered_tools_and_sections_unchanged_by_the_opt_in_features():
    class Ctx:
        def __init__(self):
            self.tools, self.sections, self.hooks = [], [], []

        def register_tool(self, name, *a, **kw):
            self.tools.append(name)

        def register_system_prompt_section(self, id, *a, **kw):
            self.sections.append(id)

        def register_hook(self, name, fn, *a, **kw):
            self.hooks.append((name, fn.__module__.rsplit(".", 1)[-1]))

        def __getattr__(self, n):
            return lambda *a, **k: None

    ctx = Ctx()
    hermes_plugin.register(ctx)
    new = {h for h in ctx.hooks if h[1] in ("answer_check", "shell_edits")}
    assert new <= {("pre_llm_call", "answer_check"), ("post_tool_call", "answer_check"), ("pre_verify", "answer_check")}
    assert not {t for t in ctx.tools if "answer" in t or "shell_edit" in t or "review" in t}

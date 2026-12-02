"""p23 (QA B5): a leftover-steer / queued follow-up inside an API admission sees the chat's history.

    python -m pytest images/hermes-user/patches/test_followup_history.py     (needs ~/dev/hermes-agent-prs, or HERMES_AGENT_REPO)
    FOLLOWUP_UNPATCHED=1 python -m pytest ...                                (the same tests on upstream: they fail, that is the bug)

Runs the real ``TurnRunner._load_turn_history`` / ``_native_image_run_message`` bodies (extracted from the pinned tree's
``gateway/run_turn_runner.py``, p23 applied) against the real ``api_execution`` shape, with the heavy gateway imports stubbed.
"""
from __future__ import annotations

import ast
import contextvars
import importlib.util
import os
import sys
import tempfile
import textwrap
import types
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
REPO = Path(os.environ.get("HERMES_AGENT_REPO") or Path.home() / "dev/hermes-agent-prs")
REL = "gateway/run_turn_runner.py"
if not (REPO / REL).is_file():
    pytest.skip("hermes-agent tree not available (HERMES_AGENT_REPO)", allow_module_level=True)

FIRST_TURN = [{"role": "user", "content": "open wikipedia"}, {"role": "assistant", "content": "Hubble launched in 1990."}]


def _methods() -> dict:
    root = Path(tempfile.mkdtemp(prefix="vixi-p23-"))
    (root / REL).parent.mkdir(parents=True)
    (root / REL).write_text((REPO / REL).read_text(encoding="utf-8"), encoding="utf-8")
    if os.environ.get("FOLLOWUP_UNPATCHED") != "1":
        spec = importlib.util.spec_from_file_location("p23", HERE / "p23_followup_history.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)  # type: ignore[union-attr]
        mod.apply(root)
        mod.verify(root)
    tree = ast.parse((root / REL).read_text(encoding="utf-8"))
    src = (root / REL).read_text(encoding="utf-8")
    out = {}
    for cls in (n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == "TurnRunner"):
        for fn in cls.body:
            if isinstance(fn, ast.FunctionDef) and fn.name in ("_load_turn_history", "_native_image_run_message"):
                out[fn.name] = textwrap.dedent(ast.get_source_segment(src, fn))
    assert set(out) == {"_load_turn_history", "_native_image_run_message"}
    return out


METHODS = _methods()
api_execution = contextvars.ContextVar("api_execution", default=None)


@pytest.fixture()
def stubs(monkeypatch):
    sat = types.ModuleType("gateway.session_api_turn")
    sat.api_execution = api_execution
    run = types.ModuleType("gateway.run")
    media = types.ModuleType("gateway.run_media_append")
    media._collect_history_media_paths = lambda history: []
    run._message_timestamps_enabled = lambda cfg: False
    run._select_cached_agent_history = lambda built, live: built
    # what upstream builds for the model from the transcript it was given: the rows as they are
    run._build_gateway_agent_history = lambda history, **kw: (list(history or []), "")
    gw = types.ModuleType("gateway")
    gw.__path__ = []
    for name, mod in (("gateway", gw), ("gateway.session_api_turn", sat), ("gateway.run", run),
                      ("gateway.run_media_append", media)):
        monkeypatch.setitem(sys.modules, name, mod)


def _runner(ctx):
    ns: dict = {}
    for name, code in METHODS.items():
        exec(code, ns)   # noqa: S102 - upstream's own method bodies
    r = types.SimpleNamespace(_ctx=ctx, _runner=types.SimpleNamespace(_consume_pending_native_image_paths=lambda key: []))
    r._load_turn_history = types.MethodType(ns["_load_turn_history"], r)
    r._native_image_run_message = types.MethodType(ns["_native_image_run_message"], r)
    return r


def _ctx(depth, history):
    return types.SimpleNamespace(history=history, channel_prompt=None, user_config={}, session_id="s", session_key="k",
                                 _interrupt_depth=depth, message="the steer text",
                                 _runner=None)


def _admit(history, content="first message"):
    return api_execution.set({"history": history, "content": content, "settings": {}, "resume_unanswered": False})


def _history_of(runner):
    out = runner._load_turn_history(types.SimpleNamespace(session_id="s"), False)
    return out[0]


def test_first_turn_of_the_admission_uses_the_admissions_history(stubs):
    token = _admit([{"role": "user", "content": "earlier chat"}])
    try:
        assert _history_of(_runner(_ctx(0, []))) == [{"role": "user", "content": "earlier chat"}]
    finally:
        api_execution.reset(token)


def test_leftover_steer_follow_up_sees_the_first_turn(stubs):
    """The bug: the follow-up ran with the admission's frozen (empty) history and said it could not see the earlier turn."""
    token = _admit([])   # admitted on a new chat: history []
    try:
        assert _history_of(_runner(_ctx(1, FIRST_TURN))) == FIRST_TURN
    finally:
        api_execution.reset(token)


def test_follow_up_sends_its_own_text_not_the_first_turns_image_parts(stubs):
    parts = [{"type": "text", "text": "what is this"}, {"type": "image_url", "image_url": {"url": "data:..."}}]
    token = _admit([], content=parts)
    try:
        assert _runner(_ctx(0, []))._native_image_run_message() == parts
        assert _runner(_ctx(1, FIRST_TURN))._native_image_run_message() == "the steer text"
    finally:
        api_execution.reset(token)

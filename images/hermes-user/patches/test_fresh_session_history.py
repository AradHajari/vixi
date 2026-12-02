"""p34 (context DESIGN CON-3): a queued turn reads the chat's history when it runs, not when it was admitted.

    python -m pytest images/hermes-user/patches/test_fresh_session_history.py   (needs ~/dev/hermes-agent-prs, or HERMES_AGENT_REPO)
    FRESH_UNPATCHED=1 python -m pytest ...                                     (the same tests on upstream: they fail, that is the bug)

Applies p23 + p34 to copies of the pinned tree's files and checks, on upstream's own code: the session doors and the wake
door admit with ``history_from_session``; the admission then stores ``history: None`` (but keeps the history of a
policy re-run of a failed turn, ``resume_unanswered_turn``); and the real ``TurnRunner._load_turn_history`` then gives the
turn the transcript loaded at execution (``ctx.history``), with what happened after the admission in it.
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
FILES = ("gateway/platforms/api_server.py", "gateway/platforms/api_server_runs.py", "gateway/session_api_turn.py",
         "gateway/run_turn_runner.py")
if not all((REPO / f).is_file() for f in FILES):
    pytest.skip("hermes-agent tree not available (HERMES_AGENT_REPO)", allow_module_level=True)
UNPATCHED = os.environ.get("FRESH_UNPATCHED") == "1"


def _load(name: str):
    spec = importlib.util.spec_from_file_location(name, HERE / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    return mod


def _tree() -> Path:
    root = Path(tempfile.mkdtemp(prefix="vixi-p34-"))
    for rel in FILES:
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text((REPO / rel).read_text(encoding="utf-8"), encoding="utf-8")
    p23 = _load("p23_followup_history")
    p23.apply(root)
    if not UNPATCHED:
        p34 = _load("p34_fresh_session_history")
        p34.apply(root)
        p34.verify(root)
    return root


ROOT = _tree()


def _src(rel: str) -> tuple[str, ast.Module]:
    src = (ROOT / rel).read_text(encoding="utf-8")
    return src, ast.parse(src)


def _function(tree: ast.AST, name: str) -> ast.AST:
    hits = [n for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name == name]
    assert len(hits) == 1, name
    return hits[0]


def _calls_with(fn: ast.AST, keyword: str) -> list[ast.Call]:
    return [n for n in ast.walk(fn) if isinstance(n, ast.Call) and any(k.arg == keyword for k in n.keywords)]


def _kw(call: ast.Call, name: str):
    for k in call.keywords:
        if k.arg == name:
            return ast.literal_eval(k.value)
    return None


def test_the_session_chat_doors_admit_with_history_from_session():
    """``_prepare_session_chat`` feeds both ``/chat`` and ``/chat/stream`` (and the failed-turn re-run)."""
    _, tree = _src("gateway/platforms/api_server.py")
    calls = _calls_with(_function(tree, "_prepare_session_chat"), "session_history_delivery")
    assert len(calls) == 1
    assert _kw(calls[0], "history_from_session") is True


def test_the_wake_door_admits_with_history_from_session():
    """A wake / helpers' merge turn queued behind the person's turn must see that turn when it runs."""
    _, tree = _src("gateway/platforms/api_server_runs.py")
    calls = [c for c in _calls_with(_function(tree, "run_internal_session_turn"), "session_history_delivery")
             if _kw(c, "route_source") == "global"]
    assert len(calls) == 1
    assert _kw(calls[0], "history_from_session") is True


def _admitted_history(**kwargs):
    """The ``api_turn_v1.history`` value ``admit_api_steps`` stores, evaluated from upstream's own expression."""
    src, tree = _src("gateway/session_api_turn.py")
    fn = _function(tree, "admit_api_steps")
    for d in (n for n in ast.walk(fn) if isinstance(n, ast.Dict)):
        for k, v in zip(d.keys, d.values):
            if isinstance(k, ast.Constant) and k.value == "history":
                return eval("(" + ast.get_source_segment(src, v) + "\n)", {}, {"kwargs": kwargs})  # noqa: S307 - upstream's expression
    raise AssertionError("api_turn_v1.history not found")


ADMITTED = [{"role": "user", "content": "earlier"}, {"role": "assistant", "content": "ok"}]


def test_admission_stores_no_history_when_it_is_read_at_execution():
    assert _admitted_history(conversation_history=ADMITTED, history_from_session=True) is None
    assert _admitted_history(conversation_history=ADMITTED) == ADMITTED   # other doors unchanged


def test_a_failed_turns_policy_rerun_keeps_its_admitted_history():
    """``resume_unanswered_turn`` adopts the failed attempt's unanswered user row from the history it was given."""
    assert _admitted_history(conversation_history=ADMITTED, history_from_session=True,
                             resume_unanswered_turn=True) == ADMITTED


# ---------------------------------------------------------------- what the queued turn then runs with (real runner)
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
    run._build_gateway_agent_history = lambda history, **kw: (list(history or []), "")
    gw = types.ModuleType("gateway")
    gw.__path__ = []
    for name, mod in (("gateway", gw), ("gateway.session_api_turn", sat), ("gateway.run", run),
                      ("gateway.run_media_append", media)):
        monkeypatch.setitem(sys.modules, name, mod)


def _load_turn_history():
    src, tree = _src("gateway/run_turn_runner.py")
    for cls in (n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == "TurnRunner"):
        for fn in cls.body:
            if isinstance(fn, ast.FunctionDef) and fn.name == "_load_turn_history":
                ns: dict = {}
                exec(textwrap.dedent(ast.get_source_segment(src, fn)), ns)   # noqa: S102 - upstream's own body
                return ns["_load_turn_history"]
    raise AssertionError("TurnRunner._load_turn_history not found")


def test_a_queued_turn_sees_what_happened_after_it_was_admitted(stubs):
    """Admitted while the earlier turn still ran (history then: up to the earlier request). When it runs, the earlier
    turn's answer and another device's message are in the transcript (``ctx.history``, loaded at execution): the turn
    sees them."""
    at_execution = ADMITTED + [{"role": "user", "content": "phone: also check the staging logs"},
                               {"role": "assistant", "content": "Staging logs are clean."}]
    admitted = None if not UNPATCHED else ADMITTED   # what admit_api_steps stored (see the admission tests above)
    if not UNPATCHED:
        assert _admitted_history(conversation_history=ADMITTED, history_from_session=True) is admitted
    token = api_execution.set({"history": admitted, "content": "laptop: now deploy", "settings": {},
                               "resume_unanswered": False})
    try:
        ctx = types.SimpleNamespace(history=at_execution, channel_prompt=None, user_config={}, session_id="s",
                                    session_key="k", _interrupt_depth=0, message="laptop: now deploy", _runner=None)
        r = types.SimpleNamespace(_ctx=ctx, _runner=types.SimpleNamespace(_consume_pending_native_image_paths=lambda k: []))
        history = types.MethodType(_load_turn_history(), r)(types.SimpleNamespace(session_id="s"), False)[0]
    finally:
        api_execution.reset(token)
    assert {"role": "user", "content": "phone: also check the staging logs"} in history
    assert history == at_execution

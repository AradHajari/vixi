"""p24 (QA-095): a session-chat run's admission persists its owner scope.

    python -m pytest images/hermes-user/patches/test_run_owner_scope.py     (needs ~/dev/hermes-agent-prs, or HERMES_AGENT_REPO)

Applies p24 to a copy of the pinned tree's api_server.py and runs the real ``_run_agent`` prologue (extracted by AST) with
``run_api_turn`` stubbed: the scope the door claimed in ``_run_owners`` reaches the admission, an explicit scope wins.
"""
from __future__ import annotations

import ast
import asyncio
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
REL = "gateway/platforms/api_server.py"
if not (REPO / REL).is_file():
    pytest.skip("hermes-agent tree not available (HERMES_AGENT_REPO)", allow_module_level=True)


def _patched_root() -> Path:
    root = Path(tempfile.mkdtemp(prefix="vixi-p24-"))
    (root / REL).parent.mkdir(parents=True)
    (root / REL).write_text((REPO / REL).read_text(encoding="utf-8"), encoding="utf-8")
    spec = importlib.util.spec_from_file_location("p24", HERE / "p24_run_owner_scope.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    mod.apply(root)
    mod.apply(root)   # re-run is a no-op
    mod.verify(root)
    return root


def _run_agent(root: Path):
    src = (root / REL).read_text(encoding="utf-8")
    for node in ast.walk(ast.parse(src)):
        if isinstance(node, ast.AsyncFunctionDef) and node.name == "_run_agent":
            return textwrap.dedent(ast.get_source_segment(src, node)), src
    raise AssertionError("_run_agent not found")


def _call(code, monkeypatch, *, owners, **kw):
    seen = {}

    async def run_api_turn(adapter, **kwargs):
        seen.update(kwargs)
        return {}, {}
    mod = types.ModuleType("gateway.session_api_turn")
    mod.run_api_turn = run_api_turn
    gw = types.ModuleType("gateway"); gw.__path__ = []
    monkeypatch.setitem(sys.modules, "gateway", gw)
    monkeypatch.setitem(sys.modules, "gateway.session_api_turn", mod)
    ns: dict = {}
    exec(code.replace("async def _run_agent(\n        self,", "async def _run_agent(\n        self,", 1), ns)   # noqa: S102
    me = types.SimpleNamespace(gateway_runner=types.SimpleNamespace(session_authority=object()), _run_owners=owners)
    args = dict(user_message="hi", conversation_history=[], ephemeral_system_prompt=None, session_id="s", **kw)
    asyncio.run(ns["_run_agent"](me, **args))
    return seen


def test_scope_claimed_by_the_door_reaches_the_admission(monkeypatch):
    code, _ = _run_agent(_patched_root())
    seen = _call(code, monkeypatch, owners={"run_1": "a" * 64}, active_run_id="run_1")
    assert seen["run_owner_scope"] == "a" * 64


def test_an_explicit_scope_wins_and_no_run_id_stays_unscoped(monkeypatch):
    code, _ = _run_agent(_patched_root())
    assert _call(code, monkeypatch, owners={"run_1": "a" * 64}, active_run_id="run_1",
                 run_owner_scope="b" * 64)["run_owner_scope"] == "b" * 64
    assert _call(code, monkeypatch, owners={}, active_run_id=None)["run_owner_scope"] is None

"""p27 on upstream's ``_validate_child_output_schema`` (QA r3 #51): the one schema-retry turn of a local helper continues
its own transcript, and a retry that comes back blocked keeps the first answer.

    python -m pytest images/hermes-user/patches/test_schema_retry.py

Upstream source: the pinned ``HERMES_SHA`` from a hermes-agent clone (``HERMES_AGENT_REPO``, default
~/dev/hermes-agent-prs), else an installed desktop runtime pack's copy; skipped when neither is here."""
from __future__ import annotations

import contextlib
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import types
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import p27_remote_helper as p27  # noqa: E402

REPO = Path(os.environ.get("HERMES_AGENT_REPO") or Path.home() / "dev/hermes-agent-prs")
PACKS = str(Path.home() / "Library/Application Support/Tavix/node/runtime/*/vixi-runtime/hermes")


def _upstream_source() -> str | None:
    sha = re.search(r"^ARG HERMES_SHA=([0-9a-f]{40})", (HERE.parent / "Dockerfile").read_text(), re.M).group(1)
    try:
        return subprocess.run(["git", "-C", str(REPO), "show", f"{sha}:{p27.FILE}"], capture_output=True, text=True,
                              check=True).stdout
    except (OSError, subprocess.CalledProcessError):
        pass
    for root in sorted(glob.glob(PACKS), reverse=True):
        f = Path(root) / p27.FILE
        if f.is_file() and p27.HISTORY_OLD in f.read_text(encoding="utf-8"):
            return f.read_text(encoding="utf-8")
    return None


@pytest.fixture
def validate(tmp_path, monkeypatch):
    src = _upstream_source()
    if src is None:
        pytest.skip("no upstream delegate_tool_child_run.py (hermes-agent clone or desktop runtime pack)")
    f = tmp_path / p27.FILE
    f.parent.mkdir(parents=True)
    f.write_text(src, encoding="utf-8")
    p27.apply(tmp_path)
    p27.verify(tmp_path)
    text = f.read_text(encoding="utf-8")
    start = text.index("@dataclass\nclass _SchemaOutcome")
    body = text[start:text.index("\ndef ", text.index("def _validate_child_output_schema") + 10)]

    import importlib.util
    spec = importlib.util.spec_from_file_location("tools.vixi_swarm", HERE / "vixi_swarm.py")
    vs = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(vs)
    tools = types.ModuleType("tools")
    tools.vixi_swarm = vs
    schema_mod = types.ModuleType("tools.delegation_output_schema")

    def validate_output(text, schema):
        try:
            d = json.loads(text)
        except ValueError:
            return False, ["not JSON"]
        return (True, []) if isinstance(d, dict) and d.get("status") == "done" else (False, ["status must be done"])
    schema_mod.validate_output = validate_output
    schema_mod.build_retry_message = lambda errors: "Your answer did not match the schema: " + "; ".join(errors)
    ctx_mod = types.ModuleType("agent.delegation_context")
    ctx_mod.delegated_child_context = lambda sid: contextlib.nullcontext()
    routes = types.ModuleType("tools.delegate_tool_routes")
    routes.child_profile_scope = lambda child: contextlib.nullcontext()
    for name, mod in (("tools", tools), ("tools.vixi_swarm", vs), ("tools.delegation_output_schema", schema_mod),
                      ("agent", types.ModuleType("agent")), ("agent.delegation_context", ctx_mod),
                      ("tools.delegate_tool_routes", routes)):
        monkeypatch.setitem(sys.modules, name, mod)
    import logging
    from dataclasses import dataclass
    from typing import Any, Optional
    ns = {"dataclass": dataclass, "Any": Any, "Optional": Optional, "logger": logging.getLogger("t")}
    exec(body, ns)
    return ns["_validate_child_output_schema"]


class Child:
    _delegate_output_schema = {"type": "object"}
    session_id = "child-1"

    def __init__(self, answer):
        self.answer, self.calls = answer, []

    def run_conversation(self, *, user_message, task_id=None, stream_callback=None, conversation_history=None):
        self.calls.append({"user_message": user_message, "history": conversation_history})
        msgs = list(conversation_history or []) + [{"role": "user", "content": user_message},
                                                   {"role": "assistant", "content": self.answer}]
        return {"final_response": self.answer, "messages": msgs, "api_calls": 1}


FIRST = [{"role": "user", "content": "Count the files in /tmp/x"}, {"role": "assistant", "content": "There are 3 files."}]


def test_the_retry_continues_the_childs_own_transcript(validate):
    child = Child(json.dumps({"status": "done", "summary": "3 files"}))
    result = {"final_response": "There are 3 files.", "messages": list(FIRST), "api_calls": 2}
    out = validate(child, result, 0, "t1", None)
    assert child.calls[0]["history"] == FIRST                       # not an empty history: the task is in it
    assert out.valid is True and out.retries == 1
    assert json.loads(result["final_response"])["status"] == "done"
    assert result["messages"][:2] == FIRST and len(result["messages"]) == 4   # one copy of the first transcript
    assert result["api_calls"] == 3


def test_a_blocked_retry_keeps_the_first_answer(validate):
    child = Child(json.dumps({"status": "blocked", "summary": "No task was given"}))
    result = {"final_response": "There are 3 files.", "messages": list(FIRST), "api_calls": 2}
    out = validate(child, result, 0, "t1", None)
    assert result["final_response"] == "There are 3 files." and out.valid is False and out.retries == 1


def test_helpers_without_upstream():
    import importlib.util
    spec = importlib.util.spec_from_file_location("vs", HERE / "vixi_swarm.py")
    vs = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(vs)
    assert vs.retry_history({"messages": []}) is None and vs.retry_history({"messages": FIRST}) == FIRST
    assert vs.retry_unusable({"final_response": "```json\n{\"status\": \"blocked\"}\n```"})
    assert vs.retry_unusable({"final_response": "  "}) and not vs.retry_unusable({"final_response": "{\"status\": \"done\"}"})
    assert vs.merge_retry_messages(FIRST, FIRST + [{"role": "user"}]) == FIRST + [{"role": "user"}]
    assert vs.merge_retry_messages(FIRST, [{"role": "user"}]) == FIRST + [{"role": "user"}]

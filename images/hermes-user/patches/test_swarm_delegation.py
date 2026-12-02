"""p08_swarm_delegation on upstream's delegate_tool*.py / run_agent.py at the image's pinned HERMES_SHA:
python -m pytest images/hermes-user/patches/test_swarm_delegation.py (needs ~/dev/hermes-agent-prs, or HERMES_AGENT_REPO)."""
from __future__ import annotations

import importlib.util
import os
import py_compile
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import p08_swarm_delegation as p08  # noqa: E402

REPO = Path(os.environ.get("HERMES_AGENT_REPO") or Path.home() / "dev/hermes-agent-prs")
FILES = (p08.DT, p08.TOOL, p08.CFG, p08.PROG, p08.AGENT, p08.INLINE, p08.PROV, p08.NOTIFY)


def _pinned() -> str:
    return re.search(r"^ARG HERMES_SHA=([0-9a-f]{40})", (HERE.parent / "Dockerfile").read_text(), re.M).group(1)


@pytest.fixture
def upstream(tmp_path):
    for rel in FILES:
        try:
            src = subprocess.run(["git", "-C", str(REPO), "show", f"{_pinned()}:{rel}"], capture_output=True, text=True,
                                 check=True).stdout
        except (OSError, subprocess.CalledProcessError):
            pytest.skip("hermes-agent clone at the pinned sha not available")
        f = tmp_path / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(src, encoding="utf-8")
    shutil.copy(HERE / "vixi_swarm.py", tmp_path / "tools/vixi_swarm.py")
    return tmp_path


def _between(text: str, start: str, end: str) -> str:
    i = text.index(start)
    return text[i:text.index(end, i)]


def test_applies_at_the_pinned_sha(upstream):
    touched = p08.apply(upstream)
    p08.verify(upstream)
    p08.apply(upstream)   # a re-run is a no-op
    p08.verify(upstream)
    for path in touched:
        py_compile.compile(str(path), doraise=True)
    dt = (upstream / p08.DT).read_text(encoding="utf-8") + (upstream / p08.TOOL).read_text(encoding="utf-8")
    assert dt.count("_vixi_swarm.") >= 9 and "subagents cannot ask questions" not in dt


def test_a_whole_call_reports_back_once(upstream, monkeypatch):
    p08.apply(upstream)
    import types
    pkg = types.ModuleType("agent.subagents")
    pkg.config = types.ModuleType("agent.subagents.config")
    monkeypatch.setitem(sys.modules, "agent", types.ModuleType("agent"))
    monkeypatch.setitem(sys.modules, "agent.subagents", pkg)
    spec = importlib.util.spec_from_file_location("prn", upstream / p08.NOTIFY)
    prn = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(prn)
    done = [{"task_index": 0, "status": "completed", "summary": "A"}, {"task_index": 1, "status": "completed", "summary": "B"}]
    whole = prn._format_batch_delegation({"goals": ["a", "b"], "results": done}, "d1", 0.0)
    assert "this delegate_task call's one report" in whole and "report separately" not in whole
    part = prn._format_batch_delegation({"goals": ["a", "b"], "results": done[:1], "group": "g"}, "d1", 0.0)
    assert "report separately" in part   # independent_completions (off in Vixi) keeps upstream's text


def test_patched_schema_and_description_render(upstream):
    p08.apply(upstream)
    spec = importlib.util.spec_from_file_location("vixi_swarm", upstream / "tools/vixi_swarm.py")
    vs = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(vs)
    dt = (upstream / p08.TOOL).read_text(encoding="utf-8")
    ns: dict = {"_vixi_swarm": vs, "_MAX_TASK_IMAGES": 4}
    exec(_between(dt, "_DESCRIPTION_DELIVERY = (", "\ndef _build_dynamic_schema_overrides"), ns)
    head = ns["_DESCRIPTION_HEAD"].format(delivery="one message per call")
    assert vs.QUESTIONS_NEW in head and ns["_DESCRIPTION_TAIL"].endswith(vs.DESCRIPTION_ADDENDUM)
    exec("def _p(type_, description, **extra):\n    return {'type': type_, **extra, 'description': description}\n"
         + _between(dt, "DELEGATE_TASK_SCHEMA = {", "\n}\n") + "\n}\n", ns)
    schema = ns["DELEGATE_TASK_SCHEMA"]["parameters"]["properties"]
    assert {"node", "board_item", "budget_usd", "timeout_s", "goal", "context"} <= set(schema["tasks"]["items"]["properties"])
    assert schema["run_title"]["type"] == "string" and schema["tasks"]["items"]["required"] == ["goal"]
    # both dispatch paths forward run_title; delegate_task accepts it
    assert 'run_title=args.get("run_title")' in dt
    assert "    run_title: Optional[str] = None,\n) -> str:" in (upstream / p08.DT).read_text(encoding="utf-8")
    assert 'run_title=function_args.get("run_title")' in (upstream / p08.AGENT).read_text(encoding="utf-8")
    # the relay carries the swarm identity; the approval callback falls back to upstream's deny without the plugin
    prog = (upstream / p08.PROG).read_text(encoding="utf-8")
    assert '("swarm_run_id", "swarm_run_id"), ("member_id", "member_id"), ("node", "node")' in prog
    cfg = (upstream / p08.CFG).read_text(encoding="utf-8")
    assert "return _root_cb if _root_cb is not None else _subagent_auto_deny" in cfg
    assert vs.approval_callback() is None


def test_install_registers_the_module_and_files():
    import install
    assert install.MODULES["vixi_swarm.py"] == "tools/vixi_swarm.py"
    assert set(FILES) <= set(install.PATCHED)


def test_swarm_task_fields_pass_upstreams_route_gate(upstream, monkeypatch):
    """v0.23 refuses a task key its delegation backend did not declare unless core owns it; p08 makes the swarm fields
    core-owned, so a task carrying them routes on the default backend instead of failing as an invented parameter."""
    p08.apply(upstream)
    prov = (upstream / p08.PROV).read_text(encoding="utf-8")
    spec = importlib.util.spec_from_file_location("vixi_swarm", upstream / "tools/vixi_swarm.py")
    vs = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(vs)
    import types
    monkeypatch.setitem(sys.modules, "tools", types.SimpleNamespace(vixi_swarm=vs))
    ns: dict = {}
    exec(_between(prov, "RESERVED_TASK_PARAMETERS = frozenset(", "\n\n#: Keys a route may carry"),
         {"__builtins__": __builtins__, "tools": type("T", (), {"vixi_swarm": vs})}, ns)
    assert {"node", "board_item", "budget_usd", "timeout_s", "goal"} <= ns["RESERVED_TASK_PARAMETERS"]

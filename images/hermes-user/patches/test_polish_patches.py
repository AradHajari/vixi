"""Chat-polish seams on upstream v0.23 (p01 tool.progress, p10 tool cost, p11 session search), against the real tree.

    HERMES_AGENT_REPO=<hermes-agent clone> HERMES_HOME=$(mktemp -d) <upstream venv python> -m pytest images/hermes-user/patches/test_polish_patches.py

The apply test reads the pinned sha from the clone (``git show``); the behaviour tests import the real upstream modules
(``REPO`` on ``sys.path``) and load the patched copies of the touched files in their place.
"""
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
import install  # noqa: E402

REPO = Path(os.environ.get("HERMES_AGENT_REPO") or Path.home() / "dev/hermes-agent-prs")


def _pinned() -> str:
    return re.search(r"^ARG HERMES_SHA=([0-9a-f]{40})", (HERE.parent / "Dockerfile").read_text(), re.M).group(1)


@pytest.fixture(scope="module")
def patched(tmp_path_factory):
    """Every patch applied to the pinned sha's copies of the files they touch."""
    root = tmp_path_factory.mktemp("patched")
    for rel in install.PATCHED:
        try:
            src = subprocess.run(["git", "-C", str(REPO), "show", f"{_pinned()}:{rel}"], capture_output=True,
                                 text=True, check=True).stdout
        except (OSError, subprocess.CalledProcessError):
            if not (REPO / rel).is_file():   # a plain (non-git) tree of the pinned release also works
                pytest.skip("hermes-agent clone at the pinned sha not available")
            src = (REPO / rel).read_text(encoding="utf-8")
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text(src, encoding="utf-8")
    for name, rel in install.MODULES.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(HERE / name, root / rel)
    for mod_path in sorted(HERE.glob("p[0-9][0-9]_*.py")):
        spec = importlib.util.spec_from_file_location(mod_path.stem, mod_path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)  # type: ignore[union-attr]
        for path in mod.apply(root):
            py_compile.compile(str(path), doraise=True)
        mod.verify(root)
    return root


def _upstream():
    if not (REPO / "tools/context.py").exists():
        pytest.skip("upstream working tree not available")
    if str(REPO) not in sys.path:
        sys.path.insert(1, str(REPO))
    os.environ.setdefault("HERMES_HOME", str(Path(__import__("tempfile").mkdtemp())))


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    return mod


# ------------------------------------------------------------------ apply

def test_all_patches_apply_and_compile_at_the_pinned_sha(patched):
    api = (patched / "gateway/platforms/api_server.py").read_text()
    branch = api[api.index("def _tool_progress("):api.index("def _commentary(") if "def _commentary(" in api else None]
    assert 'elif event_type == "tool.progress":' in branch and "_vixi_events.tool_progress(tool_name, preview, kwargs)" in branch
    # the legacy thinking echo stays dropped
    assert 'event_type == "reasoning.available"' not in branch
    assert api.index('"/api/sessions/search"') < api.index('"/api/sessions/{session_id}", self._handle_get_session')
    assert '**({"cost": cost} if cost else {})' in (patched / "approval/prompt.py").read_text()


# ------------------------------------------------------------------ p01: tool.progress (real relay)

def test_relay_progress_projects_onto_the_session_stream_shape():
    _upstream()
    import vixi_events
    from tools.context import bound_tool_progress, current_tool_progress

    seen: list[dict] = []

    def session_cb(event_type, tool_name=None, preview=None, args=None, **kwargs):   # what p01's _tool_progress does
        if event_type == "tool.progress":
            seen.append(vixi_events.tool_progress(tool_name, preview, kwargs))

    with bound_tool_progress(session_cb, "mcp_files_convert", "call_9"):
        report = current_tool_progress()
        report(1, 4, "Reading  pages\n1-10")   # first update always passes
        report(2, 4, "throttled")              # inside the 0.5 s window: dropped
        report(4, 4, "Done")                   # reaching total always passes
        unknown = current_tool_progress()
    assert unknown is report
    assert seen == [
        {"tool_call_id": "call_9", "tool_name": "mcp_files_convert", "progress": 1.0, "total": 4.0, "percent": 25,
         "message": "Reading pages 1-10"},
        {"tool_call_id": "call_9", "tool_name": "mcp_files_convert", "progress": 4.0, "total": 4.0, "percent": 100,
         "message": "Done"},
    ]
    assert current_tool_progress() is None


def test_progress_without_total_has_no_percent_and_secrets_are_redacted():
    _upstream()
    import vixi_events
    out = vixi_events.tool_progress("t", "token sk-ant-api03-" + "a" * 90, {"tool_call_id": "c", "progress": 3})
    assert out["percent"] is None and out["total"] is None and out["progress"] == 3.0
    assert "a" * 40 not in out["message"]
    assert len(vixi_events.tool_progress("t", "x" * 999, {"progress": 1})["message"]) == vixi_events.PROGRESS_MESSAGE_MAX


# ------------------------------------------------------------------ p10: cost on the approval data (real gate)

def test_spend_limit_prompt_carries_the_cost_on_the_gateway_approval(patched, monkeypatch):
    _upstream()
    import approval.context  # noqa: F401 - real package first, patched modules in its place below
    import tools.mcp  # noqa: F401
    prompt = _load("approval.prompt", patched / "approval/prompt.py")
    handlers = _load("tools.mcp.handlers", patched / "tools/mcp/handlers.py")
    from tools.mcp import costs

    captured: list[dict] = []
    monkeypatch.setattr(prompt._ctx, "get_current_session_key", lambda *a, **k: "run_1")
    monkeypatch.setattr(prompt._ctx, "_is_single_query_approval_context", lambda: False)
    monkeypatch.setattr(prompt._ctx, "_is_gateway_approval_context", lambda: True)
    from tools import approval as _a
    monkeypatch.setattr(_a, "_gateway_notify_cb", lambda key: (lambda data: None))

    def decide(session_key, notify_cb, approval_data, surface="gateway"):
        captured.append(approval_data)
        return {"resolved": True, "choice": "deny"}
    monkeypatch.setattr(prompt._gw, "_await_gateway_decision", decide)

    policy = costs.CostPolicy({"render": costs.ToolCost(2, 5, "per page")}, limit=10, unit="credits")
    charge = costs.Charge(("srv", "run_1"), "srv", "render", policy.costs["render"], policy)
    charge.book(); charge.book()                     # the chat has spent 10 of 10: this call goes past the limit
    err = handlers._ask_for_call("srv", "render", charge, [], gated=False)
    assert err and "NOT run" in err
    cost = captured[0]["cost"]
    assert cost == {"server": "srv", "tool": "render", "unit": "credits", "low": 2.0, "high": 5.0, "note": "per page",
                    "spent": 10.0, "limit": 10.0, "over": True}
    assert "Costs 2-5 credits" in captured[0]["command"]   # upstream's sentence is unchanged

    captured.clear()
    assert prompt.request_elicitation_consent("m", "d", surface="mcp-trust/x") == "decline"
    assert "cost" not in captured[0]                      # no cost declared: the approval is exactly upstream's


# ------------------------------------------------------------------ p11: FTS search route (real store)

def test_session_search_finds_chats_by_message_text_with_upstream_fts(tmp_path):
    _upstream()
    import vixi_session_search as vss
    from hermes_state import SessionDB
    from vixi_events import legacy_db

    facade = SessionDB(db_path=tmp_path / "state.db")
    db = legacy_db(facade._store)
    try:
        db.create_session("s_trip", "api_server")
        db.set_session_title("s_trip", "Weekend plans")
        db.append_message("s_trip", "user", "Find me a cabin near the nimbus glacier for Saturday")
        db.append_message("s_trip", "assistant", "Here are three cabins close to Nimbus Glacier.")
        db.create_session("s_code", "api_server")
        db.set_session_title("s_code", "Refactor")
        db.append_message("s_code", "user", "rename the parser module")
        db.create_session("s_sub", "subagent")
        db.append_message("s_sub", "user", "nimbus subagent chatter")
        db.create_session("s_title", "api_server")
        db.set_session_title("s_title", "Nimbus budget")
        db.append_message("s_title", "user", "how much for the hotel")

        hits = vss.search(db, "nimb")
        ids = [h["session_id"] for h in hits]
        assert ids[0] == "s_trip" and ids.count("s_trip") == 1   # one row per chat
        assert "s_sub" not in ids                                 # hidden sources stay out
        assert "s_title" in ids                                   # title-only match fills the slots
        trip = hits[0]
        assert trip["title"] == "Weekend plans" and ">>>" in trip["snippet"] and trip["role"] in ("user", "assistant")
        assert vss.search(db, "parser")[0]["session_id"] == "s_code"
        assert vss.search(db, "   ") == [] and vss.search(db, "zebra") == []
        assert vss.prefix_query('"exact phrase" deploy* nimb') == '"exact phrase" deploy* nimb*'
    finally:
        facade.close()

"""p35 + vixi_events context helpers (docs/handoffs/context/DESIGN.md UX-1..UX-3).

    HERMES_AGENT_REPO=<pinned hermes-agent tree> python -m pytest images/hermes-user/patches/test_compaction_status.py

The helper tests run anywhere; the seam tests apply every patch (install.py) to a scratch copy of the pinned tree's
patched files and check the result: the status sink is a closure of the session stream (not shadowed by p04's
``_vixi_status`` local), ``_message_response`` merges the marks, and upstream's overflow copies still say what
``plain_failure`` matches.
"""
from __future__ import annotations

import ast
import importlib
import os
import re
import shutil
import symtable
import sys
import tempfile
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
REPO = Path(os.environ.get("HERMES_AGENT_REPO") or Path.home() / "dev/hermes-agent-prs")
CLIENT_ACTIVITY = HERE.parents[2] / "packages/client/src/activity.ts"
needs_tree = pytest.mark.skipif(not (REPO / "gateway/platforms/api_server.py").is_file(),
                                reason="hermes-agent tree not available (HERMES_AGENT_REPO)")

vixi_events = importlib.import_module("vixi_events")

PREFIX = ("[CONTEXT COMPACTION — REFERENCE ONLY] Earlier turns were compacted into the summary below. ... The current "
          "session state (files, config, etc.) may reflect work described here — avoid repeating it:")
END = "--- END OF CONTEXT SUMMARY — respond to the message below, not the summary above ---"
BODY = ("## Historical Task Snapshot\nUser asked (deterministic, from compacted turns): 'fix the build'\n"
        "Historical only; newer protected-tail messages after this summary win.\n\n"
        "## Goal\nShip the login fix ⟪HERMES-CONTEXT-COMPRESSION: 1,200 of 5,000 chars omitted here by Hermes's context "
        "compressor.⟫ today.\n\n## Completed Actions\n- Ran the tests.\n[SKILL_PRUNED: deploy]\n\n"
        "## User Messages (verbatim, newest first)\n> fix the build\n\n"
        "## Context Recovery\nrecover it with: session_search(query='<keywords>')")


def carrier(tail: str = "and now the docs please") -> str:
    return f"{PREFIX}\n{BODY}\n\n{END}\n\n{tail}"


# ---- vixi_events helpers ------------------------------------------------------------------------------------------

def test_summary_text_keeps_only_what_the_person_reads():
    text = vixi_events.summary_text(carrier())
    assert text.startswith("## Goal\nShip the login fix … today.")
    assert "- Ran the tests." in text
    for gone in ("CONTEXT COMPACTION", "Historical Task Snapshot", "User asked", "User Messages", "Context Recovery",
                 "session_search", "SKILL_PRUNED", "END OF CONTEXT SUMMARY", "and now the docs please", "⟪"):
        assert gone not in text


def test_summary_text_drops_p32s_reading_note():
    """p32 (vixi_context.with_trust) opens the body with a note for the model; the person reads the summary itself."""
    note = ("## How to read this summary\nThis is the record of the earlier part of THIS chat, written when it was "
            "compacted. Answer questions about them directly from this summary.\n\n")
    text = vixi_events.summary_text(carrier().replace(BODY, note + BODY.lstrip(), 1))
    assert text.startswith("## Goal\nShip the login fix … today.") and "How to read this summary" not in text


def test_summary_text_is_capped():
    big = carrier().replace("- Ran the tests.", "- " + "x" * 20000)
    assert len(vixi_events.summary_text(big)) <= vixi_events._SUMMARY_MAX + 1


def test_display_marks():
    live = {"role": "user", "active": 1, "compacted": 0, "_compressed_summary": True, "content": carrier()}
    marks = vixi_events.display_marks(live)
    assert marks["vixi_summary"]["fallback"] is False and marks["vixi_summary"]["text"].startswith("## Goal")
    assert marks["vixi_compaction"] == "summary"      # its own block, not a message the person sent
    # an archived row (and an archived carrier): only the flag, never the summary of an older compaction
    assert vixi_events.display_marks({**live, "active": 0, "compacted": 1}) == {"vixi_compacted": True, "vixi_compaction": "summary"}
    cont = {"role": "user", "active": 1, "content": "Continue from the compressed conversation context above. This marker exists because no human user turn was available."}
    assert vixi_events.display_marks(cont) == {"vixi_compaction": "continue"}
    assert vixi_events.display_marks({**cont, "role": "assistant"}) == {}
    assert vixi_events.display_marks({"role": "assistant", "active": 0, "content": "hi"}) == {"vixi_compacted": True}
    # a plain live row, a row without the column (older reads), and a tool row quoting the prefix: nothing
    assert vixi_events.display_marks({"role": "user", "active": 1, "content": "hello"}) == {}
    assert vixi_events.display_marks({"role": "assistant", "content": "hello"}) == {}
    assert vixi_events.display_marks({"role": "tool", "active": 1, "content": carrier()}) == {}
    assert vixi_events.display_marks(None) == {}
    fb = {**live, "content": carrier().replace("## Goal", "## Goal\nRecovered from a deterministic fallback because")}
    assert vixi_events.display_marks(fb)["vixi_summary"]["fallback"] is True


def test_compaction_status():
    assert vixi_events.compaction_status("lifecycle", "🗜️ Compacting context — summarizing earlier conversation so I "
                                                      "can continue...") == {"phase": "start"}
    assert vixi_events.compaction_status("compacted", "✓ Context compaction complete — continuing turn...") == {"phase": "done"}
    assert vixi_events.compaction_status("lifecycle", "⏳ Waiting for the provider...") is None
    assert vixi_events.compaction_status("warn", None) is None


def test_plain_failure_context_full_and_plan_limit():
    code, msg = vixi_events.plain_failure("This conversation has grown too long for gemini-3.8-flash to read, and Hermes "
                                          "couldn't shrink it enough automatically. Start a new session with /new")
    assert code == "context_full" and "/new" not in msg and "/compress" not in msg
    assert vixi_events.plain_failure("Budget has been exceeded! Current cost: 5")[0] == "plan_limit"
    assert vixi_events.plain_failure("Connection reset by peer") is None
    assert vixi_events.plain_failure(None) is None
    assert vixi_events.terminal_reason.__doc__  # unchanged entry point


def test_context_full_copy_is_the_clients():
    """The client recognizes a stored outcome by these exact words (activity.ts CONTEXT_FULL_COPY)."""
    if not CLIENT_ACTIVITY.is_file():
        pytest.skip("packages/client not in this checkout")
    src = CLIENT_ACTIVITY.read_text(encoding="utf-8")
    m = re.search(r'export const CONTEXT_FULL_COPY\s*=\s*\n?\s*((?:"(?:[^"\\]|\\.)*"\s*\+?\s*)+);', src)
    assert m, "CONTEXT_FULL_COPY not found in packages/client/src/activity.ts"
    words = "".join(ast.literal_eval(p) for p in re.findall(r'"(?:[^"\\]|\\.)*"', m.group(1)))
    assert words == vixi_events.FAIL_MESSAGES["context_full"]


# ---- upstream copies plain_failure keys on -------------------------------------------------------------------------

def _assigned(path: Path, name: str):
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, (ast.Assign, ast.AnnAssign)):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            if any(isinstance(t, ast.Name) and t.id == name for t in targets):
                return node.value
    raise AssertionError(f"{name} not in {path}")


@needs_tree
def test_every_upstream_context_full_copy_maps_to_context_full():
    copies = []
    for table in ("_FAILURE_CODE_COPY", "_ONE_OFF_COPY"):
        d = _assigned(REPO / "agent/turn_failure_copy.py", table)
        for k, v in zip(d.keys, d.values):
            if ast.literal_eval(k) in ("context_overflow", "payload_too_large", "compression_disabled"):
                copies.append(ast.literal_eval(v))
    copies.append(ast.literal_eval(_assigned(REPO / "agent/conversation_loop.py", "_COMPRESSION_TIMEOUT_FINAL_RESPONSE")))
    copies.append(ast.literal_eval(_assigned(REPO / "agent/turn_truncation.py", "_CONTEXT_OVERFLOW_PARTIAL_FINAL")))
    assert len(copies) == 5
    for c in copies:
        assert vixi_events.plain_failure(c.format_map({"model": "claude", "home": "~/.hermes"}))[0] == "context_full", c
    # the transient rejection upstream deliberately words differently must NOT read as a full chat
    d = _assigned(REPO / "agent/turn_failure_copy.py", "_ONE_OFF_COPY")
    rejection = next(ast.literal_eval(v) for k, v in zip(d.keys, d.values) if ast.literal_eval(k) == "server_context_rejection")
    assert vixi_events.plain_failure(rejection) is None


@needs_tree
def test_upstream_summary_shape_matches():
    src = (REPO / "agent/context_compressor.py").read_text(encoding="utf-8")
    turns = (REPO / "session_rules/turns.py").read_text(encoding="utf-8")   # the marker moved here in v0.23.x
    assert f'_SUMMARY_END_MARKER = "{END}"' in turns
    assert "avoid repeating it:" in src and '"## Historical Task Snapshot"' in src
    assert "## User Messages (verbatim" in src and "## Context Recovery" in src
    assert "Recovered from a deterministic fallback" in src
    marker = (REPO / "agent/conversation_compression.py").read_text(encoding="utf-8")
    assert 'COMPACTION_STATUS_MARKER = "Compacting context"' in marker and 'status_callback("compacted"' in marker


# ---- the seams --------------------------------------------------------------------------------------------------

@pytest.fixture(scope="module")
def patched() -> Path:
    if not (REPO / "gateway/platforms/api_server.py").is_file():
        pytest.skip("hermes-agent tree not available (HERMES_AGENT_REPO)")
    install = importlib.import_module("install")
    root = Path(tempfile.mkdtemp(prefix="vixi-p35-"))
    for rel in install.PATCHED:
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(REPO / rel, root / rel)
    for name, rel in install.MODULES.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(HERE / name, root / rel)
    for mod_path in sorted(HERE.glob("p[0-9][0-9]_*.py")):
        spec = importlib.util.spec_from_file_location(mod_path.stem, mod_path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)  # type: ignore[union-attr]
        mod.apply(root)
        mod.verify(root)
    yield root
    shutil.rmtree(root, ignore_errors=True)


def _scope(table: symtable.SymbolTable, name: str) -> symtable.SymbolTable:
    for child in table.get_children():
        if child.get_name() == name:
            return child
        try:
            return _scope(child, name)
        except LookupError:
            pass
    raise LookupError(name)


def test_status_sink_is_a_closure_of_the_stream(patched: Path):
    path = patched / "gateway/platforms/api_server.py"
    top = symtable.symtable(path.read_text(encoding="utf-8"), str(path), "exec")
    handler = _scope(top, "_handle_session_chat_stream")
    assert handler.lookup("_vixi_context_status").is_local()
    run = _scope(handler, "_run_and_signal")
    # free in the turn task: an assignment anywhere in _run_and_signal would make it an unbound local (p04 _vixi_status)
    assert run.lookup("_vixi_context_status").is_free()
    sink = _scope(handler, "_vixi_context_status")
    assert sink.lookup("events").is_free() and sink.lookup("message_id").is_free()


def test_message_response_merges_marks(patched: Path):
    src = (patched / "gateway/platforms/api_server.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    fn = next(n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef) and n.name == "_message_response")
    fn.decorator_list = []
    ns: dict = {"Any": object, "_vixi_events": vixi_events}

    def project(m):  # upstream's projection: a pure handoff becomes a hidden empty row
        if str(m.get("content", "")).startswith("[CONTEXT COMPACTION"):
            return {**{k: v for k, v in m.items() if k != "_compressed_summary"}, "content": "", "display_kind": "hidden"}
        return dict(m)
    ns["_project_client_message"] = project
    exec(compile(ast.Module(body=[fn], type_ignores=[]), "p35", "exec"), ns)  # noqa: S102 - our own patched source
    resp = ns["_message_response"]
    live = resp({"id": 9, "role": "user", "content": carrier(""), "active": 1, "_compressed_summary": True})
    assert live["display_kind"] == "hidden" and live["content"] == ""
    assert live["vixi_summary"]["text"].startswith("## Goal") and live["vixi_compaction"] == "summary"
    old = resp({"id": 3, "role": "assistant", "content": "earlier answer", "active": 0, "compacted": 1})
    assert old == {"id": 3, "role": "assistant", "content": "earlier answer", "vixi_compacted": True}
    assert "active" not in old and "compacted" not in old   # the raw columns still never leave
    assert resp({"id": 4, "role": "user", "content": "hi", "active": 1}) == {"id": 4, "role": "user", "content": "hi"}


def test_plan_limit_message_says_when_it_resets_in_relative_time():
    """S7: the chat's stop card says when the allowance resets like Settings → Usage and control's message do, not a
    bare "00:00 UTC" (the gateway's plugin isn't importable here, so this is the fallback)."""
    at = 1763575440  # 2025-11-19 18:04:00 UTC → 5 h 56 min to 00:00 UTC
    msg = vixi_events.plan_limit_message(now=at)
    assert "It resets in about 5 h 56 min." in msg and "UTC" not in msg
    assert "Upgrade for a bigger daily allowance" in msg
    assert "in a moment" in vixi_events.plan_limit_message(now=86400 * 20000 - 30)
    assert "about 45 min" in vixi_events.plan_limit_message(now=86400 * 20000 - 45 * 60)
    code, text = vixi_events.plain_failure("litellm.BudgetExceededError: Budget has been exceeded! Current cost: 0.5004")
    assert code == "plan_limit" and "resets in" in text

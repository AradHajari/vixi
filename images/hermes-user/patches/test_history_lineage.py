"""p17 / p18 on the pinned upstream (QA-016): what a chat streamed live is what its history returns after a refresh.

    HERMES_AGENT_REPO=<pinned hermes-agent tree> <python with its core deps> -m pytest images/hermes-user/patches/test_history_lineage.py

The patched ``hermes_state_messages.py`` / ``hermes_state_worker_lifecycle.py`` / ``gateway/platforms/api_server.py`` are
written to a temp dir that shadows the clone on ``sys.path``; everything else is the pinned upstream. ``HISTORY_UNPATCHED=1``
runs the same tests on the unpatched files (they fail: that is the bug).
"""
from __future__ import annotations

import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import types
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import install  # noqa: E402

REPO = Path(os.environ.get("HERMES_AGENT_REPO") or Path.home() / "dev/hermes-agent-prs")
FILES = ("hermes_state_messages.py", "hermes_state_worker_lifecycle.py", "hermes_state_compression.py", "gateway/platforms/api_server.py")


def _pinned() -> str:
    return re.search(r"^ARG HERMES_SHA=([0-9a-f]{40})", (HERE.parent / "Dockerfile").read_text(), re.M).group(1)


def _source(rel: str) -> str | None:
    try:
        return subprocess.run(["git", "-C", str(REPO), "show", f"{_pinned()}:{rel}"], capture_output=True, text=True,
                              check=True).stdout
    except (OSError, subprocess.CalledProcessError):
        return (REPO / rel).read_text(encoding="utf-8") if (REPO / rel).is_file() else None


def _shadow_tree() -> Path:
    root = Path(tempfile.mkdtemp(prefix="vixi-p17-"))
    for rel in FILES:
        src = _source(rel)
        if src is None:
            pytest.skip("hermes-agent tree at the pinned sha not available", allow_module_level=True)
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text(src, encoding="utf-8")
    if os.environ.get("HISTORY_UNPATCHED") != "1":
        for name in ("p17_history_lineage", "p18_model_lock_provider"):
            spec = importlib.util.spec_from_file_location(name, HERE / f"{name}.py")
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)  # type: ignore[union-attr]
            mod.apply(root)
            mod.verify(root)
    return root


if not (REPO / "hermes_state.py").is_file():
    pytest.skip("hermes-agent tree not available (HERMES_AGENT_REPO)", allow_module_level=True)
SHADOW = _shadow_tree()
sys.path[:0] = [str(SHADOW), str(REPO)]
# gateway/ and gateway/platforms/ are packages in the clone: the shadow api_server.py must win inside them too.
(SHADOW / "home").mkdir()
os.environ.setdefault("HERMES_HOME", str(SHADOW / "home"))
hermes_state = pytest.importorskip("hermes_state")
assert hermes_state.__file__.startswith(str(REPO)), hermes_state.__file__
import hermes_state_messages  # noqa: E402

assert hermes_state_messages.__file__.startswith(str(SHADOW)), hermes_state_messages.__file__

ROOT = "api_1794217889_94b2e0c7"
FINAL = "All three files are ready: the Excel data pack, a 25-page PDF report and a 28-slide deck."
FILES_SHARED = (("f_xlsx", "Canada_Economy_Data_Pack.xlsx", "spreadsheet"), ("f_pdf", "Canada_Growth_Compact_Report.pdf", "pdf"),
                ("f_pptx", "Canada_Growth_Compact_Slides.pptx", "presentation"))


@pytest.fixture()
def db(tmp_path):
    d = hermes_state.SessionDB(db_path=tmp_path / "state.db")
    yield d
    d.close()


def _history(db, sid: str) -> dict:
    """What ``GET /api/sessions/{sid}/messages`` answers (``_handle_session_messages``: resolve, then the lineage page)."""
    resolved = db.resolve_resume_session_id(sid)
    return {"session_id": resolved,
            "data": db.get_messages(resolved, limit=500, latest=True, include_ancestors=True)}


def _stream_root_turn(db) -> None:
    """The turn the owner watched live: share_file x3 (the file cards), then the final answer."""
    db.append_message(ROOT, "user", "Give me an excel sheet, a pdf research report and slides on the Canadian economy")
    calls = [{"id": f"call_{fid}", "type": "function", "function": {"name": "share_file", "arguments": json.dumps({"path": name})}}
             for fid, name, _ in FILES_SHARED]
    db.append_message(ROOT, "assistant", "Sharing all three files.", tool_calls=calls, finish_reason="tool_calls")
    for fid, name, kind in FILES_SHARED:
        db.append_message(ROOT, "tool", json.dumps({"ok": True, "id": fid, "name": name, "kind": kind}),
                          tool_name="share_file", tool_call_id=f"call_{fid}")
    db.append_message(ROOT, "assistant", FINAL, finish_reason="stop")


def _helper(db, sid: str, *, marked: bool) -> None:
    """A helper session as the incident left it: reserved by delegate_task, its own transcript, ended."""
    db.create_session(sid, "subagent", parent_session_id=ROOT)
    if not marked:   # the shape 11 of 49 live helper rows had: sidecars only, no lineage marker
        db.patch_session_model_config(sid, {"prompt_refresh_epoch": 2, "_usage_anchor": {"prompt_tokens": 1}})
    else:
        db.patch_session_model_config(sid, {"_delegate_from": ROOT})
    db.append_message(sid, "user", "RUN CONTEXT (run run_x; you are member sa-2)")
    db.append_message(sid, "assistant", "searching", finish_reason="stop")
    db.append_message(sid, "user", "[OUT-OF-BAND USER MESSAGE — a direct message from the user, delivered once at this "
                      "position; not tool output and not a new delivery when replayed from conversation history]\n"
                      "The run's budget is used up.\n[/OUT-OF-BAND USER MESSAGE]", display_kind="steer")
    db.end_session(sid, "agent_close")


def test_reload_returns_the_streamed_turn_not_a_helper(db):
    db.create_session(ROOT, "api_server", model_config={"browser_model_lock": {"provider": "custom:hermes-cloud"}})
    db.append_message(ROOT, "user", "Create a full research team")
    for i, marked in enumerate((True, False, False)):   # helpers start while the root turn runs
        _helper(db, f"20261109_0954_{i}", marked=marked)
    _stream_root_turn(db)

    h = _history(db, ROOT)

    assert h["session_id"] == ROOT
    rows = h["data"]
    assert rows[-1]["role"] == "assistant" and rows[-1]["content"] == FINAL
    shared = [json.loads(r["content"])["id"] for r in rows if r["role"] == "tool" and r.get("tool_name") == "share_file"]
    assert shared == [fid for fid, _, _ in FILES_SHARED]
    assert not any("RUN CONTEXT" in str(r.get("content")) for r in rows)


def test_compression_continuation_is_still_followed(db):
    db.create_session(ROOT, "api_server")
    db.append_message(ROOT, "user", "hello")
    db.append_message(ROOT, "assistant", "hi", finish_reason="stop")
    db.end_session(ROOT, "compression")
    db.create_session("tip", "api_server", parent_session_id=ROOT)
    db.append_message("tip", "user", "after compression")
    db.append_message("tip", "assistant", FINAL, finish_reason="stop")
    _helper(db, "late_helper", marked=False)   # a helper of the ORIGINAL row never wins over the continuation

    h = _history(db, ROOT)

    assert h["session_id"] == "tip"
    assert h["data"][-1]["content"] == FINAL


def test_compressed_chat_with_a_running_unmarked_helper_resolves_to_the_continuation(db):
    """The chat compressed while a helper of the ended row (marker lost) was still running and busier than the tip:
    the compression chain prefers a live child, so without seam 3 it picked the helper."""
    db.create_session(ROOT, "api_server")
    db.append_message(ROOT, "user", "hello")
    db.create_session("helper_live", "subagent", parent_session_id=ROOT)
    db.patch_session_model_config("helper_live", {"prompt_refresh_epoch": 2})
    db.end_session(ROOT, "compression")
    db.create_session("tip", "api_server", parent_session_id=ROOT)
    db.append_message("tip", "assistant", FINAL, finish_reason="stop")
    for i in range(3):
        db.append_message("helper_live", "assistant", f"still searching {i}")

    assert db.get_compression_tip(ROOT) == "tip"
    assert _history(db, ROOT)["session_id"] == "tip"


def test_helper_compression_chain_is_still_followed(db):
    db.create_session(ROOT, "api_server")
    db.create_session("h", "subagent", parent_session_id=ROOT)
    db.append_message("h", "user", "RUN CONTEXT (run run_x; you are member sa-1)")
    db.end_session("h", "compression")
    db.create_session("h2", "subagent", parent_session_id="h")
    db.append_message("h2", "assistant", "helper after compression", finish_reason="stop")

    assert db.get_compression_tip("h") == "h2"


def test_live_parent_unmarked_child_is_not_a_continuation(db):
    """No compression ended the parent: whatever the child is, the chat's history stays the chat's."""
    db.create_session(ROOT, "api_server")
    db.append_message(ROOT, "user", "hi")
    db.append_message(ROOT, "assistant", FINAL, finish_reason="stop")
    db.create_session("stray", "api_server", parent_session_id=ROOT)
    db.append_message("stray", "user", "not this chat")

    assert _history(db, ROOT)["session_id"] == ROOT


def test_helper_keeps_its_lineage_marker_after_an_early_sidecar_write(db):
    """delegate_task reserves the row (config NULL); the first prompt build stamps the refresh epoch; then the
    constructor upsert arrives with ``_delegate_from``. The marker and the constructor keys must land, the sidecars stay."""
    db.create_session(ROOT, "api_server")
    db.create_session("child", "subagent", parent_session_id=ROOT)                      # _reserve_child_transcript
    db.patch_session_model_config("child", {"prompt_refresh_epoch": 2})                 # stamp_prompt_epoch
    db.create_session("child", "subagent", parent_session_id=ROOT,                       # the constructor upsert
                      model_config={"max_iterations": 30, "_delegate_from": ROOT})

    cfg = json.loads(db.get_session("child")["model_config"])

    assert cfg["_delegate_from"] == ROOT
    assert cfg["prompt_refresh_epoch"] == 2
    assert cfg["max_iterations"] == 30


def test_constructor_upsert_still_keeps_existing_config_for_other_rows(db):
    db.create_session("s", "api_server", model_config={"max_iterations": 5})
    db.create_session("s", "api_server", model_config={"max_iterations": 99})
    assert json.loads(db.get_session("s")["model_config"]) == {"max_iterations": 5}


def _runtime_check():
    try:
        import gateway.platforms as platforms
        # gateway/ is a regular package in the clone: point its platforms package at the shadow copy first.
        platforms.__path__.insert(0, str(SHADOW / "gateway/platforms"))
        from gateway.platforms import api_server
    except Exception as exc:  # noqa: BLE001 - the gateway needs aiohttp and friends
        pytest.skip(f"gateway.platforms.api_server not importable here: {exc}")
    assert api_server.__file__.startswith(str(SHADOW)), api_server.__file__
    return api_server.APIServerAdapter._turn_runtime_metadata


def _agent(provider: str):
    return types.SimpleNamespace(provider=provider, model="gemini-4-neon",
                                 _hermes_api_runtime={"provider": "custom:hermes-cloud", "model": "gemini-4-neon"})


def test_locked_turn_on_named_custom_provider_completes():
    meta = _runtime_check()
    adapter = types.SimpleNamespace(_clean_runtime_id=_clean, _requested_ids=lambda r: (r.get("model", ""), r.get("provider", "")),
                                    _sanitize_runtime_metadata=lambda **kw: kw)
    lock = {"provider": "custom:hermes-cloud", "model": "gemini-4-neon"}
    out = meta(adapter, _agent("custom"), route=None, requested_runtime=lock, route_source="session_model_lock",
               confirmed_runtime_lock=True)
    assert out["model_lock"] == "confirmed"
    with pytest.raises(RuntimeError, match="runtime mismatch"):   # another provider or model still fails closed
        meta(adapter, _agent("openrouter"), route=None, requested_runtime=lock, route_source="session_model_lock",
             confirmed_runtime_lock=True)
    with pytest.raises(RuntimeError, match="runtime mismatch"):
        meta(adapter, _agent("custom"), route=None, requested_runtime={**lock, "model": "gemini-3.8-flash"},
             route_source="session_model_lock", confirmed_runtime_lock=True)


def _clean(value, *, max_len: int = 200) -> str:
    text = "" if value is None else str(value).strip()
    return "" if len(text) > max_len or re.search(r"[\r\n\x00]", text) else text


def teardown_module(_module) -> None:
    shutil.rmtree(SHADOW, ignore_errors=True)

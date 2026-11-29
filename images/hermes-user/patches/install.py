"""Apply the guarded source patches to the pinned hermes-agent checkout; fail the image build on drift.

    python install.py /opt/hermes            # apply all
    python install.py /opt/hermes --check    # dry run: assert every seam is present, write nothing

Each ``p??_*.py`` module exposes ``apply(root) -> list[Path]`` (the files it rewrote) and ``verify(root)``
(greps that prove the result). ``replace()`` is the only edit primitive: the old text must occur exactly once
(or the new text already be present, so a re-run is a no-op). Audit K1 §13 maps every patch to its upstream PR.

``MODULES`` are new files copied verbatim into the tree before the patches run (the patches import them):
``vixi_events.py`` for the session stream, ``vixi_cron_wake.py`` for the cron ticker (p05), ``vixi_swarm_events.py`` for swarm events on a live run (p09), ``vixi_bridge.py`` for direct calls to deferred tools (p05) and compact schemas in argument errors (p07), ``vixi_swarm.py`` for the delegate_task swarm seams (p08), ``vixi_session_search.py`` for full-text chat search (p11), ``vixi_session_edit.py`` for rewind / branch from a message (p12), ``vixi_model_lock.py`` for resetting a chat's model lock (p13), ``vixi_bg.py`` for background-process notices in Vixi chats (p15), ``vixi_interrupt.py`` for Send now (p16), ``vixi_detach.py`` for Send now's background turns (p19), ``vixi_runtime_lock.py`` for model-locked chats on the session-runner path (p20), ``vixi_memory_turn.py`` for memory sync of interrupted turns (p21), ``vixi_browser_*.py`` for the browser lifecycle ported from the
page-builder runtime (REBUILD-PLAN D8, §2.3; images/hermes-user/patches/p07..p13).
"""
from __future__ import annotations

import argparse
import importlib.util
import py_compile
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:  # patch modules import this harness; -I drops the script dir
    sys.path.insert(0, str(HERE))


class Drift(RuntimeError):
    pass


# new module -> path inside the hermes-agent tree
MODULES = {"vixi_events.py": "gateway/platforms/vixi_events.py", "vixi_cron_wake.py": "cron/vixi_cron_wake.py", "vixi_bridge.py": "agent/vixi_bridge.py",
           "vixi_swarm.py": "tools/vixi_swarm.py", "vixi_swarm_events.py": "gateway/platforms/vixi_swarm_events.py",
           "vixi_session_search.py": "gateway/platforms/vixi_session_search.py",
           "vixi_session_edit.py": "gateway/platforms/vixi_session_edit.py",
           "vixi_model_lock.py": "gateway/platforms/vixi_model_lock.py",
           "vixi_bg.py": "tools/vixi_bg.py",
           "vixi_interrupt.py": "gateway/platforms/vixi_interrupt.py",
           "vixi_detach.py": "gateway/platforms/vixi_detach.py",
           "vixi_runtime_lock.py": "gateway/vixi_runtime_lock.py",
           "vixi_memory_turn.py": "agent/vixi_memory_turn.py",
           "vixi_lease_reclaim.py": "vixi_lease_reclaim.py",
           "vixi_context.py": "agent/vixi_context.py",
           "vixi_async_delivery.py": "agent/vixi_async_delivery.py",  # p37
           "vixi_narration.py": "gateway/platforms/vixi_narration.py",  # p38
           "vixi_cat_read.py": "tools/vixi_cat_read.py",  # p57
           "vixi_steer.py": "agent/vixi_steer.py",  # p58
           "vixi_tool_deferral.py": "tools/vixi_tool_deferral.py",  # p39
           "vixi_vision_grounding.py": "tools/vixi_vision_grounding.py",  # p54 (flag, default off)
           "vixi_session_args.py": "tools/vixi_session_args.py"}  # p42
# files the patches edit (copied into the scratch tree for --check)
PATCHED = ("gateway/platforms/api_server.py", "agent/turn_facade_lease.py", "agent/tool_executor.py", "agent/turn_tool_validation.py", "agent/file_safety.py",
           "gateway/session_settlement_recovery.py", "gateway/platforms/api_server_runs.py", "cron/scheduler_provider.py", "hermes_time.py",
           "gateway/run.py", "agent/memory_context.py", "tools/tool_search.py", "tools/tool_search_validation.py", "tools/file_tools_write_guards.py", "tools/skill_lock.py",
           "tools/delegate_tool.py", "tools/delegate_tool_child_run.py", "tools/delegate_tool_config.py", "tools/delegate_tool_progress.py", "run_agent.py",
           "agent/inline_tool_executors.py", "agent/delegation_provider.py", "tools/approval_prompt.py", "tools/mcp_tool_handlers.py", "gateway/response_filters.py",
           "tools/terminal_tool_background.py", "tools/environments/base.py", "tools/terminal_tool.py",
           "tools/process_registry_wait_policy.py", "tools/process_registry.py", "tools/process_registry_notifications.py", "gateway/run_turn_runner.py",
           "hermes_state_messages.py", "hermes_state_worker_lifecycle.py", "hermes_state_compression.py", "gateway/session_api_turn.py",
           "agent/chat_completion_helpers.py", "hermes_state.py", "hermes_state_pidns.py", "agent/auxiliary_client.py",
           "gateway/control_socket.py", "gateway/runtime_bootstrap_windows.py", "tools/environments/base_session_env.py",
           "tools/environments/local.py", "tools/file_operations.py", "agent/prompt_caching.py",
           "agent/context_compressor.py", "agent/context_compressor_window.py", "agent/conversation_compression.py",
           "agent/agent_init.py", "hermes_state_coverage.py", "agent/prepared_compaction.py",
           "gateway/run_notifications.py", "hermes_state_detached_results.py", "agent/turn_facade.py", "agent/turn_iteration_prep.py",  # p37
           "tools/environments/docker.py", "hermes_cli/config.py", "gateway/run_turn.py",  # p50, p39
           "tools/file_tools.py",  # p53
           "tools/vision_tools.py",  # p54
           "tools/session_search_tool.py", "model_tools.py",  # p42
           "agent/turn_stop_gates.py",  # p55
           "tools/browser_use_cli.py",  # p56
           "tools/terminal_tool_result.py",  # p57
           "agent/prompt_builder.py",  # p58
           "agent/anthropic_message_convert.py",  # p59, p60, p64
           "agent/transports/anthropic.py",  # p64
           "agent/agent_runtime_helpers.py",  # p66
           "agent/turn_finalizer.py", "gateway/run_busy.py")  # p63


def replace(source: str, old: str, new: str, *, count: int = 1) -> str:
    if new in source:  # already applied (insertions keep the old text as a substring)
        return source
    n = source.count(old)
    if n != count:
        raise Drift(f"seam found {n}x, expected {count}: {old[:90]!r}")
    return source.replace(old, new)


def edit(path: Path, *edits: tuple[str, str]) -> Path:
    text = path.read_text(encoding="utf-8")
    for old, new in edits:
        text = replace(text, old, new)
    path.write_text(text, encoding="utf-8")
    return path


def must_contain(path: Path, *needles: str) -> None:
    text = path.read_text(encoding="utf-8")
    for n in needles:
        if n not in text:
            raise Drift(f"{path.name}: expected {n[:90]!r} after patching")


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(
        description="Apply guarded source patches to a pinned hermes-agent checkout."
    )
    parser.add_argument("target", help="Path to the existing hermes-agent checkout (e.g. /opt/hermes)")
    parser.add_argument("--check", action="store_true", help="Dry run: verify seams in a scratch copy without modifying target")
    args = parser.parse_args(argv[1:])

    root = Path(args.target).resolve()
    if not root.is_dir():
        print(f"install.py: target directory does not exist: {root}", file=sys.stderr)
        return 2
    check = args.check
    modules = sorted(HERE.glob("p[0-9][0-9]_*.py"))
    work = root
    if check:  # patch a scratch copy of only the files the patches touch
        work = Path("/tmp/vixi-patch-check")
        shutil.rmtree(work, ignore_errors=True)
        for rel in PATCHED:
            (work / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(root / rel, work / rel)
    touched = set()
    for name, rel in MODULES.items():
        (work / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(HERE / name, work / rel)
        touched.add(work / rel)
    for mod_path in modules:
        spec = importlib.util.spec_from_file_location(mod_path.stem, mod_path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)  # type: ignore[union-attr]
        try:
            touched.update(mod.apply(work))
            mod.verify(work)
        except Drift as exc:
            print(f"patch {mod_path.name}: DRIFT: {exc}", file=sys.stderr)
            return 1
        print(f"patch {mod_path.name}: ok")
    for path in sorted(touched):
        py_compile.compile(str(path), doraise=True)
    print(f"{len(modules)} patches applied, {len(touched)} files compile")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

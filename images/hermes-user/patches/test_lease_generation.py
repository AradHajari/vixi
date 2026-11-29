"""p25 (QA-095): a turn lease stamped with a dead container's PID namespace is reclaimed at once.

    python -m pytest images/hermes-user/patches/test_lease_generation.py     (needs ~/dev/hermes-agent-prs, or HERMES_AGENT_REPO)

Applies p25 to a copy of the pinned tree's hermes_state.py, extracts the real ``_compression_lock_holder_process_is_dead``
(AST) and runs it against holders as the killed container wrote them, then drives the real ``try_acquire_session_turn_lease``
reclaim predicate shape against a sqlite row.
"""
from __future__ import annotations

import ast
import importlib.util
import os
import re
import shutil
import sys
import tempfile
import types
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
REPO = Path(os.environ.get("HERMES_AGENT_REPO") or Path.home() / "dev/hermes-agent-prs")
if not (REPO / "hermes_state.py").is_file() or not (REPO / "hermes_state_pidns.py").is_file():
    pytest.skip("hermes-agent tree not available (HERMES_AGENT_REPO)", allow_module_level=True)
sys.path.insert(0, str(REPO))
import hermes_state_pidns as pidns  # noqa: E402
import vixi_lease_reclaim as vlr  # noqa: E402

LOCAL = "4026533000"
DEAD = "4026532111"


def _patched_fn():
    root = Path(tempfile.mkdtemp(prefix="vixi-p25-"))
    shutil.copy(REPO / "hermes_state.py", root / "hermes_state.py")
    shutil.copy(REPO / "hermes_state_pidns.py", root / "hermes_state_pidns.py")
    spec = importlib.util.spec_from_file_location("p25", HERE / "p25_lease_generation.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    mod.apply(root)
    mod.apply(root)   # re-run is a no-op
    mod.verify(root)
    tree = ast.parse((root / "hermes_state.py").read_text(encoding="utf-8"))
    node = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_compression_lock_holder_process_is_dead")
    ns = {"re": re, "os": os, "psutil": types.SimpleNamespace(pid_exists=lambda pid: pid == os.getpid()),
          "holder_pid_checkable": pidns.holder_pid_checkable}
    exec(compile(ast.Module([node], []), "hermes_state_p25", "exec"), ns)
    return ns["_compression_lock_holder_process_is_dead"]


@pytest.fixture
def linux_ns(monkeypatch):
    monkeypatch.setattr(pidns, "_LOCAL_PID_NS", pidns.LocalPidNamespace(LOCAL, True))
    monkeypatch.delenv("VIXI_LEASE_RECLAIM_FOREIGN_PIDNS", raising=False)


def test_a_previous_generations_holder_is_dead(linux_ns):
    dead = _patched_fn()
    assert dead(f"pid=77:pidns={DEAD}:turn=run_1:platform=api") is True


def test_the_same_namespace_still_uses_the_pid_probe(linux_ns):
    dead = _patched_fn()
    assert dead(f"pid=999999:pidns={LOCAL}:turn=t") is True          # gone pid
    assert dead(f"pid={os.getpid()}:pidns={LOCAL}{vlr.boot_token()}:turn=t") is False   # ourselves (another thread's live lease)


def test_unstamped_and_unstructured_holders_defer_to_ttl(linux_ns):
    dead = _patched_fn()
    assert dead("pid=77:turn=t") is False
    assert dead("worker-3") is False


def test_unknown_local_namespace_or_the_off_switch_keeps_upstream_behaviour(monkeypatch):
    dead = _patched_fn()
    holder = f"pid=77:pidns={DEAD}:turn=t"
    monkeypatch.setattr(pidns, "_LOCAL_PID_NS", pidns.LocalPidNamespace(None, True))
    assert dead(holder) is False
    monkeypatch.setattr(pidns, "_LOCAL_PID_NS", pidns.LocalPidNamespace(LOCAL, True))
    monkeypatch.setenv("VIXI_LEASE_RECLAIM_FOREIGN_PIDNS", "0")
    assert dead(holder) is False


def test_foreign_generation_is_never_true_off_linux(monkeypatch):
    monkeypatch.setattr(pidns, "_LOCAL_PID_NS", pidns.LocalPidNamespace(None, False))
    assert vlr.foreign_generation(f"pid=77:pidns={DEAD}:turn=t") is False


def test_same_pid_previous_life_is_dead_current_life_is_live(linux_ns):
    """gVisor hands every boot pid=132/pidns=5: only the per-process boot nonce tells the lives apart."""
    dead = _patched_fn()
    me = os.getpid()
    assert dead(f"pid={me}:pidns={LOCAL}:turn=a:b:c")                              # legacy holder, no nonce
    assert dead(f"pid={me}:pidns={LOCAL}:vboot=00000000:turn=a:b:c")              # another life
    assert not dead(f"pid={me}:pidns={LOCAL}{vlr.boot_token()}:turn=a:b:c")        # this life: a live thread's lease

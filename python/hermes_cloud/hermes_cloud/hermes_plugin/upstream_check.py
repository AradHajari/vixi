"""Build-time check that the upstream names the per-chat approval mode patches (docs/AUTO-MODE.md) and the cloud browser
hooks (chat_daemon, vault_page, browser_linger) rely on still exist.

``approvals.install_force_ask`` (``tools.approval._run_approval_gate``, ``_yolo_active``; ``tools.approval_context._get_approval_mode``, and the ``_await_gateway_decision`` / ``_persist_choice`` wrappers that
keep "always" off our asks)
and ``floors.install`` (``tools.approval._user_deny_block_result``) fall back silently when a name is gone (seam False,
floors False), which would turn Auto / Smart / the fixed safety rules off after an upstream bump. The image build runs
``python upstream_check.py`` with upstream importable (PYTHONPATH=/opt/hermes) and fails on any missing name.
Stdlib only; keep REQUIRED in step with approvals.py and floors.py (tests/test_upstream_check.py checks the sources)."""
from __future__ import annotations

import importlib
import sys

REQUIRED: dict[str, tuple[str, ...]] = {
    "tools.approval": (
        "_run_approval_gate", "_yolo_active", "_user_deny_block_result", "_await_gateway_decision", "_persist_choice",
    ),
    "tools.approval_context": ("_get_approval_mode", "get_current_session_key"),
    # chat_daemon.py (one browser-harness daemon per chat) and vault_page.py (which browser a fill goes to)
    "tools.browser_use_cli": ("_base_subprocess_env", "_backend_cache_key", "_find_screenshot"),
    # vault_page.py (the chat's browser session and its CDP endpoint) and browser_linger.py (which sessions a chat owns,
    # their activity and the owner's profile scope); upstream v0.23.0 moved them out of the deleted tools/browser_tool*.py
    "tools.browser_session": ("session_for_task", "owner_task_id"),
    "tools.browser_session_cdp": ("resolve_cdp_override", "get_dialog_policy_config"),
    "tools.browser_session_lifecycle": ("cleanup_browser", "update_session_activity", "_session_owner_scope"),
}


def missing() -> list[str]:
    """``module.name`` for every required upstream name that cannot be imported or is not callable."""
    out: list[str] = []
    for mod, names in REQUIRED.items():
        try:
            m = importlib.import_module(mod)
        except Exception as e:  # noqa: BLE001
            out.append(f"{mod} ({type(e).__name__}: {e})")
            continue
        out.extend(f"{mod}.{n}" for n in names if not callable(getattr(m, n, None)))
    return out


if __name__ == "__main__":
    gone = missing()
    if gone:
        print("upstream drift, Vixi patches would not apply: " + ", ".join(gone), file=sys.stderr)
        sys.exit(1)
    print("upstream names present")

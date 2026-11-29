"""Vixi words where upstream speaks to a Hermes operator, and a record of turns a restart cut off (QA 2026-10-29,
fixes/agent-internal-text-leaks.md: UX-CHAT-1, UX-PERM-6).

1. ``agent/file_safety.py`` ``get_write_denied_error``: a write outside ``HERMES_WRITE_SAFE_ROOT`` said "Unset the
   variable or add this path's directory prefix", which the model read as a hard restriction (it gave up) and the app
   showed in the tool row. Now it names the folders, points at the workspace and says the terminal is the fallback.
   Patched at the source (not a ``transform_tool_result`` hook): the progress observer that produces the
   ``tool.failed`` preview runs before that hook.
2. ``gateway/session_settlement_recovery.py``: the restart/shutdown boundary rows said "Gateway ... once Hermes is
   back". One Vixi sentence for both (the user cannot act on the difference); the app renders these rows as its own
   localized notice (packages/client/src/activity.ts ``TURN_NOTICE_COPIES`` lists every copy, a test checks parity).
3. ``owner_stop_notice`` is wrapped: an attended turn that a restart or shutdown interrupted is recorded in the
   journal's ``interrupted`` table (vixi_events.note_interrupted) so the sidecar can resume it (hermes_cloud/resume.py).
   A user Stop returns no notice upstream, so it is never recorded.
4. ``gateway/platforms/api_server_runs.py`` ``terminal_run_status``: a run a restart or shutdown interrupted carries
   ``restarted: true`` on its terminal events (``assistant.completed``, ``run.cancelled``), so a client watching live
   shows the same restart notice (with Continue) a reload shows from the boundary row, not "Stopped".

5. ``tools/file_tools_write_guards.py`` ``_check_sensitive_path`` (write_file and patch refusing /etc, /usr, /var ...,
   QA write-file-refusal-wording WFR-1): "Use the terminal tool with sudo" advice for an operator, false here. Plain
   wording and the workspace as the fallback; patched at the source for the same reason as 1. The plugin hook
   (hermes_plugin/file_copy.py) is the safety net.

6. ``tools/skill_lock.py`` (user skill locks, upstream ``hermes curator lock``): the refusals told the model the user
   can unlock with ``hermes curator unlock`` or "the lock switch in Desktop"; in Vixi the user locks and unlocks a skill
   on the What Vixi knows page. Same rule, Vixi wording (the plugin's skill_edit says the same:
   hermes_plugin/skills.py ``LOCKED_MESSAGE``).

Upstream PR (after ship): the same message keyed on a new ``HERMES_WRITE_SAFE_ROOT_HINT``.
"""
from pathlib import Path

from install import edit, must_contain

SAFE = "agent/file_safety.py"
RECOVERY = "gateway/session_settlement_recovery.py"
RUNS = "gateway/platforms/api_server_runs.py"

DENIED_OLD = '''        return (
            f"{verb} denied: '{path}' is outside HERMES_WRITE_SAFE_ROOT "
            f"({roots_display}). Unset the variable or add this path's directory prefix."
        )
'''
DENIED_NEW = '''        return (  # Vixi p05_vixi_copy.py: plain words for the model and the app's tool row
            f"{verb} denied: '{path}' is outside the folders Vixi can save files in ({roots_display}). "
            f"Save it in the workspace ({_vixi_workspace()}) instead and tell the user where it is. "
            f"Use the terminal only if the user needs this exact location."
        )
'''
HELPER_OLD = "def get_write_denied_error(path: str, *, verb: str = \"Write\", entry: bool = False) -> Optional[str]:\n"
HELPER_NEW = '''def _vixi_workspace() -> str:
    """Vixi p05: where files go when the user named no place (config_init sets terminal.cwd to it)."""
    return os.path.join(os.environ.get("HERMES_HOME", "/opt/data"), "workspaces")


''' + HELPER_OLD

VIXI_INTERRUPT = ("Vixi restarted while working on this, so this turn stopped early. "
                  "Send your message again if it still needs doing.")
NOTICES_OLD = '''RESTART_INTERRUPT_NOTICE = ('Gateway restarting: this turn was interrupted and will not be run again. '
                            'Send your message again once Hermes reconnects.')
SHUTDOWN_INTERRUPT_NOTICE = ('Gateway shutting down: this turn was interrupted and will not be run again. '
                             'Send your message again once Hermes is back.')
'''
NOTICES_NEW = f'''# Vixi p05_vixi_copy.py: one sentence for restart and shutdown (packages/client activity.ts TURN_NOTICE_COPIES).
RESTART_INTERRUPT_NOTICE = {VIXI_INTERRUPT!r}
SHUTDOWN_INTERRUPT_NOTICE = RESTART_INTERRUPT_NOTICE
'''
RENAME_OLD = "def owner_stop_notice(captured, outcome, row=None):\n    \"\"\"The named notice"
RENAME_NEW = "def _upstream_owner_stop_notice(captured, outcome, row=None):\n    \"\"\"The named notice"
WRAP_OLD = "def gateway_refusal_boundary(captured, outcome):\n"
WRAP_NEW = '''def owner_stop_notice(captured, outcome, row=None):
    """Vixi p05: upstream's notice, plus a journal record of an attended turn a restart/shutdown cut off, so the
    sidecar can resume it (hermes_cloud/resume.py). Observation only: the notice is unchanged and errors are ignored."""
    notice = _upstream_owner_stop_notice(captured, outcome, row)
    if notice == RESTART_INTERRUPT_NOTICE and row is not None:
        try:
            from gateway.platforms import vixi_events as _vixi_events
            from gateway.run import _INTERRUPT_REASON_GATEWAY_RESTART
            cause = ((captured or {}).get('result') or {}).get('interrupt_message')
            _vixi_events.note_interrupted(row.get('target_session_id'),
                                          'restart' if cause == _INTERRUPT_REASON_GATEWAY_RESTART else 'shutdown')
        except Exception:  # noqa: BLE001 - never in the way of settlement
            logger.debug('vixi: interrupted-turn record failed', exc_info=True)
    return notice


''' + WRAP_OLD

TERMINAL_OLD = '''    if result.get("pending_steer"):
        # Undelivered steer text rides on every terminal event/status for client replay.
'''
TERMINAL_NEW = '''    if interrupted and _vixi_cut_by_restart(result):  # Vixi p05: a restart, not a Stop (the app's restart notice)
        fields["restarted"] = True
''' + TERMINAL_OLD
STATUS_OLD = "def terminal_run_status(result: dict[str, Any]) -> tuple[str, dict[str, Any]]:\n"
STATUS_NEW = '''def _vixi_cut_by_restart(result: dict[str, Any]) -> bool:
    """Vixi p05: the turn was interrupted by a gateway restart/shutdown (the cause stop() recorded on it)."""
    try:
        from gateway.run import _INTERRUPT_REASON_GATEWAY_RESTART, _INTERRUPT_REASON_GATEWAY_SHUTDOWN
    except Exception:  # noqa: BLE001
        return False
    return result.get("interrupt_message") in (_INTERRUPT_REASON_GATEWAY_RESTART, _INTERRUPT_REASON_GATEWAY_SHUTDOWN)


''' + STATUS_OLD

SYS_OLD = '''            f"Refusing to write to sensitive system path: {filepath}\\n"
            "Use the terminal tool with sudo if you need to modify system files.")
'''
SYS_NEW = '''            # Vixi (p05_vixi_copy.py): plain wording, workspace fallback, no sudo/terminal advice.
            f"I can't save to '{filepath}': it is outside the folders Vixi can save files in. "
            f"Save it in the workspace ({os.path.join(os.environ.get('HERMES_HOME') or '/opt/data', 'workspaces')}) "
            "instead, then tell the user the file name and that it is in their workspace. "
            "Do not use the terminal or sudo to get around this.")
'''
GUARDS = "tools/file_tools_write_guards.py"

LOCK = "tools/skill_lock.py"
LOCK_REFUSAL_OLD = '''    return (f"Skill '{name}' is locked by the user, so the agent cannot change it: skill_manage, "
            f"write_file, patch and terminal all refuse. Don't retry or work around it (no copying it "
            f"under another name); tell the user what you would change. They can unlock it with "
            f"`hermes curator unlock {name}` or the lock switch in Desktop.")
'''
LOCK_REFUSAL_NEW = '''    return (f"The user locked the skill '{name}', so you can't change it: skill_edit, file writes and the "  # Vixi p05
            f"terminal all refuse. Don't retry or copy it under another name; follow it as written and tell the "
            f"user what you would change. They can unlock it in What Vixi knows → Skills.")
'''
UNLOCK_OLD = '''UNLOCK_REFUSAL = ("Only the user can unlock a skill. Ask them to run `hermes curator unlock <skill>` "
                  "themselves or use the lock switch in Desktop.")
'''
UNLOCK_NEW = '''UNLOCK_REFUSAL = ("Only the user can unlock a skill: ask them to unlock it in What Vixi knows → Skills.")  # Vixi p05
'''


def apply(root: Path) -> list[Path]:
    return [edit(root / SAFE, (HELPER_OLD, HELPER_NEW), (DENIED_OLD, DENIED_NEW)),
            edit(root / RECOVERY, (NOTICES_OLD, NOTICES_NEW), (RENAME_OLD, RENAME_NEW), (WRAP_OLD, WRAP_NEW)),
            edit(root / RUNS, (STATUS_OLD, STATUS_NEW), (TERMINAL_OLD, TERMINAL_NEW)),
            edit(root / GUARDS, (SYS_OLD, SYS_NEW)),
            edit(root / LOCK, (LOCK_REFUSAL_OLD, LOCK_REFUSAL_NEW), (UNLOCK_OLD, UNLOCK_NEW))]


def verify(root: Path) -> None:
    must_contain(root / SAFE, "outside the folders Vixi can save files in", "def _vixi_workspace() -> str:",
                 "Save it in the workspace ({_vixi_workspace()})")
    if "Unset the variable" in (root / SAFE).read_text(encoding="utf-8"):
        from install import Drift
        raise Drift("file_safety.py still tells the user to unset HERMES_WRITE_SAFE_ROOT")
    must_contain(root / RECOVERY, repr(VIXI_INTERRUPT), "def _upstream_owner_stop_notice(captured, outcome, row=None):",
                 "_vixi_events.note_interrupted(")
    must_contain(root / RUNS, "def _vixi_cut_by_restart(result", 'fields["restarted"] = True')
    text = (root / RECOVERY).read_text(encoding="utf-8")
    if "once Hermes" in text:
        from install import Drift
        raise Drift("session_settlement_recovery.py still has the Hermes resend notice")
    guards = (root / GUARDS).read_text(encoding="utf-8")
    must_contain(root / GUARDS, "outside the folders Vixi can save files in", "'workspaces'")
    for gone in ("sensitive system path", "sudo if you need"):
        if gone in guards:
            from install import Drift
            raise Drift(f"{GUARDS}: {gone!r} still present after patching")
    must_contain(root / LOCK, "They can unlock it in What Vixi knows → Skills.", "unlock it in What Vixi knows")
    lock = (root / LOCK).read_text(encoding="utf-8")
    for gone in ("lock switch in Desktop", "curator unlock {name}`", "curator unlock <skill>`"):
        if gone in lock:
            from install import Drift
            raise Drift(f"{LOCK}: {gone!r} still present after patching")

"""Leftover steers run as separate messages, not one merged "A\\nB" (owner 2026-11-24: two steers became one bubble, one answer).

A steer that lands after the turn's last tool batch comes back as ``result["pending_steer"]``, the steers joined by newlines,
and upstream runs the whole string as ONE next user turn. The finalizer now also records the parts (``pending_steer_parts``)
and ``_merge_leftover_steer`` runs the first as the next turn and queues each further one behind it as its own message, so
every steer gets its own bubble and its own answer, in the order sent.
"""
from pathlib import Path

from install import edit, must_contain

FIN = "agent/turn_finalizer.py"
FIN_OLD = ('    _leftover_steer = (getattr(agent, "_drain_leftover_steer", None) or agent._drain_pending_steer)()\n'
           '    if _leftover_steer:\n'
           '        result["pending_steer"] = _leftover_steer\n')
FIN_NEW = ('    try:  # Vixi p63: the leftover steers one by one (ticketless ones are what the drain below returns)\n'
           '        from agent.interrupt_control import _steer_parts as _vixi_steer_parts\n'
           '        _vixi_parts = [t for _tk, t in _vixi_steer_parts(agent) if _tk is None and t]\n'
           '    except Exception:  # noqa: BLE001\n'
           '        _vixi_parts = []\n'
           + FIN_OLD +
           '        if len(_vixi_parts) > 1 and "\\n".join(_vixi_parts) == _leftover_steer:\n'
           '            result["pending_steer_parts"] = _vixi_parts\n')

BUSY = "gateway/run_busy.py"
BUSY_OLD = ('        leftover_steer = (result.get("pending_steer") or "").strip() if result else None\n'
            '        if leftover_steer:\n'
            '            if not pending and not pending_event:\n')
BUSY_NEW = ('        leftover_steer = (result.get("pending_steer") or "").strip() if result else None\n'
            '        _vixi_more: list = []  # Vixi p63: each further leftover steer is its own message, queued behind the first\n'
            '        _vixi_parts = (result.get("pending_steer_parts") if isinstance(result, dict) else None) or []\n'
            '        if leftover_steer and len(_vixi_parts) > 1 and "\\n".join(_vixi_parts) == (result.get("pending_steer") or ""):\n'
            '            leftover_steer, _vixi_more = _vixi_parts[0].strip(), [p.strip() for p in _vixi_parts[1:] if p.strip()]\n'
            '        if leftover_steer:\n'
            '            if not pending and not pending_event:\n')
BUSY_END_OLD = ('                    "Enqueued leftover /steer behind pending message for session %s: \'%s...\'",\n'
                '                    session_key or "?", leftover_steer[:40],\n'
                '                )\n'
                '        return pending_event, pending\n')
BUSY_END_NEW = ('                    "Enqueued leftover /steer behind pending message for session %s: \'%s...\'",\n'
                '                    session_key or "?", leftover_steer[:40],\n'
                '                )\n'
                '        if _vixi_more and session_key:  # Vixi p63\n'
                '            from gateway.platforms.base import MessageEvent as _VixiEvent\n'
                '            _vp, _vs = self._pinned_channel_inputs(session_key, None, source, internal=True)\n'
                '            for _vt in _vixi_more:\n'
                '                self._enqueue_fifo(session_key, _VixiEvent(text=_vt, source=_vs, channel_prompt=_vp), adapter)\n'
                '        return pending_event, pending\n')


def apply(root: Path) -> list[Path]:
    return [edit(root / FIN, (FIN_OLD, FIN_NEW)), edit(root / BUSY, (BUSY_OLD, BUSY_NEW), (BUSY_END_OLD, BUSY_END_NEW))]


def verify(root: Path) -> None:
    must_contain(root / FIN, "pending_steer_parts")
    must_contain(root / BUSY, "Vixi p63", "_vixi_more")

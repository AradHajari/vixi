"""Swarm events onto a session's live run queue (docs/SWARM.md §6; patch p09).

Installed at gateway/platforms/vixi_swarm_events.py (lane A2 owns tools/vixi_swarm.py). The API server adapter registers itself here when a session-chat run
claims its session (p04's ``claim_session`` seam); the plugin's ``swarm_events.live_enqueue`` then puts ``swarm.*``
events on that run's ``_SessionEventQueue`` while it is live, so the device that sent the turn sees them on its open
response and the journal (p04 writes it inside ``enqueue``) has them for every other device. No live run (idle
chat, stream already ended): False, and the caller writes the journal row itself. Observation only.
"""
from __future__ import annotations

from typing import Any

_ADAPTER: Any = None


def claim(adapter: Any) -> None:
    global _ADAPTER
    _ADAPTER = adapter


def _live(session_id: str) -> tuple[str, Any] | None:
    """``(run_id, its _SessionEventQueue)`` of the session's live run, or None."""
    adapter = _ADAPTER
    if adapter is None or not session_id:
        return None
    hit = adapter.__dict__.get("_vixi_session_runs", {}).get(session_id)
    if not hit or hit[1].done():
        return None
    events = adapter.__dict__.get("_vixi_run_events", {}).get(hit[0])
    if events is None or getattr(events, "terminal", None) is not None:
        return None
    return hit[0], events


def live_run(session_id: str) -> str | None:
    """The session's live run id (a helper's approval card is placed on it), or None."""
    live = _live(session_id)
    return live[0] if live else None


def emit(session_id: str, name: str, payload: dict[str, Any]) -> bool:
    live = _live(session_id)
    if live is None:
        return False
    events = live[1]
    journal = getattr(events, "journal", None)
    before = getattr(journal, "last_seq", None)
    try:
        events.enqueue(name, payload)
        return True
    except Exception:  # noqa: BLE001 - the stream closed meanwhile
        # journaled before the loop hop failed: the row is there, do not write a second one
        return before is not None and getattr(journal, "last_seq", before) != before

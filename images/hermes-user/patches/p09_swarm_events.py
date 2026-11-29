"""Swarm events reach the root session's live run queue (docs/SWARM.md §6, lane A1).

The plugin emits ``swarm.run`` / ``swarm.board`` / ``swarm.message`` / ``swarm.notice`` on the ROOT chat's stream.
Without a handle on the API server adapter it could only write journal rows (followers tail them via ``/stream``),
so the device that sent the turn, reading its own ``chat/stream`` response, would miss them until a reload. One
line next to p04's ``claim_session`` hands the adapter to ``gateway/platforms/vixi_swarm_events.py``; ``vixi_swarm_events.emit``
then enqueues on the live run (journaled first by p04), and falls back to the caller's journal write otherwise.
"""
from pathlib import Path

from install import edit, must_contain

IMPORT_OLD = "from gateway.platforms import vixi_events as _vixi_events\n"   # added by p01
IMPORT_NEW = IMPORT_OLD + "from gateway.platforms import vixi_swarm_events as _vixi_swarm_events\n"
CLAIM_OLD = "        _vixi_events.claim_session(self, session_id, run_id, task, events)  # Vixi p04\n"   # added by p04
CLAIM_NEW = CLAIM_OLD + "        _vixi_swarm_events.claim(self)  # Vixi p09: swarm events reach this run's live queue\n"


def apply(root: Path) -> list[Path]:
    return [edit(root / "gateway/platforms/api_server.py", (IMPORT_OLD, IMPORT_NEW), (CLAIM_OLD, CLAIM_NEW))]


def verify(root: Path) -> None:
    must_contain(root / "gateway/platforms/api_server.py", "from gateway.platforms import vixi_swarm_events as _vixi_swarm_events\n",
                 "_vixi_swarm_events.claim(self)")

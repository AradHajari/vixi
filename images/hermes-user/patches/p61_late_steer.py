"""A steer accepted after the turn's last drain is handed back, never dropped (owner 2026-11-23: "steer is buggy").

Upstream's turn finalizer drains a leftover steer into ``result["pending_steer"]`` and then clears the turn. The API route
(``POST /v1/runs/:id/steer``) keeps answering ``accepted`` until the run is marked terminal, a few hundred ms later, and
that steer (typed a moment after the one before it, or right at the end of the turn) went into the cached agent's buffer
where nothing read it: answered 200, never stored, never answered. Right before the run's terminal event is built, ask
the turn's agent once more (``vixi_steer.late_steer``), close the run to further steers (409: the client sends the text as the next message) and put what it still holds into ``pending_steer``, which every
client already sends as the next message.
"""
from pathlib import Path

from install import edit, must_contain

API = "gateway/platforms/api_server.py"
OLD = "                status, fields = _api_runs.terminal_run_status(result if is_dict else {})\n"
NEW = ("                if is_dict:  # Vixi p61: a steer that landed after the finalizer's drain comes back as pending_steer\n"
       "                    from agent import vixi_steer as _vixi_steer_late\n"
       "                    _vixi_steer_late.late_steer(self, session_id, result, run_id)\n"
       + OLD)


RUNS = "gateway/platforms/api_server_runs.py"
STEER_OLD = "    try:\n        accepted = bool(agent.steer(steer_text))\n"
STEER_NEW = ("    if getattr(agent, '_vixi_steer_closed', None) == run_id:  # Vixi p61: the turn's last drain has passed; refuse so the client sends it as the next message\n"
             "        return _steer_refused(_openai_error, run_id)\n"
             "    from agent import vixi_steer as _vixi_steer_note\n"
             "    _vixi_steer_note.note_steered(run_id, agent)\n"
             "    try:\n        accepted = bool(_vixi_steer_note.deliver(agent, steer_text))  # Vixi p61: upstream redirect() while a model call runs, else steer()\n")


def apply(root: Path) -> list[Path]:
    return [edit(root / API, (OLD, NEW)), edit(root / RUNS, (STEER_OLD, STEER_NEW))]


def verify(root: Path) -> None:
    must_contain(root / API, "_vixi_steer_late.late_steer(self, session_id, result, run_id)")
    must_contain(root / RUNS, "_vixi_steer_closed", "_vixi_steer_note.deliver(agent, steer_text)")

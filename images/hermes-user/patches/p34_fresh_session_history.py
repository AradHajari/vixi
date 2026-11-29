"""A queued turn reads the chat's history when it runs, not when it was admitted (context DESIGN CON-3).

The session doors (``POST /api/sessions/{id}/chat`` and ``/chat/stream``, ``_prepare_session_chat``) and the in-process
wake door (``api_server_runs.run_internal_session_turn``) read the transcript and hand it to the admission as
``conversation_history``; ``admit_api_steps`` freezes it into the durable ``api_turn_v1.history`` and
``TurnRunner._load_turn_history`` replays exactly that when the turn finally runs. A turn admitted while another one is
still running (Send now, a wake or a helpers' merge turn overlapping the person's message, a second device sending) ran
on the history from BEFORE the earlier turn: it never saw the earlier turn's answer, tool results, the Send-now
placeholders, or the other device's message, and could redo or contradict them.

Upstream already has the right mode: ``history_from_session`` admits with ``history: None`` and the turn then uses the
transcript the runner loads at execution (``run_turn_prepare``: ``load_transcript`` under the session's turn lease,
compression-tip aware, alternation repaired; the same path the Responses/chat-completions doors use for a named
session). This patch turns it on for the three Vixi doors. Upstream's policy-gated re-run of a failed turn
(``resume_unanswered_turn``) keeps the admitted history: it adopts the failed attempt's unanswered user row from it.
Also smaller admission rows (no whole transcript in every queued payload).

Upstream PR: "gateway: session-addressed API turns read history at execution (history_from_session) on every door".
"""
from pathlib import Path

from install import edit, must_contain

SERVER = "gateway/platforms/api_server.py"
DOOR_OLD = '            session_history_delivery="1", **agent_overrides)\n'
DOOR_NEW = ('            session_history_delivery="1", history_from_session=True,  # Vixi p34: history read when the turn runs\n'
            '            **agent_overrides)\n')
RUNS = "gateway/platforms/api_server_runs.py"
WAKE_OLD = '                route_source="global", session_history_delivery="1",\n'
WAKE_NEW = ('                route_source="global", session_history_delivery="1",\n'
            '                history_from_session=True,  # Vixi p34: the wake turn reads the history when it runs\n')
TURN = "gateway/session_api_turn.py"
ADMIT_OLD = "        'history': None if kwargs.get('history_from_session') else kwargs['conversation_history'], 'settings': settings}}))\n"
ADMIT_NEW = ("        'history': None if kwargs.get('history_from_session') and not kwargs.get('resume_unanswered_turn')  # Vixi p34\n"
             "        else kwargs['conversation_history'], 'settings': settings}}))\n")


def apply(root: Path) -> list[Path]:
    return [edit(root / SERVER, (DOOR_OLD, DOOR_NEW)), edit(root / RUNS, (WAKE_OLD, WAKE_NEW)),
            edit(root / TURN, (ADMIT_OLD, ADMIT_NEW))]


def verify(root: Path) -> None:
    must_contain(root / SERVER, 'session_history_delivery="1", history_from_session=True,  # Vixi p34')
    must_contain(root / RUNS, "history_from_session=True,  # Vixi p34: the wake turn")
    must_contain(root / TURN, "kwargs.get('history_from_session') and not kwargs.get('resume_unanswered_turn')  # Vixi p34")

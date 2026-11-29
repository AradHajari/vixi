"""A follow-up turn that runs inside an admission's own turn chain sees the chat's history, not the admission's (QA B5).

``TurnRunner._run_agent`` runs a leftover steer (a steer that arrived after the last tool batch, e.g. while the model was
writing its final answer after a browser step) or a queued message as the NEXT turn of the same admission, recursively
(``_run_agent_queued_followup``, ``_interrupt_depth`` + 1, ``history=`` the first turn's full messages). The API admission
(``api_execution``, one ContextVar for the whole admission) carries the history frozen when the FIRST turn was admitted, and
``_load_turn_history`` returned it for every turn: the follow-up started with the pre-turn history (``history=0`` on a new
chat) and answered "I can't see an earlier one in this chat", while its rows landed after the first turn's in the transcript.
The same frozen admission also made ``_native_image_run_message`` re-send the first turn's image parts instead of the
follow-up's text.

Both seams now use the admission's history / content only for the admission's own first turn (``_interrupt_depth == 0``);
a recursive follow-up falls through to upstream's own path (``ctx.history`` = the first turn's messages, the cached agent's
live transcript check).

Upstream PR: "gateway: a queued/leftover-steer follow-up inside an API admission uses the running turn's history".
"""
from pathlib import Path

from install import edit, must_contain

RUNNER = "gateway/run_turn_runner.py"
HIST_OLD = "        if api is not None and api['history'] is not None:\n            from gateway.run import _collect_history_media_paths\n"
HIST_NEW = ("        if api is not None and api['history'] is not None and not getattr(ctx, '_interrupt_depth', 0):  # Vixi p23: first turn only\n"
            "            from gateway.run import _collect_history_media_paths\n")
IMG_OLD = "        if api is not None and isinstance(api.get('content'), list):\n            return api['content']\n"
IMG_NEW = ("        if api is not None and isinstance(api.get('content'), list) and not getattr(ctx, '_interrupt_depth', 0):  # Vixi p23\n"
           "            return api['content']\n")


def apply(root: Path) -> list[Path]:
    return [edit(root / RUNNER, (HIST_OLD, HIST_NEW), (IMG_OLD, IMG_NEW))]


def verify(root: Path) -> None:
    must_contain(root / RUNNER, "not getattr(ctx, '_interrupt_depth', 0):  # Vixi p23: first turn only",
                 "isinstance(api.get('content'), list) and not getattr(ctx, '_interrupt_depth', 0)")

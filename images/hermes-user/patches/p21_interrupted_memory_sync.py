"""Save what the user said in a stopped or Send-now-ended turn (QA-102; ``agent/vixi_memory_turn.py``).

Seam: ``run_agent.AIAgent._sync_external_memory_for_turn`` skips interrupted turns entirely. Before that early return,
an interrupted turn with a user message is handed to ``vixi_memory_turn.sync_interrupted`` (providers opt in with
``sync_interrupted_turn``); the method then returns as before, so nothing else about interrupted turns changes.
"""
from pathlib import Path

from install import edit, must_contain

FILE = "run_agent.py"
OLD = "        if interrupted or not (self._memory_manager and final_response and original_user_message):\n            return\n"
NEW = ("        if interrupted and self._memory_manager and original_user_message:  # Vixi p21: the user's words still count\n"
       "            try:\n"
       "                from agent.vixi_memory_turn import sync_interrupted as _vixi_sync_interrupted\n"
       "                _vixi_sync_interrupted(self, original_user_message, messages)\n"
       "            except Exception:\n"
       "                pass\n"
       "            return\n" + OLD)


def apply(root: Path) -> list[Path]:
    return [edit(root / FILE, (OLD, NEW))]


def verify(root: Path) -> None:
    must_contain(root / FILE, "Vixi p21", "from agent.vixi_memory_turn import sync_interrupted")

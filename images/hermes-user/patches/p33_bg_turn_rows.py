"""A background (Send-now) turn that a restart killed is closed honestly at gateway start (context DESIGN CON-1).

``gateway/platforms/vixi_detach.py`` checkpoints every running background turn (``.hermes-cloud/bg-turns/running/<bt>.json``:
its placeholders in the chat's history, the rows it produced, its last step and the answer it was writing). When the
gateway process dies with one (restart, crash, OOM, instance sleep), nothing ends it: its placeholder rows said "still
running" forever, every device showed it running, and the agent never heard it stopped.

At adapter start, right after ``vixi_events.reset_stale_runs()`` (p04: the runs of an earlier process are over), this
patch starts ``vixi_detach.reconcile_dead`` in a thread (in the start's context, so the profile's home and SessionDB are
the right ones): each dead turn's placeholders are rewritten in place to say it was stopped by a restart and what it had
done (``SessionDB.rewrite_pruned_rows``), its run ends in the journal (``run.cancelled``), the background list shows it
ended, and the agent hears it on its next turn.
"""
from pathlib import Path

from install import edit, must_contain

SERVER = "gateway/platforms/api_server.py"
OLD = "            _vixi_events.reset_stale_runs()  # Vixi p04: runs of an earlier process are over\n"
NEW = OLD + (
    "            import contextvars as _vixi_cv  # Vixi p33: close the background turns the earlier process left running\n"
    "            threading.Thread(target=_vixi_cv.copy_context().run, args=(_vixi_detach.reconcile_dead, self._ensure_session_db),\n"
    "                             name=\"vixi-bg-reconcile\", daemon=True).start()\n")


def apply(root: Path) -> list[Path]:
    return [edit(root / SERVER, (OLD, NEW))]


def verify(root: Path) -> None:
    must_contain(root / SERVER, "args=(_vixi_detach.reconcile_dead, self._ensure_session_db)")

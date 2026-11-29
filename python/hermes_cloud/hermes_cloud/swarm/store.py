"""The swarm store (docs/SWARM.md §2) for the sidecar. The implementation is ``hermes_plugin/swarm_store.py``: the
gateway loads the plugin as a flat copy of ``hermes_plugin/*.py`` and cannot import this package, and both processes
must run exactly the same SQL against ``$HERMES_HOME/swarm.db``."""
from ..hermes_plugin.swarm_store import *  # noqa: F401,F403
from ..hermes_plugin.swarm_store import (  # noqa: F401 - names star-import skips
    BOOT, DDL, Store, SwarmError, _uj, add_spend, board_snapshot, db_path, default, ensure_run, lineage_root,
    member_for_session, member_progress, record_child_finish, record_child_start, root_session_of, set_default, spawn_allowed)

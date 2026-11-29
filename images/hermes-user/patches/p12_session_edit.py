"""Edit an earlier message / branch from it on the API server's sessions (upstream ``/rewind`` for Vixi chats).

Upstream v0.23 rewinds and branches its canonical sessions through ``session.mutate``; the API server only has
``POST /api/sessions/{id}/fork`` (whole history) and no rewind. ``gateway/platforms/vixi_session_edit.py`` adds
``POST /api/sessions/{id}/rewind`` and ``POST /api/sessions/{id}/branch`` on upstream's own primitives
(``SessionDB.rewind_user_turn``, ``_handle_fork_session``, ``reopen_session``); this patch only registers the two rows
in ``_http_route_table`` (so they get the ``/p/<profile>/`` mirrors like every native route). The plugin API has no way
to add an API server route, hence a patch.
"""
from pathlib import Path

from install import edit, must_contain

IMPORT_OLD = "from gateway.platforms import vixi_events as _vixi_events\n"   # added by p01
IMPORT_NEW = IMPORT_OLD + "from gateway.platforms import vixi_session_edit as _vixi_session_edit\n"
ROUTES_OLD = "        routes.extend(_api_runs._http_routes(self))\n"
ROUTES_NEW = ROUTES_OLD + "        routes.extend(_vixi_session_edit.routes(self))  # Vixi p12: rewind / branch from a message\n"


def apply(root: Path) -> list[Path]:
    return [edit(root / "gateway/platforms/api_server.py", (IMPORT_OLD, IMPORT_NEW), (ROUTES_OLD, ROUTES_NEW))]


def verify(root: Path) -> None:
    must_contain(root / "gateway/platforms/api_server.py",
                 "from gateway.platforms import vixi_session_edit as _vixi_session_edit\n",
                 "routes.extend(_vixi_session_edit.routes(self))")

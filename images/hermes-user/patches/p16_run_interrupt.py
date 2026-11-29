"""``POST /v1/runs/{run_id}/interrupt`` for Vixi's "Send now" (``gateway/platforms/vixi_interrupt.py``).

Upstream's ``/stop`` also reaps the background processes the turn started; "Send now" must end the turn and keep them.
The module does the work (yield the running step to the background, then the authority stop); this patch only registers the row in ``_http_route_table``,
after p12's rows (so it gets the ``/p/<profile>/`` mirror like every native route). The plugin API cannot add an API
server route, hence a patch.
"""
from pathlib import Path

from install import edit, must_contain

IMPORT_OLD = "from gateway.platforms import vixi_session_edit as _vixi_session_edit\n"   # added by p12
IMPORT_NEW = IMPORT_OLD + "from gateway.platforms import vixi_interrupt as _vixi_interrupt\n"
ROUTES_OLD = "        routes.extend(_vixi_session_edit.routes(self))  # Vixi p12: rewind / branch from a message\n"
ROUTES_NEW = ROUTES_OLD + "        routes.extend(_vixi_interrupt.routes(self))  # Vixi p16: Send now (interrupt, keep background work)\n"


def apply(root: Path) -> list[Path]:
    return [edit(root / "gateway/platforms/api_server.py", (IMPORT_OLD, IMPORT_NEW), (ROUTES_OLD, ROUTES_NEW))]


def verify(root: Path) -> None:
    must_contain(root / "gateway/platforms/api_server.py",
                 "from gateway.platforms import vixi_interrupt as _vixi_interrupt\n",
                 "routes.extend(_vixi_interrupt.routes(self))")

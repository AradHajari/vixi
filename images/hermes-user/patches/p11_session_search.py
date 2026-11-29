"""``GET /api/sessions/search``: full-text search of past chats on the API server (vixi_session_search.py).

Upstream's FTS5 search over every message (``SessionDB.search_messages``) is reachable from the ``session_search``
tool and the dashboard's FastAPI ``/api/sessions/search``, but not from the API server the apps use. One route-table
entry adds it, registered before ``/api/sessions/{session_id}`` so the static path wins (aiohttp matches in order).
Upstream PR: "api_server: GET /api/sessions/search (the dashboard's search on the API server)".
"""
from pathlib import Path

from install import edit, must_contain

API = "gateway/platforms/api_server.py"
IMPORT_OLD = "from gateway.platforms import vixi_events as _vixi_events\n"   # added by p01
IMPORT_NEW = IMPORT_OLD + "from gateway.platforms import vixi_session_search as _vixi_session_search\n"
ROUTE_OLD = '''            ("GET", "/api/sessions/{session_id}", self._handle_get_session),
'''
ROUTE_NEW = '''            ("GET", "/api/sessions/search", _vixi_session_search.handler(self)),  # Vixi p11
            ("GET", "/api/sessions/{session_id}", self._handle_get_session),
'''


def apply(root: Path) -> list[Path]:
    return [edit(root / API, (IMPORT_OLD, IMPORT_NEW), (ROUTE_OLD, ROUTE_NEW))]


def verify(root: Path) -> None:
    text = (root / API).read_text(encoding="utf-8")
    must_contain(root / API, "import vixi_session_search as _vixi_session_search", '"/api/sessions/search"')
    if text.index('"/api/sessions/search"') > text.index('"/api/sessions/{session_id}", self._handle_get_session'):
        from install import Drift
        raise Drift("the search route must be registered before /api/sessions/{session_id}")

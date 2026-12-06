"""Fixtures for the vixi-study tests: the plugin imported as a user plugin, a store on a temp file,
and a fake school system serving Canvas and Google Classroom on a local port."""

from __future__ import annotations

import importlib.util
import json
import sqlite3
import sys
import threading
import types
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

PLUGIN_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = PLUGIN_DIR.parents[3]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))
MODULE_NAME = "hermes_plugins.vixi_study"


@pytest.fixture(scope="session")
def plugin() -> types.ModuleType:
    if MODULE_NAME not in sys.modules:
        if "hermes_plugins" not in sys.modules:
            ns = types.ModuleType("hermes_plugins")
            ns.__path__ = []  # type: ignore[attr-defined]
            sys.modules["hermes_plugins"] = ns
        spec = importlib.util.spec_from_file_location(
            MODULE_NAME, PLUGIN_DIR / "__init__.py", submodule_search_locations=[str(PLUGIN_DIR)])
        module = importlib.util.module_from_spec(spec)
        sys.modules[MODULE_NAME] = module
        spec.loader.exec_module(module)
    return sys.modules[MODULE_NAME]


@pytest.fixture(scope="session")
def mods(plugin):
    return types.SimpleNamespace(**{n: sys.modules[f"{MODULE_NAME}.{n}"]
                                    for n in ("fsrs", "lms", "planner", "quiz", "sheets", "store")})


@pytest.fixture(autouse=True)
def _home(monkeypatch, tmp_path):
    (tmp_path / "home").mkdir()
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    monkeypatch.delenv("CANVAS_ACCESS_TOKEN", raising=False)


class Clock:
    def __init__(self):
        self.now = 1_780_000_000.0

    def __call__(self):
        return self.now


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def store(mods, tmp_path, clock):
    return mods.store.StudyStore(lambda: sqlite3.connect(tmp_path / "study.db", check_same_thread=False), clock=clock)


class School(ThreadingHTTPServer):
    def __init__(self):
        super().__init__(("127.0.0.1", 0), _SchoolHandler)
        self.requests = []

    @property
    def url(self):
        return f"http://127.0.0.1:{self.server_address[1]}"


class _SchoolHandler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _send(self, body, headers=None, code=200):
        data = json.dumps(body).encode()
        self.send_response(code)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        parts = urllib.parse.urlsplit(self.path)
        q = urllib.parse.parse_qs(parts.query)
        self.server.requests.append({"path": parts.path, "query": q, "auth": self.headers.get("Authorization")})
        if self.headers.get("Authorization") != "Bearer good":
            return self._send({"errors": [{"message": "Invalid access token"}]}, code=401)
        base = self.server.url
        # Canvas
        if parts.path == "/api/v1/courses":
            if q.get("page") == ["2"]:
                return self._send([{"id": 102, "name": "Chemistry", "course_code": "CHEM 1"}])
            return self._send([{"id": 101, "name": "Biology", "course_code": "BIO 1"}],
                              {"Link": f'<{base}/api/v1/courses?page=2&per_page=100>; rel="next", '
                                       f'<{base}/api/v1/courses?page=1>; rel="first"'})
        if parts.path == "/api/v1/courses/101/assignments":
            return self._send([
                {"id": 1, "name": "Cell essay", "due_at": "2026-06-05T23:59:00Z", "points_possible": 50,
                 "html_url": f"{base}/courses/101/assignments/1", "description": "<p>Write <b>1000</b> words</p>",
                 "submission": {"workflow_state": "unsubmitted"}},
                {"id": 2, "name": "Lab 1", "due_at": "2026-05-20T23:59:00Z", "points_possible": 10,
                 "submission": {"submitted_at": "2026-05-19T10:00:00Z", "workflow_state": "submitted"}},
                {"id": 3, "name": "Quiz 2", "due_at": "2026-05-27T12:00:00Z", "points_possible": 5,
                 "submission": {"missing": True}},
            ])
        if parts.path == "/api/v1/courses/102/assignments":
            return self._send([{"id": 9, "name": "Reading", "due_at": None, "points_possible": None, "submission": {}}])
        # Google Classroom
        if parts.path == "/v1/courses":
            return self._send({"courses": [{"id": "c1", "name": "History", "section": "B",
                                            "alternateLink": "https://classroom.google.com/c/c1"}]})
        if parts.path == "/v1/courses/c1/courseWork":
            if q.get("pageToken") == ["p2"]:
                return self._send({"courseWork": [{"id": "w2", "title": "Map quiz",
                                                   "dueDate": {"year": 2026, "month": 6, "day": 2}}]})
            return self._send({"courseWork": [{"id": "w1", "title": "Essay on Rome", "maxPoints": 20,
                                               "dueDate": {"year": 2026, "month": 6, "day": 1},
                                               "dueTime": {"hours": 15}}], "nextPageToken": "p2"})
        if parts.path == "/v1/courses/c1/courseWork/-/studentSubmissions":
            return self._send({"studentSubmissions": [{"courseWorkId": "w2", "state": "TURNED_IN"}]})
        self._send({"error": "not found"}, code=404)


@pytest.fixture
def school():
    server = School()
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield server
    server.shutdown()
    server.server_close()

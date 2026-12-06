"""Fixtures for the vixi-payments tests (beside the plugin, outside upstream's ``tests/``).

The plugin is imported the way Hermes imports a user plugin (``hermes_plugins.<slug>``), the repo
root is on ``sys.path`` for the upstream modules the integration tests use, and every test gets its
own ``HERMES_HOME``.
"""

from __future__ import annotations

import importlib.util
import json
import sqlite3
import sys
import threading
import types
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

PLUGIN_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = PLUGIN_DIR.parents[3]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

MODULE_NAME = "hermes_plugins.vixi_payments"


def _load_plugin() -> types.ModuleType:
    if MODULE_NAME in sys.modules:
        return sys.modules[MODULE_NAME]
    if "hermes_plugins" not in sys.modules:
        ns = types.ModuleType("hermes_plugins")
        ns.__path__ = []  # type: ignore[attr-defined]
        sys.modules["hermes_plugins"] = ns
    spec = importlib.util.spec_from_file_location(
        MODULE_NAME, PLUGIN_DIR / "__init__.py", submodule_search_locations=[str(PLUGIN_DIR)])
    module = importlib.util.module_from_spec(spec)
    sys.modules[MODULE_NAME] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture(autouse=True)
def _home(monkeypatch, tmp_path):
    (tmp_path / "home").mkdir()
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    monkeypatch.delenv("DUFFEL_ACCESS_TOKEN", raising=False)
    monkeypatch.delenv("HERMES_YOLO_MODE", raising=False)
    yield


@pytest.fixture(scope="session")
def plugin() -> types.ModuleType:
    return _load_plugin()


@pytest.fixture(scope="session")
def mods(plugin):
    return types.SimpleNamespace(**{name: sys.modules[f"{MODULE_NAME}.{name}"]
                                    for name in ("mandate", "ledger", "service", "duffel", "guard")})


class Clock:
    def __init__(self, now: float = 1_780_000_000.0):  # 2026-05-28 UTC
        self.now = now

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def ledger(mods, tmp_path, clock):
    return mods.ledger.Ledger(lambda: sqlite3.connect(tmp_path / "ledger.db", check_same_thread=False),
                              clock=clock)


class FakeCtx:
    """The parts of the plugin context the plugin uses."""

    def __init__(self, settings=None):
        self.settings = dict(settings or {})
        self.tools, self.hooks, self.commands = {}, {}, {}

    def get_config(self, key, default=None):
        return self.settings.get(key, default)

    def register_tool(self, name, toolset, schema, handler, check_fn=None, **_):
        self.tools[name] = {"toolset": toolset, "schema": schema, "handler": handler, "check_fn": check_fn}

    def register_hook(self, name, callback, **_):
        self.hooks.setdefault(name, []).append(callback)

    def register_command(self, name, handler, description="", **_):
        self.commands[name] = handler

    plugin_id = "vixi-payments"

    def request_consent(self, *args, **kwargs):
        """The real ``PluginContext.request_consent`` (the production approver's path)."""
        from hermes_cli.plugins_context import PluginContext

        return PluginContext.request_consent(self, *args, **kwargs)


@pytest.fixture
def fake_ctx():
    return FakeCtx


class Approver:
    """Records every prompt and answers with ``answer``."""

    def __init__(self, answer=True):
        self.answer = answer
        self.prompts = []

    def __call__(self, message, description):
        self.prompts.append((message, description))
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


@pytest.fixture
def approver():
    return Approver()


class FakeDuffel(ThreadingHTTPServer):
    """A Duffel API stand-in: offer requests, offers, orders (shapes from Duffel's API reference)."""

    def __init__(self):
        super().__init__(("127.0.0.1", 0), _DuffelHandler)
        self.requests = []
        self.order_total = None  # set to simulate an order whose total differs from the offer
        self.offer = {
            "id": "off_0000AbCdEf", "total_amount": "212.40", "total_currency": "USD",
            "owner": {"name": "Duffel Airways", "iata_code": "ZZ"}, "expires_at": "2026-05-28T12:00:00Z",
            "passengers": [{"id": "pas_0001", "type": "adult"}],
            "slices": [{"origin": {"iata_code": "YVR"}, "destination": {"iata_code": "SEA"}, "duration": "PT1H",
                        "segments": [{"origin": {"iata_code": "YVR"}, "destination": {"iata_code": "SEA"},
                                      "departing_at": "2026-06-10T10:20:00", "arriving_at": "2026-06-10T11:20:00",
                                      "marketing_carrier": {"iata_code": "ZZ"},
                                      "marketing_carrier_flight_number": "8095"}]}],
        }

    @property
    def url(self):
        return f"http://127.0.0.1:{self.server_address[1]}"


class _DuffelHandler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _send(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _record(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length)) if length else None
        self.server.requests.append({"method": self.command, "path": self.path, "body": body,
                                     "auth": self.headers.get("Authorization"),
                                     "version": self.headers.get("Duffel-Version")})
        return body

    def do_GET(self):
        self._record()
        if self.headers.get("Authorization") == "Bearer bad":
            return self._send(401, {"errors": [{"message": "unauthorized"}]})
        if self.path == f"/air/offers/{self.server.offer['id']}":
            return self._send(200, {"data": self.server.offer})
        self._send(404, {"errors": [{"message": "Offer not found"}]})

    def do_POST(self):
        body = self._record()
        if self.path.startswith("/air/offer_requests"):
            cheap = dict(self.server.offer, id="off_0000Cheap", total_amount="99.00")
            return self._send(201, {"data": {"id": "orq_1", "offers": [self.server.offer, cheap]}})
        if self.path == "/air/orders":
            data = body["data"]
            return self._send(201, {"data": {
                "id": "ord_0000Xyz", "booking_reference": "RZPNX8",
                "total_amount": self.server.order_total or data["payments"][0]["amount"],
                "total_currency": data["payments"][0]["currency"], "passengers": data["passengers"]}})
        self._send(404, {"errors": [{"message": "not found"}]})


@pytest.fixture
def duffel_server():
    server = FakeDuffel()
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield server
    server.shutdown()
    server.server_close()

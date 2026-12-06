"""Fixtures for the vixi-shopify tests: the plugin imported as a user plugin, and a fake Shopify dev
store (Admin GraphQL + the client-credentials token endpoint) on a local port."""

from __future__ import annotations

import importlib.util
import json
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
MODULE_NAME = "hermes_plugins.vixi_shopify"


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
    return types.SimpleNamespace(client=sys.modules[f"{MODULE_NAME}.client"],
                                 operations=sys.modules[f"{MODULE_NAME}.operations"])


@pytest.fixture(autouse=True)
def _home(monkeypatch, tmp_path):
    (tmp_path / "home").mkdir()
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    for var in ("SHOPIFY_ACCESS_TOKEN", "SHOPIFY_CLIENT_ID", "SHOPIFY_CLIENT_SECRET", "SHOPIFY_SHOP",
                "HERMES_YOLO_MODE"):
        monkeypatch.delenv(var, raising=False)


TOKEN = "shpat_test_token"


class DevStore(ThreadingHTTPServer):
    """In-memory store: two products, one order, one customer. Knobs: ``throttle`` (answer THROTTLED
    that many times), ``fail_writes_with`` (HTTP status for the next write)."""

    def __init__(self):
        super().__init__(("127.0.0.1", 0), _StoreHandler)
        self.requests = []
        self.throttle = 0
        self.fail_writes_with = None
        self.issued_tokens = 0
        self.products = {"gid://shopify/Product/1": {"id": "gid://shopify/Product/1", "title": "Mug",
                                                     "status": "ACTIVE", "totalInventory": 3}}

    @property
    def url(self):
        return f"http://127.0.0.1:{self.server_address[1]}"


class _StoreHandler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _send(self, code, body, headers=None):
        data = json.dumps(body).encode()
        self.send_response(code)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        store = self.server
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if self.path == "/admin/oauth/access_token":
            form = urllib.parse.parse_qs(raw.decode())
            if form.get("grant_type") == ["client_credentials"] and form.get("client_secret") == ["s3cret"]:
                store.issued_tokens += 1
                return self._send(200, {"access_token": TOKEN, "scope": "read_products", "expires_in": 86399})
            return self._send(400, {"error": "invalid_client"})
        body = json.loads(raw)
        query, variables = body["query"], body.get("variables") or {}
        store.requests.append({"path": self.path, "query": query, "variables": variables,
                               "token": self.headers.get("X-Shopify-Access-Token")})
        if self.headers.get("X-Shopify-Access-Token") != TOKEN:
            return self._send(401, {"errors": "[API] Invalid API key or access token"})
        if store.throttle:
            store.throttle -= 1
            return self._send(200, {"errors": [{"message": "Throttled", "extensions": {"code": "THROTTLED"}}],
                                    "extensions": {"cost": {"requestedQueryCost": 50, "throttleStatus": {
                                        "maximumAvailable": 2000, "currentlyAvailable": 49, "restoreRate": 100}}}})
        if query.lstrip().startswith("mutation"):
            if store.fail_writes_with:
                code, store.fail_writes_with = store.fail_writes_with, None
                return self._send(code, {"errors": "Internal error"})
            if "productUpdate" in query:
                p = variables["product"]
                if not p.get("title"):
                    return self._send(200, {"data": {"productUpdate": {"product": None, "userErrors": [
                        {"field": ["title"], "message": "Title can't be blank"}]}}})
                store.products[p["id"]]["title"] = p["title"]
                return self._send(200, {"data": {"productUpdate": {"product": store.products[p["id"]],
                                                                   "userErrors": []}}})
            return self._send(200, {"errors": [{"message": "unknown mutation"}]})
        if "VixiOverview" in query:
            return self._send(200, {"data": {
                "shop": {"name": "Vixi Test Store", "myshopifyDomain": "vixi-test.myshopify.com",
                         "currencyCode": "CAD", "plan": {"displayName": "Development"}},
                "currentAppInstallation": {"accessScopes": [{"handle": "write_products"}, {"handle": "read_orders"}]},
                "productsCount": {"count": 1}, "customersCount": {"count": 1},
                "ordersLast7Days": {"count": 1}, "unfulfilled": {"count": 1},
                "lowStock": {"nodes": [{"id": "gid://shopify/ProductVariant/11", "sku": "MUG-1",
                                        "displayName": "Mug - Default", "inventoryQuantity": 3}]},
                "locations": {"nodes": [{"id": "gid://shopify/Location/1", "name": "Shop", "isActive": True}]}}})
        if "VixiOrders" in query:
            return self._send(200, {"data": {"orders": {"pageInfo": {"hasNextPage": False, "endCursor": None},
                                                         "nodes": [{"id": "gid://shopify/Order/1001", "name": "#1001",
                                                                    "displayFinancialStatus": "PAID"}]}}})
        if "VixiProducts" in query or "products" in query:
            return self._send(200, {"data": {"products": {"pageInfo": {"hasNextPage": False},
                                                           "nodes": list(store.products.values())}}})
        return self._send(200, {"data": {}})


@pytest.fixture
def store():
    server = DevStore()
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield server
    server.shutdown()
    server.server_close()


class Ctx:
    def __init__(self, settings=None):
        self.settings = dict(settings or {})
        self.tools = {}

    def get_config(self, key, default=None):
        return self.settings.get(key, default)

    def register_tool(self, name, toolset, schema, handler, check_fn=None, **_):
        self.tools[name] = {"toolset": toolset, "schema": schema, "handler": handler, "check_fn": check_fn}


@pytest.fixture
def ctx_cls():
    return Ctx

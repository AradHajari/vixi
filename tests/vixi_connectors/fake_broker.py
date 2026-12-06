"""A local fake of Vixi's connector broker (vixi/cloud/accounts/src/lib/connectors) on 127.0.0.1.

It answers the routes and wire shapes the accounts service serves (that service's own tests,
tests/integration/connectors.test.ts, run the real broker against a real OAuth provider), so these
tests check the agent side: that upstream's connector client reaches Vixi, with Vixi's credential,
and reads every answer.

/v1/connectors (GET), /search, /schemas, /execute, /connections (POST), /accounts/<id> (GET)
/api/v1/connectors/catalog, /catalog/public, /<slug>/tools, /accounts (GET), /accounts/<id> (PATCH,
DELETE), /policy (GET, PUT)
"""

from __future__ import annotations

import json
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import urlparse

TOOLS = {
    "GMAIL_SEND_EMAIL": {"name": "Send email", "facet": "write",
                         "input": {"type": "object", "properties": {"to": {"type": "array", "items": {"type": "string"}},
                                                                     "subject": {"type": "string"}, "body": {"type": "string"},
                                                                     "connector_alias": {"type": "string"}},
                                   "required": ["to", "subject", "body"]}},
    "GMAIL_SEARCH_EMAILS": {"name": "Search email", "facet": "read",
                            "input": {"type": "object", "properties": {"query": {"type": "string"},
                                                                        "connector_alias": {"type": "string"}}}},
}

_NOT_FOUND = {"error": "not_found", "message": "Not found."}
_NO_ACCOUNT = {"error": "connection_not_found", "message": "No such connector account."}

# (method, exact path) -> the FakeBroker method answering it, called with (body, connected).
_EXACT_ROUTES = {
    ("GET", "/v1/connectors"): "_list_connectors",
    ("POST", "/v1/connectors/connections"): "_connect",
    ("POST", "/v1/connectors/search"): "_search",
    ("POST", "/v1/connectors/schemas"): "_schemas",
    ("POST", "/v1/connectors/execute"): "_execute",
    ("GET", "/api/v1/connectors/catalog"): "_catalog",
    ("GET", "/api/v1/connectors/catalog/public"): "_catalog",
    ("GET", "/api/v1/connectors/gmail/tools"): "_tools",
    ("GET", "/api/v1/connectors/accounts"): "_list_accounts",
}


class FakeBroker:
    def __init__(self, token: str) -> None:
        self.token = token
        self.requests: list[tuple[str, str, str | None]] = []  # (method, path, authorization)
        self.accounts: dict[str, dict[str, Any]] = {}
        self.policy_revision = "initial"
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), self._handler())
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.server.server_address[1]}"

    def __enter__(self) -> FakeBroker:
        self.thread.start()
        return self

    def __exit__(self, *exc: object) -> None:
        self.server.shutdown()
        self.server.server_close()

    def connect_url(self) -> str:
        return f"{self.url}/api/connectors/oauth/start?state=s-{uuid.uuid4().hex}"

    def _account(self, row: dict[str, Any]) -> dict[str, Any]:
        return {"connectionId": row["id"], "connector": "gmail", "status": row["status"], "statusReason": None,
                "label": "ada@example.com", "alias": row.get("alias"), "active": True, "disabled": False,
                "createdAt": "2026-12-06T10:00:00.000Z", "updatedAt": "2026-12-06T10:00:00.000Z"}

    def _route(self, method: str, path: str, body: Any) -> tuple[int, Any]:
        connected = any(a["status"] == "active" for a in self.accounts.values())
        exact = _EXACT_ROUTES.get((method, path))
        if exact is not None:
            return getattr(self, exact)(body, connected)
        if method == "GET" and path.startswith("/v1/connectors/accounts/"):
            row = self.accounts.get(path.rsplit("/", 1)[1])
            return (404, _NO_ACCOUNT) if row is None else (200, self._account(row))
        if path.startswith("/api/v1/connectors/accounts/"):
            return self._edit_account(method, path, body)
        if path == "/api/v1/connectors/policy":
            return self._policy(method, body)
        return 404, _NOT_FOUND

    def _list_connectors(self, body: Any, connected: bool) -> tuple[int, Any]:
        item = {"connector": "gmail", "enabled": True, "connected": connected, "disabledTools": []}
        return 200, {"items": [item], "nextCursor": None}

    def _connect(self, body: Any, connected: bool) -> tuple[int, Any]:
        results = []
        for slug in body["connectors"]:
            if slug != "gmail":
                results.append({"connector": slug, "status": "failed", "instruction": f"Vixi does not offer an app called '{slug}'."})
                continue
            if connected and not body.get("reinitiate"):
                row = next(a for a in self.accounts.values() if a["status"] == "active")
                results.append({"connector": "gmail", "status": "active", "connectionId": row["id"], "alias": None})
                continue
            row = {"id": str(uuid.uuid4()), "status": "pending", "alias": body.get("alias")}
            self.accounts[row["id"]] = row
            results.append({"connector": "gmail", "status": "initiated", "connectUrl": self.connect_url(),
                            "connectionId": row["id"], "alias": row["alias"],
                            "instruction": "Open the link to let Vixi use Gmail.", "reinitiated": False})
        count = lambda s: sum(1 for r in results if r["status"] == s)
        return 200, {"results": results, "summary": {"total": len(results), "active": count("active"),
                                                     "initiated": count("initiated"), "failed": count("failed")}}

    def _search(self, body: Any, connected: bool) -> tuple[int, Any]:
        schemas = {slug: self._schema(slug) for slug in TOOLS}
        results = [{"index": i, "useCase": q["useCase"], "tools": list(TOOLS), "relatedTools": [], "connectors": ["gmail"]}
                   for i, q in enumerate(body["queries"])]
        return 200, {"results": results, "schemas": schemas,
                     "connections": [{"connector": "gmail", "connected": connected, "description": "Read, search and send email."}],
                     "nextSteps": []}

    def _schemas(self, body: Any, connected: bool) -> tuple[int, Any]:
        found = {t: self._schema(t) for t in body["tools"] if t in TOOLS}
        return 200, {"schemas": found, "notFound": [t for t in body["tools"] if t not in TOOLS], "suggestions": {}}

    def _execute(self, body: Any, connected: bool) -> tuple[int, Any]:
        call = body["call"]
        if not connected:
            pending = {"id": str(uuid.uuid4()), "status": "pending"}
            self.accounts[pending["id"]] = pending
            return 409, {"code": "CONNECTION_REQUIRED", "message": "Gmail is not connected for this account.",
                         "family": "product", "connector": "gmail", "connectUrl": self.connect_url(),
                         "connectionId": pending["id"]}
        return 200, {"result": {"connector": call["connector"], "tool": call["tool"],
                                "data": {"messages": [{"id": "m1", "subject": "Hello"}]}, "account": None}}

    def _catalog(self, body: Any, connected: bool) -> tuple[int, Any]:
        return 200, {"connectors": [{"slug": "gmail", "name": "Gmail", "description": "Read, search and send email.",
                                     "category": "communication", "logoUrl": None}]}

    def _tools(self, body: Any, connected: bool) -> tuple[int, Any]:
        tools = [{"slug": s, "name": t["name"], "description": t["name"], "facet": t["facet"], "hints": [],
                  "categories": ["communication"], "noAuth": False, "deprecated": False} for s, t in TOOLS.items()]
        return 200, {"connector": "gmail", "toolkitVersion": "v1", "etag": '"v1"', "tools": tools}

    def _list_accounts(self, body: Any, connected: bool) -> tuple[int, Any]:
        return 200, {"accounts": [self._account(a) for a in self.accounts.values()]}

    def _edit_account(self, method: str, path: str, body: Any) -> tuple[int, Any]:
        row = self.accounts.get(path.rsplit("/", 1)[1])
        if row is None:
            return 404, _NO_ACCOUNT
        if method == "PATCH":
            row["alias"] = body["alias"]
            return 200, self._account(row)
        if method == "DELETE":
            del self.accounts[row["id"]]
            return 200, {"connectionId": row["id"], "connector": "gmail", "status": "removed"}
        return 404, _NOT_FOUND

    def _policy(self, method: str, body: Any) -> tuple[int, Any]:
        if method == "PUT":
            if body.get("expectedRevision") not in (None, self.policy_revision):
                return 409, {"error": "policy_changed", "message": "Connector policy changed. Refresh and try again."}
            self.policy_revision = uuid.uuid4().hex[:12]
            return 200, {"revision": self.policy_revision, "effective": self._effective()}
        layer = {"kind": "member", "id": None, "body": {"mode": "unrestricted"}, "revision": self.policy_revision}
        return 200, {"layers": [layer], "effective": self._effective()}

    def _effective(self) -> dict[str, Any]:
        return {"version": 1, "revision": self.policy_revision, "issuedAtMs": 0, "mode": "unrestricted"}

    @staticmethod
    def _schema(slug: str) -> dict[str, Any]:
        return {"connector": "gmail", "tool": slug, "description": TOOLS[slug]["name"], "inputSchema": TOOLS[slug]["input"]}

    def _handler(self) -> type[BaseHTTPRequestHandler]:
        broker = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args: object) -> None:
                pass

            def _serve(self) -> None:
                path = urlparse(self.path).path
                auth = self.headers.get("Authorization")
                broker.requests.append((self.command, path, auth))
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length) or b"null") if length else None
                public = path == "/api/v1/connectors/catalog/public"
                if not public and auth != f"Bearer {broker.token}":
                    status, payload = 401, {"error": "unauthorized", "message": "Sign in to Vixi."}
                else:
                    status, payload = broker._route(self.command, path, body)
                raw = json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = _serve

        return Handler

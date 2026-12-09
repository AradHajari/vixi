"""A local fake of the Vixi accounts service on 127.0.0.1: OIDC issuer plus the Vixi API.

/.well-known/openid-configuration   discovery
/oauth2/authorize                   302 to redirect_uri?code&state (records the S256 challenge)
/oauth2/token                       authorization_code (verifies the PKCE verifier) and refresh_token
                                    (single-use: a spent refresh token answers invalid_grant)
/oauth2/revoke                      records revoked tokens
/api/me, /api/me/model-access, /api/me/model-access/rotate, /api/me/agent, /api/me/agent/wake
/api/shares (GET, POST), /api/shares/<id> (DELETE)   access token or the fake instance token
"""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, urlencode, urlparse


class FakeVixi:
    def __init__(self) -> None:
        self.codes: dict[str, str] = {}
        self.access_tokens: set[str] = set()
        self.refresh_tokens: set[str] = set()
        self.revoked: list[str] = []
        self.requests: list[tuple[str, str, str | None]] = []  # (method, path, bearer)
        self.issued = 0
        self.key_version = 1
        self.expires_in = 3600
        self.agent: dict[str, Any] = {"url": "https://ada.agents.tavix.dev", "status": "running", "plan": "pro"}
        self.wake_answer: tuple[int, dict[str, Any], dict[str, str]] | None = None
        self.model_access_status = 200
        self.default_model: str | None = None  # the plan's ``defaultModel``; None leaves it out
        # /api/shares: what was uploaded (request bodies) and the links handed out.
        self.instance_token = "vxi_test-instance"
        self.uploads: list[dict[str, Any]] = []
        self.shares: list[dict[str, Any]] = []
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), self._handler())
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.server.server_address[1]}"

    @property
    def api_key(self) -> str:
        return f"sk-vixi-test-{self.key_version:04d}"

    def __enter__(self) -> FakeVixi:
        self.thread.start()
        return self

    def __exit__(self, *exc: object) -> None:
        self.server.shutdown()
        self.server.server_close()

    def _issue(self) -> dict[str, Any]:
        self.issued += 1
        access, refresh = f"at-{self.issued}-{secrets.token_hex(4)}", f"rt-{self.issued}-{secrets.token_hex(4)}"
        self.access_tokens.add(access)
        self.refresh_tokens.add(refresh)
        return {"access_token": access, "refresh_token": refresh, "expires_in": self.expires_in,
                "token_type": "Bearer", "scope": "openid profile email offline_access"}

    def _handler(self):
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args: Any) -> None:
                return

            def _bearer(self) -> str | None:
                header = self.headers.get("Authorization") or ""
                return header[7:] if header.startswith("Bearer ") else None

            def _json(self, status: int, payload: Any, headers: dict[str, str] | None = None) -> None:
                data = json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                for key, value in (headers or {}).items():
                    self.send_header(key, value)
                self.end_headers()
                self.wfile.write(data)

            def _form(self) -> dict[str, str]:
                body = self.rfile.read(int(self.headers.get("Content-Length", 0))).decode()
                return {k: v[0] for k, v in parse_qs(body).items()}

            def do_GET(self) -> None:
                parsed = urlparse(self.path)
                fake.requests.append(("GET", parsed.path, self._bearer()))
                if parsed.path == "/.well-known/openid-configuration":
                    return self._json(200, {
                        "issuer": fake.url,
                        "authorization_endpoint": f"{fake.url}/oauth2/authorize",
                        "token_endpoint": f"{fake.url}/oauth2/token",
                        "revocation_endpoint": f"{fake.url}/oauth2/revoke",
                    })
                if parsed.path == "/oauth2/authorize":
                    q = parse_qs(parsed.query)
                    assert q["code_challenge_method"] == ["S256"], q
                    assert q["client_id"] == ["vixi-desktop"], q
                    code = secrets.token_urlsafe(16)
                    fake.codes[code] = q["code_challenge"][0]
                    self.send_response(302)
                    self.send_header("Location", f"{q['redirect_uri'][0]}?{urlencode({'code': code, 'state': q['state'][0]})}")
                    self.end_headers()
                    return None
                if not self._authorized():
                    return None
                if parsed.path == "/api/me":
                    return self._json(200, {"id": "user_ada", "email": "ada@example.com", "name": "Ada Lovelace",
                                            "plan": "pro", "createdAt": "2026-11-01T00:00:00Z"})
                if parsed.path == "/api/me/agent":
                    return self._json(200, fake.agent)
                if parsed.path == "/api/shares":
                    session = parse_qs(parsed.query).get("sessionId", [None])[0]
                    return self._json(200, {"shares": [s for s in fake.shares
                                                       if session is None or s["sessionId"] == session]})
                return self._json(404, {"error": "not_found"})

            def do_DELETE(self) -> None:
                parsed = urlparse(self.path)
                fake.requests.append(("DELETE", parsed.path, self._bearer()))
                if not self._authorized():
                    return None
                for item in fake.shares:
                    if parsed.path == f"/api/shares/{item['id']}":
                        item["state"] = "revoked"
                        self.send_response(204)
                        self.end_headers()
                        return None
                return self._json(404, {"error": "not_found", "message": "No such link."})

            def _create_share(self) -> None:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
                fake.uploads.append(body)
                n = len(fake.shares) + 1
                item = {
                    "id": f"00000000-0000-4000-8000-{n:012d}", "kind": body["kind"],
                    "url": f"{fake.url}/s/{'t' * 42}{n % 10}",
                    "title": body.get("title") or (body.get("chat") or {}).get("title") or body["file"]["name"],
                    "mime": "application/json" if body["kind"] == "chat" else body["file"]["mime"],
                    "size": 1, "sessionId": body.get("sessionId"),
                    "source": "cloud" if self._bearer() == fake.instance_token else "desktop",
                    "state": "active", "createdAt": "2026-12-06T00:00:00.000Z",
                    "expiresAt": None if not body.get("expiresInDays") else "2026-12-13T00:00:00.000Z",
                    "revokedAt": None, "opens": 0, "lastOpenedAt": None,
                }
                fake.shares.insert(0, item)
                self._json(201, item)

            def _authorized(self) -> bool:
                if self._bearer() in fake.access_tokens or self._bearer() == fake.instance_token:
                    return True
                self._json(401, {"error": "invalid_token"})
                return False

            def do_POST(self) -> None:
                parsed = urlparse(self.path)
                fake.requests.append(("POST", parsed.path, self._bearer()))
                if parsed.path == "/oauth2/token":
                    form = self._form()
                    assert form.get("client_id") == "vixi-desktop", form
                    if form.get("grant_type") == "authorization_code":
                        challenge = fake.codes.pop(form.get("code", ""), None)
                        digest = hashlib.sha256(form.get("code_verifier", "").encode()).digest()
                        if challenge is None or base64.urlsafe_b64encode(digest).decode().rstrip("=") != challenge:
                            return self._json(400, {"error": "invalid_grant"})
                    elif form.get("grant_type") == "refresh_token":
                        if form.get("refresh_token") not in fake.refresh_tokens:
                            return self._json(400, {"error": "invalid_grant"})
                        fake.refresh_tokens.discard(form["refresh_token"])
                    else:
                        return self._json(400, {"error": "unsupported_grant_type"})
                    return self._json(200, fake._issue())
                if parsed.path == "/oauth2/revoke":
                    fake.revoked.append(self._form().get("token", ""))
                    return self._json(200, {})
                if not self._authorized():
                    return None
                if parsed.path == "/api/shares":
                    return self._create_share()
                if parsed.path == "/api/me/model-access":
                    if fake.model_access_status != 200:
                        return self._json(fake.model_access_status, {"code": "plan_required",
                                                                     "message": "Upgrade to use Vixi models."})
                    return self._json(200, fake.model_access())
                if parsed.path == "/api/me/model-access/rotate":
                    fake.key_version += 1
                    return self._json(200, fake.model_access())
                if parsed.path == "/api/me/agent/wake":
                    if fake.wake_answer is not None:
                        return self._json(*fake.wake_answer)
                    fake.agent = {**fake.agent, "status": "running"}
                    return self._json(200, fake.agent)
                return self._json(404, {"error": "not_found"})

        return Handler

    def model_access(self) -> dict[str, Any]:
        return {
            "baseUrl": f"{self.url}/v1",
            "apiKey": self.api_key,
            "models": [
                {"id": "claude-sonnet-5-5", "label": "Claude Sonnet 5.5", "tier": "default"},
                {"id": "claude-haiku-5-5", "label": "Claude Haiku 5.5", "tier": "fast"},
            ],
            "plan": "pro",
            "allowance": {"used": 12.5, "limit": 50, "unit": "usd", "period": "month"},
            **({"defaultModel": self.default_model} if self.default_model else {}),
        }

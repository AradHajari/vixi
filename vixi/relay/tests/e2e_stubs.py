"""Host-side stand-ins for the relay end-to-end test.

* :class:`ScriptedModel`: an OpenAI-compatible ``/v1/chat/completions`` (streaming and not) playing a
  model that follows the test's instructions. The model is a third-party API, so it is the part the
  test replaces; the agent, its tools, the relay and Chrome are real. A user message
  ``RELAY-E2E <scenario> [arg]`` makes it call one tool, then answer ``RESULT: <tool output>``.
* :class:`AccountsStub`: ``GET /api/me`` of the Vixi API (the only accounts call the relay makes),
  answering for one token, plus the OIDC discovery the agent's sign-in provider reads.
* :class:`PageServer`: a page on the host's loopback, which only a browser on the host can open.

All run on threads in the test process.
"""

from __future__ import annotations

import datetime
import ipaddress
import json
import ssl
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Optional


def make_tls(directory: Path, hosts: tuple[str, ...] = ("host.docker.internal", "localhost")) -> dict[str, Path]:
    """A throwaway CA and a server certificate for *hosts* (the agent's sign-in provider refuses plain-http
    issuers, as in the dev stack, whose private CA the agent image trusts at ``/etc/vixi/ca.pem``)."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

    now = datetime.datetime.now(datetime.UTC)
    ca_key = ec.generate_private_key(ec.SECP256R1())
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Vixi relay e2e CA")])
    ca = (x509.CertificateBuilder().subject_name(ca_name).issuer_name(ca_name).public_key(ca_key.public_key())
          .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(minutes=5))
          .not_valid_after(now + datetime.timedelta(days=1))
          .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
          .add_extension(x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()), critical=False)
          .add_extension(x509.KeyUsage(digital_signature=True, key_cert_sign=True, crl_sign=True, content_commitment=False,
                                       key_encipherment=False, data_encipherment=False, key_agreement=False,
                                       encipher_only=False, decipher_only=False), critical=True)
          .sign(ca_key, hashes.SHA256()))
    key = ec.generate_private_key(ec.SECP256R1())
    sans = [x509.DNSName(h) for h in hosts] + [x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]
    cert = (x509.CertificateBuilder().subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, hosts[0])]))
            .issuer_name(ca_name).public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(minutes=5)).not_valid_after(now + datetime.timedelta(days=1))
            .add_extension(x509.SubjectAlternativeName(sans), critical=False)
            .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
            .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
            .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .sign(ca_key, hashes.SHA256()))
    directory.mkdir(parents=True, exist_ok=True)
    paths = {"ca": directory / "ca.pem", "cert": directory / "server.pem", "key": directory / "server-key.pem"}
    paths["ca"].write_bytes(ca.public_bytes(serialization.Encoding.PEM))
    paths["cert"].write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    paths["key"].write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                               serialization.NoEncryption()))
    for path in paths.values():
        path.chmod(0o644)
    return paths


class _Server:
    def __init__(self, handler: type[BaseHTTPRequestHandler], host: str = "127.0.0.1",
                 tls: Optional[dict[str, Path]] = None) -> None:
        self.httpd = ThreadingHTTPServer((host, 0), handler)
        self.httpd.daemon_threads = True
        if tls is not None:
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.load_cert_chain(str(tls["cert"]), str(tls["key"]))
            self.httpd.socket = ctx.wrap_socket(self.httpd.socket, server_side=True)
        self.httpd.owner = self  # type: ignore[attr-defined]
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)

    def start(self) -> _Server:
        self.thread.start()
        return self

    def stop(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, *args: Any) -> None:  # quiet
        return

    def _json(self, status: int, body: Any) -> None:
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


# ---- the model --------------------------------------------------------------------------------

def _text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return " ".join(str(p.get("text") or "") for p in content if isinstance(p, dict))
    return ""


def _browser_code(url: str) -> str:
    return (f"new_tab({url!r})\nwait_for_load()\n"
            "print('TITLE=' + str(js('document.title')))\n"
            "print('UA=' + str(js('navigator.userAgent')))")


SCENARIOS = {
    "browser": lambda arg: ("browser_exec", {"code": _browser_code(arg)}),
    "computer-capture": lambda arg: ("computer_use", {"action": "capture", "mode": "som"}),
    "computer-click": lambda arg: ("computer_use", {"action": "click", "element": 1}),
    "computer-type": lambda arg: ("computer_use", {"action": "type", "text": arg or "hello from the agent"}),
}


class ScriptedModel(_Server):
    def __init__(self) -> None:
        self.requests: list[dict[str, Any]] = []
        self.calls = 0
        super().__init__(self._handler(), host="0.0.0.0")

    def _reply(self, req: dict[str, Any]) -> dict[str, Any]:
        """``{"tool": (name, args)}`` or ``{"content": str}`` for one completion request."""
        messages = req.get("messages") or []
        last_user = max((i for i, m in enumerate(messages) if m.get("role") == "user"), default=-1)
        prompt = _text(messages[last_user].get("content")) if last_user >= 0 else ""
        marker = prompt.find("RELAY-E2E ")
        if marker < 0:
            return {"content": "ok"}  # auxiliary calls (titles, summaries)
        words = prompt[marker:].split()
        scenario, arg = words[1], (words[2] if len(words) > 2 else "")
        tools = [t.get("function", {}).get("name") for t in req.get("tools") or []]
        if scenario == "tools":
            return {"content": "TOOLS=" + json.dumps(sorted(n for n in tools if n))}
        after = messages[last_user + 1:]
        results = [m for m in after if m.get("role") == "tool"]
        if results:
            return {"content": "RESULT: " + _text(results[-1].get("content"))[:4000]}
        name, args = SCENARIOS[scenario](arg)
        if name not in tools:
            # A deferred tool is reached through the tool-search bridge; the test configures none.
            return {"content": f"MISSING_TOOL={name} offered={json.dumps(sorted(n for n in tools if n))}"}
        return {"tool": (name, args)}

    def _handler(self) -> type[BaseHTTPRequestHandler]:
        model = self

        class Handler(_Handler):
            def do_GET(self) -> None:
                if self.path.rstrip("/").endswith("/models"):
                    self._json(200, {"object": "list", "data": [{"id": "claude-sonnet-5-5", "object": "model"}]})
                else:
                    self._json(404, {})

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length") or 0)
                req = json.loads(self.rfile.read(length) or b"{}")
                model.requests.append(req)
                reply = model._reply(req)
                model.calls += 1
                cid, created, name = f"chatcmpl-{model.calls}", int(time.time()), req.get("model") or "m"
                if "tool" in reply:
                    tname, targs = reply["tool"]
                    call = {"id": f"call_{model.calls}", "type": "function",
                            "function": {"name": tname, "arguments": json.dumps(targs)}}
                    message, finish = {"role": "assistant", "content": None, "tool_calls": [call]}, "tool_calls"
                else:
                    message, finish = {"role": "assistant", "content": reply["content"]}, "stop"
                usage = {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
                if not req.get("stream"):
                    self._json(200, {"id": cid, "object": "chat.completion", "created": created, "model": name,
                                     "choices": [{"index": 0, "message": message, "finish_reason": finish}],
                                     "usage": usage})
                    return
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()

                def chunk(delta: dict[str, Any], finish_reason: Optional[str] = None, **extra: Any) -> None:
                    body = {"id": cid, "object": "chat.completion.chunk", "created": created, "model": name,
                            "choices": [{"index": 0, "delta": delta, "finish_reason": finish_reason}], **extra}
                    self.wfile.write(f"data: {json.dumps(body)}\n\n".encode())

                if "tool" in reply:
                    call = dict(message["tool_calls"][0], index=0)
                    chunk({"role": "assistant", "tool_calls": [call]})
                else:
                    chunk({"role": "assistant", "content": message["content"]})
                chunk({}, finish)
                if (req.get("stream_options") or {}).get("include_usage"):
                    self.wfile.write(("data: " + json.dumps({"id": cid, "object": "chat.completion.chunk",
                                                             "created": created, "model": name, "choices": [],
                                                             "usage": usage}) + "\n\n").encode())
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()

        return Handler


# ---- accounts ---------------------------------------------------------------------------------

class AccountsStub(_Server):
    def __init__(self, *, owner: str, token: str, tls: Optional[dict[str, Path]] = None) -> None:
        self.owner, self.token = owner, token
        self.me_calls: list[str] = []
        self.revoked = False
        super().__init__(self._handler(), host="0.0.0.0", tls=tls)

    def _handler(self) -> type[BaseHTTPRequestHandler]:
        stub = self

        class Handler(_Handler):
            def do_GET(self) -> None:
                if self.path == "/api/me":
                    auth = self.headers.get("Authorization") or ""
                    stub.me_calls.append(auth[7:] if auth.startswith("Bearer ") else "")
                    if auth == "Bearer other-user-token":
                        self._json(200, {"id": "usr_someone_else", "email": "other@example.com"})
                    elif auth == f"Bearer {stub.token}" and not stub.revoked:
                        self._json(200, {"id": stub.owner, "email": "owner@example.com", "plan": "pro"})
                    else:
                        self._json(401, {"error": "unauthorized"})
                elif self.path.endswith("/.well-known/openid-configuration"):
                    base = f"https://{self.headers.get('Host')}/api/auth"
                    self._json(200, {"issuer": base, "authorization_endpoint": f"{base}/oauth2/authorize",
                                     "token_endpoint": f"{base}/oauth2/token", "jwks_uri": f"{base}/jwks",
                                     "response_types_supported": ["code"],
                                     "code_challenge_methods_supported": ["S256"]})
                else:
                    self._json(404, {})

        return Handler


# ---- a page only the host can open ------------------------------------------------------------

class PageServer(_Server):
    def __init__(self, title: str) -> None:
        self.title = title
        super().__init__(self._handler(), host="127.0.0.1")

    def _handler(self) -> type[BaseHTTPRequestHandler]:
        page = self

        class Handler(_Handler):
            def do_GET(self) -> None:
                body = (f"<!doctype html><html><head><title>{page.title}</title></head>"
                        f"<body><h1>{page.title}</h1></body></html>").encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        return Handler

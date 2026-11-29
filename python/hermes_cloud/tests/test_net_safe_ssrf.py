"""SSRF protection tests for net_safe and edu._fetch_url (PY-01)."""
from __future__ import annotations

import http.server
import socket
import threading

import pytest

from hermes_cloud.hermes_plugin import edu, net_safe


@pytest.mark.parametrize("bad_url", [
    "http://127.0.0.1/",
    "http://127.0.0.1:8080/secret",
    "http://localhost/admin",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:169.254.169.254]/latest/meta-data/",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1/internal",
    "http://172.16.0.1/internal",
    "http://192.168.1.1/router",
    "http://100.64.0.1/cgnat",
    "http://0.0.0.0/",
    "http://224.0.0.1/",
    "file:///etc/passwd",
    "ftp://example.com/file",
    "http://user:pass@93.184.216.34/",
    "http://93.184.216.34:9000/nonstandard-port",
])
def test_fetch_url_ssrf_direct_blocked(bad_url: str) -> None:
    with pytest.raises(edu.Invalid):
        edu._fetch_url(bad_url)


def test_fetch_url_ssrf_dns_private_blocked(monkeypatch: pytest.MonkeyPatch) -> None:
    def fake_getaddrinfo(host, port, *args, **kwargs):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.20.30.40", port))]

    monkeypatch.setattr(net_safe.socket, "getaddrinfo", fake_getaddrinfo)
    with pytest.raises(edu.Invalid, match="non-public"):
        edu._fetch_url("https://public.example.com/notes")


def test_fetch_url_ssrf_redirect_to_loopback_blocked(monkeypatch: pytest.MonkeyPatch) -> None:
    """A public URL that issues 302 -> http://127.0.0.1:... must be blocked on the redirect hop."""
    secret_hit = threading.Event()

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            if self.path == "/start":
                self.send_response(302)
                self.send_header("Location", f"http://127.0.0.1:{self.server.server_port}/secret")
                self.end_headers()
            else:
                secret_hit.set()
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"TOP-SECRET")

        def log_message(self, fmt, *args) -> None:
            pass

    srv = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    port = srv.server_port
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        # Simulate public.example resolving to a public IP on hop 0, while dialing our local test server,
        # and let hop 1 (127.0.0.1) hit real validation and be rejected.
        orig_getaddrinfo = socket.getaddrinfo

        def fake_getaddrinfo(host, p, *args, **kwargs):
            if host == "public.example":
                return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", p))]
            return orig_getaddrinfo(host, p, *args, **kwargs)

        orig_create_conn = socket.create_connection

        def fake_create_conn(addr, timeout=None, *args, **kwargs):
            ip, p = addr
            if ip == "93.184.216.34":
                return orig_create_conn(("127.0.0.1", port), timeout, *args, **kwargs)
            return orig_create_conn(addr, timeout, *args, **kwargs)

        monkeypatch.setattr(net_safe.socket, "getaddrinfo", fake_getaddrinfo)
        monkeypatch.setattr(net_safe.socket, "create_connection", fake_create_conn)

        with pytest.raises(edu.Invalid, match="non-public|port"):
            edu._fetch_url("http://public.example/start")
        assert not secret_hit.is_set(), "Redirect to loopback must never be fetched"
    finally:
        srv.shutdown()
        srv.server_close()


def test_fetch_url_ssrf_too_many_redirects(monkeypatch: pytest.MonkeyPatch) -> None:
    class LoopHandler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(302)
            self.send_header("Location", "http://public.example/loop")
            self.end_headers()

        def log_message(self, fmt, *args) -> None:
            pass

    srv = http.server.HTTPServer(("127.0.0.1", 0), LoopHandler)
    port = srv.server_port
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        orig_getaddrinfo = socket.getaddrinfo
        orig_create_conn = socket.create_connection

        def fake_getaddrinfo(host, p, *a, **kw):
            if host == "public.example":
                return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", p))]
            return orig_getaddrinfo(host, p, *a, **kw)

        monkeypatch.setattr(net_safe.socket, "getaddrinfo", fake_getaddrinfo)
        monkeypatch.setattr(
            net_safe.socket,
            "create_connection",
            lambda addr, timeout=None, *a, **kw: orig_create_conn(("127.0.0.1", port), timeout, *a, **kw),
        )
        with pytest.raises(edu.Invalid, match="too many redirects"):
            edu._fetch_url("http://public.example/loop")
    finally:
        srv.shutdown()
        srv.server_close()


def test_fetch_url_public_ok(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    class OkHandler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.end_headers()
            self.wfile.write(b"hello study notes")

        def log_message(self, fmt, *args) -> None:
            pass

    srv = http.server.HTTPServer(("127.0.0.1", 0), OkHandler)
    port = srv.server_port
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        orig_getaddrinfo = socket.getaddrinfo
        orig_create_conn = socket.create_connection
        monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
        (tmp_path / "home" / "workspaces").mkdir(parents=True)

        def fake_getaddrinfo(host, p, *a, **kw):
            if host == "public.example":
                return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", p))]
            return orig_getaddrinfo(host, p, *a, **kw)

        monkeypatch.setattr(net_safe.socket, "getaddrinfo", fake_getaddrinfo)
        monkeypatch.setattr(
            net_safe.socket,
            "create_connection",
            lambda addr, timeout=None, *a, **kw: orig_create_conn(("127.0.0.1", port), timeout, *a, **kw),
        )
        path = edu._fetch_url("http://public.example/notes.txt")
        assert path.suffix == ".txt"
        assert path.read_bytes() == b"hello study notes"
    finally:
        srv.shutdown()
        srv.server_close()

"""Thread-local HTTP/HTTPS keep-alive connection pool using stdlib http.client only.

Shared by hermes_plugin/embed.py and hermes_plugin/warmup.py (gateway plugin must stay stdlib-only).
Reuses persistent connections per (scheme, host, port) per thread with automatic single retry on
broken pipe / stale keep-alive socket.
"""
from __future__ import annotations

import http.client
import ssl
import threading
from typing import Mapping
from urllib.parse import urlsplit

_TLS = threading.local()
_SSL_CTX: ssl.SSLContext | None = None
_SSL_LOCK = threading.Lock()


def _ssl_context() -> ssl.SSLContext:
    global _SSL_CTX
    if _SSL_CTX is None:
        with _SSL_LOCK:
            if _SSL_CTX is None:
                _SSL_CTX = ssl.create_default_context()
    return _SSL_CTX


def _pool() -> dict[tuple[str, str, int], http.client.HTTPConnection]:
    conns = getattr(_TLS, "conns", None)
    if conns is None:
        conns = {}
        _TLS.conns = conns
    return conns


def _make_conn(scheme: str, host: str, port: int, timeout: float) -> http.client.HTTPConnection:
    if scheme == "https":
        return http.client.HTTPSConnection(host, port, timeout=timeout, context=_ssl_context())
    return http.client.HTTPConnection(host, port, timeout=timeout)


def _close_quietly(conn: http.client.HTTPConnection | None) -> None:
    if conn is None:
        return
    try:
        conn.close()
    except OSError:
        pass


def reset_thread_pool() -> None:
    """Close all cached connections on the current thread (for tests or shutdown)."""
    conns = getattr(_TLS, "conns", None)
    if not conns:
        return
    for conn in list(conns.values()):
        _close_quietly(conn)
    conns.clear()


def request(
    method: str,
    url: str,
    *,
    body: bytes | None = None,
    headers: Mapping[str, str] | None = None,
    timeout: float = 10.0,
) -> tuple[int, bytes]:
    """Perform an HTTP/HTTPS request reusing a thread-local keep-alive connection.

    Returns ``(status_code, response_bytes)``. Retries once on a stale pooled connection.
    """
    parts = urlsplit(url)
    scheme = parts.scheme.lower()
    if scheme not in ("http", "https") or not parts.hostname:
        raise ValueError(f"unsupported url: {url!r}")
    host = parts.hostname
    port = parts.port or (443 if scheme == "https" else 80)
    target = parts.path or "/"
    if parts.query:
        target = f"{target}?{parts.query}"

    req_headers = dict(headers or {})
    req_headers.setdefault("Connection", "keep-alive")
    key = (scheme, host, port)
    conns = _pool()

    for attempt in range(2):
        conn = conns.get(key)
        reused = conn is not None
        if conn is None:
            conn = _make_conn(scheme, host, port, timeout)
            conns[key] = conn
        else:
            conn.timeout = timeout
            if conn.sock is not None:
                try:
                    conn.sock.settimeout(timeout)
                except OSError:
                    _close_quietly(conn)
                    conn = _make_conn(scheme, host, port, timeout)
                    conns[key] = conn
                    reused = False
        try:
            conn.request(method, target, body=body, headers=req_headers)
            resp = conn.getresponse()
            raw = resp.read()
            status = resp.status
            if resp.will_close:
                _close_quietly(conn)
                conns.pop(key, None)
            return status, raw
        except (http.client.HTTPException, OSError):
            _close_quietly(conn)
            conns.pop(key, None)
            if reused and attempt == 0:
                continue
            raise
    raise http.client.HTTPException("keep-alive request failed")

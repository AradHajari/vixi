"""SSRF-safe HTTP(S) URL validation and fetching (stdlib only).

Validates scheme, port, and every resolved IP (including IPv4-mapped IPv6,
loopback, private/RFC1918, link-local/cloud metadata, CGNAT, multicast,
reserved) on the initial URL AND every HTTP redirect hop, pinning the
validated socket address to eliminate DNS-rebinding windows.
"""
from __future__ import annotations

import http.client
import ipaddress
import socket
import ssl
import urllib.parse
from dataclasses import dataclass
from typing import Any

DEFAULT_MAX_REDIRECTS = 5
DEFAULT_ALLOWED_PORTS = frozenset({80, 443})
_REDIRECT_STATUSES = frozenset({301, 302, 303, 307, 308})


class UnsafeUrlError(ValueError):
    """Raised when a URL fails SSRF validation (scheme, host, port, IP, or redirect)."""


@dataclass(frozen=True)
class FetchResult:
    status: int
    url: str
    content_type: str
    headers: Any
    body: bytes


def _check_ip(addr: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address:
    ip = ipaddress.ip_address(addr.split("%", 1)[0])
    # Unwrap IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:169.254.169.254)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    if (
        not ip.is_global
        or ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    ):
        raise UnsafeUrlError(f"URL resolves to a non-public address ({ip})")
    return ip


def validate_public_url(
    url: str,
    *,
    allowed_ports: frozenset[int] | None = DEFAULT_ALLOWED_PORTS,
    allow_all_ports: bool = False,
) -> tuple[urllib.parse.ParseResult, int, list[tuple[int, str]]]:
    """Validate an http(s) URL and resolve its host, rejecting any non-public IP.

    Returns ``(parsed, port, [(family, ip_str), ...])`` where every resolved IP
    has been verified as strictly public/global.
    """
    if not isinstance(url, str) or not url.strip():
        raise UnsafeUrlError("URL must be a non-empty http(s) URL")
    if any(ord(c) < 0x20 or ord(c) == 0x7F for c in url):
        raise UnsafeUrlError("URL contains invalid control characters")
    parsed = urllib.parse.urlparse(url)
    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https"):
        raise UnsafeUrlError(f"{url!r} is not an http(s) URL")
    host = parsed.hostname
    if not host:
        raise UnsafeUrlError(f"{url!r} is missing a host")
    if parsed.username or parsed.password:
        raise UnsafeUrlError("URLs with embedded credentials are not allowed")
    try:
        port = parsed.port or (443 if scheme == "https" else 80)
    except ValueError as exc:
        raise UnsafeUrlError(f"invalid port in URL: {exc}") from exc
    if not allow_all_ports and allowed_ports is not None and port not in allowed_ports:
        raise UnsafeUrlError(f"port {port} is not allowed (only {sorted(allowed_ports)})")

    # If the host is an IP literal, validate it directly before DNS lookup too.
    try:
        _check_ip(host)
    except ValueError as exc:
        if isinstance(exc, UnsafeUrlError):
            raise
        # Not an IP literal — resolve via DNS below.

    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (OSError, ValueError, UnicodeError) as exc:
        raise UnsafeUrlError(f"could not resolve host {host!r}: {exc}") from exc
    if not infos:
        raise UnsafeUrlError(f"host {host!r} did not resolve to any address")

    resolved: list[tuple[int, str]] = []
    seen: set[tuple[int, str]] = set()
    for info in infos:
        family = info[0]
        raw_ip = str(info[4][0])
        _check_ip(raw_ip)
        key = (family, raw_ip)
        if key not in seen:
            seen.add(key)
            resolved.append(key)
    return parsed, port, resolved


def _default_ssl_context() -> ssl.SSLContext:
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except Exception:  # noqa: BLE001
        return ssl.create_default_context()


class _PinnedHTTPConnection(http.client.HTTPConnection):
    """HTTPConnection that dials an already-validated IP address."""

    def __init__(self, pinned_ip: str, family: int, host: str, port: int, timeout: float) -> None:
        super().__init__(host, port=port, timeout=timeout)
        self._pinned_ip = pinned_ip
        self._family = family

    def connect(self) -> None:
        self.sock = socket.create_connection((self._pinned_ip, self.port), self.timeout)


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    """HTTPSConnection that dials an already-validated IP while keeping SNI/cert validation for host."""

    def __init__(
        self,
        pinned_ip: str,
        family: int,
        host: str,
        port: int,
        timeout: float,
        context: ssl.SSLContext,
    ) -> None:
        super().__init__(host, port=port, timeout=timeout, context=context)
        self._pinned_ip = pinned_ip
        self._family = family

    def connect(self) -> None:
        raw = socket.create_connection((self._pinned_ip, self.port), self.timeout)
        self.sock = self._context.wrap_socket(raw, server_hostname=self.host)


def _connect_pinned(
    scheme: str,
    host: str,
    port: int,
    resolved: list[tuple[int, str]],
    timeout: float,
    ssl_context: ssl.SSLContext | None,
) -> http.client.HTTPConnection:
    last_exc: OSError | None = None
    ctx = ssl_context if ssl_context is not None else (_default_ssl_context() if scheme == "https" else None)
    for family, ip_str in resolved:
        if scheme == "https":
            assert ctx is not None
            conn: http.client.HTTPConnection = _PinnedHTTPSConnection(ip_str, family, host, port, timeout, ctx)
        else:
            conn = _PinnedHTTPConnection(ip_str, family, host, port, timeout)
        try:
            conn.connect()
            return conn
        except OSError as exc:
            last_exc = exc
            try:
                conn.close()
            except OSError:
                pass
    assert last_exc is not None
    raise last_exc


def fetch_url_safe(
    url: str,
    *,
    headers: dict[str, str] | None = None,
    timeout: float = 30.0,
    max_bytes: int = 50 * 1024 * 1024,
    max_redirects: int = DEFAULT_MAX_REDIRECTS,
    allowed_ports: frozenset[int] | None = DEFAULT_ALLOWED_PORTS,
    allow_all_ports: bool = False,
    ssl_context: ssl.SSLContext | None = None,
) -> FetchResult:
    """Fetch an http(s) URL safely, validating initial URL and every redirect hop against SSRF.

    Raises ``UnsafeUrlError`` if any hop violates scheme, port, or public-IP rules,
    or exceeds ``max_redirects``.
    """
    current = url
    req_headers = dict(headers or {})
    for hop in range(max_redirects + 1):
        parsed, port, resolved = validate_public_url(
            current, allowed_ports=allowed_ports, allow_all_ports=allow_all_ports
        )
        scheme = parsed.scheme.lower()
        host = parsed.hostname or ""
        path = parsed.path or "/"
        if parsed.query:
            path = f"{path}?{parsed.query}"

        conn = _connect_pinned(scheme, host, port, resolved, timeout, ssl_context)
        try:
            send_headers = dict(req_headers)
            if not any(k.lower() == "host" for k in send_headers):
                default_port = 443 if scheme == "https" else 80
                host_hdr = f"[{host}]" if ":" in host else host
                send_headers["Host"] = host_hdr if port == default_port else f"{host_hdr}:{port}"
            conn.request("GET", path, headers=send_headers)
            resp = conn.getresponse()
            status = resp.status
            if status in _REDIRECT_STATUSES:
                loc = resp.getheader("Location")
                resp.read(1024)
                if not loc:
                    raise UnsafeUrlError(f"HTTP {status} redirect missing Location header")
                if hop >= max_redirects:
                    raise UnsafeUrlError(f"too many redirects (>{max_redirects})")
                current = urllib.parse.urljoin(current, loc)
                continue
            body = resp.read(max_bytes)
            ctype = resp.headers.get_content_type()
            return FetchResult(
                status=status,
                url=current,
                content_type=ctype,
                headers=resp.headers,
                body=body,
            )
        finally:
            conn.close()
    raise UnsafeUrlError(f"too many redirects (>{max_redirects})")

"""Finding a self-hosted server: GET <origin>/.well-known/vixi.json. The rules are the ones in packages/client/src/server.ts."""

from __future__ import annotations

import ipaddress
import json
import re
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

import httpx

from hermes_node.control import is_private_address

MAX_DISCOVERY_BYTES = 16_384
OFFICIAL_DOMAIN = "tavix.dev"
_HOST = re.compile(r"[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)*")


class ServerError(Exception):
    """This server is not used; the message says why. Nothing but the discovery request was sent."""


@dataclass(frozen=True)
class Server:
    api_url: str
    edge_url: str  # http(s)
    other_hosts: tuple[str, ...]  # neither the typed host nor under it: used only after an explicit yes
    insecure: bool


def _parse(raw: str) -> tuple[str, str, str, str]:
    """(scheme, hostname, host[:port], path) of a plain absolute address, or ValueError."""
    if len(raw) > 300 or not raw.isascii() or not re.fullmatch(r"(?i)(https?|wss?)://[a-z0-9._:\[\]-]+(/[A-Za-z0-9._~/-]*)?", raw):
        raise ValueError(raw)
    u = urlsplit(raw)
    host, port = (u.hostname or "").lower(), u.port
    if ":" in host:
        ipaddress.IPv6Address(host)
    elif not _HOST.fullmatch(host):
        raise ValueError(raw)
    elif re.fullmatch(r"\d+|0x[0-9a-f]*", host.rsplit(".", 1)[-1]):
        ipaddress.IPv4Address(host)  # odd number forms are refused
    if port == 0 or any(s in (".", "..") for s in u.path.split("/")):
        raise ValueError(raw)
    scheme = u.scheme.lower()
    shown = f"[{host}]" if ":" in host else host
    default = 443 if scheme in ("https", "wss") else 80
    return scheme, host, shown if port in (None, default) else f"{shown}:{port}", u.path.rstrip("/")


def _loopback(host: str) -> bool:
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return host == "localhost" or host.endswith(".localhost")


def _local(host: str) -> bool:
    return _loopback(host) or is_private_address(host)


def _under(host: str, base: str) -> bool:
    return host == base or (("." in base or base == "localhost") and not _is_ip(base) and host.endswith(f".{base}"))


def _is_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False


def _official(host: str) -> bool:
    return host == OFFICIAL_DOMAIN or host.endswith(f".{OFFICIAL_DOMAIN}")


def parse_origin(typed: str) -> str:
    s = typed.strip()
    try:
        if "://" in s:
            scheme, host, shown, _ = _parse(s)
        else:
            scheme, host, shown, _ = _parse(f"https://{s}")
            if _local(host):
                scheme, host, shown, _ = _parse(f"http://{s}")
    except ValueError:
        raise ServerError(f"{typed!r} is not a server address (use something like https://vixi.example.com)") from None
    if scheme not in ("https", "http"):
        raise ServerError("the server address must start with https://")
    if _official(host):
        raise ServerError("that address belongs to Vixi Cloud: leave out --server")
    if scheme == "http" and not _local(host):
        raise ServerError("this server needs https:// (plain http:// only for this computer and private network addresses)")
    return f"{scheme}://{shown}"


def validate(doc: Any, origin: str) -> Server:
    base_scheme, base, _, _ = _parse(origin)
    if not isinstance(doc, dict) or doc.get("service") != "vixi" or doc.get("edition") not in ("cloud", "self-hosted"):
        raise ServerError(f"there is no Vixi server at {origin}")
    other: list[str] = []
    insecure = base_scheme == "http"

    def endpoint(key: str, schemes: tuple[str, ...]) -> str:
        nonlocal insecure
        bad = ServerError(f"{origin} gave an {key} that is not safe to use")
        try:
            scheme, host, shown, path = _parse(doc.get(key) if isinstance(doc.get(key), str) else "")
        except ValueError:
            raise bad from None
        plain = scheme in ("http", "ws")
        if (
            scheme not in schemes
            or (plain and (base_scheme == "https" or not _local(host)))
            or (_loopback(host) and not _loopback(base))
            or (is_private_address(host) and not _local(base))
            or _official(host)
        ):
            raise bad
        if not _under(host, base) and shown not in other:
            other.append(shown)
        insecure = insecure or plain
        return f"{'http' if plain else 'https'}://{shown}{path}"

    api = endpoint("apiUrl", ("https", "http"))
    edge = endpoint("edgeUrl", ("wss", "ws", "https", "http"))
    endpoint("webUrl", ("https", "http"))
    return Server(api, edge, tuple(other), insecure)


async def discover(origin: str, transport: httpx.AsyncBaseTransport | None = None) -> Server:
    """No cookies, no tokens, no redirects, 10 s, at most 16 KB."""
    body = b""
    try:
        async with httpx.AsyncClient(transport=transport, timeout=10.0, follow_redirects=False) as http:
            async with http.stream("GET", f"{origin}/.well-known/vixi.json", headers={"accept": "application/json"}) as r:
                if r.is_redirect or 300 <= r.status_code < 400:
                    raise ServerError(f"{origin} forwards to another address: use the final address instead")
                if r.status_code != 200:
                    raise ServerError(f"there is no Vixi server at {origin} (HTTP {r.status_code})")
                async for chunk in r.aiter_bytes():
                    body += chunk
                    if len(body) > MAX_DISCOVERY_BYTES:
                        raise ServerError(f"there is no Vixi server at {origin}")
    except httpx.HTTPError as e:
        raise ServerError(f"can't reach {origin} ({type(e).__name__})") from None
    try:
        doc = json.loads(body)
    except ValueError:
        raise ServerError(f"there is no Vixi server at {origin}") from None
    return validate(doc, origin)

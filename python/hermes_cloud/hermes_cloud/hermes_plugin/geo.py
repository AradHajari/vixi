"""OpenStreetMap requests through the control plane (docs/INTEGRATIONS.md §4 "Fair use").

Nominatim allows at most 1 request/s per application, and the OSRM / FOSSGIS / Overpass public servers are fair-use. A
per-process throttle (shopping._get_json) cannot keep that promise once every user container calls them from the same
server IP, so in the cloud every OSM call goes to control's ``POST /internal/instance/geo/fetch`` over the agent socket
(time_proxy forwards ``/geo/fetch``). Control holds one shared Redis rate limit per upstream, one shared cache, a per-user
daily cap and the upstream base URLs (switching to a self-hosted OSRM or Nominatim is one control env change).

Fallback: with no agent socket (tests, laptop scripts) or ``VIXI_GEO_DIRECT=1``, or when an older control answers 404,
the original direct call (with its own 1 req/s throttle) is used. Stdlib only.
"""
from __future__ import annotations

import json
import os
import urllib.error
from typing import Any, Callable
from urllib.parse import urlsplit

from . import shopping as sh

ROUTE = "/geo/fetch"
_missing = [False]  # control without the geo route: stop asking for this process' lifetime


def services() -> dict[str, str]:
    """service name -> the base URL this process would call directly (shopping's env-configurable endpoints)."""
    out = {"nominatim": sh.NOMINATIM, "overpass": sh.OVERPASS, "osrm-table": sh.OSRM_TABLE}
    out.update({f"osrm-{k}": v for k, v in sh.OSRM.items()})
    return out


def split(url: str) -> tuple[str, str, str] | None:
    """(service, path below the base, query) for a URL under one of the known bases, else None."""
    for name, base in sorted(services().items(), key=lambda kv: -len(kv[1])):
        b = base.rstrip("/")
        if url == b or url.startswith(b + "/") or url.startswith(b + "?"):
            rest = url[len(b):]
            parts = urlsplit("http://x" + (rest if rest.startswith(("/", "?")) else "/" + rest))
            return name, parts.path.lstrip("/"), parts.query
    return None


def via_control() -> bool:
    if os.environ.get("VIXI_GEO_DIRECT") == "1" or _missing[0]:
        return False
    try:
        from . import client  # noqa: PLC0415
        return os.path.exists(client.socket_path())
    except Exception:  # noqa: BLE001
        return False


def fetch(url: str, data: bytes | None, direct: Callable[..., Any], nominatim: bool) -> Any:
    target = split(url) if via_control() else None
    if target is None:
        return direct(url, data=data, nominatim=nominatim)
    service, path, query = target
    from . import client  # noqa: PLC0415
    body: dict[str, Any] = {"service": service, "path": path, "query": query,
                            "lang": os.environ.get("VIXI_LOCALE", "en")[:20]}
    if data is not None:
        body["data"] = data.decode("utf-8", "replace")
    try:
        status, payload = client.call("POST", ROUTE, body, timeout=sh.HTTP_TIMEOUT_S + 10)
    except Exception:  # noqa: BLE001 - agent gone: the direct path still answers
        return direct(url, data=data, nominatim=nominatim)
    if status == 404:  # control predates the geo route
        _missing[0] = True
        return direct(url, data=data, nominatim=nominatim)
    if status != 200 or not isinstance(payload, dict) or "data" not in payload:
        msg = (payload or {}).get("error", {}).get("message") if isinstance(payload, dict) else None
        raise urllib.error.URLError(msg or f"map service unavailable ({status})")
    out = payload["data"]
    return json.loads(out) if isinstance(out, str) else out


def install() -> None:
    """Route shopping's OSM calls (used by maps, weather and shopping) through control. Idempotent."""
    cur = sh._get_json
    if getattr(cur, "_vixi_geo", False):
        return
    direct = cur

    def _get_json(url: str, *, data: bytes | None = None, nominatim: bool = False) -> Any:
        return fetch(url, data, direct, nominatim)
    _get_json._vixi_geo = True  # type: ignore[attr-defined]
    _get_json._direct = direct  # type: ignore[attr-defined]
    sh._get_json = _get_json

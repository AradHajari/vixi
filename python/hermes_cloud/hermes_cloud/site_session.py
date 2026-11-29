"""Per-site browser sessions (QA-160): the cookies a user's own sign-in left in the cloud browser, kept so Vixi stays signed in
after the chat's browser closes or the instance restarts. Pure helpers; the CDP calls live in browser_view.py and the
encrypted storage is control's vault (service ``browser_session``, one item per site, never shown in chat)."""
from __future__ import annotations

import re
from typing import Any
from urllib.parse import urlsplit

MAX_COOKIES = 150
MAX_VALUE = 4096
_SECOND_LEVEL = {"co", "com", "org", "net", "gov", "ac", "edu"}
_HOST = re.compile(r"^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$")
_FIELDS = ("name", "value", "domain", "path", "expires", "httpOnly", "secure", "sameSite")


def host_of(url_or_host: str) -> str:
    s = str(url_or_host or "").strip().lower()
    if "://" in s:
        s = urlsplit(s).hostname or ""
    s = s.split("/")[0].split(":")[0].strip(".")
    return s if _HOST.fullmatch(s) and "." in s else ""


def site_key(host: str) -> str:
    """The site a host belongs to (www.instacart.com and auth.instacart.com -> instacart.com; shop.example.co.uk -> example.co.uk)."""
    h = host_of(host)
    parts = h.split(".")
    if len(parts) <= 2:
        return h
    keep = 3 if len(parts[-1]) == 2 and parts[-2] in _SECOND_LEVEL else 2
    return ".".join(parts[-keep:])


def in_scope(site: str, cookie: dict[str, Any]) -> bool:
    """Does this cookie belong to ``site`` (and only to it)? Cookies of any other site, SSO providers included, never match."""
    d = str(cookie.get("domain") or "").lower().lstrip(".")
    return bool(d) and site_key(d) == site_key(site)


def pick(site: str, cookies: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The storable cookies for ``site``: in scope, well-formed, bounded."""
    out: list[dict[str, Any]] = []
    for c in cookies:
        if not isinstance(c, dict) or not in_scope(site, c) or not c.get("name"):
            continue
        if len(str(c.get("value", ""))) > MAX_VALUE:
            continue
        out.append({k: c[k] for k in _FIELDS if k in c})
        if len(out) >= MAX_COOKIES:
            break
    return out


def for_restore(site: str, cookies: Any) -> list[dict[str, Any]]:
    """Cookies from the store, re-checked against ``site`` before they are set (a tampered item cannot plant another site's)."""
    if not isinstance(cookies, list):
        return []
    now = __import__("time").time()
    out = []
    for c in pick(site, cookies):
        exp = c.get("expires")
        if isinstance(exp, (int, float)) and exp > 0 and exp < now:
            continue   # expired while the browser was closed
        if isinstance(exp, (int, float)) and exp <= 0:
            c = {k: v for k, v in c.items() if k != "expires"}   # a session cookie
        out.append(c)
    return out

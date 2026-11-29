"""A page web_extract could not read gets the next route in its result, not a dead end (owner PDF p1, item S10).

Retail and travel sites (bestbuy.ca, many others) sit behind bot protection that refuses a plain HTTP fetch (bestbuy.ca
answers 403 to anything without a real browser's TLS and headers, measured 2026-11-19), so web_extract comes back
"Failed" and the agent used to drop the store. The cloud browser is a real Chromium and the user's own browser is their
real Chrome, so both usually get through. This ``transform_tool_result`` adds one ``fallback`` line to every failed or
empty page of a web_extract result (and to a whole-call failure) naming those routes. Pages the website policy or the
private-network filter refused are left alone: those must not be retried another way.

Stdlib only.
"""
from __future__ import annotations

import json
from typing import Any
from urllib.parse import urlparse

from . import site_block

#: Errors that are a refusal by Vixi itself (policy, SSRF, secret URLs): never route around them.
_REFUSED = ("blocked_by_policy", "private or internal network", "Website policy", "secret", "credential")

FALLBACK = ("This site refused a plain fetch (online stores and travel sites often block non-browser requests). Do not "
            "drop it or guess its prices: open the same URL in the cloud browser (browser_exec: new_tab(url), "
            "wait_for_load(), then read the text), a real browser that usually gets through; if the user's own browser "
            "is online and their account or region matters, user_browser_open it there. If the browser is refused too, "
            "say so in one line, offer to open it in THEIR Chrome (user_browser_open if their browser is online, else "
            "connectors(action=\"connect\", id=\"chrome\") shows the Connect button) and use the other sources.")


_DESKTOP_FALLBACK = ("This site refused a plain fetch (online stores and travel sites often block non-browser requests). Do not "
                     "drop it or guess its prices: open the same URL in the user's own browser (user_browser_open if it is "
                     "online, else the Vixi Chrome window with browser: \"vixi-chrome\"). If neither is connected, say so in "
                     "one line, offer connectors(action=\"connect\", id=\"chrome\") (shows the Connect button) and use "
                     "the other sources.")


def _fallback() -> str:
    """The cloud browser does not exist on a computer (chat_daemon.DESKTOP_UNAVAILABLE): no route through it there."""
    from . import chat_daemon
    return _DESKTOP_FALLBACK if chat_daemon.on_desktop() else FALLBACK


def _refused(err: Any, page: dict[str, Any]) -> bool:
    if page.get("blocked_by_policy"):
        return True
    text = str(err or "")
    return any(r in text for r in _REFUSED)


def transform_tool_result(tool_name: str = "", result: Any = None, **_: Any) -> str | None:
    # A failed or empty page gets the browser route; a page that IS a bot-protection page (HTTP 200 "Access Denied",
    # a Cloudflare challenge...) gets the hand-off to the user's own Chrome (site_block).
    if tool_name != "web_extract" or not isinstance(result, str) or not result:
        return None
    try:
        data = json.loads(result)
    except ValueError:
        return None
    if not isinstance(data, dict):
        return None
    changed = False
    pages = data.get("results")
    if isinstance(pages, list):
        for p in pages:
            if not isinstance(p, dict) or not p.get("url"):
                continue
            err = p.get("error")
            vendor = None if err else site_block.check_result_page(p)
            if vendor and "fallback" not in p:
                p["blocked"] = vendor
                p["fallback"] = site_block.handoff_line(vendor, urlparse(str(p["url"])).hostname or "")
                changed = True
                continue
            if (err or not str(p.get("content") or "").strip()) and not _refused(err, p) and "fallback" not in p:
                p["fallback"] = _fallback()
                changed = True
    elif data.get("success") is False and data.get("error") and not _refused(data.get("error"), data) and "fallback" not in data:
        data["fallback"] = _fallback()
        changed = True
    return json.dumps(data, ensure_ascii=False) if changed else None

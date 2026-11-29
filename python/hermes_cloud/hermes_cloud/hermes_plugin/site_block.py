"""One detector for "the site refused us" pages (S10), shared by web_extract's fallback and shop_check.

Retail sites (bestbuy.ca behind Akamai, many Cloudflare / DataDome / PerimeterX / Imperva shops) answer a datacenter visitor
with an "Access Denied" or challenge page instead of the store, sometimes with HTTP 200. The cloud browser has its own probe
for the same pages (``browser_view.PAGE_STATE_JS`` ``blocked``); this module is the same rules for text a tool already
holds. No evasion lives here: it only recognises the page so the agent can say so and hand the site to the user's own Chrome.

A page is a block page only when its title or a short body says so: a long article or product page that merely contains
the word "denied" or "captcha" (a footer link, a help text) is never one. Stdlib only.
"""
from __future__ import annotations

import re
from typing import Any

#: Longest visible text a refusal page has; real pages are much longer, so the generic rules never fire on them.
SHORT_TEXT = 1500
HEAD = 3000

_AKAMAI = re.compile(r"reference\s*#\s*\d+\.[0-9a-f.]+|errors\.edgesuite\.net|edgesuite\.net", re.I)
_TITLE_DENIED = re.compile(r"^\s*(?:access denied|403 forbidden|forbidden|error 403|blocked)\s*$", re.I)
_CLOUDFLARE_TITLE = re.compile(r"^\s*(?:just a moment\.\.\.|attention required! \| cloudflare|checking your browser)\s*$", re.I)
_CLOUDFLARE_TEXT = re.compile(r"cloudflare ray id|checking your browser before accessing|performance (?:&|and) security by cloudflare|"
                              r"enable javascript and cookies to continue", re.I)
_DATADOME = re.compile(r"captcha-delivery\.com|datadome", re.I)
_PERIMETERX = re.compile(r"px-captcha|press\s*(?:&amp;|&)?\s*(?:and\s*)?hold|access to this page has been denied", re.I)
_IMPERVA = re.compile(r"pardon our interruption|request unsuccessful\.\s*incapsula|incapsula incident", re.I)
_CHALLENGE = re.compile(r"captcha|are you a (?:human|robot)|verify (?:that )?you(?:'re| are) (?:a )?human|robot or human|"
                        r"unusual traffic from your computer network|automated (?:access|queries|requests)|"
                        r"please verify you are a human|human verification|security check", re.I)

#: vendor id -> label the agent says
VENDORS = {"akamai": "Akamai", "cloudflare": "Cloudflare", "datadome": "DataDome", "perimeterx": "PerimeterX",
           "imperva": "Imperva", "captcha": "a human check (captcha)", "refused": "an access check"}


def classify(status: int | None = None, title: str = "", text: str = "") -> str | None:
    """The vendor id of a block page (see VENDORS), or None for a normal page. ``text`` is the page's visible text or
    markdown; only its first few KB count. ``status``: the HTTP status when the caller has one (403 makes the generic
    short-page rule apply)."""
    title = (title or "").strip()
    body = (text or "").strip()
    head = body[:HEAD]
    short = len(body) <= SHORT_TEXT
    first = body.lstrip("# \t\r\n")[:80].split("\n", 1)[0].strip()   # a markdown extract starts with the title as a heading
    t = title or first
    if _TITLE_DENIED.match(t) or (status == 403 and short):
        if _AKAMAI.search(head):
            return "akamai"
        if _CLOUDFLARE_TEXT.search(head):
            return "cloudflare"
        if short and (_TITLE_DENIED.match(t) or status == 403):
            return "refused"
    if _CLOUDFLARE_TITLE.match(t) or (short and _CLOUDFLARE_TEXT.search(head)):
        return "cloudflare"
    if _DATADOME.search(head) and short:
        return "datadome"
    if _PERIMETERX.search(t) or (short and _PERIMETERX.search(head)):
        return "perimeterx"
    if _IMPERVA.search(t) or _IMPERVA.search(head if short else head[:400]):
        return "imperva"
    if _AKAMAI.search(head) and re.search(r"access denied|don't have permission to access", head, re.I) and short:
        return "akamai"
    if short and (_CHALLENGE.search(t) or _CHALLENGE.search(head)):
        return "captcha"
    return None


def label(vendor: str) -> str:
    return VENDORS.get(vendor, "bot protection")


def handoff_line(vendor: str, host: str = "", online: bool | None = None) -> str:
    """What the agent is told to do about a block page it was handed instead of the store's content."""
    who = f"{host} " if host else "This site "
    return (f"{who}refused this visit ({label(vendor)} bot protection: a page for a datacenter visitor, not the store's "
            "own content). Nothing on it is the store's price, stock or text: never quote or guess from it, and do not "
            "retry it or work around it. Tell the user plainly in one line that the site blocks Vixi's cloud browser, and "
            "offer to open it in THEIR Chrome (the connected Vixi extension, which usually gets through): "
            "user_browser_open(url) when their browser is online, else connectors(action=\"connect\", id=\"chrome\") shows "
            "the Connect / Reconnect button. Meanwhile use other sources.")


def check_result_page(page: dict[str, Any]) -> str | None:
    """classify() for one web_extract result row (``title``, ``content``, ``error``)."""
    return classify(None, str(page.get("title") or ""), str(page.get("content") or ""))

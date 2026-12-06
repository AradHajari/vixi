"""The classic CLI's brand: the banner wordmark and mark, and the built-in skins' branding.

Upstream's terminal look (colours, layout) stays; the words and the art change. The art is shared with
the terminal UI bundle: vixi/brand/terminal.json (vixi/brand/tools/terminal_art.py).
"""

from __future__ import annotations

import json
from collections.abc import Callable
from functools import wraps
from pathlib import Path
from typing import Any

from vixi.backend.brand import MAKER, rebrand_value

_ART = json.loads((Path(__file__).resolve().parents[1] / "brand" / "terminal.json").read_text(encoding="utf-8"))


def _rich_art(lines: list[str], styles: tuple[str, ...]) -> str:
    return "\n".join(f"[{style}]{line}[/]" for style, line in zip(styles, lines, strict=True))


# Same ANSI Shadow face and gold ramp as upstream's HERMES_AGENT_LOGO.
VIXI_LOGO = _rich_art(_ART["wordmark"], ("bold #FFD700",) * 2 + ("#FFBF00",) * 2 + ("#CD7F32",) * 2)
# The Vixi mark in the box and row colours of upstream's HERMES_CADUCEUS.
VIXI_MARK = _rich_art(_ART["mark"], ("#CD7F32",) * 2 + ("#FFBF00",) * 2 + ("#FFD700",) * 2 + ("#FFBF00",) * 2
                      + ("#CD7F32",) * 2 + ("#B8860B",) * 5)

BANNER_MAKER = MAKER

# Where the banner's version tag links. Local tags are upstream's release tags, which Vixi's repository
# does not carry, so the link opens the release list rather than a per-tag page that would not exist.
RELEASES_URL = "https://github.com/AradHajari/vixi/releases"


def vixi_release_link(get_latest_release_tag: Callable[..., Any]) -> Callable[..., Any]:
    """Wrap ``banner.get_latest_release_tag`` (``(tag, url)`` or None): same tag text, Vixi's releases."""

    @wraps(get_latest_release_tag)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        release = get_latest_release_tag(*args, **kwargs)
        return (release[0], RELEASES_URL) if release else release

    return wrapper

# Skin fields that are prose. Colours, glyphs and art are left alone.
_SKIN_TEXT_FIELDS = ("description", "branding")


def brand_skins(skins: dict[str, dict[str, Any]]) -> None:
    """Rebrand the built-in skins in place: the Hermes-named ones become Vixi (persona skins such as Ares
    carry no product name and are unchanged)."""
    for skin in skins.values():
        for key in _SKIN_TEXT_FIELDS:
            if key in skin:
                skin[key] = rebrand_value(skin[key])

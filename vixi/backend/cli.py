"""The classic CLI's brand: the banner wordmark and the built-in skins' branding.

Upstream's terminal look (colours, caduceus hero art, layout) stays; only the words change.
"""

from __future__ import annotations

from collections.abc import Callable
from functools import wraps
from typing import Any

from vixi.backend.brand import MAKER, rebrand_value

# Same ANSI Shadow face and gold ramp as upstream's HERMES_AGENT_LOGO.
VIXI_LOGO = """[bold #FFD700]██╗   ██╗██╗██╗  ██╗██╗[/]
[bold #FFD700]██║   ██║██║╚██╗██╔╝██║[/]
[#FFBF00]██║   ██║██║ ╚███╔╝ ██║[/]
[#FFBF00]╚██╗ ██╔╝██║ ██╔██╗ ██║[/]
[#CD7F32] ╚████╔╝ ██║██╔╝ ██╗██║[/]
[#CD7F32]  ╚═══╝  ╚═╝╚═╝  ╚═╝╚═╝[/]"""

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

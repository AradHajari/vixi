"""The classic CLI's brand: the banner wordmark and the built-in skins' branding.

Upstream's terminal look (colours, caduceus hero art, layout) stays; only the words change.
"""

from __future__ import annotations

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

# Skin fields that are prose. Colours, glyphs and art are left alone.
_SKIN_TEXT_FIELDS = ("description", "branding")


def brand_skins(skins: dict[str, dict[str, Any]]) -> None:
    """Rebrand the built-in skins in place: the Hermes-named ones become Vixi (persona skins such as Ares
    carry no product name and are unchanged)."""
    for skin in skins.values():
        for key in _SKIN_TEXT_FIELDS:
            if key in skin:
                skin[key] = rebrand_value(skin[key])

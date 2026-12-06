"""The agent's identity: who the model says it is.

Upstream's identity text is a behaviour spec led by one name/maker sentence. Vixi keeps the spec verbatim and
swaps only that sentence, deriving from upstream's live constant so an upstream rewording of the spec carries
over on merge. If upstream changes the lead sentence itself, :func:`vixi_identity` raises at import, so the
brand never silently lapses.
"""

from __future__ import annotations

from vixi.backend.brand import MAKER, PRODUCT

UPSTREAM_IDENTITY_LEAD = "You are Hermes Agent, built by Nous Research."
VIXI_IDENTITY_LEAD = f"You are {PRODUCT}, built by {MAKER}."


def vixi_identity(upstream_text: str) -> str:
    """Upstream's identity text (DEFAULT_AGENT_IDENTITY / DEFAULT_SOUL_MD) with the Vixi lead sentence."""
    if not upstream_text.startswith(UPSTREAM_IDENTITY_LEAD):
        raise ValueError(
            "vixi identity: upstream's identity no longer starts with "
            f"{UPSTREAM_IDENTITY_LEAD!r}; update vixi/backend/identity.py")
    return VIXI_IDENTITY_LEAD + upstream_text[len(UPSTREAM_IDENTITY_LEAD):]


def brand_default_soul(upstream_default: str, legacy: tuple[str, ...]) -> tuple[str, tuple[str, ...]]:
    """The SOUL.md seed and the set of auto-seeded texts safe to upgrade in place.

    Upstream's own default (and its ASCII-dashed install.ps1 variant) joins the legacy set: a home first run
    under Hermes holds that untouched seed, and upgrading it to the Vixi text is the same zero-user-intent
    upgrade upstream does for its older seeds. A SOUL.md the user edited never matches, so it is never touched.
    """
    upstream_seeds = (upstream_default, upstream_default.replace("—", "--"))
    return vixi_identity(upstream_default), (*legacy, *(s for s in upstream_seeds if s not in legacy))

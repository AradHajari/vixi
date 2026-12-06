"""Upstream Nous surfaces Vixi turns off or serves itself, for the Python side: the counterpart of
``VIXI_SWITCHES`` in ``vixi/desktop/services.ts`` (same names and values; ``vixi/desktop/services.test.mjs``
keeps the two in step).

``False`` keeps the surface off. ``"vixi"`` keeps it on, backed by Vixi's own service in upstream's
slot (same client, Vixi's endpoint and copy). ``True`` restores upstream's Nous service. Each is checked
where the surface runs, so one can be changed here. Upstream's own tests run with every switch ``True``
(``tests/conftest.py`` ``_upstream_nous_defaults``); ``tests/vixi_nous_off`` covers Vixi's values.
"""

from __future__ import annotations

from typing import Literal

Switch = bool | Literal["vixi"]

SWITCHES: dict[str, Switch] = {
    "nousBilling": False,
    "nousCloud": False,
    "nousFreeTier": False,
    "nousConnectors": False,
    "nousDiagnosticsUpload": "vixi",
    "nousTelemetry": "vixi",
    "nousTelegramSetup": "vixi",
    "nousGeminiAccount": False,
    "nousPortal": False,
}


def nous_service_on(name: str) -> bool:
    """True when the named surface runs Nous's own service (KeyError for an unknown name: a typo must not read as off)."""
    return SWITCHES[name] is True


def vixi_service_on(name: str) -> bool:
    """True when the named surface is on and served by Vixi (KeyError for an unknown name)."""
    return SWITCHES[name] == "vixi"

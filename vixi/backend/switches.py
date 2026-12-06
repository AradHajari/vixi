"""Upstream Nous surfaces Vixi turns off, for the Python side: the counterpart of ``VIXI_SWITCHES`` in
``vixi/desktop/services.ts`` (same names; ``vixi/desktop/services.test.mjs`` keeps the two in step).

``False`` keeps the surface off. Each is checked where the surface runs, so one can be reopened here.
Upstream's own tests run with every switch on (``tests/conftest.py`` ``_upstream_nous_defaults``);
``tests/vixi_nous_off`` covers Vixi's values.
"""

from __future__ import annotations

SWITCHES: dict[str, bool] = {
    "nousBilling": False,
    "nousCloud": False,
    "nousFreeTier": False,
    "nousConnectors": False,
    "nousDiagnosticsUpload": False,
    "nousTelemetry": False,
    "nousTelegramSetup": False,
    "nousGeminiAccount": False,
    "nousPortal": False,
}


def nous_service_on(name: str) -> bool:
    """True when the named Nous surface is on (KeyError for an unknown name: a typo must not read as off)."""
    return bool(SWITCHES[name])

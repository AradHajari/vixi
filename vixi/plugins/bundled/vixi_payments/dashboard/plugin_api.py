"""Routes for the desktop Payments page: ``/api/plugins/vixi-payments/...``.

* ``GET /overview``: limits, this month's spend against each, and the latest purchases;
* ``PUT /limits``: the user's own edit of the spending limits (written to the plugin's settings,
  the values Settings → Plugins → Vixi Payments shows). Live payments are not switched here.

The dashboard imports this file on its own, so the package beside it is loaded here under a private
module name. The routes run in the dashboard's (the profile's) Hermes home, the same ledger file and
config the agent tools read.
"""

from __future__ import annotations

import importlib
import importlib.util
import sys
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, Body, Depends, HTTPException

_PKG_DIR = Path(__file__).resolve().parent.parent
_PKG_NAME = "vixi_payments_dashboard_pkg"
PLUGIN_ID = "vixi-payments"


def _package() -> Any:
    mod = sys.modules.get(_PKG_NAME)
    if mod is not None:
        return mod
    spec = importlib.util.spec_from_file_location(_PKG_NAME, _PKG_DIR / "__init__.py",
                                                  submodule_search_locations=[str(_PKG_DIR)])
    if spec is None or spec.loader is None:
        raise ImportError("vixi-payments package not found")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[_PKG_NAME] = mod
    try:
        spec.loader.exec_module(mod)
    except Exception:
        sys.modules.pop(_PKG_NAME, None)
        raise
    return mod


_pkg = _package()
_book = importlib.import_module(f"{_PKG_NAME}.book")
_mandate = importlib.import_module(f"{_PKG_NAME}.mandate")

def _plugins_config() -> dict[str, Any]:
    from hermes_cli.config import load_config_readonly

    plugins = (load_config_readonly() or {}).get("plugins")
    return plugins if isinstance(plugins, dict) else {}


def _require_enabled() -> None:
    """The dashboard mounts a bundled plugin's routes whether or not it is enabled; this page's data
    is served only while Vixi Payments is turned on for the profile (the page then says how to turn
    it on)."""
    plugins = _plugins_config()
    names = {PLUGIN_ID, "vixi_payments"}
    if not names & set(plugins.get("enabled") or []) or names & set(plugins.get("disabled") or []):
        raise HTTPException(status_code=404, detail="Vixi Payments is off for this profile.")


router = APIRouter(dependencies=[Depends(_require_enabled)])


def _settings() -> dict[str, Any]:
    entry = ((_plugins_config().get("entries") or {}).get(PLUGIN_ID)) or {}
    settings = entry.get("settings")
    return dict(settings) if isinstance(settings, dict) else {}


def _mandate_now(overrides: Optional[dict] = None) -> Any:
    values = {**_settings(), **(overrides or {})}
    return _mandate.Mandate.from_settings(lambda key, default=None: values.get(key, default))


def _save(values: dict[str, Any]) -> None:
    from hermes_cli.plugins_state import save_plugin_setting  # the one plugin-settings writer

    for key, value in values.items():
        save_plugin_setting(PLUGIN_ID, (key,), value)


@router.get("/overview")
def overview(limit: int = 100) -> dict[str, Any]:
    try:
        mandate = _mandate_now()
    except _mandate.MandateError as exc:
        raise HTTPException(status_code=409, detail=f"The spending settings are not valid: {exc}") from None
    return _book.overview(_pkg._ledger(), mandate, limit=max(1, min(int(limit), 500)))


@router.put("/limits")
def update_limits(body: Any = Body(...)) -> dict[str, Any]:
    try:
        currency = _mandate.currency_code(_settings().get("currency") or "USD")
        values = _book.validate_limits(body, currency)
        _mandate_now(values)  # the whole mandate must still parse
    except _mandate.MandateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    try:
        _save(values)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from None
    return overview()

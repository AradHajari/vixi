"""The Nous Portal provider in Vixi: not offered. The Vixi account takes its slot.

Upstream offers the Nous Portal first, as the recommended provider, on every surface that lists providers (the
``hermes model`` picker, the setup wizard and first-run quick setup, ``hermes auth add``, the desktop onboarding
and the dashboard's accounts tab). Vixi shows its own account there, in the same slot, with the same badge, and
does not list the Nous Portal anywhere as an extra provider. With ``nousPortal`` off (``vixi/backend/switches.py``):

- ``nous`` is unlisted (``providers.unlisted_provider_names``, upstream's gate for providers discovery must not
  offer), so every list built from ``listed_canonical_providers`` drops it; the vixi row already sits first
  (``picker_after: "^"``), which is where upstream's Nous row sits.
- The dashboard/desktop accounts list (``_build_oauth_catalog``) puts the vixi card where upstream's Nous card is.
- First-run quick setup's "Sign in to Nous Portal" choice becomes "Sign in to your Vixi account" and runs the
  vixi sign-in and model pick (``vixi_power_row``, ``run_vixi_flow``).

Resolution is untouched: a home that already uses the Nous Portal (``model.provider: nous`` or a Nous sign-in
in auth.json) keeps working, and its lists keep a Nous row after Vixi's so the user can still see and switch away
from it. Nothing is deleted from upstream.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator, Mapping, Sequence
from functools import wraps
from typing import Any, Callable

from vixi.backend.switches import nous_service_on

logger = logging.getLogger(__name__)

NOUS = "nous"
VIXI = "vixi"

# First-run quick setup: upstream's "portal" row (``hermes_cli/setup_quick.py`` ``_POWER_ROWS``), for Vixi.
VIXI_POWER_LABEL = "Sign in to your Vixi account — free plan included, paid plans for more models"


def offered() -> bool:
    """True when the Nous Portal is offered as a provider (the switch is on)."""
    return nous_service_on("nousPortal")


def nous_in_use() -> bool:
    """True when this home already uses the Nous Portal: it is the configured provider or has a Nous sign-in.

    Reads config.yaml and auth.json only (it runs on every picker build); any failure reads as not in use."""
    try:
        from hermes_cli.config import load_config

        model = load_config().get("model")
        if isinstance(model, dict) and str(model.get("provider") or "").strip().lower() == NOUS:
            return True
    except Exception:
        logger.debug("vixi: config read for the Nous Portal check failed", exc_info=True)
    try:
        from hermes_cli.auth import _load_auth_store, read_credential_pool

        if NOUS in ((_load_auth_store() or {}).get("providers") or {}) or read_credential_pool(NOUS):
            return True
    except Exception:
        logger.debug("vixi: auth read for the Nous Portal check failed", exc_info=True)
    return False


def hidden() -> bool:
    """True when lists must not show the Nous Portal."""
    return not offered() and not nous_in_use()


def without_nous(unlisted_provider_names: Callable[[], set[str]]) -> Callable[[], set[str]]:
    """Wrap ``providers.unlisted_provider_names``: ``nous`` is unlisted unless offered or already in use."""

    @wraps(unlisted_provider_names)
    def wrapper() -> set[str]:
        names = set(unlisted_provider_names())
        if hidden():
            names.add(NOUS)
        return names

    return wrapper


def into_nous_slot(rows: list[dict[str, Any]], key: str = "id") -> list[dict[str, Any]]:
    """The vixi row moved to where the Nous row is; the Nous row dropped (kept after Vixi's while in use)."""
    if offered():
        return rows
    ids = [r.get(key) for r in rows]
    if NOUS not in ids or VIXI not in ids:
        return [r for r in rows if r.get(key) != NOUS] if hidden() else rows
    vixi_row = rows[ids.index(VIXI)]
    out: list[dict[str, Any]] = []
    for row in rows:
        if row.get(key) == VIXI:
            continue
        if row.get(key) == NOUS:
            out.append(vixi_row)
            if not hidden():
                out.append(row)
            continue
        out.append(row)
    return out


NOUS_DOCTOR_LABEL = "Nous Portal auth"


def without_nous_doctor_row(login_row: Callable[..., bool]) -> Callable[..., bool]:
    """Wrap ``hermes_cli.doctor._login_row``: ``vixi doctor`` skips the Nous Portal sign-in row unless the Nous
    Portal is offered or this home already uses it (:func:`hidden`), like every provider list."""

    @wraps(login_row)
    def wrapper(label: str, *args: Any, **kwargs: Any) -> bool:
        if label == NOUS_DOCTOR_LABEL and hidden():
            return True
        return login_row(label, *args, **kwargs)

    return wrapper


def vixi_in_nous_slot(build: Callable[[], list[dict[str, Any]]]) -> Callable[[], list[dict[str, Any]]]:
    """Wrap a builder of provider rows keyed by ``id`` (the accounts list) with :func:`into_nous_slot`."""

    @wraps(build)
    def wrapper() -> list[dict[str, Any]]:
        return into_nous_slot(build())

    return wrapper


def run_vixi_flow(config: dict) -> None:
    """The vixi provider's setup: sign in to the Vixi account, then pick a model, as ``vixi model`` does."""
    from hermes_cli import main

    model_cfg = config.get("model")
    current = (model_cfg.get("default") if isinstance(model_cfg, dict) else model_cfg) or ""
    flow = main._PROVIDER_MODEL_FLOWS.get(VIXI) or main._profile_model_setup_flow(VIXI)
    if flow is None:
        main._model_flow_plugin_provider(config, VIXI, current)
        return
    flow(config, current, None)


class _PowerRows(Sequence):
    """Upstream's ``_POWER_ROWS``, read through the switch on every access (the "portal" row as Vixi's)."""

    def __init__(self, rows: tuple[tuple[str, str], ...]) -> None:
        self.upstream = rows

    def _rows(self) -> tuple[tuple[str, str], ...]:
        if offered():
            return self.upstream
        return tuple((key, VIXI_POWER_LABEL if key == "portal" else label) for key, label in self.upstream)

    def __getitem__(self, index):  # type: ignore[override]
        return self._rows()[index]

    def __len__(self) -> int:
        return len(self.upstream)


class _PowerFlows(Mapping):
    """Upstream's ``_POWER_FLOWS``, read through the switch: "portal" runs the Vixi sign-in."""

    def __init__(self, flows: dict[str, Callable[[dict], Any]]) -> None:
        self.upstream = flows

    def __getitem__(self, key: str) -> Callable[[dict], Any]:
        if key == "portal" and not offered():
            return run_vixi_flow
        return self.upstream[key]

    def __iter__(self) -> Iterator[str]:
        return iter(self.upstream)

    def __len__(self) -> int:
        return len(self.upstream)


def vixi_power_rows(rows: tuple[tuple[str, str], ...]) -> Sequence:
    """First-run quick setup's choices with the "portal" row (upstream's Nous Portal sign-in) as Vixi's."""
    return _PowerRows(rows)


def vixi_power_flows(flows: dict[str, Callable[[dict], Any]]) -> Mapping:
    """First-run quick setup's flows with "portal" running the Vixi sign-in."""
    return _PowerFlows(flows)

"""The Nous Portal row in Vixi: the Vixi account sits exactly where upstream offers the Nous Portal; Nous is offered
nowhere (vixi/backend/nous_portal.py). A home already using the Nous Portal keeps it working and listed.

"Upstream's order" is the same list with the switch on (upstream's behaviour, ``tests/conftest.py``) and the vixi
row taken out: upstream has no vixi row.
"""

from __future__ import annotations

import pytest

from vixi.backend import switches


@pytest.fixture
def nous_on(monkeypatch):
    monkeypatch.setitem(switches.SWITCHES, "nousPortal", True)


def _swapped(upstream: list[str]) -> list[str]:
    """Upstream's order with Vixi in Nous's slot."""
    return ["vixi" if slug == "nous" else slug for slug in upstream if slug != "vixi"]


def _upstream(build, monkeypatch) -> list[str]:
    with monkeypatch.context() as m:
        m.setitem(switches.SWITCHES, "nousPortal", True)
        return [slug for slug in build() if slug != "vixi"]


def _picker():
    from hermes_cli.main_provider_setup import _build_provider_picker_rows

    return [key for key, _label, _members in _build_provider_picker_rows({}, "", {}, {})[0]]


def _listed():
    from hermes_cli.models_catalog_static import listed_canonical_providers

    return [p.slug for p in listed_canonical_providers()]


def _catalog():
    from hermes_cli.provider_catalog import provider_catalog

    return [d.slug for d in provider_catalog()]


def _available():
    from hermes_cli.models import list_available_providers

    return [p["id"] for p in list_available_providers()]


def _accounts():
    from hermes_cli.web_routers.oauth import _build_oauth_catalog

    return [row["id"] for row in _build_oauth_catalog()]


LISTS = {"vixi model picker": _picker, "listed providers": _listed, "provider catalog": _catalog,
         "available providers": _available, "accounts tab": _accounts}


@pytest.mark.parametrize("build", LISTS.values(), ids=LISTS.keys())
def test_vixi_sits_exactly_in_nous_slot(build, monkeypatch):
    upstream = _upstream(build, monkeypatch)
    assert upstream[0] == "nous"  # upstream leads with the Nous Portal on every list
    offered = build()
    assert "nous" not in offered
    assert offered == _swapped(upstream)


def test_auth_add_does_not_name_nous(monkeypatch, capsys):
    from hermes_cli import auth_commands

    monkeypatch.setattr(auth_commands, "_ask", lambda *_a, **_k: "vixi")
    auth_commands._pick_provider()
    known = capsys.readouterr().out.split("Known providers:", 1)[1].splitlines()[0]
    names = [name.strip() for name in known.split(",")]
    assert "vixi" in names and "nous" not in names


def test_first_run_offers_the_vixi_sign_in_in_the_portal_slot(monkeypatch):
    from hermes_cli import setup_quick
    from vixi.backend import nous_portal

    rows = setup_quick.first_run_power_rows({})
    labels = dict(rows)
    assert labels["portal"] == nous_portal.VIXI_POWER_LABEL
    assert not any("Nous" in label for label in labels.values())
    assert setup_quick._POWER_FLOWS["portal"] is nous_portal.run_vixi_flow
    with monkeypatch.context() as m:
        m.setitem(switches.SWITCHES, "nousPortal", True)
        assert "Nous Portal" in dict(setup_quick.first_run_power_rows({}))["portal"]
        assert setup_quick._POWER_FLOWS["portal"] is not nous_portal.run_vixi_flow


def test_dashboard_env_drops_nous_settings_unless_set():
    from vixi.backend import dashboard_copy

    data = dashboard_copy._env({"NOUS_BASE_URL": {"is_set": False}, "VIXI_API_KEY": {"is_set": False}})
    assert "NOUS_BASE_URL" not in data and "VIXI_API_KEY" in data
    kept = dashboard_copy._env({"NOUS_BASE_URL": {"is_set": True}})
    assert "NOUS_BASE_URL" in kept


def test_a_home_using_nous_keeps_it_after_vixi(monkeypatch):
    from vixi.backend import nous_portal

    monkeypatch.setattr(nous_portal, "nous_in_use", lambda: True)
    for build in LISTS.values():
        offered = build()
        assert offered.index("vixi") == 0 and offered.index("nous") == 1


def test_nous_still_resolves_by_name():
    from providers import get_provider_profile

    assert get_provider_profile("nous") is not None


def test_nous_in_use_reads_config(monkeypatch):
    from hermes_cli.config import load_config, save_config
    from vixi.backend import nous_portal

    assert nous_portal.nous_in_use() is False
    config = load_config()
    config["model"] = {"provider": "nous", "default": "x"}
    save_config(config)
    assert nous_portal.nous_in_use() is True


def test_doctor_skips_the_nous_row_unless_in_use(monkeypatch):
    from hermes_cli import doctor
    from vixi.backend import nous_portal

    seen: list[str] = []
    row = nous_portal.without_nous_doctor_row(lambda label, *a, **k: seen.append(label) or False)
    monkeypatch.setattr(nous_portal, "nous_in_use", lambda: False)
    assert row("Nous Portal auth", {}) is True
    assert row("OpenAI Codex auth", {}) is False
    assert seen == ["OpenAI Codex auth"]
    monkeypatch.setattr(nous_portal, "nous_in_use", lambda: True)
    row("Nous Portal auth", {})
    assert seen[-1] == "Nous Portal auth"
    assert doctor._login_row.__wrapped__ is not None  # the hook is installed on doctor's own helper


def test_doctor_shows_the_nous_row_when_offered(nous_on):
    from vixi.backend import nous_portal

    seen: list[str] = []
    nous_portal.without_nous_doctor_row(lambda label, *a, **k: seen.append(label) or True)("Nous Portal auth", {})
    assert seen == ["Nous Portal auth"]

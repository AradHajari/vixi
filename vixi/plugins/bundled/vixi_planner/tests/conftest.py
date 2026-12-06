"""Fixtures for the vixi-planner tests: the plugin imported the way Hermes imports a user plugin,
an isolated HERMES_HOME, and :class:`FakeHTTP`, a scripted stand-in for Google, Microsoft Graph,
CalDAV, Todoist, Open-Meteo and the Vixi API. Nothing here reaches the network."""

from __future__ import annotations

import importlib.util
import json
import re
import sys
import types
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Callable, Optional
from zoneinfo import ZoneInfo

import pytest

PLUGIN_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = PLUGIN_DIR.parents[3]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

MODULE_NAME = "hermes_plugins.vixi_planner"
TZ = ZoneInfo("Europe/Berlin")
ENV = ("VIXI_API_URL", "VIXI_INSTANCE_TOKEN", "VIXI_GOOGLE_CLIENT_ID", "VIXI_GOOGLE_CLIENT_SECRET",
       "VIXI_MICROSOFT_CLIENT_ID", "VIXI_CALDAV_URL", "VIXI_CALDAV_USERNAME", "VIXI_CALDAV_PASSWORD",
       "TODOIST_API_TOKEN")


def _load_plugin() -> types.ModuleType:
    if MODULE_NAME in sys.modules:
        return sys.modules[MODULE_NAME]
    if "hermes_plugins" not in sys.modules:
        ns = types.ModuleType("hermes_plugins")
        ns.__path__ = []  # type: ignore[attr-defined]
        sys.modules["hermes_plugins"] = ns
    spec = importlib.util.spec_from_file_location(
        MODULE_NAME, PLUGIN_DIR / "__init__.py", submodule_search_locations=[str(PLUGIN_DIR)])
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[MODULE_NAME] = module
    spec.loader.exec_module(module)
    return module


def mod(name: str) -> types.ModuleType:
    _load_plugin()
    return importlib.import_module(f"{MODULE_NAME}.{name}")


@pytest.fixture(autouse=True)
def _isolated_env(monkeypatch, tmp_path):
    for name in ENV:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    (tmp_path / "home").mkdir()
    yield


@pytest.fixture(scope="session")
def plugin() -> types.ModuleType:
    return _load_plugin()


# ── fake HTTP ────────────────────────────────────────────────────────────────────────────────────────

@dataclass
class Call:
    method: str
    url: str
    headers: dict[str, str]
    body: Optional[bytes]

    def json(self) -> Any:
        return json.loads(self.body or b"null")


@dataclass
class FakeHTTP:
    """Routes ``(METHOD, regex on the URL)`` to handlers returning ``(status, body[, headers])``.
    A dict or list body is sent as JSON; ``calls`` records every request."""

    routes: list[tuple[str, re.Pattern[str], Callable[..., Any]]] = field(default_factory=list)
    calls: list[Call] = field(default_factory=list)

    def on(self, method: str, pattern: str, handler: Any) -> FakeHTTP:
        fn = handler if callable(handler) else (lambda call, m, _h=handler: _h)
        self.routes.append((method.upper(), re.compile(pattern), fn))
        return self

    def __call__(self, method: str, url: str, *, headers: Any, body: Optional[bytes], timeout: float = 0) -> Any:
        from hermes_plugins.vixi_planner.connectors import Response  # type: ignore[import-not-found]

        call = Call(method.upper(), url, dict(headers or {}), body)
        self.calls.append(call)
        for m, pattern, fn in reversed(self.routes):  # later routes win
            match = pattern.search(url)
            if m == call.method and match:
                result = fn(call, match)
                status, payload, *rest = result if isinstance(result, tuple) else (200, result)
                hdrs = rest[0] if rest else {}
                if isinstance(payload, (dict, list)):
                    data = json.dumps(payload).encode()
                elif isinstance(payload, str):
                    data = payload.encode()
                else:
                    data = payload or b""
                return Response(status, hdrs, data)
        return Response(404, {}, json.dumps({"error": {"message": f"no fake route for {method} {url}"}}).encode())

    def find(self, method: str, fragment: str) -> list[Call]:
        return [c for c in self.calls if c.method == method and fragment in c.url]


class StaticSource:
    """A credential source that hands out a bearer (or basic) credential for the listed services."""

    name = "test"

    def __init__(self, *services: str, kind: str = "bearer", base_url: str = "") -> None:
        self.services = set(services)
        self.kind = kind
        self.base_url = base_url

    def credential(self, service: str) -> Any:
        from hermes_plugins.vixi_planner.connectors import Credential  # type: ignore[import-not-found]
        if service not in self.services:
            return None
        if self.kind == "basic":
            return Credential(service=service, kind="basic", source=self.name, username="me", password="pw",
                              base_url=self.base_url, account="me@example.com")
        return Credential(service=service, kind="bearer", source=self.name, token=f"tok-{service}")


@pytest.fixture
def http() -> FakeHTTP:
    return FakeHTTP()


# Monday 7 December 2026, 08:00 in Berlin
NOW = datetime(2026, 12, 7, 7, 0, tzinfo=UTC)


@pytest.fixture
def make_planner(plugin, tmp_path, http):
    planner_mod = mod("planner")
    connectors_mod = mod("connectors")

    def build(*services: str, kind: str = "bearer", base_url: str = "", settings: Optional[dict] = None,
              now: datetime = NOW) -> Any:
        sources = [StaticSource(*services, kind=kind, base_url=base_url)]
        values = dict(planner_mod.DEFAULTS, **(settings or {}))
        return planner_mod.Planner(connectors=connectors_mod.Connectors(sources, http),
                                   db_path=tmp_path / "planner.db", tz=TZ,
                                   settings=lambda key, default=None: values.get(key, default),
                                   clock=lambda: now)
    yield build
    planner_mod.close_all()

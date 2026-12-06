"""Vixi's own bundled plugins (vixi/backend/bundled_plugins.py, vixi/plugins/bundled/<name>/).

A plugin under the Vixi root is discovered as ``bundled`` by every upstream reader that lists,
loads, mounts or credentials bundled plugins (vixi/UPSTREAM-EDITS.md). It is off unless its manifest
name is in ``DEFAULT_ON``; either way ``plugins.enabled`` / ``plugins.disabled`` (the Plugins
settings screen, ``vixi plugins enable|disable``) turn it on and off.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from vixi.backend import bundled_plugins

PLUGIN = '''
def register(ctx):
    ctx.register_tool(name="{tool}", toolset="{name}", schema={{"name": "{tool}", "description": "x",
                      "parameters": {{"type": "object", "properties": {{}}}}}}, handler=lambda args, **kw: "ok")
'''


def _plugin(root: Path, directory: str, name: str, tool: str) -> Path:
    path = root / directory
    path.mkdir(parents=True)
    (path / "plugin.yaml").write_text(
        f"name: {name}\nversion: 0.1.0\ndescription: test\nprovides_tools: [{tool}]\n", encoding="utf-8")
    (path / "__init__.py").write_text(PLUGIN.format(name=name, tool=tool), encoding="utf-8")
    dashboard = path / "dashboard"
    dashboard.mkdir()
    (dashboard / "manifest.json").write_text(f'{{"name": "{name}", "label": "T", "tab": {{"hidden": true}}}}',
                                             encoding="utf-8")
    return path


@pytest.fixture
def vixi_root(tmp_path, monkeypatch):
    root = tmp_path / "vixi-bundled"
    on = _plugin(root, "vx_on", "vx-on", "vx_on_tool")
    off = _plugin(root, "vx_off", "vx-off", "vx_off_tool")
    monkeypatch.setattr(bundled_plugins, "bundled_root", lambda: root)
    monkeypatch.setattr(bundled_plugins, "DEFAULT_ON", frozenset({"vx-on"}))
    return {"root": root, "on": on, "off": off}


def _config(text: str) -> None:
    from hermes_constants import get_hermes_home
    (get_hermes_home() / "config.yaml").write_text(text, encoding="utf-8")


def _loaded() -> dict[str, bool]:
    from hermes_cli.plugins import PluginManager
    manager = PluginManager()
    manager.discover_and_load()
    return {key: p.enabled for key, p in manager._plugins.items() if key in ("vx-on", "vx-off")}


def test_helpers(vixi_root):
    assert bundled_plugins.roots() == [vixi_root["root"]]
    assert bundled_plugins.default_on(vixi_root["on"]) and not bundled_plugins.default_on(vixi_root["off"])
    assert bundled_plugins.default_on(vixi_root["on"], "vx-on")
    assert not bundled_plugins.default_on(Path("/elsewhere/vx_on"), "vx-on")


def test_missing_root_is_no_root(tmp_path, monkeypatch):
    monkeypatch.setattr(bundled_plugins, "bundled_root", lambda: tmp_path / "absent")
    assert bundled_plugins.roots() == []


def test_discovered_as_bundled_and_gated(vixi_root):
    from hermes_cli.plugins_discovery import collect_directory_manifests, gate_manifest
    found = {m.name: m for m in collect_directory_manifests() if m.name in ("vx-on", "vx-off")}
    assert {m.source for m in found.values()} == {"bundled"}
    assert gate_manifest(found["vx-on"], set(), None).action == "load"
    assert gate_manifest(found["vx-off"], set(), None).action == "placeholder"
    assert gate_manifest(found["vx-off"], set(), {"vx-off"}).action == "load"
    assert gate_manifest(found["vx-on"], {"vx-on"}, None).action == "placeholder"


def test_loads_default_on_only(vixi_root):
    assert _loaded() == {"vx-on": True, "vx-off": False}
    from tools.registry import registry
    assert registry.get_entry("vx_on_tool") is not None


def test_enable_and_disable_through_the_plugin_lists(vixi_root):
    """The plugin list every surface reads (`vixi plugins list`, the Plugins settings screen) and the
    name resolver enable/disable use, then the lists those write."""
    from hermes_cli.plugins_cmd import (_discover_all_plugins, _find_plugin_entry, _get_disabled_set,
                                        _get_enabled_set, _plugin_status)

    def status(name: str) -> str:
        row = next(r for r in _discover_all_plugins() if r[0] == name)
        assert row[3] == "bundled"
        return _plugin_status(row[0], _get_enabled_set(), _get_disabled_set(), row[5], source=row[3], dir_path=row[4])

    assert _find_plugin_entry("vx-off")[3] == "bundled"
    assert (status("vx-on"), status("vx-off")) == ("enabled", "not enabled")
    _config("plugins:\n  enabled: [vx-off]\n  disabled: [vx-on]\n")
    assert (status("vx-on"), status("vx-off")) == ("disabled", "enabled")
    assert _loaded() == {"vx-on": False, "vx-off": True}


def test_dashboard_and_credentialed_request_roots(vixi_root):
    from hermes_cli.plugin_provider_requests import _plugin_roots
    from hermes_cli.web_server_dashboard import _dashboard_plugin_search_dirs, _discover_dashboard_plugins
    assert (vixi_root["root"], "bundled") in _dashboard_plugin_search_dirs()
    names = {p["name"]: p.get("source") for p in _discover_dashboard_plugins()}
    assert names.get("vx-on") == "bundled" and names.get("vx-off") == "bundled"
    assert vixi_root["root"].resolve() in _plugin_roots()


def test_root_sits_beside_the_bundled_tree():
    repo = Path(bundled_plugins.__file__).resolve().parents[2]
    assert bundled_plugins.bundled_root().resolve() == repo / "vixi" / "plugins" / "bundled"


def test_a_substituted_bundled_tree_has_no_vixi_root(tmp_path, monkeypatch):
    from hermes_cli import plugins
    monkeypatch.setattr(plugins, "get_bundled_plugins_dir", lambda: tmp_path / "plugins")
    assert bundled_plugins.roots() == []

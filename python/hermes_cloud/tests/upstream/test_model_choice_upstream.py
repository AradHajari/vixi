"""Model per chat and per helper against REAL upstream hermes-agent (pinned) (patched image tree). Runs only where upstream
is importable (the image, or PYTHONPATH=<patched hermes-agent tree>:<this package>); skipped elsewhere.

- The `vixi` delegation backend (hermes_plugin/model_tiers.py) registers through real plugin discovery, its `tier`
  parameter appears in delegate_task's schema, and route_task's model reaches child construction.
- The session model lock round-trips: upstream's POST /api/sessions/{id}/model pins the chat (the next turn runs on it,
  with the per-turn thinking level on top), and image patch p13's {reset: true} takes it off (the default applies again).
"""
from __future__ import annotations

import importlib.util
import json
import sys
import textwrap
import types
from pathlib import Path

import pytest

pytest.importorskip("gateway.platforms.api_server")
pytest.importorskip("agent.delegation_provider")
import hermes_bootstrap  # noqa: E402,F401  the gateway's first import: maps moved modules (tools.delegate_tool) to their new homes

import hermes_yaml as yaml  # noqa: E402

ROOT = Path(__file__).resolve().parents[4]
PATCHES = ROOT / "images/hermes-user/patches"
TIERS = {"smart": "gemini-4-carbon", "fast": "gemini-3.8-flash"}

PLUGIN = '''
from hermes_cloud.hermes_plugin import model_tiers

def register(ctx):
    assert model_tiers.register(ctx)
'''


# ---------------------------------------------------------------- per helper: the vixi delegation backend
@pytest.fixture
def vixi_home(tmp_path, monkeypatch):
    from hermes_cli import plugins as plugins_mod
    from hermes_cli.plugins import PluginManager
    home = tmp_path / ".hermes"
    plugin_dir = home / "plugins" / "vixi-tiers"
    plugin_dir.mkdir(parents=True)
    (plugin_dir / "plugin.yaml").write_text(yaml.safe_dump({"name": "vixi-tiers", "version": "1.0"}), encoding="utf-8")
    (plugin_dir / "__init__.py").write_text(PLUGIN, encoding="utf-8")
    # The delegation section exactly as model_config.apply_delegation writes it for a paid plan.
    delegation = {"max_spawn_depth": 2, "max_concurrent_children": 10, "orchestrator_enabled": True,
                  "subagent_auto_approve": False, "backend": "vixi", "backends": {"vixi": {"tiers": TIERS}}}
    (home / "config.yaml").write_text(yaml.safe_dump({"plugins": {"enabled": ["vixi-tiers"]}, "delegation": delegation}),
                                      encoding="utf-8")
    bundled = tmp_path / "bundled"
    bundled.mkdir()
    up_plugins = Path(sys.modules["agent.delegation_provider"].__file__).resolve().parents[1] / "plugins"
    (bundled / "delegation").symlink_to(up_plugins / "delegation", target_is_directory=True)
    monkeypatch.setenv("HOME", str(tmp_path / "os-home"))
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setattr(plugins_mod, "get_bundled_plugins_dir", lambda: bundled)
    manager = PluginManager()
    manager.discover_and_load()
    yield home
    manager.unload()


class _Seen(list):
    children: list


@pytest.fixture
def built(monkeypatch):
    from tools import delegate_tool as dt
    seen = _Seen()
    children = []

    def build(**kwargs):
        seen.append(kwargs)
        children.append(types.SimpleNamespace(tool_progress_callback=None, model=kwargs.get("model")))
        return children[-1]

    monkeypatch.setattr(dt, "_build_child_preserving_parent_tools", build)
    monkeypatch.setattr(dt, "_run_single_child", lambda task_index, goal, child=None, parent_agent=None, **kw: {
        "task_index": task_index, "status": "completed", "summary": "ok", "api_calls": 1, "duration_seconds": 0})
    seen.children = children
    return seen


def _parent():
    return types.SimpleNamespace(session_id="root", model="gemini-4-carbon", provider="custom",
                                 tool_progress_callback=None, _delegate_spinner=None, request_overrides={},
                                 _safe_print=lambda line: None)


def test_vixi_backend_registers_adds_tier_and_routes_the_childs_model(vixi_home, built):
    from agent.delegation_registry import get_active_provider
    from tools.delegate_tool import delegate_task
    from tools.delegate_tool_config import _load_config
    from tools.registry import registry
    import tools.delegate_task_tool  # noqa: F401  registers delegate_task (v0.23.6 split it out of delegate_tool)

    assert get_active_provider(_load_config()).name == "vixi"
    definition = registry.get_definitions({"delegate_task"})[0]["function"]
    props = definition["parameters"]["properties"]["tasks"]["items"]["properties"]
    assert props["tier"]["enum"] == ["smart", "fast"]
    assert "claude" not in json.dumps(props["tier"])          # the model sees tier names, never model ids
    assert "model" not in props and "provider" not in props   # core keeps those reserved
    assert "`tier`" in definition["description"]

    out = json.loads(delegate_task(tasks=[
        {"goal": "look up three store opening hours", "tier": "fast"},
        {"goal": "write the launch plan", "tier": "smart"},
        {"goal": "no tier: same model as the parent"},
    ], parent_agent=_parent()))
    assert [r["status"] for r in out["results"]] == ["completed"] * 3
    fast, smart, plain = built
    children = built.children
    assert fast["model"] == "gemini-3.8-flash" and fast["override_provider"] is None   # parent's provider and key
    assert smart["model"] == "gemini-4-carbon"
    assert plain["model"] is None                                                      # inherits the parent's model
    # The route label (the tier) rides on the child: upstream shows it with the child's progress and result.
    assert [getattr(c, "_delegate_route", None) for c in children] == [
        {"backend": "vixi", "label": "fast"}, {"backend": "vixi", "label": "smart"}, {"backend": "vixi"}]

    # A tier the plan lacks is refused alone, by core's enum check, before routing.
    bad = json.loads(delegate_task(tasks=[{"goal": "use a model the plan lacks", "tier": "best"},
                                          {"goal": "summarise the short note", "tier": "fast"}],
                                   parent_agent=_parent()))
    assert bad["results"][0]["status"] == "error" and "must be one of smart, fast" in bad["results"][0]["error"]
    assert bad["results"][1]["status"] == "completed"


def test_a_fast_chat_keeps_its_helpers_on_fast_through_real_delegate_task(vixi_home, built, monkeypatch):
    """Owner, 2026-11-19: p08's prepare seam (delegation_ext) caps a `smart` ask of a Fast chat before core routes it, so
    the child is built on the fast model with the fast label; a Smart chat's ask is untouched."""
    from hermes_cloud.hermes_plugin import delegation_ext as dx, plan_usage
    from tools import vixi_swarm
    from tools.delegate_tool import delegate_task
    monkeypatch.setattr(plan_usage, "limit_reached", lambda: None)
    monkeypatch.setattr(plan_usage, "fetch", lambda timeout=1.0: None)
    dx.reset()
    assert dx.install()
    try:
        fast_chat = types.SimpleNamespace(**{**vars(_parent()), "session_id": "fast-root", "model": TIERS["fast"]})
        out = json.loads(delegate_task(tasks=[{"goal": "write the parser module", "tier": "smart"}], parent_agent=fast_chat))
        assert out["results"][0]["status"] == "completed"
        assert built[-1]["model"] == TIERS["fast"]
        assert built.children[-1]._delegate_route == {"backend": "vixi", "label": "fast"}
        smart_chat = types.SimpleNamespace(**{**vars(_parent()), "session_id": "smart-root"})
        delegate_task(tasks=[{"goal": "write the parser module", "tier": "smart"}], parent_agent=smart_chat)
        assert built[-1]["model"] == TIERS["smart"]
    finally:
        vixi_swarm.install(None)
        dx.reset()


# ---------------------------------------------------------------- per chat: the session model lock round trip
def _patched_lock_handler():
    """Upstream's _handle_session_model_lock with image patch p13 applied (and its module importable)."""
    from gateway.platforms import api_server
    spec = importlib.util.spec_from_file_location("gateway.platforms.vixi_model_lock", PATCHES / "vixi_model_lock.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    sys.modules["gateway.platforms.vixi_model_lock"] = mod
    sys.path.insert(0, str(PATCHES))
    try:
        import p13_session_model_reset as p13
    finally:
        sys.path.remove(str(PATCHES))
    src = Path(api_server.__file__).read_text(encoding="utf-8")
    assert src.count(p13.OLD) == 1, "p13 seam drifted"
    start = src.index("    @_require_auth\n    async def _handle_session_model_lock")
    method = src[start:src.index("\n    # -- Cron jobs API", start)].replace(p13.OLD, p13.NEW)
    ns: dict = {}
    exec(textwrap.dedent(method), vars(api_server), ns)   # noqa: S102 - the patched upstream method, in its own module
    return ns["_handle_session_model_lock"]


@pytest.fixture
def adapter(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    (tmp_path / "home").mkdir()
    from gateway.config import PlatformConfig
    from gateway.platforms.api_server import APIServerAdapter
    from hermes_state import SessionDB
    db = SessionDB()
    a = APIServerAdapter(PlatformConfig(enabled=True))
    a._session_db = db._store   # v0.23.6: the adapter's store is the storage-interface handle the SessionDB stand-in wraps
    monkeypatch.setattr(APIServerAdapter, "_handle_session_model_lock", _patched_lock_handler())
    yield a, db
    getattr(db, "close", lambda: None)()


def _runtime(monkeypatch, captured):
    monkeypatch.setattr("gateway.run._resolve_runtime_agent_kwargs", lambda: {
        "provider": "custom", "api_key": "sk-plan", "base_url": "https://models.test", "api_mode": "anthropic_messages"})
    monkeypatch.setattr("gateway.run._resolve_gateway_model", lambda *a, **k: "gemini-4-carbon")
    monkeypatch.setattr("gateway.run._load_gateway_config", lambda *a, **k: {})
    monkeypatch.setattr("gateway.run.GatewayRunner._load_reasoning_config", staticmethod(lambda model="": {}))
    monkeypatch.setattr("gateway.run.GatewayRunner._load_fallback_model", staticmethod(lambda: None))
    monkeypatch.setattr("gateway.run._current_max_iterations", lambda: 90)
    monkeypatch.setattr("hermes_cli.tools_config._get_platform_tools", lambda *_: set())

    def for_provider(provider, target_model=None):
        captured.setdefault("providers", []).append((provider, target_model))
        return {"provider": provider, "api_key": "sk-plan", "base_url": "https://models.test", "api_mode": "anthropic_messages"}
    monkeypatch.setattr("gateway.run._resolve_runtime_agent_kwargs_for_provider", for_provider)

    class FakeAgent:
        session_prompt_tokens = session_completion_tokens = session_total_tokens = 0

        def __init__(self, **kw):
            captured["agent"] = kw
            self.session_id, self.provider, self.model = kw["session_id"], kw.get("provider") or "", kw.get("model") or ""

        def run_conversation(self, user_message, conversation_history, task_id):
            return {"final_response": "ok", "session_id": self.session_id}
    monkeypatch.setattr("run_agent.AIAgent", FakeAgent)


def _lock_of(db, sid):
    cfg = db.get_session(sid).get("model_config")
    cfg = json.loads(cfg) if isinstance(cfg, str) else (cfg or {})
    return cfg.get("browser_model_lock")


async def test_session_model_lock_round_trip(adapter, monkeypatch):
    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer
    from hermes_cloud.model_choice import PROVIDER
    a, db = adapter
    sid = db.create_session("chat-1", "api_server")
    captured: dict = {}
    _runtime(monkeypatch, captured)
    app = web.Application()
    app.router.add_post("/api/sessions/{session_id}/model", a._handle_session_model_lock)
    app.router.add_post("/api/sessions/{session_id}/chat", a._handle_session_chat)
    async with TestClient(TestServer(app)) as cli:
        # The sidecar's exact lock body (model_choice.ModelChoices._lock).
        r = await cli.post(f"/api/sessions/{sid}/model",
                           json={"model": "gemini-3.8-flash", "provider": PROVIDER, "require_model_lock": True})
        assert r.status == 200, await r.text()
        lock = _lock_of(db, sid)
        assert lock["model"] == "gemini-3.8-flash" and lock["provider"] == PROVIDER and lock["confirmed"] is True

        # A later turn (any device) runs on the pick, with the thinking toggle's level (agent.thinking_body) on top.
        r = await cli.post(f"/api/sessions/{sid}/chat", json={
            "message": "hi", "model_options": {"reasoning": {"enabled": True, "effort": "medium"}}})
        assert r.status == 200, await r.text()
        assert captured["agent"]["model"] == "gemini-3.8-flash"
        assert captured["agent"]["reasoning_config"] == {"enabled": True, "effort": "medium"}
        assert (PROVIDER, "gemini-3.8-flash") in captured["providers"]
        assert (await r.json())["runtime"]["route_source"] == "session_model_lock"

        # Default = upstream /model reset: the lock is gone, the chat (and its history) stays, the default applies.
        r = await cli.post(f"/api/sessions/{sid}/model", json={"reset": True})
        assert r.status == 200, await r.text()
        assert (await r.json())["reset"] is True
        assert _lock_of(db, sid) is None and db.get_session(sid) is not None
        captured.clear()
        r = await cli.post(f"/api/sessions/{sid}/chat", json={"message": "again"})
        assert r.status == 200, await r.text()
        assert captured["agent"]["model"] == "gemini-4-carbon"
        assert (await r.json())["runtime"]["route_source"] != "session_model_lock"

        # Upstream's own lock handling is unchanged for any other body.
        r = await cli.post(f"/api/sessions/{sid}/model", json={"require_model_lock": True})
        assert r.status == 400
        r = await cli.post("/api/sessions/missing/model", json={"reset": True})
        assert r.status == 404

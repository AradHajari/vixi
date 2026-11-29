"""Shopify Store Ops socket proxy: allowlist, per-tool timeouts, gateway-only, status cache + persisted stale fallback."""
from __future__ import annotations

import json

import pytest

from hermes_cloud import localapi
from hermes_cloud.shopify_proxy import ShopifyProxy, TOOLS, tool_timeout
from fakes import Req, send_json, TOKEN
from test_agent import short_dir, stack  # noqa: F401  (fixtures)

UNTRUSTED = localapi.Peer(4242, 10000, "untrusted")
STATUS = {"stores": [{"shop": "acme.myshopify.com", "isDefault": True, "state": "connected", "approvalMode": "storefront"}],
          "agents": [{"kind": "claude_code", "label": "Claude Code", "connected": True}]}


def install_shopify(srv):
    srv.shopify = {"status_calls": 0, "down": False, "tool_calls": []}

    async def tool(req: Req, w):
        srv.shopify["tool_calls"].append(req.json())
        if req.headers.get("authorization") != f"Instance {TOKEN}":
            await send_json(w, 401, {"error": {"code": "unauthorized", "message": "bad token"}})
            return
        body = req.json()
        data = {"ok": True, "tool": body["tool"], "args": body["args"]}
        await send_json(w, 200, {"content": [{"type": "text", "text": json.dumps(data)}], "structuredContent": data})

    async def status(req: Req, w):
        srv.shopify["status_calls"] += 1
        if srv.shopify["down"]:
            await send_json(w, 503, {"error": {"code": "unavailable", "message": "down"}})
        else:
            await send_json(w, 200, STATUS)

    srv.route("POST", "/internal/shopify/tool", tool)
    srv.route("GET", "/internal/shopify/status", status)
    return srv.shopify


def test_tool_allowlist_matches_the_plugin_tools():
    from hermes_cloud.hermes_plugin import shopify
    assert TOOLS == set(shopify.SCHEMAS)
    assert len(TOOLS) == 12


def test_timeouts_cover_approvals_bulk_and_long_polls():
    assert tool_timeout("shopify_graphql_mutation", {}) == 300
    assert tool_timeout("version_restore", {}) == 300
    assert tool_timeout("shopify_bulk_query", {}) == 90
    assert tool_timeout("coding_task_status", {"wait_s": 120}) == 150
    assert tool_timeout("coding_task_status", {"wait_s": 9999}) == 150
    assert tool_timeout("coding_task_status", {}) == 30
    assert tool_timeout("coding_task_status", {"wait_s": "x"}) == 30
    assert tool_timeout("shopify_graphql_query", {}) == 60
    assert tool_timeout("shop_context", {}) == 60


async def test_socket_forwards_tools_with_the_instance_token(stack):
    agent, _, control, _ = stack
    s = install_shopify(control)
    st, out = await agent.handle_socket("POST", "/shopify/tool", json.dumps(
        {"tool": "shopify_graphql_query", "args": {"document": "{ shop { name } }"}}).encode())
    assert st == 200 and out["structuredContent"]["args"]["document"] == "{ shop { name } }"
    req = [r for r in control.requests if r.path == "/internal/shopify/tool"][-1]
    assert req.headers["authorization"] == f"Instance {TOKEN}"
    assert req.json() == {"tool": "shopify_graphql_query", "args": {"document": "{ shop { name } }"}}
    st, out = await agent.handle_socket("POST", "/shopify/tool", b'{"tool": "shop_context"}')  # args default to {}
    assert st == 200 and s["tool_calls"][-1] == {"tool": "shop_context", "args": {}}


async def test_socket_rejects_unknown_tools_and_bad_bodies(stack):
    agent, _, control, _ = stack
    s = install_shopify(control)
    for method, path, raw, code in [
            ("POST", "/shopify/tool", b'{"tool": "coding_task_wait", "args": {}}', 400),  # external-agent-only tool
            ("POST", "/shopify/tool", b'{"tool": "../vault", "args": {}}', 400),
            ("POST", "/shopify/tool", b'{"tool": "shop_context", "args": [1]}', 400),
            ("POST", "/shopify/tool", b"[1]", 400), ("POST", "/shopify/tool", b"{", 400),
            ("GET", "/shopify/tool", b"", 405), ("POST", "/shopify/status", b"{}", 405),
            ("GET", "/shopify/nope", b"", 404)]:
        st, _ = await agent.handle_socket(method, path, raw)
        assert st == code, (method, path, raw, st)
    assert s["tool_calls"] == []


async def test_socket_is_gateway_only(stack):
    agent, _, control, _ = stack
    s = install_shopify(control)
    for method, path, raw in [("POST", "/shopify/tool", b'{"tool": "shop_context", "args": {}}'), ("GET", "/shopify/status", b"")]:
        st, out = await agent.handle_socket(method, path, raw, peer=UNTRUSTED)
        assert st == 403 and out["error"]["code"] == "forbidden"
    assert s["tool_calls"] == [] and s["status_calls"] == 0


async def test_control_gets_the_long_timeout_for_mutations(stack, monkeypatch):
    agent, _, control, _ = stack
    install_shopify(control)
    seen = []
    real = agent.http.request

    async def spy(method, url, **kw):
        seen.append((url.rsplit("/", 1)[-1], kw.get("timeout")))
        return await real(method, url, **kw)
    monkeypatch.setattr(agent.http, "request", spy)
    for tool, args in [("shopify_graphql_mutation", {"document": "mutation { x }"}), ("shopify_bulk_query", {}),
                       ("coding_task_status", {"task_id": "t", "wait_s": 60}), ("shop_context", {})]:
        st, _ = await agent.handle_socket("POST", "/shopify/tool", json.dumps({"tool": tool, "args": args}).encode())
        assert st == 200
    assert [t for _, t in seen] == [300, 90, 90, 60]
    # every other control call keeps the 15 s default
    seen.clear()
    await agent.control_proxy("GET", "/internal/instance/connections")
    assert seen[0][1] == 15.0


async def test_a_pending_approval_keeps_the_instance_awake(stack):
    agent, _, control, _ = stack
    install_shopify(control)
    hits = []
    agent.shopify.on_activity = lambda: hits.append(1)
    await agent.handle_socket("POST", "/shopify/tool", b'{"tool": "shop_context", "args": {}}')
    assert hits == []
    await agent.handle_socket("POST", "/shopify/tool", b'{"tool": "shopify_graphql_mutation", "args": {}}')
    assert hits == [1]


async def test_control_errors_pass_through(stack):
    agent, _, control, _ = stack
    install_shopify(control)
    agent.s.instance_token = "wrong"
    st, out = await agent.handle_socket("POST", "/shopify/tool", b'{"tool": "shop_context", "args": {}}')
    assert st == 401 and out["error"]["code"] == "unauthorized"


async def test_status_is_cached_persisted_and_stale_on_outage(stack):
    agent, _, control, home = stack
    s = install_shopify(control)
    st, p = await agent.handle_socket("GET", "/shopify/status", b"")
    st2, _ = await agent.handle_socket("GET", "/shopify/status", b"")
    assert st == st2 == 200 and p == STATUS and s["status_calls"] == 1  # 30 s cache
    saved = home / ".hermes-cloud" / "shopify_status.json"
    assert json.loads(saved.read_text()) == STATUS and (saved.stat().st_mode & 0o777) == 0o600
    s["down"] = True
    fresh = ShopifyProxy(agent.control_proxy, home / ".hermes-cloud")  # e.g. after an agent restart
    st, p = await fresh.handle("GET", "/shopify/status", None)
    assert st == 200 and p["stores"][0]["shop"] == "acme.myshopify.com" and p["stale"] is True
    nothing = ShopifyProxy(agent.control_proxy, None)
    st, p = await nothing.handle("GET", "/shopify/status", None)
    assert st == 503 and p["error"]["code"] == "unavailable"


async def test_status_cache_expires(stack):
    agent, _, control, home = stack
    s = install_shopify(control)
    p = ShopifyProxy(agent.control_proxy, home / ".hermes-cloud", ttl=0)
    await p.status()
    await p.status()
    assert s["status_calls"] == 2


@pytest.mark.parametrize("raw", [b'{"tool":"shop_context","args":{}}'])
async def test_route_does_not_shadow_other_prefixes(stack, raw):
    agent, *_ = stack
    st, _ = await agent.handle_socket("POST", "/shopifyx/tool", raw)
    assert st == 404

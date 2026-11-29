"""Shopify Store Ops plugin: tool schemas, end to end plugin -> agent socket -> fake control, the prompt section."""
from __future__ import annotations

import asyncio
import json

from hermes_cloud.hermes_plugin import client, prompt, shopify
from test_shopify_proxy import install_shopify, STATUS
from test_agent import short_dir, stack  # noqa: F401  (fixtures)
from test_work import Ctx

EXPECTED = ["shop_context", "shopify_store_overview", "shopify_graphql_query", "shopify_graphql_mutation",
            "shopify_bulk_query", "version_history", "version_show", "version_restore", "coding_agents_status",
            "coding_task_delegate", "coding_task_status", "coding_task_cancel"]


async def in_thread(fn, *a, **kw):
    return await asyncio.to_thread(fn, *a, **kw)


def test_registers_the_twelve_tools_with_valid_schemas():
    c = Ctx()
    shopify.register(c)
    assert list(c.tools) == EXPECTED
    for name, (toolset, schema, handler) in c.tools.items():
        assert toolset == "hermes_cloud_shopify" and schema["name"] == name and callable(handler)
        assert schema["parameters"]["type"] == "object" and len(schema["description"]) > 60
        for req in schema["parameters"].get("required", []):
            assert req in schema["parameters"]["properties"]
        json.dumps(schema)


def test_descriptions_carry_the_rules():
    s = shopify.SCHEMAS
    mut = s["shopify_graphql_mutation"]
    assert mut["parameters"]["required"] == ["document", "confirm_shop", "reason"]
    d = mut["description"]
    assert "confirm_shop" in d and "reason" in d and "ONE" in d and "READ BACK" in d and "Never invent" in d
    assert "Dev MCP" in d and "APPROVAL_DENIED" in d
    q = s["shopify_graphql_query"]["description"]
    assert "read-only" in q and "Dev MCP" in q and "Never invent" in q
    for tool in ("introspect_graphql_schema", "search_docs_chunks", "validate_graphql_codeblocks", "learn_shopify_api"):
        assert tool in q
    deleg = s["coding_task_delegate"]["description"]
    assert "ONLY when coding_agents_status" in deleg and "Never ask the user to paste code" in deleg
    assert "do the work yourself" in deleg
    assert "confirm_shop" in s["version_restore"]["description"] and "dry_run" in s["version_restore"]["description"]


async def test_tools_end_to_end(stack):
    agent, _, control, _ = stack
    state = install_shopify(control)
    c = Ctx()
    shopify.register(c)

    async def run(name, params):
        return json.loads(await in_thread(c.tools[name][2], params, session_id="s1"))

    res = await run("shopify_graphql_mutation", {"document": "mutation { a }", "confirm_shop": "acme.myshopify.com",
                                                 "reason": "Fix the title", "variables": None})
    assert res["ok"] and res["tool"] == "shopify_graphql_mutation"
    assert state["tool_calls"][-1] == {"tool": "shopify_graphql_mutation", "args": {
        "document": "mutation { a }", "confirm_shop": "acme.myshopify.com", "reason": "Fix the title"}}  # None dropped
    res = await run("coding_agents_status", {})
    assert res["tool"] == "coding_agents_status"


def test_result_text_unwraps_mcp_results_and_maps_errors():
    assert shopify.result_text(200, {"content": [{"type": "text", "text": '{"ok":true}'}], "isError": False}) == '{"ok":true}'
    assert json.loads(shopify.result_text(200, {"structuredContent": {"a": 1}})) == {"a": 1}
    err = json.loads(shopify.result_text(503, {"error": {"code": "instance_unavailable", "message": "x"}}))
    assert err == {"ok": False, "error": {"code": "instance_unavailable", "message": "x"}}
    assert json.loads(shopify.result_text(500, None))["error"]["code"] == "shopify_unavailable"


def test_socket_timeouts_exceed_the_agents():
    assert shopify.timeout_for("shopify_graphql_mutation", {}) > 300
    assert shopify.timeout_for("version_restore", {}) > 300
    assert shopify.timeout_for("shopify_bulk_query", {}) > 90
    assert shopify.timeout_for("coding_task_status", {"wait_s": 120}) > 150
    assert shopify.timeout_for("coding_task_status", {"wait_s": "bad"}) > 30
    assert shopify.timeout_for("shop_context", {}) > 60


def test_agent_unavailable_maps_to_a_tool_error(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_CLOUD_SOCKET", str(tmp_path / "missing.sock"))
    out = json.loads(shopify.call("shop_context", {}))
    assert out["ok"] is False and out["error"]["code"] == "agent_unavailable"


# --------------------------------------------------------------------------- prompt section
def test_prompt_section_names_stores_mode_and_coding_agent():
    t = prompt.render_shopify(STATUS)
    assert "acme.myshopify.com" in t and "shopper-visible" in t and "store-ops" in t and "shopify_*" in t
    assert "coding_task_delegate" in t and "Claude Code" in t
    assert len(t) <= prompt.SHOPIFY_MAX_CHARS
    none = prompt.render_shopify({**STATUS, "agents": [{"kind": "codex", "label": "Codex", "connected": False}]})
    assert "No coding agent is connected" in none and "never ask the user to paste code" in none


def test_prompt_section_is_tiny_and_fail_soft():
    many = {"stores": [{"shop": f"shop-{i}-" + "x" * 50 + ".myshopify.com", "isDefault": i == 0, "state": "connected",
                        "approvalMode": "all_mutations"} for i in range(30)],
            "agents": [{"kind": "codex", "label": "L" * 300, "connected": True}]}
    assert len(prompt.render_shopify(many)) <= prompt.SHOPIFY_MAX_CHARS
    assert prompt.render_shopify(None) == "" and prompt.render_shopify({}) == ""
    assert prompt.render_shopify({"stores": [{"shop": "a.myshopify.com", "state": "disconnected"}]}) == ""
    assert prompt.render_shopify({"stores": "junk", "agents": 3}) == ""
    broken = {"stores": [{"shop": "a.myshopify.com", "state": "needs_attention", "approvalMode": "full_auto"}]}
    assert "reconnect" in prompt.render_shopify(broken)

    def boom():
        raise OSError("socket gone")
    assert prompt.shopify_section(boom)(None) == ""
    assert prompt.shopify_section(lambda: None)(None) == ""
    assert "acme.myshopify.com" in prompt.shopify_section(lambda: STATUS)({"x": 1})


async def test_prompt_section_reads_status_over_the_socket(stack):
    agent, _, control, _ = stack
    install_shopify(control)
    st = await in_thread(client.shopify_status)
    assert st == STATUS
    assert "acme.myshopify.com" in await in_thread(prompt.shopify_section(), None)


def test_connections_guide_for_shopify_is_one_line():
    t = prompt.render([{"id": "shopify", "name": "Shopify", "kind": "shop_install", "state": "connected",
                        "account": "acme.myshopify.com", "configured": True}])
    assert "shopify_* tools" in t and "store-ops" in t and 'connection="shopify"' not in t
    assert "/orders.json" not in t


def test_plugin_registers_tools_and_section():
    from hermes_cloud import hermes_plugin
    c = Ctx()
    hermes_plugin.register(c)
    assert set(EXPECTED) <= set(c.tools)
    assert prompt.SHOPIFY_SECTION_ID in c.sections and c.sections[prompt.SHOPIFY_SECTION_ID][1] >= prompt.SHOPIFY_MAX_CHARS

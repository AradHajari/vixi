// POST /mcp/shopify: JSON-RPC conformance over raw HTTP, agent-token auth, last-seen touching and the coding tools through it.
import { AGENT_SEEN_THROTTLE_MS } from "@hermes/protocol";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { shopifyAgentConnections, shopifyCodingTasks } from "../src/db/schema";
import { MCP_PROTOCOL_VERSIONS } from "../src/routes/mcp";
import { revokeAgent } from "../src/services/shopify/agents";
import { delegateTask } from "../src/services/shopify/coding";
import { SHOPIFY_TOOLS_AGENT } from "../src/services/shopify/tools";
import { makeApp, signup, type TestApp } from "./helpers";
import { bindingOf, mint, seedStore } from "./shopify-agent-helpers";

let t: TestApp;
let u: Awaited<ReturnType<typeof signup>>;
let store: Awaited<ReturnType<typeof seedStore>>;
let agent: Awaited<ReturnType<typeof mint>>;

beforeAll(async () => {
  t = await makeApp();
  u = await signup(t);
  store = await seedStore(t, u.auth.user.id);
  agent = await mint(t, u.auth.user.id, store.id, "claude_code", "Laptop");
});
afterAll(async () => { await t?.close(); });

const H = (token: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${token}`, accept: "application/json, text/event-stream", "content-type": "application/json", ...extra });
const rpc = (body: unknown, token = agent.token, extra: Record<string, string> = {}) =>
  t.app.inject({ method: "POST", url: "/mcp/shopify", headers: H(token, extra), payload: body as object });
const seenAt = async (id = agent.id) => (await t.ctx.db.select().from(shopifyAgentConnections).where(eq(shopifyAgentConnections.id, id)))[0]!;

describe("auth", () => {
  it("401 with WWW-Authenticate for missing, malformed, unknown and revoked tokens", async () => {
    const init = { jsonrpc: "2.0", id: 1, method: "ping" };
    for (const headers of [{ accept: "application/json" }, { authorization: "Bearer nope" }, { authorization: "Basic abc" }, { authorization: `Bearer tvx_sa_${"A".repeat(43)}` }, { authorization: `Bearer ${u.auth.accessToken}` }]) {
      const r = await t.app.inject({ method: "POST", url: "/mcp/shopify", headers, payload: init });
      expect(r.statusCode, JSON.stringify(headers)).toBe(401);
      expect(r.headers["www-authenticate"]).toBe('Bearer realm="tavix-shop", error="invalid_token"');
    }
    const b = await mint(t, u.auth.user.id, store.id, "codex", "short-lived");
    expect((await rpc(init, b.token)).statusCode).toBe(200);
    await revokeAgent(t.ctx, u.auth.user.id, b.id);
    const r = await rpc(init, b.token);
    expect(r.statusCode).toBe(401);
    expect(r.headers["www-authenticate"]).toContain("invalid_token");
  });

  it("GET and DELETE answer 405 (no SSE stream, no sessions)", async () => {
    for (const method of ["GET", "DELETE"] as const) {
      const r = await t.app.inject({ method, url: "/mcp/shopify", headers: H(agent.token) });
      expect(r.statusCode).toBe(405);
      expect(r.headers.allow).toBe("POST");
    }
  });
});

describe("JSON-RPC", () => {
  it("initialize negotiates the version, names the server tavix-shop and carries short instructions", async () => {
    const r = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "claude-code", version: "2" } } });
    expect(r.statusCode, r.body).toBe(200);
    const res = r.json();
    expect(res).toMatchObject({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "tavix-shop" } } });
    const ins: string = res.result.instructions;
    expect(ins.length).toBeLessThan(700);
    for (const w of ["confirm_shop", "reason", "coding_task_wait"]) expect(ins).toContain(w);
    expect(ins).toMatch(/approv/i);
    const unknown = await rpc({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
    expect(unknown.json().result.protocolVersion).toBe(MCP_PROTOCOL_VERSIONS[0]);
  });

  it("accepts the headers real clients send and needs no session", async () => {
    const r = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/list" }, agent.token, { "mcp-protocol-version": "2025-06-18", "mcp-session-id": "whatever-123", "user-agent": "claude-code/2.0" });
    expect(r.statusCode).toBe(200);
    expect(r.headers["mcp-session-id"]).toBeUndefined();
  });

  it("notifications get 202 with an empty body; ping answers {}", async () => {
    const n = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(n.statusCode).toBe(202);
    expect(n.body).toBe("");
    const p = await rpc({ jsonrpc: "2.0", id: "abc", method: "ping" });
    expect(p.json()).toEqual({ jsonrpc: "2.0", id: "abc", result: {} });
  });

  it("tools/list is the agent tool set: reads, writes, versions and coding_task_* for agents only", async () => {
    const r = await rpc({ jsonrpc: "2.0", id: 4, method: "tools/list" });
    const names: string[] = r.json().result.tools.map((x: { name: string }) => x.name);
    expect(names).toEqual(SHOPIFY_TOOLS_AGENT.map((x) => x.name));
    expect(names).toEqual(expect.arrayContaining(["shopify_graphql_query", "shopify_graphql_mutation", "coding_task_wait", "coding_task_progress", "coding_task_complete", "coding_task_fail"]));
    for (const hermesOnly of ["coding_task_delegate", "coding_agents_status", "coding_task_status", "coding_task_cancel"]) expect(names).not.toContain(hermesOnly);
    for (const tool of r.json().result.tools) expect(tool.inputSchema?.type).toBe("object");
  });

  it("batch: answers requests in order and drops notifications", async () => {
    const r = await rpc([
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "nope/nothing" },
      { jsonrpc: "2.0", id: 3, method: "tools/list" },
    ]);
    const out = r.json();
    expect(out).toHaveLength(3);
    expect(out[0]).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    expect(out[1]).toMatchObject({ id: 2, error: { code: -32601 } });
    expect(out[2].result.tools.length).toBeGreaterThan(3);
    expect((await rpc([])).statusCode).toBe(400);
    expect((await rpc([{ jsonrpc: "2.0", method: "notifications/initialized" }])).statusCode).toBe(202);
  });

  it("errors: invalid request, unknown method, unknown tool", async () => {
    expect((await rpc({ id: 1, method: "ping" })).json().error.code).toBe(-32600);
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: 42 })).json().error.code).toBe(-32600);
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "resources/list" })).json().error.code).toBe(-32601);
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "nope", arguments: {} } })).json().error.code).toBe(-32602);
    // hermes-only tools are not callable over MCP
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "coding_task_delegate", arguments: { title: "abc", brief: "0123456789" } } })).json().error.code).toBe(-32602);
    expect((await t.app.inject({ method: "POST", url: "/mcp/shopify", headers: { ...H(agent.token), "content-type": "application/json" }, payload: "{bad" })).statusCode).toBe(400);
  });

  it("rejects batches exceeding MAX_BATCH (20) with HTTP 400 -32600", async () => {
    const batch = Array.from({ length: 21 }, (_, i) => ({ jsonrpc: "2.0", id: i + 1, method: "ping" }));
    const res = await rpc(batch);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe(-32600);
  });
});

describe("last seen and logs", () => {
  it("every authenticated request touches lastSeenAt (initialize, tools/list, ping), throttled", async () => {
    const a = await mint(t, u.auth.user.id, store.id, "codex", "toucher");
    expect((await seenAt(a.id)).lastSeenAt).toBeNull();
    await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, a.token);
    const t0 = (await seenAt(a.id)).lastSeenAt!;
    expect(t0.getTime()).toBe(t.clock.now());
    t.clock.advance(5000);
    await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }, a.token);
    expect((await seenAt(a.id)).lastSeenAt!.getTime()).toBe(t0.getTime()); // throttled
    t.clock.advance(AGENT_SEEN_THROTTLE_MS);
    await rpc({ jsonrpc: "2.0", id: 3, method: "ping" }, a.token);
    expect((await seenAt(a.id)).lastSeenAt!.getTime()).toBe(t.clock.now());
    t.clock.advance(AGENT_SEEN_THROTTLE_MS + 1);
    await rpc({ jsonrpc: "2.0", method: "notifications/initialized" }, a.token);
    expect((await seenAt(a.id)).lastSeenAt!.getTime()).toBe(t.clock.now());
    // an unauthenticated request touches nothing
    const before = (await seenAt(a.id)).lastSeenAt!.getTime();
    t.clock.advance(AGENT_SEEN_THROTTLE_MS * 2);
    await t.app.inject({ method: "POST", url: "/mcp/shopify", headers: { authorization: "Bearer tvx_sa_" + "B".repeat(43) }, payload: { jsonrpc: "2.0", id: 1, method: "ping" } });
    expect((await seenAt(a.id)).lastSeenAt!.getTime()).toBe(before);
  });

  it("the token never reaches the logs", () => {
    expect(t.logs.join("")).not.toContain(agent.token);
    expect(t.logs.join("")).not.toContain(agent.token.slice(7));
  });
});

describe("coding tools through the MCP", () => {
  it("coding_task_wait returns a delegated task, progress and complete work, and a foreign agent cannot touch it", async () => {
    const userId = u.auth.user.id;
    const a = await mint(t, userId, store.id, "claude_code", "worker");
    const foe = await mint(t, userId, store.id, "claude_code", "foe");
    await rpc({ jsonrpc: "2.0", id: 0, method: "ping" }, a.token); // connected
    await t.ctx.db.delete(shopifyCodingTasks);
    const d = await delegateTask(t.ctx, bindingOf(userId, store.id), { title: "Wire up analytics", brief: "Add the analytics snippet to theme.liquid." });
    expect(d.delegated).toBe(true);
    const call = (token: string, name: string, args: Record<string, unknown>) => rpc({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: args } }, token);
    const w = (await call(a.token, "coding_task_wait", { wait_s: 1 })).json().result;
    expect(w.isError).toBeFalsy();
    const task = w.structuredContent.task;
    expect(task).toMatchObject({ title: "Wire up analytics", shop: "acme.myshopify.com" });
    expect(JSON.parse(w.content[0].text).task.id).toBe(task.id);
    const bad = (await call(foe.token, "coding_task_complete", { task_id: task.id, summary: "mine now" })).json().result;
    expect(bad.isError).toBe(true);
    expect((await call(a.token, "coding_task_progress", { task_id: task.id, text: "halfway" })).json().result.structuredContent.cancelled).toBe(false);
    expect((await call(a.token, "coding_task_complete", { task_id: task.id, summary: "Snippet added" })).json().result.structuredContent.status).toBe("done");
    expect((await t.ctx.db.select().from(shopifyCodingTasks))[0]).toMatchObject({ status: "done", result: "Snippet added" });
  });
});

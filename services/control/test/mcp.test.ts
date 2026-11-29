// E1.8 MCP server per org: streamable HTTP (JSON responses), JSON-RPC 2.0, bearer = Vixi AI access token,
// tools search + answer only, same two-key rule, every call audited.
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audit } from "../src/db/schema";
import { MCP_PROTOCOL_VERSIONS } from "../src/routes/mcp";
import type { TestApp } from "./helpers";
import { addGroup, addPerson, call, createSpace, kApp, setupOrg, upload, type Who } from "./knowledge-helpers";

let t: TestApp;
let owner: Who; let eng: Who; let sales: Who;
let orgId: string;

beforeAll(async () => {
  ({ t } = await kApp());
  ({ owner, orgId } = await setupOrg(t));
  eng = await addPerson(t, orgId, "eng@acme.test");
  sales = await addPerson(t, orgId, "sales@acme.test");
  const g = await addGroup(t, orgId, "Eng", [eng.id]);
  const company = (await call(t, owner, "GET", "/v1/spaces")).json().spaces.find((s: { kind: string }) => s.kind === "company").id;
  const engSpace = await createSpace(t, eng, { name: "Eng", kind: "team", members: [{ principalType: "group", principalId: g, role: "editor" }] });
  await upload(t, owner, company, "handbook.md", "# Handbook\n\nThe office opens at 8 in the morning.");
  await upload(t, eng, engSpace.id, "runbook.md", "# Runbook\n\nRotate the deploy keys every quarter, codename KEYROT.");
});
afterAll(async () => { await t?.close(); });

const rpc = (who: Who | null, body: unknown, slug = "acme") =>
  t.app.inject({ method: "POST", url: `/mcp/${slug}`, headers: { ...(who ? who.headers : {}), accept: "application/json, text/event-stream" }, payload: body as object });

describe("MCP server", () => {
  it("initialize negotiates the protocol version and advertises tools", async () => {
    const r = await rpc(eng, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "claude", version: "1" } } });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "tavix-work" } } });
    const unknown = await rpc(eng, { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
    expect(unknown.json().result.protocolVersion).toBe(MCP_PROTOCOL_VERSIONS[0]);
    const n = await rpc(eng, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(n.statusCode).toBe(202);
    expect(n.body).toBe("");
  });

  it("tools/list has exactly search and answer", async () => {
    const r = await rpc(eng, { jsonrpc: "2.0", id: "a", method: "tools/list" });
    expect(r.json().result.tools.map((x: { name: string }) => x.name)).toEqual(["search", "answer"]);
    expect(r.json().result.tools[0].inputSchema.required).toEqual(["query"]);
  });

  it("tools/call search and answer apply the two-key rule", async () => {
    const s = await rpc(eng, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search", arguments: { query: "rotate deploy keys" } } });
    expect(s.json().result.isError).toBe(false);
    expect(s.json().result.content[0].text).toContain("KEYROT");
    expect(s.json().result.structuredContent.results[0]).toMatchObject({ title: "runbook.md", space: "Eng" });
    const denied = await rpc(sales, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "search", arguments: { query: "rotate deploy keys" } } });
    expect(denied.body).not.toContain("KEYROT");
    const a = await rpc(sales, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "answer", arguments: { question: "When does the office open in the morning?" } } });
    expect(a.json().result.content[0].text).toMatch(/office opens at 8 in the morning \[\d\]/);
    expect(a.json().result.structuredContent.citations[0].title).toBe("handbook.md");
    const bad = await rpc(eng, { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "answer", arguments: {} } });
    expect(bad.json().error.code).toBe(-32602);
    const tool = await rpc(eng, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "delete_everything", arguments: {} } });
    expect(tool.json().error).toMatchObject({ code: -32602 });
  });

  it("batches, ping, unknown methods and malformed requests", async () => {
    const r = await rpc(eng, [{ jsonrpc: "2.0", id: 1, method: "ping" }, { jsonrpc: "2.0", method: "notifications/cancelled" }, { jsonrpc: "2.0", id: 2, method: "resources/list" }, { id: 3 }]);
    expect(r.json()).toEqual([
      { jsonrpc: "2.0", id: 1, result: {} },
      { jsonrpc: "2.0", id: 2, error: { code: -32601, message: "Method not found: resources/list" } },
      { jsonrpc: "2.0", id: 3, error: { code: -32600, message: "Invalid request" } },
    ]);
  });

  it("TST-core-p2-006: oversized batches are refused before any tool runs", async () => {
    const big = Array.from({ length: 21 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "tools/call", params: { name: "search", arguments: { query: "office" } } }));
    const r = await rpc(eng, big);
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatchObject({ code: -32600 });
    expect((await rpc(eng, big.slice(0, 20))).statusCode).toBe(200);
  });

  it("auth: bearer required (with WWW-Authenticate), org slug must be the caller's, GET is 405", async () => {
    const none = await rpc(null, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(none.statusCode).toBe(401);
    expect(none.headers["www-authenticate"]).toMatch(/^Bearer/);
    expect((await rpc(eng, { jsonrpc: "2.0", id: 1, method: "tools/list" }, "globex")).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: "/mcp/acme", headers: eng.headers })).statusCode).toBe(405);
  });

  it("every tool call is audited", async () => {
    const rows = await t.ctx.db.select().from(audit).where(and(eq(audit.orgId, orgId), eq(audit.action, "knowledge.mcp.call")));
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(rows.every((r) => r.actor.startsWith("mcp:"))).toBe(true);
    const s = await t.ctx.db.select().from(audit).where(and(eq(audit.orgId, orgId), eq(audit.action, "knowledge.mcp.search")));
    expect(s.length).toBeGreaterThanOrEqual(2);
  });
});

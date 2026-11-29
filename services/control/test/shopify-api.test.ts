// Shopify user API + instance tool endpoint: tool definitions, shop_context, multi-store selection, overview, user restore, secrecy.
import { createMockShopify, type MockShopify } from "@hermes/mock-shopify";
import { SHOPIFY_UNSUPPORTED } from "@hermes/protocol";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audit, shopifyAgentConnections, shopifyChanges } from "../src/db/schema";
import { SHOPIFY_TOOLS_AGENT, SHOPIFY_TOOLS_HERMES } from "../src/services/shopify/tools";
import { type FakeFetch, instanceToken, instHeaders, makeApp, signup, type TestApp } from "./helpers";
import { PRODUCT_UPDATE } from "./shopify-fixtures";

let t: TestApp;
let a: MockShopify;
let b: MockShopify;
let u: Awaited<ReturnType<typeof signup>>;
let storeA: { id: string; shop: string };
let storeB: { id: string; shop: string };
let inst: Record<string, string>;
const tokenA = `shpat_${"a".repeat(32)}`;
const tokenB = `shpat_${"b".repeat(32)}`;
const bodies: string[] = [];

beforeAll(async () => {
  a = createMockShopify({ seed: "demo", token: tokenA });
  b = createMockShopify({ seed: "demo", shop: "second-store.myshopify.com", token: tokenB });
  const route = ((url: string, init: RequestInit) => (new URL(url).host === b.shop ? b : a).fetch(url, init)) as unknown as FakeFetch;
  t = await makeApp({ fetch: route });
  u = await signup(t);
  const connect = async (mock: MockShopify) => {
    const r = await t.app.inject({ method: "POST", url: "/v1/shopify/connect/token", headers: u.headers, payload: { shop: mock.shop, token: mock.token } });
    bodies.push(r.body);
    expect(r.statusCode).toBe(201);
    return r.json() as { id: string; shop: string };
  };
  storeA = await connect(a);
  storeB = await connect(b);
  inst = instHeaders(instanceToken(t, u.auth.user.id));
}, 240_000);
afterAll(async () => { await t?.close(); });

const tool = async (name: string, args: Record<string, unknown> = {}, headers = inst) => {
  const r = await t.app.inject({ method: "POST", url: "/internal/shopify/tool", headers, payload: { tool: name, args } });
  bodies.push(r.body);
  return r;
};
const sc = (r: { json(): any }) => r.json().structuredContent as Record<string, any>;
const api = async (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown, headers = u.headers) => {
  const r = await t.app.inject({ method, url, headers, ...(payload !== undefined ? { payload: payload as never } : {}) });
  bodies.push(r.body);
  return r;
};

describe("tool definitions", () => {
  const reads = ["shop_context", "shopify_store_overview", "shopify_graphql_query", "shopify_bulk_query", "version_history", "version_show"];
  const writes = ["shopify_graphql_mutation", "version_restore"];

  it("Hermes and agent sets have the right tools, schemas and read-only hints", () => {
    const h = SHOPIFY_TOOLS_HERMES.map((x) => x.name);
    const g = SHOPIFY_TOOLS_AGENT.map((x) => x.name);
    expect(new Set(h).size).toBe(h.length);
    expect(new Set(g).size).toBe(g.length);
    for (const n of [...reads, ...writes]) { expect(h).toContain(n); expect(g).toContain(n); }
    for (const n of ["coding_agents_status", "coding_task_delegate", "coding_task_status", "coding_task_cancel"]) { expect(h).toContain(n); expect(g).not.toContain(n); }
    for (const n of ["coding_task_wait", "coding_task_progress", "coding_task_complete", "coding_task_fail"]) { expect(g).toContain(n); expect(h).not.toContain(n); }
    for (const tl of [...SHOPIFY_TOOLS_HERMES, ...SHOPIFY_TOOLS_AGENT]) {
      expect(tl.title.length, tl.name).toBeGreaterThan(2);
      expect(tl.description.length, tl.name).toBeGreaterThan(20);
      expect((tl.inputSchema as { type: string }).type).toBe("object");
      expect(typeof tl.annotations.readOnlyHint, tl.name).toBe("boolean");
    }
    const hint = (set: typeof SHOPIFY_TOOLS_HERMES, n: string) => set.find((x) => x.name === n)!.annotations.readOnlyHint;
    for (const n of reads) { expect(hint(SHOPIFY_TOOLS_HERMES, n), n).toBe(true); expect(hint(SHOPIFY_TOOLS_AGENT, n), n).toBe(true); }
    for (const n of writes) { expect(hint(SHOPIFY_TOOLS_HERMES, n), n).toBe(false); expect(hint(SHOPIFY_TOOLS_AGENT, n), n).toBe(false); }
    expect(hint(SHOPIFY_TOOLS_HERMES, "coding_agents_status")).toBe(true);
    expect(hint(SHOPIFY_TOOLS_HERMES, "coding_task_status")).toBe(true);
    expect(hint(SHOPIFY_TOOLS_HERMES, "coding_task_delegate")).toBe(false);
    expect(hint(SHOPIFY_TOOLS_HERMES, "coding_task_cancel")).toBe(false);
    const mut = SHOPIFY_TOOLS_AGENT.find((x) => x.name === "shopify_graphql_mutation")!;
    expect((mut.inputSchema as { required: string[] }).required).toEqual(expect.arrayContaining(["document", "confirm_shop", "reason"]));
    // only Hermes picks a store
    expect(Object.keys((SHOPIFY_TOOLS_HERMES.find((x) => x.name === "shop_context")!.inputSchema as { properties: object }).properties)).toContain("shop");
    expect(Object.keys((SHOPIFY_TOOLS_AGENT.find((x) => x.name === "shop_context")!.inputSchema as { properties: object }).properties)).not.toContain("shop");
  });
});

describe("POST /internal/shopify/tool", () => {
  it("needs an instance token", async () => {
    expect((await t.app.inject({ method: "POST", url: "/internal/shopify/tool", payload: { tool: "shop_context" } })).statusCode).toBe(401);
    expect((await tool("shop_context", {}, u.headers)).statusCode).toBe(401); // a user bearer is not an instance
    expect((await tool("shop_context", {}, { authorization: "Instance nope" })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/internal/shopify/status" })).statusCode).toBe(401);
  });

  it("shop_context describes the default store", async () => {
    const r = await tool("shop_context");
    expect(r.statusCode).toBe(200);
    expect(r.json().isError).toBeUndefined();
    expect(JSON.parse(r.json().content[0].text)).toEqual(sc(r));
    const c = sc(r);
    expect(c).toMatchObject({ ok: true, shop: a.shop, api_version: "2026-04", mode: "storefront", confirm_high_risk: false, writes_allowed: true, state: "connected" });
    expect(c.scopes_granted.length).toBeGreaterThan(10);
    expect(c.scopes_core).toHaveLength(30);
    expect(Array.isArray(c.scopes_missing)).toBe(true);
    expect(c.domains.map((d: { id: string }) => d.id)).toContain("catalog");
    expect(c.domains.every((d: { ok: boolean }) => typeof d.ok === "boolean")).toBe(true);
    expect(c.not_possible).toEqual([...SHOPIFY_UNSUPPORTED]);
    expect(c.limits).toMatchObject({ query_cost: 1000, approval_wait_s: 280 });
    expect(c.hints.length).toBeGreaterThan(2);
    expect(c.other_stores).toEqual([{ shop: b.shop, is_default: false, state: "connected" }]);
    expect(c.client).toEqual({ kind: "hermes", label: "Vixi" });
  });

  it("selects the store with args.shop and reports unknown ones", async () => {
    expect(sc(await tool("shop_context", { shop: "second-store" })).shop).toBe(b.shop);
    expect(sc(await tool("shop_context", { shop: b.shop })).shop).toBe(b.shop);
    const missing = await tool("shop_context", { shop: "nope-store" });
    expect(missing.statusCode).toBe(200);
    expect(missing.json().isError).toBe(true);
    expect(sc(missing).error.code).toBe("NOT_CONNECTED");
    const q = sc(await tool("shopify_graphql_query", { shop: b.shop, query: "{ shop { name myshopifyDomain } }" }));
    expect(q.data.shop.myshopifyDomain).toBe(b.shop);
    expect(sc(await tool("shopify_graphql_query", { query: "{ shop { myshopifyDomain } }" })).data.shop.myshopifyDomain).toBe(a.shop);
    expect((await api("PATCH", `/v1/shopify/stores/${storeB.id}`, { isDefault: true })).statusCode).toBe(200);
    expect(sc(await tool("shop_context")).shop).toBe(b.shop);
    expect((await api("PATCH", `/v1/shopify/stores/${storeA.id}`, { isDefault: true })).statusCode).toBe(200);
  });

  it("rejects unknown tools and bad bodies; agent-only tools are not Hermes tools", async () => {
    expect((await tool("nope")).statusCode).toBe(400);
    expect((await tool("coding_task_wait")).statusCode).toBe(400);
    expect((await t.app.inject({ method: "POST", url: "/internal/shopify/tool", headers: inst, payload: { args: {} } })).statusCode).toBe(400);
  });

  it("reads, writes with confirm_shop + reason, and reads History", async () => {
    const p = a.store.list("products")[0]!;
    const q = sc(await tool("shopify_graphql_query", { query: "query Q($id: ID!) { product(id: $id) { id title } }", variables: { id: p.id } }));
    expect(q).toMatchObject({ ok: true, data: { product: { id: p.id } } });
    expect(q.cost).toBeTruthy();

    const noConfirm = await tool("shopify_graphql_mutation", { document: PRODUCT_UPDATE, variables: { product: { id: p.id, title: "Via endpoint" } }, reason: "api test" });
    expect(sc(noConfirm).error.code).toBe("SHOP_CONFIRMATION_REQUIRED");
    expect(noConfirm.json().isError).toBe(true);
    expect((await api("PATCH", `/v1/shopify/stores/${storeA.id}`, { approvalMode: "full_auto" })).statusCode).toBe(200);
    const m = await tool("shopify_graphql_mutation", { document: PRODUCT_UPDATE, variables: { product: { id: p.id, title: "Via endpoint" } }, reason: "api test", confirm_shop: a.shop });
    expect(sc(m)).toMatchObject({ ok: true, approval: "not_required", change_status: "completed" });
    expect(String(a.store.get("products", p.id)!.title)).toBe("Via endpoint");
    const h = sc(await tool("version_history", { limit: 1 }));
    expect(h.changes[0]).toMatchObject({ seq: sc(m).history.seq, client: "Vixi", status: "completed", restorable: true });
    const [row] = await t.ctx.db.select().from(shopifyChanges).where(eq(shopifyChanges.id, sc(m).history.changeId));
    expect(row).toMatchObject({ clientKind: "hermes", clientLabel: "Vixi", storeId: storeA.id });
  });

  it("answers the overview in sections and reports a missing scope per section", async () => {
    const ok = sc(await tool("shopify_store_overview"));
    expect(ok.shop).toBeTruthy();
    expect(Object.keys(ok.sections).length).toBeGreaterThan(4);
    const orig = a.scopes;
    a.setScopes(orig.filter((s) => !/orders/.test(s)));
    try {
      const r = (await api("GET", `/v1/shopify/stores/${storeA.id}/overview`)).json();
      const failed = Object.values(r.sections as Record<string, { ok: boolean; missing_scope?: string }>).filter((s) => !s.ok);
      expect(failed.length).toBeGreaterThan(0);
      expect(failed.some((s) => s.missing_scope?.includes("orders"))).toBe(true);
      expect(Object.values(r.sections as Record<string, { ok: boolean }>).some((s) => s.ok)).toBe(true);
    } finally { a.setScopes(orig); }
  });
});

describe("GET /internal/shopify/status", () => {
  it("lists stores and coding agents with their connection state", async () => {
    const now = new Date(t.clock.now());
    await t.ctx.db.insert(shopifyAgentConnections).values([
      { userId: u.auth.user.id, storeId: storeA.id, kind: "claude_code", label: "Claude on laptop", tokenHash: "a".repeat(64), tokenPrefix: "tvx_sa_aaaaa", lastSeenAt: new Date(now.getTime() - 5_000) },
      { userId: u.auth.user.id, storeId: storeA.id, kind: "codex", label: "Codex idle", tokenHash: "b".repeat(64), tokenPrefix: "tvx_sa_bbbbb", lastSeenAt: new Date(now.getTime() - 10 * 60_000) },
      { userId: u.auth.user.id, storeId: storeA.id, kind: "codex", label: "Codex revoked", tokenHash: "c".repeat(64), tokenPrefix: "tvx_sa_ccccc", lastSeenAt: now, revokedAt: now },
    ]);
    const r = await t.app.inject({ method: "GET", url: "/internal/shopify/status", headers: inst });
    expect(r.statusCode).toBe(200);
    const s = r.json();
    expect(s.stores).toEqual([
      { shop: a.shop, isDefault: true, state: "connected", approvalMode: "full_auto" },
      { shop: b.shop, isDefault: false, state: "connected", approvalMode: "storefront" },
    ]);
    expect(s.agents).toEqual(expect.arrayContaining([{ kind: "claude_code", label: "Claude on laptop", connected: true }, { kind: "codex", label: "Codex idle", connected: false }]));
    expect(s.agents.some((x: { label: string }) => x.label === "Codex revoked")).toBe(false);
    const other = await signup(t);
    const noStores = await t.app.inject({ method: "GET", url: "/internal/shopify/status", headers: instHeaders(instanceToken(t, other.auth.user.id)) });
    expect(noStores.json()).toEqual({ stores: [], agents: [] });
    const none = await t.app.inject({ method: "POST", url: "/internal/shopify/tool", headers: instHeaders(instanceToken(t, other.auth.user.id)), payload: { tool: "shop_context", args: {} } });
    expect(sc(none).error.code).toBe("NOT_CONNECTED");
  });
});

describe("user restore endpoint", () => {
  it("dry-runs, restores as the user without an approval, and reports conflicts as 409", async () => {
    expect((await api("PATCH", `/v1/shopify/stores/${storeA.id}`, { approvalMode: "all_mutations" })).statusCode).toBe(200); // would ask Hermes; the owner pressing Restore does not wait
    const p = a.store.list("products")[1]!;
    const was = String(p.title);
    expect((await api("PATCH", `/v1/shopify/stores/${storeA.id}`, { approvalMode: "full_auto" })).statusCode).toBe(200);
    const m = sc(await tool("shopify_graphql_mutation", { document: PRODUCT_UPDATE, variables: { product: { id: p.id, title: "To be restored" } }, reason: "api restore test", confirm_shop: a.shop }));
    const changeId = m.history.changeId as string;
    await api("PATCH", `/v1/shopify/stores/${storeA.id}`, { approvalMode: "all_mutations" });

    const dry = await api("POST", `/v1/shopify/changes/${changeId}/restore`, { dryRun: true });
    expect(dry.statusCode).toBe(200);
    expect(dry.json()).toMatchObject({ dryRun: true, wouldRestore: 1, conflicts: 0 });
    expect(String(a.store.get("products", p.id)!.title)).toBe("To be restored");

    // a later edit makes the restore a conflict
    await api("PATCH", `/v1/shopify/stores/${storeA.id}`, { approvalMode: "full_auto" });
    await tool("shopify_graphql_mutation", { document: PRODUCT_UPDATE, variables: { product: { id: p.id, title: "Edited again" } }, reason: "newer edit", confirm_shop: a.shop });
    await api("PATCH", `/v1/shopify/stores/${storeA.id}`, { approvalMode: "all_mutations" });
    const conflict = await api("POST", `/v1/shopify/changes/${changeId}/restore`, {});
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe("conflict");
    const forced = await api("POST", `/v1/shopify/changes/${changeId}/restore`, { force: true });
    expect(forced.statusCode).toBe(200);
    expect(forced.json()).toMatchObject({ dryRun: false, failed: null });
    expect(String(a.store.get("products", p.id)!.title)).toBe(was);

    const [orig] = await t.ctx.db.select().from(shopifyChanges).where(eq(shopifyChanges.id, changeId));
    expect(orig!.status).toBe("restored");
    const [rest] = await t.ctx.db.select().from(shopifyChanges).where(eq(shopifyChanges.restoreOf, changeId));
    expect(rest).toMatchObject({ clientKind: "user", clientLabel: "You", status: "completed", approval: "approved" });
    const au = (await t.ctx.db.select().from(audit).where(eq(audit.action, "shopify.restore"))).find((x) => (x.meta as { changeId?: string }).changeId === rest!.id)!;
    expect(au.actor).toBe(`user:${u.auth.device.id}`);
    expect((await api("POST", `/v1/shopify/changes/${changeId}/restore`, {})).statusCode).toBe(409); // already restored
    expect((await api("POST", `/v1/shopify/changes/${crypto.randomUUID()}/restore`, {})).statusCode).toBe(404);
    expect((await api("POST", `/v1/shopify/changes/not-a-uuid/restore`, {})).statusCode).toBe(404);
    expect((await api("POST", `/v1/shopify/changes/${changeId}/restore`, { force: "yes" })).statusCode).toBe(400);
    const stranger = await signup(t);
    expect((await api("POST", `/v1/shopify/changes/${changeId}/restore`, {}, stranger.headers)).statusCode).toBe(404);
    expect((await api("GET", `/v1/shopify/changes?storeId=${storeA.id}`, undefined, stranger.headers)).statusCode).toBe(404);
    expect((await t.app.inject({ method: "POST", url: `/v1/shopify/changes/${changeId}/restore`, payload: {} })).statusCode).toBe(401);
  });
});

describe("secrecy", () => {
  it("no response, log line, audit row or change row ever contains an Admin token", async () => {
    // exercise failures too
    a.failNext("500", { when: "query" });
    await tool("shopify_graphql_query", { query: "{ shop { name } }" });
    await api("POST", `/v1/shopify/stores/${storeB.id}/check`);
    await api("GET", "/v1/shopify/stores");
    await api("GET", "/v1/connections");
    await api("GET", "/v1/shopify/changes?limit=100");
    await api("GET", "/v1/shopify/approvals");
    const all = bodies.join("\n") + t.logs.join("\n") + JSON.stringify(await t.ctx.db.select().from(audit)) + JSON.stringify(await t.ctx.db.select().from(shopifyChanges));
    for (const tok of [tokenA, tokenB]) expect(all).not.toContain(tok);
    expect(JSON.stringify(await t.ctx.vault.list(u.auth.user.id))).not.toContain(tokenA);
  });
});

// S1: admin view of Shopify Store Ops (GET /v1/admin/shopify, /users/:userId).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { shopifyAgentConnections, shopifyApprovals, shopifyChanges, shopifyCodingTasks, shopifyStores } from "../src/db/schema";
import { signup, type TestApp, makeApp } from "./helpers";

let t: TestApp;
let admin: Awaited<ReturnType<typeof signup>>;
beforeAll(async () => {
  t = await makeApp({ env: { ADMIN_EMAILS: "alex@example.com" } });
  admin = await signup(t, { email: "alex@example.com" });
});
afterAll(async () => { await t?.close(); });

const HASH = "f".repeat(64);
const SECRET_PREFIX = "tvx_sa_AbCd";

describe("admin shopify", () => {
  it("requires role=admin", async () => {
    const u = await signup(t);
    for (const url of ["/v1/admin/shopify", `/v1/admin/shopify/users/${u.auth.user.id}`]) {
      expect((await t.app.inject({ method: "GET", url, headers: u.headers })).statusCode).toBe(403);
      expect((await t.app.inject({ method: "GET", url })).statusCode).toBe(401);
    }
  });

  it("is empty with no stores", async () => {
    const res = await t.app.inject({ method: "GET", url: "/v1/admin/shopify", headers: admin.headers });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      stores: { connected: 0, needsAttention: 0, disconnected: 0, total: 0 },
      agents: { claude_code: { connected: 0, total: 0 }, codex: { connected: 0, total: 0 } },
      openApprovals: 0, highRisk24h: 0, failedDisconnected: [],
    });
  });

  it("summarises stores, agents, approvals and changes, and shows a user without secrets", async () => {
    const u = await signup(t);
    const db = t.ctx.db;
    const now = new Date(t.clock.now());
    const [ok] = await db.insert(shopifyStores).values({ userId: u.auth.user.id, shop: "acme.myshopify.com", name: "Acme", installKind: "oauth", state: "connected", isDefault: true, vaultItemId: "11111111-1111-4111-8111-111111111111", scopes: ["write_products"], lastCheckOk: true }).returning();
    const [bad] = await db.insert(shopifyStores).values({ userId: u.auth.user.id, shop: "revoked.myshopify.com", installKind: "custom_app_token", state: "needs_attention", lastCheckOk: false, lastCheckError: "Shopify rejected the token (401)", lastCheckAt: now }).returning();
    await db.insert(shopifyStores).values({ userId: u.auth.user.id, shop: "gone.myshopify.com", installKind: "oauth", state: "disconnected" });

    await db.insert(shopifyAgentConnections).values([
      { userId: u.auth.user.id, storeId: ok!.id, kind: "claude_code", label: "Laptop", tokenHash: HASH, tokenPrefix: SECRET_PREFIX, lastSeenAt: new Date(t.clock.now() - 10_000) },
      { userId: u.auth.user.id, storeId: ok!.id, kind: "codex", label: "Server", tokenHash: "e".repeat(64), tokenPrefix: "tvx_sa_ZzZz", lastSeenAt: new Date(t.clock.now() - 10 * 60_000) },
      { userId: u.auth.user.id, storeId: ok!.id, kind: "codex", label: "Old", tokenHash: "d".repeat(64), tokenPrefix: "tvx_sa_Old1", lastSeenAt: now, revokedAt: now },
    ]);

    await db.insert(shopifyApprovals).values([
      { userId: u.auth.user.id, storeId: ok!.id, clientKind: "claude_code", clientLabel: "Claude Code", title: "Refund $24.00 on order #1042", risk: "high", reason: "customer asked", expiresAt: new Date(t.clock.now() + 200_000) },
      { userId: u.auth.user.id, storeId: ok!.id, clientKind: "hermes", clientLabel: "Hermes", title: "Old", risk: "normal", reason: "x", expiresAt: new Date(t.clock.now() - 1000) },
      { userId: u.auth.user.id, storeId: ok!.id, clientKind: "hermes", clientLabel: "Hermes", title: "Decided", risk: "normal", reason: "x", status: "approved", expiresAt: new Date(t.clock.now() + 200_000) },
    ]);

    const change = (seq: number, over: Partial<typeof shopifyChanges.$inferInsert> = {}) => ({
      userId: u.auth.user.id, storeId: ok!.id, shop: ok!.shop, seq, clientKind: "hermes" as const, clientLabel: "Hermes",
      title: `Change ${seq}`, reason: "r", docSha256: HASH, varsSha256: HASH, status: "completed" as const,
      entries: [{ before: { secret: "BEFORE" }, inverse: "INVERSE" }], ...over,
    });
    await db.insert(shopifyChanges).values([
      change(1), change(2, { clientKind: "claude_code", clientLabel: "Claude Code", risk: "high", title: "Refund $24.00 on order #1042" }),
      change(3, { clientKind: "codex", clientLabel: "Codex", status: "denied", approval: "denied" }),
      change(4, { createdAt: new Date(t.clock.now() - 3 * 86_400_000) }), // older than 24 h
    ]);
    const [agent] = await db.select().from(shopifyAgentConnections).limit(1);
    await db.insert(shopifyCodingTasks).values({ userId: u.auth.user.id, storeId: ok!.id, title: "Add a size guide section", brief: "BRIEF-SECRET-TEXT-123", preferredKind: "claude_code", status: "claimed", claimedBy: agent!.id });

    const res = await t.app.inject({ method: "GET", url: "/v1/admin/shopify", headers: admin.headers });
    expect(res.statusCode, res.body).toBe(200);
    const o = res.json();
    expect(o.stores).toEqual({ connected: 1, needsAttention: 1, disconnected: 1, total: 3 });
    expect(o.agents).toEqual({ claude_code: { connected: 1, total: 1 }, codex: { connected: 0, total: 1 } });
    expect(o.openApprovals).toBe(1);
    expect(o.changes24h).toEqual({ hermes: 1, claude_code: 1, codex: 1, user: 0 });
    expect(o.highRisk24h).toBe(1);
    const shops = o.failedDisconnected.map((f: { shop: string }) => f.shop).sort();
    expect(shops).toEqual(["gone.myshopify.com", "revoked.myshopify.com"]);
    expect(o.failedDisconnected.find((f: { storeId: string }) => f.storeId === bad!.id)).toMatchObject({ email: u.email, state: "needs_attention", lastCheckError: "Shopify rejected the token (401)" });

    const detail = await t.app.inject({ method: "GET", url: `/v1/admin/shopify/users/${u.auth.user.id}`, headers: admin.headers });
    expect(detail.statusCode, detail.body).toBe(200);
    const d = detail.json();
    expect(d.user).toMatchObject({ id: u.auth.user.id, email: u.email });
    expect(d.stores).toHaveLength(3);
    expect(d.agents).toHaveLength(3);
    expect(d.agents.find((a: { label: string }) => a.label === "Laptop")).toMatchObject({ kind: "claude_code", tokenPrefix: SECRET_PREFIX, connected: true, shop: "acme.myshopify.com" });
    expect(d.agents.find((a: { label: string }) => a.label === "Server").connected).toBe(false);
    expect(d.agents.find((a: { label: string }) => a.label === "Old").connected).toBe(false);
    expect(d.changes).toHaveLength(4);
    expect(d.changes[0]).toMatchObject({ client: { kind: expect.any(String), label: expect.any(String) }, title: expect.any(String), risk: expect.any(String), status: expect.any(String) });
    expect(d.codingTasks).toHaveLength(1);
    expect(d.codingTasks[0]).toMatchObject({ title: "Add a size guide section", status: "claimed", claimedBy: { kind: "claude_code" } });

    // No secrets anywhere in either payload.
    const raw = res.body + detail.body;
    for (const forbidden of [HASH, "vault", "11111111-1111-4111-8111-111111111111", "BEFORE", "INVERSE", "BRIEF-SECRET-TEXT-123", "tokenHash", "token_hash", "access_token"]) {
      expect(raw, forbidden).not.toContain(forbidden);
    }
  });

  it("caps changes at 50 and 404s unknown users, 400s bad ids", async () => {
    const u = await signup(t);
    const [s] = await t.ctx.db.insert(shopifyStores).values({ userId: u.auth.user.id, shop: "many.myshopify.com", installKind: "oauth" }).returning();
    await t.ctx.db.insert(shopifyChanges).values(Array.from({ length: 60 }, (_, i) => ({
      userId: u.auth.user.id, storeId: s!.id, shop: s!.shop, seq: i + 1, clientKind: "user" as const, clientLabel: "You", title: `c${i}`, reason: "r", docSha256: HASH, varsSha256: HASH,
    })));
    const d = (await t.app.inject({ method: "GET", url: `/v1/admin/shopify/users/${u.auth.user.id}`, headers: admin.headers })).json();
    expect(d.changes).toHaveLength(50);
    expect(d.changes[0].seq).toBeGreaterThan(d.changes[49].seq);
    expect((await t.app.inject({ method: "GET", url: "/v1/admin/shopify/users/00000000-0000-4000-8000-000000000000", headers: admin.headers })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: "/v1/admin/shopify/users/nope", headers: admin.headers })).statusCode).toBe(400);
  });
});

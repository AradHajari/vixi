// Shopify Store Ops: connecting stores (custom-app token, OAuth install), multi-store, health check, disconnect, connections mirroring.
import { SHOPIFY_SCOPES, shopifyMissingScopes } from "@hermes/protocol";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audit, connectionFlows, shopifyAgentConnections, shopifyApprovals, shopifyCodingTasks, shopifyStores, vaultItems } from "../src/db/schema";
import { userChannel } from "../src/lib/events";
import { oauthHmac } from "../src/services/shopify/oauth";
import { json, listen, makeApp, signup, type TestApp } from "./helpers";

const CORE = [...SHOPIFY_SCOPES.core];
const SECRET = "shpss_test_secret";

/** A tiny Admin API: tokens map to granted scopes; `revoked` makes a token answer 401. */
function fakeShopify() {
  const tokens = new Map<string, string[]>();
  const revoked = new Set<string>();
  const calls: string[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    calls.push(url);
    const m = /^https:\/\/([a-z0-9-]+\.myshopify\.com)\/admin\/(api\/[\d-]+\/graphql\.json|oauth\/access_token)$/.exec(url);
    if (!m) return json(404, {});
    if (m[2] === "oauth/access_token") {
      const b = JSON.parse(String(init.body));
      if (b.client_id !== "cid" || b.client_secret !== SECRET || b.code !== "good-code") return json(400, { error: "invalid_request" });
      tokens.set("shpat_from_oauth", CORE);
      return json(200, { access_token: "shpat_from_oauth", scope: CORE.join(",") });
    }
    const token = (init.headers as Record<string, string>)["x-shopify-access-token"] ?? "";
    if (!tokens.has(token) || revoked.has(token)) return json(401, { errors: "[API] Invalid API key or access token" });
    return json(200, {
      data: { shop: { name: `Shop of ${m[1]}`, currencyCode: "USD", plan: { displayName: "Basic" } }, currentAppInstallation: { accessScopes: tokens.get(token)!.map((handle) => ({ handle })) } },
      extensions: { cost: { requestedQueryCost: 3, actualQueryCost: 3, throttleStatus: { maximumAvailable: 2000, currentlyAvailable: 1990, restoreRate: 100 } } },
    });
  };
  return { tokens, revoked, calls, fetch };
}

const fake = fakeShopify();
fake.tokens.set("shpat_good_token_1", CORE);
fake.tokens.set("shpat_good_token_2", CORE);
fake.tokens.set("shpat_scoped_partial", ["read_products"]);
fake.tokens.set("shpat_no_scopes", []);

let t: TestApp;
let off: TestApp;
beforeAll(async () => {
  t = await makeApp({ env: { SHOPIFY_CLIENT_ID: "cid", SHOPIFY_CLIENT_SECRET: SECRET }, fetch: fake.fetch });
  off = await makeApp({ fetch: fake.fetch });
}, 240_000);
afterAll(async () => { await t?.close(); await off.close(); });

const post = (app: TestApp, h: Record<string, string>, url: string, payload: unknown = {}) => app.app.inject({ method: "POST", url, headers: h, payload: payload as never });
const get = (app: TestApp, h: Record<string, string>, url: string) => app.app.inject({ method: "GET", url, headers: h });
const connectToken = (h: Record<string, string>, shop: string, token: string) => post(t, h, "/v1/shopify/connect/token", { shop, token });
const conn = async (h: Record<string, string>, app: TestApp = t) => ((await get(app, h, "/v1/connections")).json() as Array<{ id: string; state: string; account?: string | null; configured: boolean; needsReconnect?: boolean }>).find((c) => c.id === "shopify")!;

describe("connect with a custom-app token", () => {
  it("validates the token against the shop, stores it only in the vault and never returns it", async () => {
    const u = await signup(t);
    const r = await connectToken(u.headers, "Acme", "shpat_good_token_1");
    expect(r.statusCode).toBe(201);
    const store = r.json();
    expect(store).toMatchObject({ shop: "acme.myshopify.com", name: "Shop of acme.myshopify.com", state: "connected", isDefault: true, installKind: "custom_app_token", plan: "Basic", currency: "USD", approvalMode: "storefront", confirmHighRisk: false, needsReconnect: false });
    expect(store.scopes).toEqual([...CORE].sort());
    expect(store.missingScopes).toEqual([]);
    expect(r.body).not.toContain("shpat_good_token_1");
    expect((await get(t, u.headers, "/v1/shopify/stores")).body).not.toContain("shpat_good_token_1");

    const [row] = await t.ctx.db.select().from(shopifyStores).where(eq(shopifyStores.id, store.id));
    expect(row!.vaultItemId).toBeTruthy();
    const item = await t.ctx.vault.get(u.auth.user.id, row!.vaultItemId!);
    expect(item.values).toMatchObject({ shop: "acme.myshopify.com", access_token: "shpat_good_token_1", token: "shpat_good_token_1" });
    expect(item.values.scope).toContain("write_products");
    expect(t.logs.join("")).not.toContain("shpat_good_token_1");
    // The DB row has no secret columns.
    expect(JSON.stringify(row)).not.toContain("shpat_good_token_1");

    const [a] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "shopify.connect"), eq(audit.userId, u.auth.user.id)));
    expect(a).toMatchObject({ actor: `user:${u.auth.device.id}`, target: "acme.myshopify.com" });
    expect(JSON.stringify(a)).not.toContain("shpat_good_token_1");
  });

  it("rejects a bad token, a bad shop, a token without scopes; reports missing core scopes for a partial one", async () => {
    const u = await signup(t);
    const bad = await connectToken(u.headers, "acme", "shpat_wrong_token_0");
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe("invalid");
    expect(bad.body).not.toContain("shpat_wrong_token_0");
    expect((await connectToken(u.headers, "not a shop!!", "shpat_good_token_1")).statusCode).toBe(400);
    expect((await connectToken(u.headers, "evil.example.com", "shpat_good_token_1")).statusCode).toBe(400);
    const none = await connectToken(u.headers, "acme", "shpat_no_scopes");
    expect(none.statusCode).toBe(400);
    expect(none.json().error.message).toMatch(/no API access scopes/);
    expect((await get(t, u.headers, "/v1/shopify/stores")).json()).toEqual([]);
    expect((await post(t, u.headers, "/v1/shopify/connect/token", { shop: "acme" })).statusCode).toBe(400);

    const partial = await connectToken(u.headers, "partial.myshopify.com", "shpat_scoped_partial");
    expect(partial.statusCode).toBe(201);
    expect(partial.json().missingScopes).toEqual(shopifyMissingScopes(["read_products"]));
    expect(partial.json().missingScopes.length).toBeGreaterThan(5);
    expect(partial.json().needsReconnect).toBe(true);
  });

  it("requires sign-in and exposes config", async () => {
    expect((await t.app.inject({ method: "GET", url: "/v1/shopify/stores" })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "POST", url: "/v1/shopify/connect/token", payload: { shop: "a", token: "shpat_good_token_1" } })).statusCode).toBe(401);
    const u = await signup(t);
    const c = (await get(t, u.headers, "/v1/shopify/config")).json();
    expect(c).toMatchObject({ oauthConfigured: true, scopesTier: "core", apiVersion: "2026-04" });
    expect(c.requiredScopes.length).toBe(30);
    expect(c.domains.length).toBeGreaterThan(3);
    expect(c.unsupported.length).toBeGreaterThan(2);
    expect((await get(off, (await signup(off)).headers, "/v1/shopify/config")).json().oauthConfigured).toBe(false);
  });
});

describe("OAuth install", () => {
  const callbackQuery = (q: Record<string, string>, secret = SECRET) => {
    const full = { ...q, timestamp: "1700000000" };
    return new URLSearchParams({ ...full, hmac: oauthHmac(secret, full) }).toString();
  };
  const start = async (h: Record<string, string>, shop = "oauth-store") => {
    const r = await post(t, h, "/v1/shopify/connect/start", { shop });
    expect(r.statusCode).toBe(200);
    const url = new URL(r.json().url);
    return { url, state: url.searchParams.get("state")! };
  };

  it("answers 501 not_configured without the Shopify app", async () => {
    const u = await signup(off);
    const r = await post(off, u.headers, "/v1/shopify/connect/start", { shop: "acme" });
    expect(r.statusCode).toBe(501);
    expect(r.json().error.code).toBe("not_configured");
  });

  it("builds the authorize URL and completes through a signed callback", async () => {
    const u = await signup(t);
    const { url, state } = await start(u.headers);
    expect(url.origin + url.pathname).toBe("https://oauth-store.myshopify.com/admin/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("cid");
    expect(url.searchParams.get("redirect_uri")).toBe("https://api.test/v1/shopify/oauth/callback");
    expect(url.searchParams.get("scope")!.split(",").length).toBe(30);
    expect(state.length).toBeGreaterThan(20);

    const cb = await t.app.inject({ method: "GET", url: `/v1/shopify/oauth/callback?${callbackQuery({ code: "good-code", shop: "oauth-store.myshopify.com", state })}` });
    expect(cb.statusCode).toBe(200);
    expect(cb.headers["content-type"]).toContain("text/html");
    expect(cb.body).toContain('type:"hermes-oauth",ok:true');
    const stores = (await get(t, u.headers, "/v1/shopify/stores")).json();
    expect(stores).toHaveLength(1);
    expect(stores[0]).toMatchObject({ shop: "oauth-store.myshopify.com", installKind: "oauth", state: "connected" });
    expect((await conn(u.headers)).account).toBe("oauth-store.myshopify.com");
    const [row] = await t.ctx.db.select().from(shopifyStores).where(eq(shopifyStores.id, stores[0].id));
    expect((await t.ctx.vault.get(u.auth.user.id, row!.vaultItemId!)).values.access_token).toBe("shpat_from_oauth");
    expect(t.logs.join("")).not.toContain("shpat_from_oauth");

    // Replayed state: the flow was consumed.
    const again = await t.app.inject({ method: "GET", url: `/v1/shopify/oauth/callback?${callbackQuery({ code: "good-code", shop: "oauth-store.myshopify.com", state })}` });
    expect(again.statusCode).toBe(400);
    expect(again.body).toContain('ok:false');
  });

  it("rejects a bad signature, a wrong shop, an unknown or expired state, and a failed exchange", async () => {
    const u = await signup(t);
    const { state } = await start(u.headers, "sig-store");
    const hit = (qs: string) => t.app.inject({ method: "GET", url: `/v1/shopify/oauth/callback?${qs}` });

    const forged = await hit(callbackQuery({ code: "good-code", shop: "sig-store.myshopify.com", state }, "wrong-secret"));
    expect(forged.statusCode).toBe(400);
    expect((await hit(`code=good-code&shop=sig-store.myshopify.com&state=${state}`)).statusCode).toBe(400); // no hmac at all
    const tampered = callbackQuery({ code: "good-code", shop: "sig-store.myshopify.com", state }).replace("good-code", "other-code");
    expect((await hit(tampered)).statusCode).toBe(400);
    // The state was not consumed by the failed attempts.
    const [flow] = await t.ctx.db.select().from(connectionFlows).where(eq(connectionFlows.oauthState, state));
    expect(flow!.state).toBe("pending");

    expect((await hit(callbackQuery({ code: "good-code", shop: "other-shop.myshopify.com", state }))).statusCode).toBe(400); // bound to another shop
    expect((await hit(callbackQuery({ code: "good-code", shop: "not-shopify.example.com", state }))).statusCode).toBe(400);
    expect((await hit(callbackQuery({ code: "good-code", shop: "sig-store.myshopify.com", state: "nope" }))).statusCode).toBe(400);

    const bad = await hit(callbackQuery({ code: "bad-code", shop: "sig-store.myshopify.com", state }));
    expect(bad.statusCode).toBe(502);
    expect(bad.body).toContain("ok:false");
    expect((await get(t, u.headers, "/v1/shopify/stores")).json()).toEqual([]);

    const s2 = await start(u.headers, "late-store");
    t.clock.advance(16 * 60_000);
    expect((await hit(callbackQuery({ code: "good-code", shop: "late-store.myshopify.com", state: s2.state }))).statusCode).toBe(400);
  });
});

describe("multi-store, default store, settings", () => {
  it("keeps several stores, one default, and lets the user switch it", async () => {
    const u = await signup(t);
    const a = (await connectToken(u.headers, "first-shop", "shpat_good_token_1")).json();
    const b = (await connectToken(u.headers, "second-shop", "shpat_good_token_2")).json();
    expect(a.isDefault).toBe(true);
    expect(b.isDefault).toBe(false);
    expect((await get(t, u.headers, "/v1/shopify/stores")).json().map((s: { shop: string }) => s.shop)).toEqual(["first-shop.myshopify.com", "second-shop.myshopify.com"]);

    const p = await t.app.inject({ method: "PATCH", url: `/v1/shopify/stores/${b.id}`, headers: u.headers, payload: { isDefault: true, approvalMode: "full_auto", confirmHighRisk: true } });
    expect(p.statusCode).toBe(200);
    expect(p.json()).toMatchObject({ isDefault: true, approvalMode: "full_auto", confirmHighRisk: true });
    const list = (await get(t, u.headers, "/v1/shopify/stores")).json();
    expect(list.map((s: { isDefault: boolean }) => s.isDefault)).toEqual([true, false]);
    expect(list[0].shop).toBe("second-shop.myshopify.com");
    expect((await conn(u.headers)).account).toBe("second-shop.myshopify.com");

    // strict body: unknown keys and invalid values are rejected
    expect((await t.app.inject({ method: "PATCH", url: `/v1/shopify/stores/${a.id}`, headers: u.headers, payload: { shop: "x" } })).statusCode).toBe(400);
    expect((await t.app.inject({ method: "PATCH", url: `/v1/shopify/stores/${a.id}`, headers: u.headers, payload: { approvalMode: "yolo" } })).statusCode).toBe(400);
    expect((await t.app.inject({ method: "PATCH", url: `/v1/shopify/stores/${a.id}`, headers: u.headers, payload: { isDefault: false } })).statusCode).toBe(400);

    // disconnecting the default promotes the other store
    expect((await t.app.inject({ method: "DELETE", url: `/v1/shopify/stores/${b.id}`, headers: u.headers })).statusCode).toBe(204);
    const after = (await get(t, u.headers, "/v1/shopify/stores")).json();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: a.id, isDefault: true });
  });

  it("does not let one user see or change another user's stores", async () => {
    const u1 = await signup(t);
    const u2 = await signup(t);
    const s = (await connectToken(u1.headers, "private-shop", "shpat_good_token_1")).json();
    expect((await get(t, u2.headers, "/v1/shopify/stores")).json()).toEqual([]);
    for (const [method, url] of [["POST", `/v1/shopify/stores/${s.id}/check`], ["PATCH", `/v1/shopify/stores/${s.id}`], ["DELETE", `/v1/shopify/stores/${s.id}`], ["GET", `/v1/shopify/stores/${s.id}/overview`]] as const) {
      const r = await t.app.inject({ method, url, headers: u2.headers, payload: method === "PATCH" ? { confirmHighRisk: true } : undefined });
      expect(r.statusCode, `${method} ${url}`).toBe(404);
    }
    expect((await t.app.inject({ method: "POST", url: "/v1/shopify/stores/not-a-uuid/check", headers: u1.headers })).statusCode).toBe(404);
    // same shop for two users is fine
    expect((await connectToken(u2.headers, "private-shop", "shpat_good_token_1")).statusCode).toBe(201);
  });

  it("reconnecting the same shop replaces the credential and keeps one row", async () => {
    const u = await signup(t);
    const a = (await connectToken(u.headers, "again-shop", "shpat_good_token_1")).json();
    const [before] = await t.ctx.db.select().from(shopifyStores).where(eq(shopifyStores.id, a.id));
    const b = (await connectToken(u.headers, "again-shop", "shpat_good_token_2")).json();
    expect(b.id).toBe(a.id);
    const [after] = await t.ctx.db.select().from(shopifyStores).where(eq(shopifyStores.id, a.id));
    expect(after!.vaultItemId).not.toBe(before!.vaultItemId);
    expect(await t.ctx.db.select().from(vaultItems).where(eq(vaultItems.id, before!.vaultItemId!))).toHaveLength(0);
    expect((await t.ctx.vault.get(u.auth.user.id, after!.vaultItemId!)).values.token).toBe("shpat_good_token_2");
  });
});

describe("health check", () => {
  it("flips to needs_attention when Shopify rejects the token, and recovers", async () => {
    fake.tokens.set("shpat_will_revoke", CORE);
    const u = await signup(t);
    const s = (await connectToken(u.headers, "health-shop", "shpat_will_revoke")).json();
    const sub = await listen([userChannel(u.auth.user.id)]);
    try {
      const ok = await post(t, u.headers, `/v1/shopify/stores/${s.id}/check`);
      expect(ok.json()).toMatchObject({ state: "connected", lastCheckOk: true, lastCheckError: null });
      expect(ok.json().lastCheckAt).toBeTruthy();

      fake.revoked.add("shpat_will_revoke");
      const bad = await post(t, u.headers, `/v1/shopify/stores/${s.id}/check`);
      expect(bad.statusCode).toBe(200);
      expect(bad.json()).toMatchObject({ state: "needs_attention", lastCheckOk: false, needsReconnect: true });
      expect(bad.json().lastCheckError).toMatch(/rejected/i);
      expect(await conn(u.headers)).toMatchObject({ state: "needs_attention", account: "health-shop.myshopify.com", needsReconnect: true });
      const ev = await sub.waitFor((m) => m.message.includes('"kind":"shopify_store"') && m.message.includes("needs_attention"));
      expect(JSON.parse(ev.message)).toMatchObject({ ch: "events", kind: "shopify_store", body: { id: s.id, state: "needs_attention" } });

      fake.revoked.delete("shpat_will_revoke");
      expect((await post(t, u.headers, `/v1/shopify/stores/${s.id}/check`)).json()).toMatchObject({ state: "connected", lastCheckOk: true });
      expect((await conn(u.headers)).state).toBe("connected");
    } finally { sub.close(); }
  });
});

describe("disconnect", () => {
  it("deletes the credential, revokes agents, ends coding tasks and cancels waiting approvals; history stays", async () => {
    const u = await signup(t);
    const userId = u.auth.user.id;
    const s = (await connectToken(u.headers, "bye-shop", "shpat_good_token_1")).json();
    const [row] = await t.ctx.db.select().from(shopifyStores).where(eq(shopifyStores.id, s.id));
    const vaultId = row!.vaultItemId!;
    const [agent] = await t.ctx.db.insert(shopifyAgentConnections).values({ userId, storeId: s.id, kind: "claude_code", label: "cc", tokenHash: "h".repeat(64), tokenPrefix: "tvx_sa_abcde" }).returning();
    const mk = (status: "queued" | "claimed" | "done") => t.ctx.db.insert(shopifyCodingTasks).values({ userId, storeId: s.id, title: `task ${status}`, brief: "do something useful", status, claimedBy: status === "claimed" ? agent!.id : null }).returning().then((r) => r[0]!);
    const queued = await mk("queued"), claimed = await mk("claimed"), done = await mk("done");
    const [appr] = await t.ctx.db.insert(shopifyApprovals).values({ userId, storeId: s.id, clientKind: "hermes", clientLabel: "Hermes", title: "x", risk: "normal", reason: "because", expiresAt: new Date(t.clock.now() + 60_000) }).returning();
    const sub = await listen([userChannel(userId)]);
    try {
      expect((await t.app.inject({ method: "DELETE", url: `/v1/shopify/stores/${s.id}`, headers: u.headers })).statusCode).toBe(204);
      await sub.waitFor((m) => m.message.includes('"kind":"shopify_store"') && m.message.includes("disconnected"));
    } finally { sub.close(); }

    expect(await t.ctx.db.select().from(vaultItems).where(eq(vaultItems.id, vaultId))).toHaveLength(0);
    const [a2] = await t.ctx.db.select().from(shopifyAgentConnections).where(eq(shopifyAgentConnections.id, agent!.id));
    expect(a2!.revokedAt).not.toBeNull();
    const tasks = await t.ctx.db.select().from(shopifyCodingTasks).where(eq(shopifyCodingTasks.storeId, s.id));
    const by = (id: string) => tasks.find((x) => x.id === id)!;
    expect(by(queued.id)).toMatchObject({ status: "cancelled" });
    expect(by(claimed.id)).toMatchObject({ status: "failed", error: "agent_revoked" });
    expect(by(done.id).status).toBe("done");
    const [ap] = await t.ctx.db.select().from(shopifyApprovals).where(eq(shopifyApprovals.id, appr!.id));
    expect(ap!.status).toBe("cancelled");
    expect((await get(t, u.headers, "/v1/shopify/stores")).json()).toEqual([]);
    expect(await conn(u.headers)).toMatchObject({ state: "not_connected", account: null });
    const [a] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "shopify.disconnect"), eq(audit.userId, userId)));
    expect(a).toMatchObject({ actor: `user:${u.auth.device.id}`, target: "bye-shop.myshopify.com", userId });
    // the row is kept (change history hangs off it) and can be reconnected
    const [kept] = await t.ctx.db.select().from(shopifyStores).where(eq(shopifyStores.id, s.id));
    expect(kept).toMatchObject({ state: "disconnected", vaultItemId: null, isDefault: false });
    const re = await connectToken(u.headers, "bye-shop", "shpat_good_token_1");
    expect(re.json()).toMatchObject({ id: s.id, state: "connected", isDefault: true });
  });
});

describe("connections list mirroring", () => {
  it("lists shopify as configured, mirrors the default store, starts as shop_install and disconnects every store", async () => {
    const u = await signup(t);
    expect(await conn(u.headers)).toMatchObject({ id: "shopify", state: "not_connected", configured: true });
    expect(await conn((await signup(off)).headers, off)).toMatchObject({ configured: true, state: "not_connected" });
    const st = await post(t, u.headers, "/v1/connections/shopify/start");
    expect(st.json()).toMatchObject({ kind: "shop_install", oauthConfigured: true });
    expect(st.json().message).toMatch(/store address/i);
    const stOff = await post(off, (await signup(off)).headers, "/v1/connections/shopify/start");
    expect(stOff.json()).toMatchObject({ kind: "shop_install", oauthConfigured: false });

    await connectToken(u.headers, "mirror-one", "shpat_good_token_1");
    await connectToken(u.headers, "mirror-two", "shpat_good_token_2");
    expect(await conn(u.headers)).toMatchObject({ state: "connected", account: "mirror-one.myshopify.com" });
    const sub = await listen([userChannel(u.auth.user.id)]);
    try {
      expect((await t.app.inject({ method: "DELETE", url: "/v1/connections/shopify", headers: u.headers })).statusCode).toBe(204);
      await sub.waitFor((m) => m.message.includes('"kind":"connection"') && m.message.includes('"id":"shopify"'));
    } finally { sub.close(); }
    expect((await get(t, u.headers, "/v1/shopify/stores")).json()).toEqual([]);
    expect(await conn(u.headers)).toMatchObject({ state: "not_connected", account: null });
  });
});

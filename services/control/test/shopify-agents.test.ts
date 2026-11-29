// Agent tokens: mint / verify / revoke / limit / throttle / connection window, and the user routes.
import { AGENT_CONNECTED_WINDOW_MS, AGENT_SEEN_THROTTLE_MS, AGENT_TOKEN_RE, MAX_ACTIVE_AGENTS } from "@hermes/protocol";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audit, shopifyAgentConnections } from "../src/db/schema";
import { sha256 } from "../src/lib/crypto";
import { mintAgentToken, resetAgentSeenThrottle, touchAgent, verifyAgentToken } from "../src/services/shopify/agents";
import { makeApp, signup, type TestApp } from "./helpers";
import { mint, seedStore } from "./shopify-agent-helpers";

let t: TestApp;
let u: Awaited<ReturnType<typeof signup>>;
let other: Awaited<ReturnType<typeof signup>>;
let store: Awaited<ReturnType<typeof seedStore>>;

beforeAll(async () => {
  t = await makeApp();
  u = await signup(t);
  other = await signup(t);
  store = await seedStore(t, u.auth.user.id);
});
afterAll(async () => { await t?.close(); });

const post = (url: string, headers: Record<string, string>, payload: unknown) => t.app.inject({ method: "POST", url, headers, payload: payload as object });

describe("agent tokens", () => {
  it("mints tvx_sa_ + 43 base64url chars and stores only the hash and a prefix", async () => {
    const m = mintAgentToken();
    expect(m.token).toMatch(AGENT_TOKEN_RE);
    expect(m.hash).toBe(sha256(m.token));
    expect(m.prefix).toBe(m.token.slice(0, 12));
    expect(mintAgentToken().token).not.toBe(m.token);
  });

  it("create route returns the plaintext once with the commands; list never shows it", async () => {
    const res = await post(`/v1/shopify/stores/${store.id}/agents`, u.headers, { kind: "claude_code", label: "My laptop" });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json();
    expect(body.token).toMatch(AGENT_TOKEN_RE);
    expect(body.agent).toMatchObject({ kind: "claude_code", label: "My laptop", shop: "acme.myshopify.com", connected: false, lastSeenAt: null, revokedAt: null, tokenPrefix: body.token.slice(0, 12) });
    expect(body.commands.url).toBe("https://api.test/mcp/shopify");
    expect(body.commands.claude_code).toContain(body.token);
    expect(body.commands.codex).toContain("--bearer-token-env-var");
    expect(body.commands.env).toContain(body.token);

    const [row] = await t.ctx.db.select().from(shopifyAgentConnections).where(eq(shopifyAgentConnections.id, body.agent.id));
    expect(row!.tokenHash).toBe(sha256(body.token));
    expect(JSON.stringify(row)).not.toContain(body.token);

    const list = await t.app.inject({ method: "GET", url: `/v1/shopify/stores/${store.id}/agents`, headers: u.headers });
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain(body.token);
    expect(list.json().some((a: { id: string }) => a.id === body.agent.id)).toBe(true);

    const a = await t.ctx.db.select().from(audit).where(eq(audit.target, body.agent.id));
    expect(a.map((x) => x.action)).toContain("shopify.agent.create");
    expect(JSON.stringify(a)).not.toContain(body.token);
    expect(t.logs.join("")).not.toContain(body.token);
  });

  it("validates input and ownership", async () => {
    expect((await post(`/v1/shopify/stores/${store.id}/agents`, u.headers, { kind: "gemini", label: "x" })).statusCode).toBe(400);
    expect((await post(`/v1/shopify/stores/${store.id}/agents`, u.headers, { kind: "codex", label: "" })).statusCode).toBe(400);
    expect((await post(`/v1/shopify/stores/${store.id}/agents`, other.headers, { kind: "codex", label: "x" })).statusCode).toBe(404);
    expect((await post(`/v1/shopify/stores/${store.id}/agents`, {}, { kind: "codex", label: "x" })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: `/v1/shopify/stores/${store.id}/agents`, headers: other.headers })).statusCode).toBe(404);
  });

  it("verifies good tokens, rejects malformed, unknown and tampered ones", async () => {
    const a = await mint(t, u.auth.user.id, store.id, "codex", "verify");
    const v = await verifyAgentToken(t.ctx, a.token);
    expect(v?.conn.id).toBe(a.id);
    expect(v?.store.id).toBe(store.id);
    expect(await verifyAgentToken(t.ctx, null)).toBeNull();
    expect(await verifyAgentToken(t.ctx, "")).toBeNull();
    expect(await verifyAgentToken(t.ctx, "tvx_sa_short")).toBeNull();
    expect(await verifyAgentToken(t.ctx, a.token.slice(0, -1) + (a.token.endsWith("A") ? "B" : "A"))).toBeNull();
    expect(await verifyAgentToken(t.ctx, mintAgentToken().token)).toBeNull();
    // a user access token is not an agent token
    expect(await verifyAgentToken(t.ctx, u.auth.accessToken)).toBeNull();
  });

  it("revoke is owner-only, idempotent, audited, and kills the token", async () => {
    const a = await mint(t, u.auth.user.id, store.id, "claude_code", "to-revoke");
    expect((await t.app.inject({ method: "DELETE", url: `/v1/shopify/agents/${a.id}`, headers: other.headers })).statusCode).toBe(404);
    expect(await verifyAgentToken(t.ctx, a.token)).not.toBeNull();
    const del = await t.app.inject({ method: "DELETE", url: `/v1/shopify/agents/${a.id}`, headers: u.headers });
    expect(del.statusCode).toBe(204);
    expect(await verifyAgentToken(t.ctx, a.token)).toBeNull();
    expect((await t.app.inject({ method: "DELETE", url: `/v1/shopify/agents/${a.id}`, headers: u.headers })).statusCode).toBe(204);
    const rows = await t.ctx.db.select().from(audit).where(eq(audit.target, a.id));
    expect(rows.filter((r) => r.action === "shopify.agent.revoke")).toHaveLength(1);
    const list = (await t.app.inject({ method: "GET", url: `/v1/shopify/stores/${store.id}/agents`, headers: u.headers })).json();
    expect(list.find((x: { id: string }) => x.id === a.id)).toBeUndefined();
  });

  it("caps active agents at 10 per user (409 agent_limit) and revoking frees a slot", async () => {
    const t2 = await makeApp();
    try {
      const w = await signup(t2);
      const s = await seedStore(t2, w.auth.user.id, "cap.myshopify.com");
      const ids: string[] = [];
      for (let i = 0; i < MAX_ACTIVE_AGENTS; i++) {
        const r = await t2.app.inject({ method: "POST", url: `/v1/shopify/stores/${s.id}/agents`, headers: w.headers, payload: { kind: "codex", label: `a${i}` } });
        expect(r.statusCode, r.body).toBe(201);
        ids.push(r.json().agent.id);
      }
      const over = await t2.app.inject({ method: "POST", url: `/v1/shopify/stores/${s.id}/agents`, headers: w.headers, payload: { kind: "codex", label: "one too many" } });
      expect(over.statusCode).toBe(409);
      expect(over.json().error.code).toBe("agent_limit");
      await t2.app.inject({ method: "DELETE", url: `/v1/shopify/agents/${ids[0]}`, headers: w.headers });
      expect((await t2.app.inject({ method: "POST", url: `/v1/shopify/stores/${s.id}/agents`, headers: w.headers, payload: { kind: "codex", label: "again" } })).statusCode).toBe(201);
    } finally { await t2.close(); }
  });

  it("concurrent creates cannot exceed the cap", async () => {
    const t2 = await makeApp();
    try {
      const w = await signup(t2);
      const s = await seedStore(t2, w.auth.user.id, "race.myshopify.com");
      const rs = await Promise.all(Array.from({ length: 14 }, (_, i) => t2.app.inject({ method: "POST", url: `/v1/shopify/stores/${s.id}/agents`, headers: w.headers, payload: { kind: "claude_code", label: `r${i}` } })));
      expect(rs.filter((r) => r.statusCode === 201)).toHaveLength(MAX_ACTIVE_AGENTS);
      expect(rs.filter((r) => r.statusCode === 409)).toHaveLength(4);
    } finally { await t2.close(); }
  });
});

describe("last seen throttle and connection window", () => {
  it("writes lastSeenAt at most once per AGENT_SEEN_THROTTLE_MS and records the tool", async () => {
    const a = await mint(t, u.auth.user.id, store.id, "claude_code", "throttle");
    const read = async () => (await t.ctx.db.select().from(shopifyAgentConnections).where(eq(shopifyAgentConnections.id, a.id)))[0]!;
    expect((await read()).lastSeenAt).toBeNull();
    expect(await touchAgent(t.ctx, a.id, "shop_context")).toBe(true);
    const first = (await read()).lastSeenAt!;
    expect(first.getTime()).toBe(t.clock.now());
    expect((await read()).lastToolName).toBe("shop_context");

    t.clock.advance(AGENT_SEEN_THROTTLE_MS - 1000);
    expect(await touchAgent(t.ctx, a.id, "version_history")).toBe(false); // in-memory throttle
    expect((await read()).lastSeenAt!.getTime()).toBe(first.getTime());
    expect((await read()).lastToolName).toBe("shop_context");

    // another replica (no in-memory state): the conditional UPDATE still refuses
    resetAgentSeenThrottle();
    expect(await touchAgent(t.ctx, a.id, "version_history")).toBe(false);

    t.clock.advance(2000);
    resetAgentSeenThrottle();
    expect(await touchAgent(t.ctx, a.id, "version_history")).toBe(true);
    const second = await read();
    expect(second.lastSeenAt!.getTime()).toBe(t.clock.now());
    expect(second.lastToolName).toBe("version_history");

    // revoked connections are never touched
    await t.app.inject({ method: "DELETE", url: `/v1/shopify/agents/${a.id}`, headers: u.headers });
    t.clock.advance(AGENT_SEEN_THROTTLE_MS * 2);
    expect(await touchAgent(t.ctx, a.id, "x")).toBe(false);
  });

  it("is connected only within AGENT_CONNECTED_WINDOW_MS of lastSeenAt", async () => {
    const a = await mint(t, u.auth.user.id, store.id, "codex", "window");
    const get = async () => ((await t.app.inject({ method: "GET", url: `/v1/shopify/stores/${store.id}/agents`, headers: u.headers })).json() as Array<{ id: string; connected: boolean }>).find((x) => x.id === a.id)!;
    expect((await get()).connected).toBe(false);
    await touchAgent(t.ctx, a.id, null);
    expect((await get()).connected).toBe(true);
    t.clock.advance(AGENT_CONNECTED_WINDOW_MS - 1);
    expect((await get()).connected).toBe(true);
    t.clock.advance(2);
    expect((await get()).connected).toBe(false);
  });
});

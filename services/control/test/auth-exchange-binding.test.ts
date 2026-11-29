// Security review H1: the one-time sign-in exchange is bound to the device that started the flow (login CSRF).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { connectionFlows } from "../src/db/schema";
import { randomToken, sha256 } from "../src/lib/crypto";
import { deviceInfo, makeApp, newKey, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp({ env: { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret" } }); });
afterAll(async () => { await t?.close(); });

/** What the Google callback leaves behind for the device that started the flow. */
async function pending(userEmail: string, device: ReturnType<typeof deviceInfo> | null) {
  const { signup } = await import("./helpers");
  const u = await signup(t, { email: userEmail });
  const exchange = randomToken(24);
  await t.ctx.db.insert(connectionFlows).values({
    connectionId: "signin:google", kind: "oidc", state: "complete", userId: u.auth.user.id, oauthState: sha256(exchange),
    data: { device }, expiresAt: new Date(t.clock.now() + 5 * 60_000),
  });
  return { exchange, user: u.auth.user };
}
const exchange = (ex: string, key: ReturnType<typeof newKey>) =>
  t.app.inject({ method: "POST", url: "/v1/auth/oauth/exchange", payload: { exchange: ex, device: deviceInfo(key, "ios") } });

describe("oauth exchange binding", () => {
  it("only the device that started the flow can finish it; another device's key is refused", async () => {
    const victim = newKey(), attacker = newKey();
    // the attacker finished Google in their own browser: the exchange is bound to the ATTACKER's key
    const { exchange: ex } = await pending("attacker@example.com", deviceInfo(attacker, "web"));
    const asVictim = await exchange(ex, victim);
    expect(asVictim.statusCode).toBe(401);
    expect(asVictim.json().error.message).toMatch(/expired/);
    // ...and a failed attempt from the wrong device does not burn it for the right one
    const asAttacker = await exchange(ex, attacker);
    expect(asAttacker.statusCode, asAttacker.body).toBe(200);
    expect(asAttacker.json().user.email).toBe("attacker@example.com");
  });
  it("is single use", async () => {
    const k = newKey();
    const { exchange: ex } = await pending("once@example.com", deviceInfo(k, "web"));
    expect((await exchange(ex, k)).statusCode).toBe(200);
    expect((await exchange(ex, k)).statusCode).toBe(401);
  });
  it("expires after its short TTL", async () => {
    const k = newKey();
    const { exchange: ex } = await pending("ttl@example.com", deviceInfo(k, "web"));
    t.clock.advance(5 * 60_000 + 1000);
    expect((await exchange(ex, k)).statusCode).toBe(401);
  });
  it("a flow with no recorded device cannot be exchanged by anyone", async () => {
    const { exchange: ex } = await pending("nodevice@example.com", null);
    const r = await exchange(ex, newKey());
    expect(r.statusCode).toBe(401);
    expect(r.json().error.message).toBe("Start sign-in from the Vixi AI app or website.");
  });
  it("google start binds the device it was started with, and refuses a start without one", async () => {
    const k = newKey();
    const old = await t.app.inject({ method: "POST", url: "/v1/auth/oauth/google/start", payload: {} });
    expect(old.statusCode).toBe(426);
    expect(old.json().error).toMatchObject({ code: "client_update_required", message: "Please update Vixi AI to sign in." });
    const r = await t.app.inject({ method: "POST", url: "/v1/auth/oauth/google/start", payload: { device: deviceInfo(k, "web") } });
    expect(r.statusCode, r.body).toBe(200);
    const state = new URL(r.json().url).searchParams.get("state")!;
    const [flow] = await t.ctx.db.select().from(connectionFlows).where(eq(connectionFlows.oauthState, state));
    expect((flow!.data as { device: { publicKey: string } }).device.publicKey).toBe(k.publicKey);
  });
  it("enterprise SSO start requires the device key too: 426 as JSON, a readable message on the callback page in a browser", async () => {
    const j = await t.app.inject({ method: "GET", url: "/v1/sso/any-org/start?format=json" });
    expect(j.statusCode).toBe(426);
    expect(j.json().error.code).toBe("client_update_required");
    const b = await t.app.inject({ method: "GET", url: "/v1/sso/any-org/start" });
    expect(b.statusCode).toBe(303);
    const loc = new URL(b.headers.location as string);
    expect(loc.pathname).toBe("/auth/callback");
    expect(loc.searchParams.get("error")).toBe("Please update Vixi AI to sign in.");
    const app = await t.app.inject({ method: "GET", url: "/v1/sso/any-org/start?app=1" });
    expect(String(app.headers.location)).toMatch(/^tavix:\/\/auth\/callback\?error=Please/);
  });
});

describe("google callback failures", () => {
  const idToken = (c: object) => `x.${Buffer.from(JSON.stringify(c)).toString("base64url")}.y`;
  async function start(tt: TestApp, app: boolean) {
    const r = await tt.app.inject({ method: "POST", url: "/v1/auth/oauth/google/start", payload: { device: deviceInfo(newKey(), "ios"), ...(app ? { app: true } : {}) } });
    return new URL(r.json().url).searchParams.get("state")!;
  }
  const cb = (tt: TestApp, q: string) => tt.app.inject({ method: "GET", url: `/v1/auth/oauth/google/callback?${q}` });

  it("app flows get tavix://auth/callback?error= for token-exchange failure, unverified email and user cancel", async () => {
    const bad = await makeApp({ env: { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret" }, fetch: async () => new Response("no", { status: 400 }) });
    const unverified = await makeApp({ env: { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret" }, fetch: async () => new Response(JSON.stringify({ id_token: idToken({ email: "a@example.com", email_verified: false }) }), { status: 200 }) });
    const boom = await makeApp({ env: { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret" }, fetch: async () => { throw new Error("network down"); } });
    try {
      const r1 = await cb(bad, `code=c&state=${await start(bad, true)}`);
      expect(r1.statusCode).toBe(303);
      expect(String(r1.headers.location)).toMatch(/^tavix:\/\/auth\/callback\?error=Google%20token%20exchange%20failed/);
      const r2 = await cb(unverified, `code=c&state=${await start(unverified, true)}`);
      expect(String(r2.headers.location)).toMatch(/^tavix:\/\/auth\/callback\?error=Google%20account%20has%20no%20verified%20email/);
      const r3 = await cb(boom, `code=c&state=${await start(boom, true)}`);
      expect(String(r3.headers.location)).toMatch(/^tavix:\/\/auth\/callback\?error=Sign-in%20failed/);
      const r4 = await cb(bad, `error=access_denied&state=${await start(bad, true)}`);
      expect(String(r4.headers.location)).toMatch(/^tavix:\/\/auth\/callback\?error=Google%20stopped/);
    } finally { await bad.close(); await unverified.close(); await boom.close(); }
  });
  it("web flows keep the JSON error", async () => {
    const bad = await makeApp({ env: { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret" }, fetch: async () => new Response("no", { status: 400 }) });
    try {
      const r = await cb(bad, `code=c&state=${await start(bad, false)}`);
      expect(r.statusCode).toBe(502);
      expect(r.json().error.message).toMatch(/token exchange failed/);
    } finally { await bad.close(); }
  });
});

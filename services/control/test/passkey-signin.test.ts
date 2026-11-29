// Passkey sign-in (BUG-ACC-8): discoverable credentials, single-use challenges, unknown credentials refused, audit says "passkey".
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audit } from "../src/db/schema";
import { deviceInfo, makeApp, newKey, signup, type TestApp } from "./helpers";
import { SoftAuthenticator } from "./soft-authenticator";
import { redisKey } from "../src/lib/redis";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t?.close(); });

const post = (url: string, payload: unknown, headers?: Record<string, string>) => t.app.inject({ method: "POST", url, payload: payload as object, headers });
const options = async () => {
  const r = await post("/v1/auth/passkey/options", {});
  expect(r.statusCode, r.body).toBe(200);
  return r.json() as { challenge: string; rpId: string; allowCredentials?: unknown[]; userVerification: string };
};
const verify = (response: unknown) => post("/v1/auth/passkey/verify", { response, device: deviceInfo(newKey(), "web", "Chrome on macOS") });

async function withPasskey() {
  const u = await signup(t);
  const auth = new SoftAuthenticator("https://www.test", "www.test");
  const o = await post("/v1/passkeys/register/options", { name: "MacBook" }, u.headers);
  expect(o.statusCode, o.body).toBe(200);
  expect(o.json().authenticatorSelection).toMatchObject({ residentKey: "required", userVerification: "required" });
  expect((await post("/v1/passkeys/register/verify", { response: auth.register(o.json()) }, u.headers)).statusCode).toBe(200);
  return { u, auth };
}

describe("passkey sign-in", () => {
  it("advertises the feature and issues discoverable options whose challenge is stored", async () => {
    expect((await t.app.inject({ method: "GET", url: "/v1/config" })).json().features.passkeys).toBe(true);
    const o = await options();
    expect(o).toMatchObject({ rpId: "www.test", userVerification: "required" });
    expect(o.allowCredentials ?? []).toHaveLength(0);
    expect(await t.ctx.redis.get(redisKey("webauthn", "signin", o.challenge))).toBe("1");
  });

  it("signs in with a registered passkey, once per challenge, and audits the method", async () => {
    const { u, auth } = await withPasskey();
    const o = await options();
    const response = auth.assert(o);
    const r = await verify(response);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ user: { id: u.auth.user.id }, device: { platform: "web" } });
    expect((await t.app.inject({ method: "GET", url: "/v1/instance", headers: { authorization: `Bearer ${r.json().accessToken}` } })).statusCode).toBe(200);
    const rows = await t.ctx.db.select().from(audit).where(and(eq(audit.userId, u.auth.user.id), eq(audit.action, "auth.login")));
    expect(rows.some((x) => (x.meta as { method?: string }).method === "passkey")).toBe(true);
    // Replaying the same assertion: the challenge is gone.
    const replay = await verify(response);
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error.message).toMatch(/expired/);
  });

  it("refuses a challenge we never issued and a credential we don't know", async () => {
    const { auth } = await withPasskey();
    expect((await verify(auth.assert({ challenge: "bm90LWlzc3VlZA" }))).statusCode).toBe(401);
    const stranger = new SoftAuthenticator("https://www.test", "www.test");
    const r = await verify(stranger.assert(await options()));
    expect(r.statusCode).toBe(401);
    expect(r.json().error.message).toBe("That passkey isn't registered with Vixi AI.");
  });

  it("refuses an assertion from another origin (phishing) and audits the failure", async () => {
    const { u, auth } = await withPasskey();
    const r = await verify(auth.assert(await options(), { origin: "https://evil.test" }));
    expect(r.statusCode).toBe(401);
    expect(r.json().error.message).toBe("That passkey couldn't be verified.");
    const rows = await t.ctx.db.select().from(audit).where(and(eq(audit.userId, u.auth.user.id), eq(audit.action, "auth.passkey_failed")));
    expect(rows).toHaveLength(1);
  });
});

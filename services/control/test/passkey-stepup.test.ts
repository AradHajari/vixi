// Setting up (or removing) a passkey when the sign-in is not recent: the person confirms it's them IN PLACE (their password,
// a code emailed to the account, or Google), without signing out. `POST /v1/me/reauth/confirm` records a short-lived
// confirmation for this device that recentAuthMethod then accepts. SSO-enforced accounts never get these in-place ways.
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audit, orgDomains, orgs, orgSso } from "../src/db/schema";
import { signAccess } from "../src/lib/auth";
import { json, magicSignin, makeApp, newKey, signup, type TestApp } from "./helpers";
import { SoftAuthenticator } from "./soft-authenticator";

const idToken = (c: object) => `x.${Buffer.from(JSON.stringify(c)).toString("base64url")}.y`;
let t: TestApp;
let googleEmail = "";
beforeAll(async () => {
  t = await makeApp({
    env: { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret" },
    fetch: (url) => (url.includes("oauth2.googleapis.com") ? json(200, { id_token: idToken({ email: googleEmail, email_verified: true }) }) : json(503, {})),
  });
});
afterAll(async () => { await t?.close(); });

type S = Awaited<ReturnType<typeof signup>>;
const apiFor = (s: S) => async (method: "GET" | "POST" | "DELETE", url: string, payload?: unknown) =>
  t.app.inject({ method, url, headers: { authorization: `Bearer ${await signAccess(t.env, s.auth.user.id, s.auth.device.id, t.clock.now())}` }, payload: payload as never });
const stale = () => t.clock.advance(11 * 60_000);

describe("passkey setup step-up without signing out", () => {
  it("a password account: 403 lists the in-place ways, a wrong password fails, the right one lets setup continue", async () => {
    const s = await signup(t);
    const api = apiFor(s);
    stale();
    const denied = await api("POST", "/v1/passkeys/register/options", {});
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe("reauth_required");
    expect(denied.json().error.details.methods).toEqual(["password", "email_code"]);

    const bad = await api("POST", "/v1/me/reauth/confirm", { password: "not the password" });
    expect(bad.statusCode).toBe(403);
    expect((await api("POST", "/v1/passkeys/register/options", {})).statusCode).toBe(403);
    expect((await api("POST", "/v1/me/reauth/confirm", {})).statusCode).toBe(400);
    expect((await api("POST", "/v1/me/reauth/confirm", { password: "x", code: "123456" })).statusCode).toBe(400);

    const ok = await api("POST", "/v1/me/reauth/confirm", { password: "correct horse battery" });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toEqual({ recent: true, via: "password" });
    expect((await api("GET", "/v1/me/reauth")).json()).toEqual({ recent: true });

    // The same device registers a passkey now; nothing else about the session changed (still signed in).
    const o = await api("POST", "/v1/passkeys/register/options", { name: "Laptop" });
    expect(o.statusCode, o.body).toBe(200);
    const v = await api("POST", "/v1/passkeys/register/verify", { response: new SoftAuthenticator("https://www.test", "www.test").register(o.json()) });
    expect(v.statusCode, v.body).toBe(200);
    const rows = await t.ctx.db.select().from(audit).where(and(eq(audit.userId, s.auth.user.id), eq(audit.action, "auth.reauth")));
    expect(rows.map((r) => (r.meta as { via?: string }).via)).toContain("password");
    // The confirmation lasts RECENT_AUTH_MS, not forever, and is for this device only.
    t.clock.advance(11 * 60_000);
    expect((await api("GET", "/v1/me/reauth")).json()).toEqual({ recent: false });
  });

  it("a passwordless account confirms with an emailed code (single use, 5 tries); a wrong code does not confirm", async () => {
    const s = await magicSignin(t, `code${Date.now()}@example.com`);
    const api = apiFor(s);
    stale();
    expect((await api("POST", "/v1/passkeys/register/options", {})).json().error.details.methods).toEqual(["email_code"]);
    expect((await api("POST", "/v1/me/reauth/confirm", { password: "anything" })).statusCode).toBe(403);
    expect((await api("POST", "/v1/me/reauth-code", { purpose: "passkey" })).statusCode).toBe(200);
    const code = t.email.sent.get(s.email.toLowerCase())!;
    expect(code).toMatch(/^\d{6}$/);
    const wrong = code === "000000" ? "111111" : "000000";
    expect((await api("POST", "/v1/me/reauth/confirm", { code: wrong })).statusCode).toBe(403);
    // A code for another purpose does not work here, and the right one does, once.
    const ok = await api("POST", "/v1/me/reauth/confirm", { code });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().via).toBe("email_code");
    expect((await api("POST", "/v1/passkeys/register/options", {})).statusCode).toBe(200);
    expect((await api("POST", "/v1/me/reauth/confirm", { code })).statusCode).toBe(403);
    // Five wrong tries burn a fresh code.
    expect((await api("POST", "/v1/me/reauth-code", { purpose: "passkey" })).statusCode).toBe(200);
    const fresh = t.email.sent.get(s.email.toLowerCase())!;
    for (let i = 0; i < 5; i++) expect((await api("POST", "/v1/me/reauth/confirm", { code: fresh === "222222" ? "333333" : "222222" })).statusCode).toBe(403);
    expect((await api("POST", "/v1/me/reauth/confirm", { code: fresh })).statusCode).toBe(403);
  });

  it("a Google account is offered Google, and Google confirms this device for setup", async () => {
    const s = await magicSignin(t, `g${Date.now()}@gmail.com`);
    const api = apiFor(s);
    stale();
    expect((await api("POST", "/v1/passkeys/register/options", {})).json().error.details.methods).toEqual(["email_code", "google"]);
    const start = await api("POST", "/v1/me/reauth/google/start", {});
    expect(start.statusCode, start.body).toBe(200);
    googleEmail = s.email;
    const cb = await t.app.inject({ method: "GET", url: `/v1/auth/oauth/google/callback?code=c&state=${new URL(start.json().url).searchParams.get("state")}` });
    expect(cb.statusCode, cb.body).toBe(200);
    expect((await api("GET", "/v1/me/reauth")).json()).toEqual({ recent: true });
    expect((await api("POST", "/v1/passkeys/register/options", {})).statusCode).toBe(200);
  });

  it("another device of the same account is not confirmed by this one", async () => {
    const s = await signup(t);
    const other = await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: s.email, password: "correct horse battery", device: { name: "Phone", platform: "ios", publicKey: newKey().publicKey } } });
    expect(other.statusCode, other.body).toBe(200);
    expect(other.json().device.id).not.toBe(s.auth.device.id);
    stale();
    expect((await apiFor(s)("POST", "/v1/me/reauth/confirm", { password: "correct horse battery" })).statusCode).toBe(200);
    expect((await apiFor(s)("GET", "/v1/me/reauth")).json()).toEqual({ recent: true });
    const asOther = await t.app.inject({ method: "GET", url: "/v1/me/reauth", headers: { authorization: `Bearer ${await signAccess(t.env, s.auth.user.id, other.json().device.id, t.clock.now())}` } });
    expect(asOther.json()).toEqual({ recent: false });
  });

  it("removing a passkey: the 403 lists the ways (passkey plus the in-place ones), and a password confirms it", async () => {
    const s = await signup(t);
    const api = apiFor(s);
    const o = await api("POST", "/v1/passkeys/register/options", { name: "Mac" });
    const reg = await api("POST", "/v1/passkeys/register/verify", { response: new SoftAuthenticator("https://www.test", "www.test").register(o.json()) });
    expect(reg.statusCode, reg.body).toBe(200);
    stale();
    const denied = await api("DELETE", `/v1/passkeys/${reg.json().id}`);
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.details.methods).toEqual(["passkey", "password", "email_code"]);
    expect((await api("POST", "/v1/me/reauth/confirm", { password: "correct horse battery" })).statusCode).toBe(200);
    expect((await api("DELETE", `/v1/passkeys/${reg.json().id}`)).statusCode).toBe(204);
  });

  it("an SSO-enforced account gets no in-place password / code / Google (those would bypass its single sign-on)", async () => {
    const s = await signup(t, { email: `sso${Date.now()}@sso-corp.test` });
    const api = apiFor(s);
    const [org] = await t.ctx.db.insert(orgs).values({ name: "SSO Corp", slug: `sso-${Date.now()}` }).returning();
    await t.ctx.db.insert(orgDomains).values({ orgId: org!.id, domain: "sso-corp.test", verifyToken: "x", verifiedAt: new Date(t.clock.now()) });
    await t.ctx.db.insert(orgSso).values({ orgId: org!.id, kind: "oidc", enforce: true });
    stale();
    expect((await api("POST", "/v1/passkeys/register/options", {})).json().error.details.methods).toEqual([]);
    expect((await api("POST", "/v1/me/reauth/confirm", { password: "correct horse battery" })).statusCode).toBe(403);
    expect((await api("POST", "/v1/me/reauth-code", { purpose: "passkey" })).statusCode).toBe(403);
    expect((await api("POST", "/v1/passkeys/register/options", {})).statusCode).toBe(403);
  });
});

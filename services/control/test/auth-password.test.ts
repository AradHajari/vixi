// Passwords that behave (UX-ACC-7): "Forgot password?" reset by emailed code, and set/change from a signed-in session.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deviceInfo, magicSignin, makeApp, newKey, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t?.close(); });

const PASSWORD = "correct horse battery";
const inject = (method: "GET" | "POST", url: string, headers?: Record<string, string>, payload?: unknown) => t.app.inject({ method, url, headers, payload: payload as object });
const login = (email: string, password: string) => inject("POST", "/v1/auth/login", undefined, { email, password, device: deviceInfo(newKey()) });
async function codeFor(email: string) {
  expect((await inject("POST", "/v1/auth/magic/start", undefined, { email })).statusCode).toBe(200);
  return t.email.sent.get(email)!;
}
const reset = (email: string, code: string, password: string) => inject("POST", "/v1/auth/password/reset", undefined, { email, code, password, device: deviceInfo(newKey(), "web") });

describe("POST /v1/auth/password/reset", () => {
  it("wrong code is 401 and an unknown address is 404 (the code still proves the inbox)", async () => {
    const u = await signup(t);
    await codeFor(u.email);
    expect((await reset(u.email, "000000", "new password 1")).statusCode).toBe(401);
    const stranger = "nobody-here@example.com";
    const r = await reset(stranger, await codeFor(stranger), "new password 1");
    expect(r.statusCode).toBe(404);
    expect(r.json().error.message).toMatch(/No Vixi AI account uses this email/);
  });

  it("sets the new password, signs in, and signs every other session out", async () => {
    const u = await signup(t);
    const second = await login(u.email, PASSWORD);
    const r = await reset(u.email, await codeFor(u.email), "a fresh password");
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ user: { email: u.email, hasPassword: true, emailVerified: true } });
    expect(r.json().accessToken).toEqual(expect.any(String));
    expect((await login(u.email, PASSWORD)).statusCode).toBe(401);
    expect((await login(u.email, "a fresh password")).statusCode).toBe(200);
    expect((await inject("GET", "/v1/instance", u.headers)).statusCode).toBe(401);
    expect((await inject("GET", "/v1/instance", { authorization: `Bearer ${second.json().accessToken}` })).statusCode).toBe(401);
    expect((await inject("GET", "/v1/instance", { authorization: `Bearer ${r.json().accessToken}` })).statusCode).toBe(200);
    // The code is single use.
    expect((await reset(u.email, t.email.sent.get(u.email)!, "another password")).statusCode).toBe(401);
  });

  it("works for an account that never had a password (email code / Google)", async () => {
    const m = await magicSignin(t, "codes-only@example.com");
    expect(m.auth.user.hasPassword).toBe(false);
    const r = await reset(m.email, await codeFor(m.email), "now with password");
    expect(r.statusCode, r.body).toBe(200);
    expect((await login(m.email, "now with password")).statusCode).toBe(200);
  });
});

describe("POST /v1/me/password", () => {
  it("needs proof once the sign-in isn't recent: 403 reauth_required lists the ways", async () => {
    const u = await signup(t);
    // Past the recent-sign-in window (10 min) but inside the access token's 15 min.
    t.clock.advance(t.env.RECENT_AUTH_MS + 60_000);
    const r = await inject("POST", "/v1/me/password", u.headers, { password: "changed password" });
    expect(r.statusCode, r.body).toBe(403);
    expect(r.json().error).toMatchObject({ code: "reauth_required", details: { methods: ["password", "email_code"] } });
    expect((await inject("POST", "/v1/me/password", u.headers, { password: "changed password", current: "wrong one" })).statusCode).toBe(403);
    expect((await inject("POST", "/v1/me/password", u.headers, { password: "changed password", current: PASSWORD })).statusCode).toBe(200);
  });

  it("changes with the current password, with an emailed code, and right after signing in", async () => {
    const u = await signup(t);
    // Right after sign-up (recent sign-in on this device): no extra proof.
    let r = await inject("POST", "/v1/me/password", u.headers, { password: "second password" });
    expect(r.statusCode, r.body).toBe(200);
    expect((await login(u.email, "second password")).statusCode).toBe(200);
    // Current password.
    r = await inject("POST", "/v1/me/password", u.headers, { password: "third password", current: "second password" });
    expect(r.statusCode, r.body).toBe(200);
    // Emailed step-up code.
    expect((await inject("POST", "/v1/me/reauth-code", u.headers, { purpose: "password" })).statusCode).toBe(200);
    r = await inject("POST", "/v1/me/password", u.headers, { password: "fourth password", code: t.email.sent.get(u.email) });
    expect(r.statusCode, r.body).toBe(200);
    expect((await login(u.email, "fourth password")).statusCode).toBe(200);
    // Other sessions stay signed in.
    expect((await inject("GET", "/v1/instance", u.headers)).statusCode).toBe(200);
  });

  it("sets a first password on a code-only account and /v1/me reports it", async () => {
    const m = await magicSignin(t, "first-password@example.com");
    expect((await inject("GET", "/v1/me", m.headers)).json().user.hasPassword).toBe(false);
    const r = await inject("POST", "/v1/me/password", m.headers, { password: "first password" });
    expect(r.statusCode, r.body).toBe(200);
    expect((await inject("GET", "/v1/me", m.headers)).json().user).toMatchObject({ hasPassword: true, emailVerified: true });
  });

  it("the old delete-code route still works next to /v1/me/reauth-code", async () => {
    const u = await signup(t);
    expect((await inject("POST", "/v1/me/delete-code", u.headers)).statusCode).toBe(200);
    expect((await inject("POST", "/v1/me/reauth-code", u.headers, { purpose: "nope" })).statusCode).toBe(400);
  });
});

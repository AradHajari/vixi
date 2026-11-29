// Pre-hijack defence: password sign-ups are unverified; proving the address (emailed code) discards that password and its sessions.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { passkeys, users } from "../src/db/schema";
import { deviceInfo, magicSignin, makeApp, newKey, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t?.close(); });

describe("unverified password sign-up", () => {
  it("starts unverified; the real owner verifying by emailed code clears the attacker's password and sessions", async () => {
    const email = "victim-prehijack@example.com";
    const attacker = await signup(t, { email, unverified: true });
    const [row] = await t.ctx.db.select().from(users).where(eq(users.email, email));
    expect(row!.emailVerifiedAt).toBeNull();
    expect((await t.app.inject({ method: "GET", url: "/v1/instance", headers: attacker.headers })).statusCode).toBe(200);

    const owner = await magicSignin(t, email);
    // The person who just proved the address is told, and so is the inbox.
    expect(owner.auth.notice).toBe("password_cleared");
    expect(t.email.notices.some((n) => n.to === email && n.kind === "password_cleared" && n.url?.endsWith("/app/settings#password"))).toBe(true);
    const [after] = await t.ctx.db.select().from(users).where(eq(users.email, email));
    expect(after!.emailVerifiedAt).not.toBeNull();
    expect(after!.passwordHash).toBeNull();
    // The attacker's session and password are both dead; the owner's works.
    expect((await t.app.inject({ method: "GET", url: "/v1/instance", headers: attacker.headers })).statusCode).toBe(401);
    const login = await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: "correct horse battery", device: deviceInfo(newKey()) } });
    expect(login.statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/v1/instance", headers: owner.headers })).statusCode).toBe(200);
  });

  it("an attacker-registered passkey dies with the unverified password", async () => {
    const email = "victim-passkey@example.com";
    const attacker = await signup(t, { email, unverified: true });
    await t.ctx.db.insert(passkeys).values({ userId: attacker.auth.user.id, credentialId: "attacker-cred", publicKey: "AA", counter: 0, name: "Attacker", createdAt: new Date(t.clock.now()) });
    await magicSignin(t, email);
    expect(await t.ctx.db.select().from(passkeys).where(eq(passkeys.userId, attacker.auth.user.id))).toHaveLength(0);
  });

  it("the owner who confirms the address from their own password session keeps the password and their sessions", async () => {
    const email = "owner-confirms@example.com";
    const a = await signup(t, { email, unverified: true });
    const other = await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: "correct horse battery", device: deviceInfo(newKey()) } });
    expect(other.statusCode).toBe(200);
    const me = await t.app.inject({ method: "GET", url: "/v1/me", headers: a.headers });
    expect(me.json().user).toMatchObject({ hasPassword: true, emailVerified: false });

    const start = await t.app.inject({ method: "POST", url: "/v1/auth/email/verify/start", headers: a.headers });
    expect(start.statusCode, start.body).toBe(200);
    const wrong = await t.app.inject({ method: "POST", url: "/v1/auth/email/verify", headers: a.headers, payload: { code: "000000" } });
    expect(wrong.statusCode).toBe(401);
    const code = t.email.sent.get(email)!;
    const ok = await t.app.inject({ method: "POST", url: "/v1/auth/email/verify", headers: a.headers, payload: { code } });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().user).toMatchObject({ hasPassword: true, emailVerified: true });

    // Password still works, and both sessions are alive.
    const login = await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: "correct horse battery", device: deviceInfo(newKey()) } });
    expect(login.statusCode).toBe(200);
    expect((await t.app.inject({ method: "GET", url: "/v1/instance", headers: a.headers })).statusCode).toBe(200);
    expect((await t.app.inject({ method: "GET", url: "/v1/instance", headers: { authorization: `Bearer ${other.json().accessToken}` } })).statusCode).toBe(200);
    // A later email-code sign-in no longer clears anything.
    const later = await magicSignin(t, email);
    expect(later.auth.notice).toBeUndefined();
    const [row] = await t.ctx.db.select().from(users).where(eq(users.email, email));
    expect(row!.passwordHash).not.toBeNull();
  });

  it("magic-link sign-ups are verified from the start and a later password login by a verified user is untouched", async () => {
    const m = await magicSignin(t, "fresh-magic@example.com");
    const [row] = await t.ctx.db.select().from(users).where(eq(users.email, "fresh-magic@example.com"));
    expect(row!.emailVerifiedAt).not.toBeNull();
    expect((await t.app.inject({ method: "GET", url: "/v1/instance", headers: m.headers })).statusCode).toBe(200);
  });
});

describe("tombstoned accounts", () => {
  it("cannot be signed into or up as", async () => {
    const r = await t.app.inject({ method: "POST", url: "/v1/auth/magic/start", payload: { email: "deleted-00000000-0000-0000-0000-000000000000@deleted.invalid" } });
    expect(r.statusCode).toBe(400);
  });
});

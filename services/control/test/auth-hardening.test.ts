// Security audit 2026-11-11: sign-in, sessions and step-up hardening (routes/auth.ts, routes/account.ts, services/passkeys.ts).
import { refreshSigningString } from "@hermes/protocol";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { devices, magicCodes, refreshTokens } from "../src/db/schema";
import { coarseAgent } from "../src/routes/account";
import { coarseIp } from "../src/services/email";
import { recentAuthMethod } from "../src/services/passkeys";
import { SoftAuthenticator } from "./soft-authenticator";
import { deviceInfo, magicSignin, makeApp, newKey, signup, type TestApp } from "./helpers";

const PW = "correct horse battery"; // helpers.signup
let t: TestApp;
beforeAll(async () => { t = await makeApp({ env: { MAGIC_DEV_ECHO: "1" } }); });
afterAll(async () => { await t?.close(); });

const inject = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, headers?: Record<string, string>, payload?: unknown, extra: Record<string, string> = {}) =>
  t.app.inject({ method, url, headers: { ...headers, ...extra }, ...(payload === undefined ? {} : { payload: payload as object }) });
const bearer = (tok: string) => ({ authorization: `Bearer ${tok}` });
const notices = (to: string, kind: string) => t.email.notices.filter((n) => n.to === to && n.kind === `security_${kind}`);
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

/** Starts a pairing (as the device would), approves it with `headers`, and returns the paired device's session. */
async function pair(headers: Record<string, string>, os = "macos") {
  const key = newKey();
  const start = await inject("POST", "/v1/nodes/pair/start", { "user-agent": UA, "x-forwarded-for": "203.0.113.7" }, { name: "Work Mac", os, publicKey: key.publicKey });
  expect(start.statusCode, start.body).toBe(200);
  const { code, pairingId } = start.json() as { code: string; pairingId: string };
  const approve = await inject("POST", "/v1/nodes/pair/approve", headers, { code });
  return { key, code, pairingId, approve };
}

describe("pairing is not a sign-in", () => {
  it("a sign-in stamps authenticatedAt; a paired device has none and is never recently authenticated", async () => {
    const u = await signup(t);
    const [mine] = await t.ctx.db.select().from(devices).where(eq(devices.id, u.auth.device.id));
    expect(mine!.authenticatedAt).toBeInstanceOf(Date);
    expect(await recentAuthMethod(t.ctx, u.auth.user.id, mine!.id, undefined)).toBe("recent_sign_in");

    const p = await pair(u.headers);
    expect(p.approve.statusCode, p.approve.body).toBe(200);
    const poll = (await inject("POST", "/v1/nodes/pair/poll", undefined, { pairingId: p.pairingId })).json() as { accessToken: string; deviceId: string };
    const [node] = await t.ctx.db.select().from(devices).where(eq(devices.id, poll.deviceId));
    expect(node!.authenticatedAt).toBeNull();
    // The freshly paired computer's token gets no step-up: not for recent-auth, a password change or a higher limit.
    expect(await recentAuthMethod(t.ctx, u.auth.user.id, poll.deviceId, undefined)).toBeNull();
    // (403 either way: reauth_required here, or device_scope from lib/auth.ts, which keeps paired devices off account routes.)
    expect((await inject("POST", "/v1/me/password", bearer(poll.accessToken), { password: "attacker password" })).statusCode).toBe(403);
    expect((await inject("PATCH", "/v1/settings", bearer(poll.accessToken), { spendCapPerTxn: 400 })).statusCode).toBe(403);
    // Even a forged stamp on a node/browser row does not count.
    await t.ctx.db.update(devices).set({ authenticatedAt: new Date(t.clock.now()) }).where(eq(devices.id, poll.deviceId));
    expect(await recentAuthMethod(t.ctx, u.auth.user.id, poll.deviceId, undefined)).toBeNull();
  });

  it("signing in again on the same device refreshes the stamp", async () => {
    const key = newKey();
    const u = await signup(t, { key });
    t.clock.advance(t.env.RECENT_AUTH_MS + 60_000);
    expect(await recentAuthMethod(t.ctx, u.auth.user.id, u.auth.device.id, undefined)).toBeNull();
    const again = await inject("POST", "/v1/auth/login", undefined, { email: u.email, password: PW, device: deviceInfo(key) });
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().device.id).toBe(u.auth.device.id);
    expect(await recentAuthMethod(t.ctx, u.auth.user.id, u.auth.device.id, undefined)).toBe("recent_sign_in");
  });
});

describe("pair approve", () => {
  it("info returns who asked; approve mails the owner; a paired device cannot approve another", async () => {
    const u = await signup(t);
    const key = newKey();
    const start = await inject("POST", "/v1/nodes/pair/start", { "user-agent": UA, "x-forwarded-for": "203.0.113.7" }, { name: "Work Mac", os: "macos", publicKey: key.publicKey });
    const { code, pairingId } = start.json() as { code: string; pairingId: string };
    const info = (await inject("GET", `/v1/nodes/pair/info?code=${code}`, u.headers)).json();
    expect(info).toMatchObject({ name: "Work Mac", platform: "node", requester: { ip: "203.0.113.7", agent: "Chrome on macOS" } });
    expect((await inject("POST", "/v1/nodes/pair/approve", u.headers, { code })).statusCode).toBe(200);
    const [mail] = notices(u.email, "device_paired");
    expect(mail!.text).toContain("Work Mac");
    expect(mail!.text).toContain("203.0.113.x");
    expect(mail!.text).not.toContain("203.0.113.7");

    const node = (await inject("POST", "/v1/nodes/pair/poll", undefined, { pairingId })).json() as { accessToken: string };
    const second = await pair(bearer(node.accessToken), "chrome");
    expect(second.approve.statusCode).toBe(403);
    expect((await inject("GET", `/v1/nodes/pair/info?code=${second.code}`, u.headers)).statusCode).toBe(200); // still pending for the real owner
  });

  it("coarse agent and IP never carry the raw values", () => {
    expect(coarseAgent(UA)).toBe("Chrome on macOS");
    expect(coarseAgent("node")).toBe("node");
    expect(coarseAgent("<script>alert(1)</script>")).toBeNull();
    expect(coarseAgent(undefined)).toBeNull();
    expect(coarseIp("198.51.100.23")).toBe("198.51.100.x");
    expect(coarseIp("2001:db8:abcd:12:1:2:3:4")).toBe("2001:db8:abcd::");
    expect(coarseIp("not an ip")).toBeNull();
  });
});

describe("settings step-up", () => {
  it("raising a spending limit needs proof once the sign-in isn't recent; lowering never does", async () => {
    const u = await signup(t);
    expect((await inject("PATCH", "/v1/settings", u.headers, { spendCapPerTxn: 150 })).statusCode).toBe(200); // just signed in
    t.clock.advance(t.env.RECENT_AUTH_MS + 60_000);
    const fresh = (await inject("POST", "/v1/auth/refresh", undefined, (() => { const ts = Math.floor(t.clock.now() / 1000); return { deviceId: u.auth.device.id, refreshToken: u.auth.refreshToken, ts, sig: u.key.sign(refreshSigningString(u.auth.device.id, ts)) }; })())).json();
    const h = bearer(fresh.accessToken);
    expect((await inject("PATCH", "/v1/settings", h, { spendCapPerTxn: 50 })).statusCode).toBe(200);
    expect((await inject("PATCH", "/v1/settings", h, { reviewMode: "manual" })).statusCode).toBe(200);
    const denied = await inject("PATCH", "/v1/settings", h, { spendCapPerTxn: 200 });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toMatchObject({ code: "reauth_required", details: { methods: ["password", "email_code"], reason: "spend_limit" } });
    expect((await inject("PATCH", "/v1/settings", h, { spendCapMonthly: 9000 })).statusCode).toBe(403);
    expect((await inject("PATCH", "/v1/settings", h, { spendCapPerTxn: 200, password: "wrong password" })).statusCode).toBe(403);
    expect((await inject("PATCH", "/v1/settings", h, { spendCapPerTxn: 200, password: PW })).statusCode).toBe(200);
    expect((await inject("POST", "/v1/me/reauth-code", h, { purpose: "auto" })).statusCode).toBe(200);
    expect((await inject("PATCH", "/v1/settings", h, { spendCapPerTxn: 300, code: t.email.sent.get(u.email) })).statusCode).toBe(200);
    expect((await inject("GET", "/v1/settings", h)).json().spendCapPerTxn).toBe(300);
  });

  it("password guesses on the step-up are capped per user, and the right password is refused while capped", async () => {
    const u = await signup(t);
    t.clock.advance(t.env.RECENT_AUTH_MS + 60_000);
    const ts = Math.floor(t.clock.now() / 1000);
    const h = bearer((await inject("POST", "/v1/auth/refresh", undefined, { deviceId: u.auth.device.id, refreshToken: u.auth.refreshToken, ts, sig: u.key.sign(refreshSigningString(u.auth.device.id, ts)) })).json().accessToken);
    const codes = (await Promise.all(Array.from({ length: 14 }, () => inject("PATCH", "/v1/settings", h, { spendCapPerTxn: 200, password: "a wrong guess" })))).map((r) => r.statusCode);
    expect(codes.filter((c) => c === 403)).toHaveLength(10);
    expect(codes.filter((c) => c === 429)).toHaveLength(4);
    const locked = await inject("PATCH", "/v1/settings", h, { spendCapPerTxn: 200, password: PW });
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error.code).toBe("rate_limited");
  });

  it("step-up codes: 5 tries even in parallel, single use, and a cap on sends", async () => {
    const u = await signup(t);
    t.clock.advance(t.env.RECENT_AUTH_MS + 60_000);
    const ts = Math.floor(t.clock.now() / 1000);
    const h = bearer((await inject("POST", "/v1/auth/refresh", undefined, { deviceId: u.auth.device.id, refreshToken: u.auth.refreshToken, ts, sig: u.key.sign(refreshSigningString(u.auth.device.id, ts)) })).json().accessToken);
    expect((await inject("POST", "/v1/me/reauth-code", h, { purpose: "auto" })).statusCode).toBe(200);
    const good = t.email.sent.get(u.email)!;
    const bad = good === "000000" ? "000001" : "000000";
    await Promise.all(Array.from({ length: 8 }, () => inject("PATCH", "/v1/settings", h, { spendCapPerTxn: 200, code: bad })));
    expect((await inject("PATCH", "/v1/settings", h, { spendCapPerTxn: 200, code: good })).statusCode).toBe(403); // tries used up
    // A new code works once.
    expect((await inject("POST", "/v1/me/reauth-code", h, { purpose: "auto" })).statusCode).toBe(200);
    const next = t.email.sent.get(u.email)!;
    const twice = (await Promise.all([1, 2].map((n) => inject("PATCH", "/v1/settings", h, { spendCapPerTxn: 200 + n, code: next })))).map((r) => r.statusCode).sort();
    expect(twice).toEqual([200, 403]);
    const sends: number[] = [];
    for (let i = 0; i < 5; i++) sends.push((await inject("POST", "/v1/me/reauth-code", h, { purpose: "password" })).statusCode);
    expect(sends).toEqual([200, 200, 200, 429, 429]); // 5 per hour across purposes
  });
});

describe("emailed sign-in codes", () => {
  const start = (email: string, ip = "198.51.100.1") => inject("POST", "/v1/auth/magic/start", { "x-forwarded-for": ip }, { email });
  const verify = (email: string, code: string) => inject("POST", "/v1/auth/magic/verify", undefined, { email, code, device: deviceInfo(newKey()) });

  it("a wrong guess counts once per live code it was checked against", async () => {
    const email = "many-codes@example.com";
    const codes = new Set<string>();
    for (let i = 0; i < 4; i++) codes.add((await start(email, `198.51.100.${30 + i}`)).json().devCode as string);
    const bad = ["000000", "000001", "000002", "000003", "000004"].find((c) => !codes.has(c))!;
    expect((await verify(email, bad)).statusCode).toBe(401);
    const rows = await t.ctx.db.select({ attempts: magicCodes.attempts }).from(magicCodes).where(eq(magicCodes.email, email));
    expect(rows.reduce((n, r) => n + r.attempts, 0)).toBe(4);
  });

  it("a resend keeps the earlier code valid, and using one uses up all of them", async () => {
    const email = "resend@example.com";
    const first = (await start(email)).json().devCode as string;
    const second = (await start(email)).json().devCode as string;
    expect((await verify(email, first)).statusCode).toBe(200);
    if (second !== first) expect((await verify(email, second)).statusCode).toBe(401);
  });

  it("someone else asking for codes cannot starve the owner, up to the per-address ceiling", async () => {
    const email = "starve@example.com";
    for (let i = 0; i < 5; i++) expect((await start(email, "203.0.113.50")).statusCode).toBe(200);
    expect((await start(email, "203.0.113.50")).statusCode).toBe(429);   // the stranger's bucket is full
    const mine = await start(email, "198.51.100.9");                        // the owner's is not
    expect(mine.statusCode).toBe(200);
    expect((await verify(email, mine.json().devCode)).statusCode).toBe(200);
    const [row] = await t.ctx.db.select().from(magicCodes).where(eq(magicCodes.email, email)).limit(1);
    expect(row!.ipHash).toMatch(/^[0-9a-f]{32}$/);                          // a keyed hash, never the IP
    // The ceiling across requesters still holds.
    const flood = "ceiling@example.com";
    const codes: number[] = [];
    for (let i = 0; i < 16; i++) codes.push((await start(flood, `203.0.113.${100 + Math.floor(i / 4)}`)).statusCode);
    expect(codes.filter((c) => c === 200)).toHaveLength(15);
    expect(codes[15]).toBe(429);
  });

  it("100 wrong codes in 24 h lock code sign-in for the address until the window passes; successes are not failures", async () => {
    const email = "lockout@example.com";
    for (let i = 0; i < 3; i++) { // three honest sign-ins leave no failures behind
      const code = (await start(email, `198.51.100.${i}`)).json().devCode as string;
      expect((await verify(email, code)).statusCode).toBe(200);
    }
    let last = "";
    for (let round = 0; round < 20; round++) {
      last = (await start(email, `198.51.100.${10 + round}`)).json().devCode as string;
      const bad = last === "000000" ? "000001" : "000000";
      for (let i = 0; i < 5; i++) expect((await verify(email, bad)).statusCode).toBe(401);
      t.clock.advance(16 * 60_000); // past the code's life and the send window
    }
    const locked = await start(email, "198.51.100.99");
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error.message).toMatch(/^Too many attempts/);
    t.clock.advance(24 * 3_600_000);
    const code = (await start(email, "198.51.100.99")).json().devCode as string;
    expect((await verify(email, code)).statusCode).toBe(200);
  });

  it("a live code cannot be guessed past the lock either", async () => {
    const email = "lockout2@example.com";
    await magicSignin(t, email);
    for (let round = 0; round < 20; round++) {
      const code = (await start(email, `198.51.100.${120 + round}`)).json().devCode as string;
      const bad = code === "000000" ? "000001" : "000000";
      for (let i = 0; i < 5; i++) await verify(email, bad);
      if (round < 19) t.clock.advance(16 * 60_000);
      else {
        // The newest code is still live; with 100 failures on the address even the right one is refused.
        const r = await verify(email, code);
        expect([401, 429]).toContain(r.statusCode);
        expect(r.json().error.message).toMatch(/^Too many attempts/);
      }
    }
  });
});

describe("password sign-in throttle", () => {
  it("parallel guesses cannot exceed the cap (the count is taken before the check)", async () => {
    const u = await signup(t);
    const login = (password: string) => inject("POST", "/v1/auth/login", undefined, { email: u.email, password, device: deviceInfo(newKey()) });
    const codes = (await Promise.all(Array.from({ length: t.env.LOGIN_FAIL_MAX + 5 }, () => login("not the password")))).map((r) => r.statusCode);
    expect(codes.filter((c) => c === 401)).toHaveLength(t.env.LOGIN_FAIL_MAX);
    expect(codes.filter((c) => c === 429)).toHaveLength(5);
    expect((await login(PW)).statusCode).toBe(429);
  });
});

describe("password change", () => {
  it("signs every other device out (paired computers too), keeps this one, and mails the owner", async () => {
    const u = await signup(t);
    const other = await inject("POST", "/v1/auth/login", undefined, { email: u.email, password: PW, device: deviceInfo(newKey(), "web", "Other browser") });
    expect(other.statusCode).toBe(200);
    expect(notices(u.email, "new_sign_in")).toHaveLength(1);
    expect(notices(u.email, "new_sign_in")[0]!.text).toContain("Other browser");
    const p = await pair(u.headers);
    const node = (await inject("POST", "/v1/nodes/pair/poll", undefined, { pairingId: p.pairingId })).json() as { accessToken: string };
    const r = await inject("POST", "/v1/me/password", u.headers, { password: "a brand new password", current: PW });
    expect(r.statusCode, r.body).toBe(200);
    expect((await inject("GET", "/v1/me", u.headers)).statusCode).toBe(200);
    expect((await inject("GET", "/v1/me", bearer(other.json().accessToken))).statusCode).toBe(401);
    expect((await inject("GET", "/v1/devices/payment-keys", bearer(node.accessToken))).statusCode).toBe(200); // connected computers stay
    const [mail] = notices(u.email, "password_changed");
    expect(mail!.text).toContain("Every other signed-in app and browser was signed out");
    expect(mail!.text).not.toContain("a brand new password");
  });

  it("setting a first password signs nobody out and says so by mail; sign-up sends no new-device mail", async () => {
    const m = await magicSignin(t, "first-pw-hardening@example.com");
    expect(notices("first-pw-hardening@example.com", "new_sign_in")).toHaveLength(0);
    const second = await magicSignin(t, "first-pw-hardening@example.com");
    expect((await inject("POST", "/v1/me/password", m.headers, { password: "first password" })).statusCode).toBe(200);
    expect((await inject("GET", "/v1/me", second.headers)).statusCode).toBe(200);
    expect(notices("first-pw-hardening@example.com", "password_set")).toHaveLength(1);
  });

  it("a mailer that fails never blocks the action", async () => {
    const u = await signup(t);
    const real = t.email.sendNotice.bind(t.email);
    t.email.sendNotice = async () => { throw new Error("mail is down"); };
    try {
      expect((await inject("POST", "/v1/me/password", u.headers, { password: "another password", current: PW })).statusCode).toBe(200);
      expect((await pair(u.headers)).approve.statusCode).toBe(200);
    } finally { t.email.sendNotice = real; }
  });
});

describe("passkeys", () => {
  it("removing one needs the recent-sign-in step-up; adding and removing mail the owner", async () => {
    const u = await signup(t, { platform: "web" });
    const auth = new SoftAuthenticator("https://www.test", "www.test");
    const o = await inject("POST", "/v1/passkeys/register/options", u.headers, { name: "Touch ID" });
    const v = await inject("POST", "/v1/passkeys/register/verify", u.headers, { response: auth.register(o.json()) });
    expect(v.statusCode, v.body).toBe(200);
    expect(notices(u.email, "passkey_added")[0]!.text).toContain("Touch ID");
    t.clock.advance(t.env.RECENT_AUTH_MS + 60_000);
    const ts = Math.floor(t.clock.now() / 1000);
    const h = bearer((await inject("POST", "/v1/auth/refresh", undefined, { deviceId: u.auth.device.id, refreshToken: u.auth.refreshToken, ts, sig: u.key.sign(refreshSigningString(u.auth.device.id, ts)) })).json().accessToken);
    const denied = await inject("DELETE", `/v1/passkeys/${v.json().id}`, h);
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe("reauth_required");
    expect((await inject("GET", "/v1/passkeys", h)).json()).toHaveLength(1);
    // A fresh sign-in on this device is the proof.
    const again = await inject("POST", "/v1/auth/login", undefined, { email: u.email, password: PW, device: deviceInfo(u.key, "web") });
    expect((await inject("DELETE", `/v1/passkeys/${v.json().id}`, bearer(again.json().accessToken))).statusCode).toBe(204);
    expect((await inject("GET", "/v1/passkeys", h)).json()).toHaveLength(0);
    expect(notices(u.email, "passkey_removed")).toHaveLength(1);
  });
});

describe("refresh tokens", () => {
  const refresh = (deviceId: string, refreshToken: string, key: ReturnType<typeof newKey>) => {
    const ts = Math.floor(t.clock.now() / 1000);
    return inject("POST", "/v1/auth/refresh", undefined, { deviceId, refreshToken, ts, sig: key.sign(refreshSigningString(deviceId, ts)) });
  };

  it("a token unused for 90 days is refused and the device signed out; one used within 90 days keeps working", async () => {
    const u = await signup(t);
    t.clock.advance(89 * 86_400_000);
    const ok = await refresh(u.auth.device.id, u.auth.refreshToken, u.key);
    expect(ok.statusCode, ok.body).toBe(200);
    t.clock.advance(89 * 86_400_000); // 178 days after sign-in, 89 after the last use
    const ok2 = await refresh(u.auth.device.id, ok.json().refreshToken, u.key);
    expect(ok2.statusCode, ok2.body).toBe(200);
    t.clock.advance(91 * 86_400_000);
    const dead = await refresh(u.auth.device.id, ok2.json().refreshToken, u.key);
    expect(dead.statusCode).toBe(401);
    expect(dead.json().error.message).toMatch(/^Session expired/);
    const [d] = await t.ctx.db.select().from(devices).where(eq(devices.id, u.auth.device.id));
    expect(d!.revokedReason).toBe("idle_expired");
  });

  it("dead tokens past the window are purged on refresh; the live chain is kept", async () => {
    const u = await signup(t);
    const a = await refresh(u.auth.device.id, u.auth.refreshToken, u.key);
    t.clock.advance(60 * 86_400_000);
    const b = await refresh(u.auth.device.id, a.json().refreshToken, u.key);
    t.clock.advance(60 * 86_400_000); // the first two tokens are now rotated and older than 90 days
    const c = await refresh(u.auth.device.id, b.json().refreshToken, u.key);
    expect(c.statusCode, c.body).toBe(200);
    const rows = await t.ctx.db.select().from(refreshTokens).where(eq(refreshTokens.deviceId, u.auth.device.id));
    expect(rows).toHaveLength(2); // the one just rotated (60 days old) and the new live one
    expect(rows.filter((r) => !r.rotatedAt)).toHaveLength(1);
  });
});

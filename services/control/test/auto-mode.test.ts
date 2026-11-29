// Auto mode (docs/AUTO-MODE.md): Settings.autoAllow, the human proof needed to loosen it, the instance's effective list, and
// payments from an Auto chat: never approved without the user's device (owner rule 2026-11-22).
import { AUTO_ACTIONS, AUTO_ALLOW_VERSION, DEFAULT_AUTO_ALLOW, type AutoAllow, type Payment, type PaymentMethod } from "@hermes/protocol";
import { settings } from "../src/db/schema";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { audit } from "../src/db/schema";
import { signAccess } from "../src/lib/auth";
import { setPushSender } from "../src/services/notify";
import { FakeProcessor } from "../src/services/processor";
import { instanceToken, instHeaders, json, magicSignin, makeApp, signup, type TestApp } from "./helpers";

const SELLER = "profile_test_61TU90nIeGjU7NNVXA6TU90m7ISQWsBxpcx9lASWWXTk";
const FX = { observations: [{ d: "2026-10-15", FXUSDCAD: { v: "1.3700" }, FXEURCAD: { v: "1.5000" } }] };
let t: TestApp;
let fp: FakeProcessor;

beforeAll(async () => {
  fp = new FakeProcessor("whsec_test_secret");
  t = await makeApp({ processor: fp, env: { PAYMENTS_RATE_LIMIT_MAX: "10000" }, fetch: (url) => (url.includes("bankofcanada") ? json(200, FX) : json(503, {})) });
  fp.now = () => t.clock.now();
});
afterAll(async () => { await t?.close(); });

// The opt-in era's list (before 2026-11-09): only the everyday actions on; tests switch more on from there.
const OPT_IN = Object.fromEntries(AUTO_ACTIONS.map((k) => [k, k === "quit_close" || k === "submit_forms"])) as AutoAllow["actions"];
const allow = (patch: Partial<AutoAllow["actions"]>, all = false): AutoAllow => ({ all, actions: { ...OPT_IN, ...patch } });

async function user() {
  const s = await signup(t, { platform: "android" });
  const tok = instanceToken(t, s.auth.user.id);
  const api = async (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) =>
    t.app.inject({ method, url, headers: { authorization: `Bearer ${await signAccess(t.env, s.auth.user.id, s.auth.device.id, t.clock.now())}` }, payload: payload as never });
  const inst = (method: "GET" | "POST", url: string, payload?: unknown) => t.app.inject({ method, url, headers: instHeaders(tok), payload: payload as never });
  return { s, api, inst };
}

describe("Settings → Auto mode", () => {
  it("defaults to everything (owner policy 2026-11-09), and the instance gets the effective list", async () => {
    const u = await user();
    expect((await u.api("GET", "/v1/settings")).json().autoAllow).toEqual(DEFAULT_AUTO_ALLOW);
    const r = await u.inst("GET", "/internal/instance/settings");
    // payments is never allowed (owner rule 2026-11-22): the instance never gets it, so Auto always asks
    expect(r.json().autoAllow).toEqual(AUTO_ACTIONS.filter((k) => k !== "payments"));
    expect(r.json().autoAllow).not.toContain("payments");
  });

  it("a stored `payments: true` (the 2026-11-09 default) reads as off, and a save can't turn it on", async () => {
    const u = await user();
    await t.ctx.db.insert(settings).values({ userId: u.s.auth.user.id, data: { autoAllow: { all: true, v: AUTO_ALLOW_VERSION, actions: Object.fromEntries(AUTO_ACTIONS.map((k) => [k, true])) } } });
    expect((await u.api("GET", "/v1/settings")).json().autoAllow.actions.payments).toBe(false);
    expect((await u.inst("GET", "/internal/instance/settings")).json().autoAllow).not.toContain("payments");
    const on = await u.api("PATCH", "/v1/settings", { autoAllow: { all: true, actions: Object.fromEntries(AUTO_ACTIONS.map((k) => [k, true])) } });
    expect(on.statusCode, on.body).toBe(200);
    expect(on.json().autoAllow.actions.payments).toBe(false);
    expect((await u.inst("GET", "/internal/instance/settings")).json().autoAllow).not.toContain("payments");
  });

  it("a list saved while the switches were opt-ins reads as the new default; a list saved since is kept", async () => {
    const u = await user();
    await t.ctx.db.insert(settings).values({ userId: u.s.auth.user.id, data: { autoAllow: allow({}) } });
    expect((await u.api("GET", "/v1/settings")).json().autoAllow).toEqual(DEFAULT_AUTO_ALLOW);
    expect((await u.inst("GET", "/internal/instance/settings")).json().autoAllow).toEqual(AUTO_ACTIONS.filter((k) => k !== "payments"));
    // Turning one switch off now is an opt-out that sticks (stamped with the version).
    const off = await u.api("PATCH", "/v1/settings", { autoAllow: { all: false, actions: { ...DEFAULT_AUTO_ALLOW.actions, uploads: false } } });
    expect(off.statusCode, off.body).toBe(200);
    expect(off.json().autoAllow.v).toBe(AUTO_ALLOW_VERSION);
    expect((await u.inst("GET", "/internal/instance/settings")).json().autoAllow).not.toContain("uploads");
    expect((await u.api("GET", "/v1/settings")).json().autoAllow.actions.uploads).toBe(false);
  });

  it("loosening needs a recent sign-in, the password or a passkey; tightening needs nothing", async () => {
    const u = await user();
    // Just signed up on this device: recent enough.
    expect((await u.api("PATCH", "/v1/settings", { autoAllow: allow({ passwords: true }) })).statusCode).toBe(200);
    t.clock.advance(11 * 60_000);
    const denied = await u.api("PATCH", "/v1/settings", { autoAllow: allow({ passwords: true, install: true }) });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe("reauth_required");
    expect(denied.json().error.details.methods).toContain("password");
    expect((await u.api("PATCH", "/v1/settings", { autoAllow: allow({}, true), password: "wrong" })).statusCode).toBe(403);
    // Unchanged after the refusals.
    expect((await u.api("GET", "/v1/settings")).json().autoAllow.actions.install).toBe(false);
    const ok = await u.api("PATCH", "/v1/settings", { autoAllow: allow({}, true), password: "correct horse battery" });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().autoAllow.all).toBe(true);
    expect(ok.json()).not.toHaveProperty("password");
    expect((await u.inst("GET", "/internal/instance/settings")).json().autoAllow).toHaveLength(AUTO_ACTIONS.length - 1);   // all but payments
    // Tightening (and unrelated keys) never ask.
    const tight = await u.api("PATCH", "/v1/settings", { autoAllow: allow({ quit_close: false }) });
    expect(tight.statusCode).toBe(200);
    expect((await u.api("PATCH", "/v1/settings", { reviewMode: "auto" })).statusCode).toBe(200);
    expect((await u.inst("GET", "/internal/instance/settings")).json().autoAllow.sort()).toEqual(["submit_forms"]);
  });

  it("rejects a malformed autoAllow", async () => {
    const u = await user();
    expect((await u.api("PATCH", "/v1/settings", { autoAllow: { all: true } })).statusCode).toBe(400);
  });
});

// QA-013: "Allow in Auto from now on" from an account that signed in with Google (no password, no passkey) more than 10
// minutes ago could not be confirmed at all: the dialog offered a password the account does not have and "sign out and sign
// in again". Such an account confirms with Google (this device only, for RECENT_AUTH_MS) or an emailed code.
describe("confirming it's you without a password or passkey", () => {
  const idToken = (c: object) => `x.${Buffer.from(JSON.stringify(c)).toString("base64url")}.y`;
  let g: TestApp;
  let googleEmail = "";
  beforeAll(async () => {
    g = await makeApp({ env: { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret" },
      fetch: (url) => (url.includes("oauth2.googleapis.com") ? json(200, { id_token: idToken({ email: googleEmail, email_verified: true }) }) : json(503, {})) });
  });
  afterAll(async () => { await g.close(); });

  async function googleUser(domain = "gmail.com") {
    const s = await magicSignin(g, `g${Date.now()}${Math.random().toString(36).slice(2, 6)}@${domain}`);
    const api = async (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown, deviceId = s.auth.device.id) =>
      g.app.inject({ method, url, headers: { authorization: `Bearer ${await signAccess(g.env, s.auth.user.id, deviceId, g.clock.now())}` }, payload: payload as never });
    // An account that opted out of everything but the everyday actions since 2026-11-09, so adding one back is loosening.
    await g.ctx.db.insert(settings).values({ userId: s.auth.user.id, data: { autoAllow: { ...allow({}), v: AUTO_ALLOW_VERSION } } });
    return { s, api };
  }
  const callback = async (url: string) => g.app.inject({ method: "GET", url: `/v1/auth/oauth/google/callback?code=c&state=${new URL(url).searchParams.get("state")}` });

  it("offers Google and an email code, and Google confirms this device for a while", async () => {
    const u = await googleUser();
    g.clock.advance(11 * 60_000);
    const denied = await u.api("PATCH", "/v1/settings", { autoAllow: allow({ install: true }) });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.details.methods).toEqual(["google", "email_code"]);
    expect(denied.json().error.message).not.toMatch(/password/);
    expect((await u.api("GET", "/v1/me/reauth")).json()).toEqual({ recent: false });

    const start = await u.api("POST", "/v1/me/reauth/google/start", {});
    expect(start.statusCode, start.body).toBe(200);
    const url = new URL(start.json().url);
    expect(url.host).toBe("accounts.google.com");
    expect(url.searchParams.get("login_hint")).toBe(u.s.email);
    expect(url.searchParams.get("redirect_uri")).toBe("https://api.test/v1/auth/oauth/google/callback");

    // Another Google account proves nothing about this one.
    googleEmail = "someone-else@example.com";
    const wrong = await callback(start.json().url);
    expect(wrong.statusCode).toBe(403);
    expect(wrong.headers["content-type"]).toMatch(/text\/html/);
    expect((await u.api("GET", "/v1/me/reauth")).json()).toEqual({ recent: false });
    // The used flow cannot be replayed with the right account.
    googleEmail = u.s.email.toUpperCase();
    expect((await callback(start.json().url)).statusCode).toBe(400);

    const again = await u.api("POST", "/v1/me/reauth/google/start", {});
    const ok = await callback(again.json().url);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.headers["content-type"]).toMatch(/text\/html/);
    expect((await u.api("GET", "/v1/me/reauth")).json()).toEqual({ recent: true });
    const saved = await u.api("PATCH", "/v1/settings", { autoAllow: allow({ install: true }) });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().autoAllow.actions.install).toBe(true);

    // Only for a while.
    g.clock.advance(11 * 60_000);
    expect((await u.api("PATCH", "/v1/settings", { autoAllow: allow({ install: true, uploads: true }) })).statusCode).toBe(403);
  });

  it("offers Google only for an address Google vouches for (else the emailed code alone)", async () => {
    const u = await googleUser("example.com");
    g.clock.advance(11 * 60_000);
    const denied = await u.api("PATCH", "/v1/settings", { autoAllow: allow({ install: true }) });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.details.methods).toEqual(["email_code"]);
    // Once the account has signed in with Google, Google is offered too.
    await g.ctx.db.insert(audit).values({ userId: u.s.auth.user.id, actor: "device:x", action: "auth.login", meta: { method: "google" } });
    expect((await u.api("PATCH", "/v1/settings", { autoAllow: allow({ install: true }) })).json().error.details.methods).toEqual(["google", "email_code"]);
  });

  it("an emailed code confirms once", async () => {
    const u = await googleUser();
    g.clock.advance(11 * 60_000);
    expect((await u.api("POST", "/v1/me/reauth-code", { purpose: "auto" })).statusCode).toBe(200);
    const code = g.email.sent.get(u.s.email.toLowerCase())!;
    expect((await u.api("PATCH", "/v1/settings", { autoAllow: allow({ uploads: true }), code: "000000" })).statusCode).toBe(403);
    const ok = await u.api("PATCH", "/v1/settings", { autoAllow: allow({ uploads: true }), code });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).not.toHaveProperty("code");
    expect((await u.api("PATCH", "/v1/settings", { autoAllow: allow({ uploads: true, install: true }), code })).statusCode).toBe(403);
  });
});

describe("payments from an Auto chat (owner rule 2026-11-22: nothing is approved without the user's device)", () => {
  async function payer(o: { payments: boolean; caps?: Record<string, number> }) {
    const u = await user();
    expect((await u.api("PATCH", "/v1/settings", { autoAllow: allow({ payments: o.payments }), ...(o.caps ?? {}) })).statusCode).toBe(200);
    const st = await u.api("POST", "/v1/payment-methods/setup", { surface: "web" });
    const card = (await u.api("POST", "/v1/payment-methods/sync", { setupIntentId: st.json().setupIntentId, fakeCard: "visa" })).json() as PaymentMethod;
    const propose = async (amountMinor: number, auto: boolean) => {
      const r = await u.inst("POST", "/internal/instance/payments", {
        merchant: { name: "Test Coffee Co", domain: "coffee.example" }, purpose: "Two lattes", amountMinor, currency: "cad",
        items: [{ name: "Latte", quantity: 2, unitAmountMinor: amountMinor / 2 }], sessionId: "sess-1",
        routes: { networkToken: { networkBusinessProfile: SELLER } }, auto,
      });
      expect(r.statusCode, r.body).toBe(200);
      return r.json() as Payment & { auto?: { approved: boolean; reason: string | null }; credential?: unknown };
    };
    return { ...u, card, propose };
  }

  it("stays proposed and waits for the device, whatever the switches say, the limits or the saved card", async () => {
    for (const payments of [true, false]) {
      const u = await payer({ payments });
      const p = await u.propose(1250, true);
      expect(p.status).toBe("proposed");
      expect(p.auto).toEqual({ approved: false, reason: expect.stringMatching(/own device .*also in Auto mode/) });
      expect(p.approvedVia).toBeNull();
      const audit = (await u.api("GET", "/v1/audit")).json() as Array<{ action: string; meta: Record<string, unknown> }>;
      expect(audit.some((a) => a.action === "payment.approve")).toBe(false);
      expect(audit.some((a) => a.action === "payment.propose")).toBe(true);
    }
    const over = await payer({ payments: true, caps: { spendCapPerTxn: 10 } });
    expect((await over.propose(2000, true)).status).toBe("proposed");
  });

  it("with no saved card an Auto request waits as a proposal too (it is no longer failed at once)", async () => {
    const u = await user();
    const r = await u.inst("POST", "/internal/instance/payments", {
      merchant: { name: "Test Coffee Co", domain: "coffee.example" }, purpose: "Two lattes", amountMinor: 1250, currency: "cad",
      items: [{ name: "Latte", quantity: 2, unitAmountMinor: 625 }], sessionId: "sess-1",
      routes: { networkToken: { networkBusinessProfile: SELLER } }, auto: true,
    });
    expect(r.statusCode, r.body).toBe(200);
    expect((r.json() as Payment).status).toBe("proposed");
  });

  it("a manual proposal is the same: proposed, no `auto` in the answer", async () => {
    const on = await payer({ payments: true });
    const q = await on.propose(1250, false);
    expect(q.status).toBe("proposed");
    expect(q).not.toHaveProperty("auto");
  });

  it("the proposal is announced as a request ('Approve CA$12.50 at Test Coffee Co'), never as a receipt", async () => {
    const u = await payer({ payments: true });
    const sent: Array<{ title: string; body: string; kind: string }> = [];
    setPushSender(async (_ctx, m) => { sent.push(m); });
    try {
      await u.propose(1250, true);
      await vi.waitFor(() => expect(sent.some((m) => m.kind === "approval")).toBe(true));
    } finally { setPushSender(null); }
    const m = sent.find((x) => x.kind === "approval")!;
    expect(m.title).toMatch(/^Approve .*12\.50 at Test Coffee Co$/);
    expect(m.body).toMatch(/Nothing is paid until you approve/);
    expect(`${m.title} ${m.body}`).not.toMatch(/Vixi paid|approved a payment|completed/i);
    expect(t.email.notices.some((n) => n.to === u.s.email && (n.kind === "payment_auto" || n.kind === "payment_completed"))).toBe(false);
  });

  it("rejects an `auto` that is not a boolean (the route reads the parsed field, never the raw body)", async () => {
    const u = await payer({ payments: true });
    for (const auto of ["yes", "true", 1]) {
      const r = await u.inst("POST", "/internal/instance/payments", {
        merchant: { name: "Test Coffee Co" }, purpose: "Latte", amountMinor: 500, currency: "CAD",
        routes: { networkToken: { networkBusinessProfile: SELLER } }, auto,
      });
      expect(r.statusCode, String(auto)).toBe(400);
    }
  });

  it("refuses a card number as the merchant's order reference", async () => {
    const u = await user();
    const r = await u.inst("POST", "/internal/instance/payments/00000000-0000-4000-8000-000000000000/complete", { reference: "4242 4242 4242 4242", amountMinor: 100 });
    expect(r.statusCode).toBe(400);
  });
});

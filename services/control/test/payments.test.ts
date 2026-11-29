// Payments (docs/PAYMENTS.md, v3 "Payment routes"): routes offered + ordered, approval bound to the route (+ card),
// passkey + device-key approval, Shared Payment Tokens (issue, 3-D Secure, seller use via webhook, revoke, expiry,
// integrity), Duffel order verification, merchant-account completion, caps (incl. currency + concurrency),
// reconciliation, webhooks, pre-v3 refunds, append-only journal and hygiene.
import { deviceKeyFromSeed, type DeviceKey } from "@hermes/client";
import { paymentApprovalString, paymentHash, type LimitRaise, type Payment, type PaymentMethod, type RouteKind } from "@hermes/protocol";
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { alerts, connections, ledger, mandates } from "../src/db/schema";
import { signAccess } from "../src/lib/auth";
import { reconcileOnce } from "../src/services/payments";
import { FakeProcessor, StripeProcessor } from "../src/services/processor";
import { instanceToken, instHeaders, json, listen, makeApp, newKey, signup, type TestApp } from "./helpers";
import { SoftAuthenticator } from "./soft-authenticator";
import { FX_CACHE_KEY } from "../src/services/fx";

const WEB = "https://www.test";
const FX = { observations: [{ d: "2026-10-15", FXUSDCAD: { v: "1.3700" }, FXEURCAD: { v: "1.5000" } }] };
const SELLER = "profile_test_61TU90nIeGjU7NNVXA6TU90m7ISQWsBxpcx9lASWWXTk";
const OFFER = "off_0000AbCdEfGhIjKlMn";
let fxUp = true;
/** Fake Duffel: order id → response (status + body); records the headers it saw. */
const duffelOrders = new Map<string, { status: number; body?: unknown }>();
const duffelSeen: Array<{ url: string; auth: string | null; version: string | null }> = [];
/** Fake Duffel offers: offer id → response; unknown ids answer the default offer (12.50 CAD, 1 adult, YVR → YYZ). */
const duffelOffers = new Map<string, { status: number; body?: unknown }>();
const PAX = [{ givenName: "Ada", familyName: "Lovelace", bornOn: "1990-12-10" }];
const SEG = { origin: { iata_code: "YUL" }, destination: { iata_code: "YYZ" }, departing_at: "2026-11-12T10:20:00", arriving_at: "2026-11-12T11:35:00", marketing_carrier: { iata_code: "AC" }, marketing_carrier_flight_number: "8095" };
const SLICES = [{ origin: { iata_code: "YUL" }, destination: { iata_code: "YYZ" }, segments: [SEG] }];
let fp: FakeProcessor;
let t: TestApp;

beforeAll(async () => {
  fp = new FakeProcessor("whsec_test_secret");
  t = await makeApp({
    processor: fp,
    env: { WEBAUTHN_RP_ID: "www.test", MAX_OPEN_PAYMENT_REQUESTS: "5", PAYMENTS_RATE_LIMIT_MAX: "10000", MAX_AWAKE_INSTANCES: "200" },
    fetch: (url, init) => {
      if (url.includes("bankofcanada") && fxUp) return json(200, FX);
      const off = /^https:\/\/api\.duffel\.com\/air\/offers\/([^/?]+)$/.exec(url);
      if (off) {
        const h = new Headers(init.headers);
        duffelSeen.push({ url, auth: h.get("authorization"), version: h.get("duffel-version") });
        const id = decodeURIComponent(off[1]!);
        const o = duffelOffers.get(id) ?? { status: 200, body: duffelOffer(id) };
        return o.body === undefined ? new Response("", { status: o.status }) : json(o.status, o.body);
      }
      const m = /^https:\/\/api\.duffel\.com\/air\/orders\/([^/?]+)$/.exec(url);
      if (m) {
        const h = new Headers(init.headers);
        duffelSeen.push({ url, auth: h.get("authorization"), version: h.get("duffel-version") });
        const o = duffelOrders.get(decodeURIComponent(m[1]!));
        return o ? (o.body === undefined ? new Response("", { status: o.status }) : json(o.status, o.body)) : json(404, { errors: [{ code: "not_found" }] });
      }
      return json(503, {});
    },
  });
  fp.now = () => t.clock.now();
});
afterAll(async () => { await t?.close(); });

const now = () => Math.floor(t.clock.now() / 1000);
type Choice = { route: RouteKind; methodId?: string | null };

async function user(opts: { caps?: { spendCapPerTxn?: number; spendCapMonthly?: number; currency?: string } } = {}) {
  const s = await signup(t, { platform: "android" });
  const tok = instanceToken(t, s.auth.user.id);
  if (opts.caps) expect((await t.app.inject({ method: "PATCH", url: "/v1/settings", headers: s.headers, payload: opts.caps })).statusCode).toBe(200);
  // Fresh access token per call: tests move the clock past the 15 min token lifetime.
  const api = async (method: "GET" | "POST" | "DELETE" | "PATCH", url: string, payload?: unknown, headers?: Record<string, string>) =>
    t.app.inject({ method, url, headers: headers ?? { authorization: `Bearer ${await signAccess(t.env, s.auth.user.id, s.auth.device.id, t.clock.now())}` }, payload: payload as never });
  const inst = (method: "GET" | "POST", url: string, payload?: unknown) => t.app.inject({ method, url, headers: instHeaders(tok), payload: payload as never });
  const payKey = deviceKeyFromSeed(randomBytes(32));
  const addCard = async (card: "visa" | "visa_3ds" | "declined" = "visa") => {
    const st = await api("POST", "/v1/payment-methods/setup", { surface: "web" });
    expect(st.statusCode).toBe(200);
    const r = await api("POST", "/v1/payment-methods/sync", { setupIntentId: st.json().setupIntentId, fakeCard: card });
    expect(r.statusCode).toBe(200);
    return r.json() as PaymentMethod;
  };
  const registerPayKey = async (key: DeviceKey = payKey) => {
    const r = await api("POST", "/v1/devices/payment-key", { publicKey: key.publicKey });
    expect(r.statusCode).toBe(200);
  };
  const connectDuffel = async (token = "duffel_test_user_token") => {
    const item = await t.ctx.vault.put(s.auth.user.id, { service: "duffel", name: "Duffel", values: { api_key: token } });
    await t.ctx.db.insert(connections).values({ userId: s.auth.user.id, connectionId: "duffel", state: "connected", vaultItemId: item })
      .onConflictDoUpdate({ target: [connections.userId, connections.connectionId], set: { state: "connected", vaultItemId: item } });
  };
  const disconnectDuffel = () => t.ctx.db.update(connections).set({ state: "not_connected" }).where(sql`${connections.userId} = ${s.auth.user.id} and ${connections.connectionId} = 'duffel'`);
  const propose = async (over: Record<string, unknown> = {}) => {
    const r = await inst("POST", "/internal/instance/payments", {
      merchant: { name: "Test Coffee Co", domain: "coffee.example" }, purpose: "Two lattes", amountMinor: 1250, currency: "cad",
      items: [{ name: "Latte", quantity: 2, unitAmountMinor: 625 }], sessionId: "sess-1",
      routes: { networkToken: { networkBusinessProfile: SELLER }, merchantAccount: { account: "Test Coffee", savedMethod: "Visa ••1881" } }, ...over,
    });
    expect(r.statusCode, r.body).toBe(200);
    return (await api("GET", `/v1/payments/${r.json().id}`)).json() as Payment;
  };
  const approveDevice = (p: Payment, c: Choice, o: { key?: DeviceKey; ts?: number; signFor?: { methodId?: string | null; amountMinor?: number; route?: RouteKind; raise?: LimitRaise | null }; headers?: Record<string, string>; raise?: LimitRaise | null } = {}) => {
    const ts = o.ts ?? now();
    const methodId = c.methodId ?? null;
    const hash = paymentHash({ ...p, amountMinor: o.signFor?.amountMinor ?? p.amountMinor }, s.auth.user.id, o.signFor?.route ?? c.route, o.signFor?.methodId !== undefined ? o.signFor.methodId : methodId);
    const signedRaise = o.signFor?.raise !== undefined ? o.signFor.raise : o.raise ?? null;
    return api("POST", `/v1/payments/${p.id}/approve`, {
      route: c.route, paymentMethodId: methodId, ts, proof: { kind: "device", sig: (o.key ?? payKey).sign(paymentApprovalString(hash, ts, signedRaise)) },
      ...(o.raise !== undefined ? { raise: o.raise } : {}),
    }, o.headers);
  };
  return { s, tok, api, inst, payKey, addCard, registerPayKey, connectDuffel, disconnectDuffel, propose, approveDevice, userId: s.auth.user.id };
}
type U = Awaited<ReturnType<typeof user>>;

const ledgerRows = async (userId: string) => (await t.ctx.db.select().from(ledger).where(sql`${ledger.userId} = ${userId}`)).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
const tokenOf = (paymentId: string) => [...fp.tokens.values()].find((x) => x.idemKey === `pay:${paymentId}:spt`);
const webhook = (payload: string, sig?: string) => t.app.inject({ method: "POST", url: "/v1/webhooks/stripe", headers: { "content-type": "application/json", ...(sig ? { "stripe-signature": sig } : {}) }, payload });
const tokenEvent = (type: string, tokenId: string, extra: Record<string, unknown> = {}) => {
  const ev = JSON.stringify({ id: `evt_${randomBytes(6).toString("hex")}`, type: `shared_payment.issued_token.${type}`, data: { object: { id: tokenId, object: "shared_payment.issued_token", ...extra } } });
  return webhook(ev, StripeProcessor.signPayload(ev, "whsec_test_secret"));
};
type DuffelPax = { given_name: string; family_name: string; born_on: string };
const PAX_DUFFEL: DuffelPax[] = [{ given_name: "Ada", family_name: "Lovelace", born_on: "1990-12-10" }];
const duffelOrder = (id: string, o: { amount?: string; currency?: string; createdAt?: string; passengers?: DuffelPax[]; slices?: unknown } = {}) => ({
  data: {
    id, total_amount: o.amount ?? "12.50", total_currency: o.currency ?? "CAD", created_at: o.createdAt ?? new Date(t.clock.now() + 1000).toISOString(), booking_reference: "ABC123",
    passengers: (o.passengers ?? PAX_DUFFEL).map((x, i) => ({ id: `pas_000${i}`, type: "adult", title: "ms", ...x })), slices: o.slices ?? SLICES,
  },
});
function duffelOffer(id: string, o: { amount?: string; currency?: string; passengers?: number; slices?: unknown; expiresAt?: string } = {}) {
  return {
    data: {
      id, total_amount: o.amount ?? "12.50", total_currency: o.currency ?? "CAD", expires_at: o.expiresAt ?? new Date(t.clock.now() + 3600_000).toISOString(),
      passengers: Array.from({ length: o.passengers ?? 1 }, (_, i) => ({ id: `pas_000${i}`, type: "adult" })), slices: o.slices ?? SLICES,
    },
  };
}

describe("config + methods", () => {
  it("exposes the processor in /v1/config", async () => {
    const r = await t.app.inject({ method: "GET", url: "/v1/config" });
    expect(r.json().payments).toEqual({ processor: "fake", publishableKey: null, country: "CA", testMode: true });
  });

  it("saves cards via setup intents; default, remove, cross-account protection", async () => {
    const u = await user();
    const a = await u.addCard("visa");
    expect(a).toMatchObject({ brand: "visa", last4: "4242", isDefault: true, label: "Visa ••4242", wallet: null });
    const b = await u.addCard("visa_3ds");
    expect(b.isDefault).toBe(false);
    const list = await u.api("POST", `/v1/payment-methods/${b.id}/default`);
    expect(list.json().find((m: PaymentMethod) => m.id === b.id).isDefault).toBe(true);
    expect((await u.api("DELETE", `/v1/payment-methods/${b.id}`)).statusCode).toBe(204);
    const after = (await u.api("GET", "/v1/payment-methods")).json() as PaymentMethod[];
    expect(after.map((m) => m.id)).toEqual([a.id]);
    expect(after[0]!.isDefault).toBe(true);
    const other = await user();
    const st = await u.api("POST", "/v1/payment-methods/setup", { surface: "mobile" });
    expect(st.json().ephemeralKey).toMatch(/^ek_fake_/);
    expect((await other.api("POST", "/v1/payment-methods/sync", { setupIntentId: st.json().setupIntentId, fakeCard: "visa" })).statusCode).toBe(403);
    const rows = await t.ctx.db.execute(sql`select * from payment_methods where user_id = ${u.userId}`);
    // No card number stored. Random hex ids (uuids, pm_<hex>) can hold 12+ digits in a row by chance: drop them first.
    expect(JSON.stringify(rows).replace(/"[a-z]{2,4}_[0-9a-f]+"|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "")).not.toMatch(/\d{12,}/);
  });
});

describe("routes offered", () => {
  it("lists every proposed route in the user's preference order with availability", async () => {
    const u = await user();
    await u.addCard();
    const all = { networkToken: { networkBusinessProfile: SELLER }, merchantApi: { provider: "duffel", reference: OFFER, passengers: PAX }, merchantAccount: { account: "Air Test" } };
    const p = await u.propose({ routes: all });
    expect(p.routes.map((r) => [r.kind, r.available])).toEqual([["network_token", true], ["merchant_api", false], ["merchant_account", true]]);
    expect(p.routes[0]).toMatchObject({ label: "Vixi saved card", detail: "Visa ••4242", params: { networkBusinessProfile: SELLER } });
    expect(p.routes[1]!.reason).toMatch(/Connect Duffel/);
    expect(p.routes[2]).toMatchObject({ label: "Air Test’s own saved card on its site", detail: null, params: { account: "Air Test", savedMethod: null } });
    expect(p).toMatchObject({ route: null, reference: null, verifiedBy: null, refundable: false, paymentMethodId: null });

    await u.connectDuffel();
    const order = ["merchant_api", "merchant_account", "network_token"];
    expect((await u.api("PATCH", "/v1/settings", { paymentRoutes: order })).json().paymentRoutes).toEqual(order);
    const q = await u.propose({ routes: all });
    expect(q.routes.map((r) => [r.kind, r.available])).toEqual([["merchant_api", true], ["merchant_account", true], ["network_token", true]]);
    expect((await u.api("PATCH", "/v1/settings", { paymentRoutes: ["merchant_api", "merchant_api", "network_token"] })).statusCode).toBe(400);
  });

  it("rejects proposals without a usable route", async () => {
    const u = await user();
    const base = { merchant: { name: "X" }, purpose: "p", amountMinor: 100, currency: "CAD" };
    expect((await u.inst("POST", "/internal/instance/payments", base)).statusCode).toBe(400);
    expect((await u.inst("POST", "/internal/instance/payments", { ...base, routes: {} })).statusCode).toBe(400);
    expect((await u.inst("POST", "/internal/instance/payments", { ...base, routes: { hermesCharge: {} } })).statusCode).toBe(400);
    const r = await u.inst("POST", "/internal/instance/payments", { ...base, routes: { merchantApi: { provider: "duffel", reference: OFFER, passengers: PAX } } });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatchObject({ code: "no_route" });
    expect(r.json().error.message).toMatch(/Connect Duffel/);
  });
});

describe("network_token route (Stripe Shared Payment Token)", () => {
  it("approve → token issued to the seller within the approval → instance hands it over → seller use (webhook) → paid", async () => {
    const u = await user();
    const card = await u.addCard();
    await u.registerPayKey();
    const sub = await listen([`hermes:user:${u.userId}`]);
    const seen: string[] = [];
    const p = await u.propose();
    expect(p).toMatchObject({ status: "proposed", amountMinor: 1250, currency: "CAD", sessionId: "sess-1", newMerchant: true });
    expect((await u.inst("GET", `/internal/instance/payments/${p.id}`)).json()).not.toHaveProperty("credential");

    const r = await u.approveDevice(p, { route: "network_token", methodId: card.id });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ status: "authorized", route: "network_token", approvedVia: "device", method: { brand: "visa", last4: "4242" }, paymentMethodId: card.id, nextAction: null });
    expect((await u.approveDevice(p, { route: "network_token", methodId: card.id })).statusCode).toBe(409);
    const tk = tokenOf(p.id)!;
    expect(tk).toMatchObject({ status: "active", maxAmountMinor: 1250, currency: "CAD", sellerProfile: SELLER, methodId: fp.methods.get(tk.methodId!)!.id });
    expect(tk.expiresAt).toBe(now() + 15 * 60);
    // No PaymentIntent on Hermes' own account.
    expect([...fp.intents.values()].filter((i) => i.metadata.payment_id === p.id)).toHaveLength(0);

    // Only the instance gets the token, only while authorized; the user's API never shows it.
    const iv = (await u.inst("GET", `/internal/instance/payments/${p.id}`)).json();
    expect(iv.credential).toEqual({ type: "shared_payment_token", id: tk.id });
    expect(iv).not.toHaveProperty("paymentMethodId");
    expect(iv).not.toHaveProperty("nextAction");
    expect(JSON.stringify((await u.api("GET", `/v1/payments/${p.id}`)).json())).not.toContain(tk.id);
    expect(JSON.stringify((await u.api("GET", "/v1/payments")).json())).not.toContain(tk.id);

    // The instance reports the seller's order: recorded, but "paid" only comes from Stripe.
    const c = await u.inst("POST", `/internal/instance/payments/${p.id}/complete`, { reference: "acp_order_123", amountMinor: 1250, receiptUrl: "https://coffee.example/orders/123" });
    expect(c.statusCode, c.body).toBe(200);
    expect(c.json()).toMatchObject({ status: "authorized", reference: "acp_order_123", receiptUrl: "https://coffee.example/orders/123" });
    fp.redeemToken(tk.id, 1200);
    expect((await tokenEvent("used", tk.id, { usage_details: { amount_captured: { value: 1, currency: "cad" } } })).statusCode).toBe(200);
    const paid = (await u.api("GET", `/v1/payments/${p.id}`)).json() as Payment;
    expect(paid).toMatchObject({ status: "succeeded", amountCapturedMinor: 1200, verifiedBy: "stripe", reference: "acp_order_123", refundable: false });
    expect((await u.inst("GET", `/internal/instance/payments/${p.id}`)).json()).not.toHaveProperty("credential");
    expect((await ledgerRows(u.userId)).map((l) => [l.kind, l.route, l.amountMinor, l.reference])).toEqual([["purchase", "network_token", 1200, `pay:${p.id}`]]);
    // Same report again is idempotent; refunds go through the merchant.
    expect((await u.inst("POST", `/internal/instance/payments/${p.id}/complete`, { reference: "acp_order_123", amountMinor: 1250 })).statusCode).toBe(200);
    const rf = await u.api("POST", `/v1/payments/${p.id}/refund`, {});
    expect(rf.statusCode).toBe(409);
    expect(rf.json().error.code).toBe("refund_by_merchant");
    try {
      await sub.waitFor((x) => { seen.push(x.message); const m = JSON.parse(x.message); return m.kind === "payment" && m.body.id === p.id && m.body.status === "succeeded"; });
    } finally { sub.close(); }
    expect(seen.join("\n")).not.toContain(tk.id);
    expect((await u.propose()).newMerchant).toBe(false);
    const audit = (await u.api("GET", "/v1/audit")).json() as Array<{ action: string }>;
    for (const a of ["payment.propose", "payment.approve", "payment.token_issued", "payment.authorized", "payment.credential_read", "payment.complete_reported", "payment.succeeded"]) {
      expect(audit.map((x) => x.action)).toContain(a);
    }
  });

  it("3-D Secure: hashedValue only for the user; complete → authorized, fail → failed", async () => {
    const u = await user();
    const card = await u.addCard("visa_3ds"); await u.registerPayKey();
    const p = await u.propose();
    const r = await u.approveDevice(p, { route: "network_token", methodId: card.id });
    expect(r.json()).toMatchObject({ status: "requires_action", nextAction: { type: "use_stripe_sdk" } });
    expect(r.json().nextAction.hashedValue).toMatch(/^fake_hv_/);
    const iv = JSON.stringify((await u.inst("GET", `/internal/instance/payments/${p.id}`)).json());
    expect(iv).not.toMatch(/fake_hv_|spt_|credential/);
    expect((await u.api("POST", `/v1/payments/${p.id}/sync`, { fake3ds: "complete" })).json()).toMatchObject({ status: "authorized", nextAction: null });

    const p2 = await u.propose();
    await u.approveDevice(p2, { route: "network_token", methodId: card.id });
    const f = await u.api("POST", `/v1/payments/${p2.id}/sync`, { fake3ds: "fail" });
    expect(f.json()).toMatchObject({ status: "failed" });
    expect(f.json().failureReason).toMatch(/bank didn't confirm/);
  });

  it("declined card, bad seller profile, decline during 3DS, instance cancel → token revoked", async () => {
    const u = await user();
    const bad = await u.addCard("declined"); const good = await u.addCard("visa"); const tds = await u.addCard("visa_3ds");
    await u.registerPayKey();
    const p = await u.propose();
    expect((await u.approveDevice(p, { route: "network_token", methodId: bad.id })).json()).toMatchObject({ status: "failed", failureReason: "Your card was declined." });
    const s = await u.propose({ routes: { networkToken: { networkBusinessProfile: "profile_test_invalid0000" } } });
    expect((await u.approveDevice(s, { route: "network_token", methodId: good.id })).json()).toMatchObject({ status: "failed", failureReason: "This merchant's card network profile wasn't accepted by Stripe." });
    const q = await u.propose();
    await u.approveDevice(q, { route: "network_token", methodId: tds.id });
    expect((await u.api("POST", `/v1/payments/${q.id}/decline`)).json().status).toBe("declined");
    expect(tokenOf(q.id)).toMatchObject({ status: "deactivated", deactivatedReason: "revoked" });
    // The instance withdraws an approved payment (e.g. sold out): token revoked, nothing charged.
    const w = await u.propose();
    await u.approveDevice(w, { route: "network_token", methodId: good.id });
    expect((await u.inst("POST", `/internal/instance/payments/${w.id}/cancel`)).json().status).toBe("canceled");
    expect(tokenOf(w.id)).toMatchObject({ status: "deactivated", deactivatedReason: "revoked" });
    expect((await u.inst("GET", `/internal/instance/payments/${w.id}`)).json()).not.toHaveProperty("credential");
    // A revoked-token webhook arriving later doesn't resurrect or change it.
    expect((await tokenEvent("deactivated", tokenOf(w.id)!.id)).statusCode).toBe(200);
    expect((await u.api("GET", `/v1/payments/${w.id}`)).json().status).toBe("canceled");
  });

  it("integrity: a token that differs from the approval is revoked, fails closed and alerts", async () => {
    const u = await user();
    const card = await u.addCard(); await u.registerPayKey();
    const p = await u.propose();
    await u.approveDevice(p, { route: "network_token", methodId: card.id });
    const tk = tokenOf(p.id)!;
    tk.maxAmountMinor = 99999;
    expect((await u.api("POST", `/v1/payments/${p.id}/sync`, {})).json()).toMatchObject({ status: "failed" });
    expect(tk.status).toBe("deactivated");
    const a = await t.ctx.db.select().from(alerts).where(sql`${alerts.kind} = 'payment.integrity' and ${alerts.userId} = ${u.userId}`);
    expect(a).toHaveLength(1);
  });

  it("an expired token is never handed to the instance", async () => {
    const u = await user();
    const card = await u.addCard(); await u.registerPayKey();
    const p = await u.propose();
    await u.approveDevice(p, { route: "network_token", methodId: card.id });
    expect((await u.inst("GET", `/internal/instance/payments/${p.id}`)).json().credential).toBeTruthy();
    t.clock.advance(15 * 60_000 + 1000);
    const iv = (await u.inst("GET", `/internal/instance/payments/${p.id}`)).json();
    expect(iv.status).toBe("expired");
    expect(iv).not.toHaveProperty("credential");
  });

  it("a deferred token issue is retried with the same idempotency key", async () => {
    const u = await user();
    const card = await u.addCard(); await u.registerPayKey();
    fp.failNextToken.add("issueToken");
    const p = await u.propose();
    expect((await u.approveDevice(p, { route: "network_token", methodId: card.id })).json().status).toBe("processing");
    t.clock.advance(2 * 60_000);
    await reconcileOnce(t.ctx);
    expect((await u.api("GET", `/v1/payments/${p.id}`)).json().status).toBe("authorized");
    expect([...fp.tokens.values()].filter((x) => x.idemKey === `pay:${p.id}:spt`)).toHaveLength(1);
  });
});

describe("merchant_account route (reported by Hermes)", () => {
  it("the receipt notice (push + email) is sent only when the final amount is recorded, never when the payment is merely approved", async () => {
    const u = await user();
    await u.registerPayKey();
    const mine = () => t.email.notices.filter((n) => n.to === u.s.email);
    const p = await u.propose();
    expect(mine().filter((n) => /Vixi (paid|completed)/.test(n.subject))).toHaveLength(0);   // a request, not a receipt
    const r = await u.approveDevice(p, { route: "merchant_account" });
    expect(r.json().status).toBe("authorized");
    await new Promise((res) => setTimeout(res, 50));
    expect(mine().filter((n) => n.kind === "payment_completed" || n.kind === "payment_auto" || /Vixi (paid|completed)/.test(n.subject))).toHaveLength(0);   // authorized: nothing yet
    const ok = await u.inst("POST", `/internal/instance/payments/${p.id}/complete`, { reference: "COF-N1", amountMinor: 1100 });
    expect(ok.statusCode, ok.body).toBe(200);
    await vi.waitFor(() => expect(mine().some((n) => n.kind === "payment_completed")).toBe(true));
    const n = mine().find((x) => x.kind === "payment_completed")!;
    expect(n.subject).toMatch(/^Vixi completed a payment of .*11\.00 at Test Coffee Co$/);
    expect(n.text).toMatch(/Vixi completed a payment you approved\. Merchant: Test Coffee Co \(coffee\.example\)\. Amount: .*11\.00\./);
    expect(`${n.subject} ${n.text}`).not.toMatch(/Vixi paid|Auto mode approved/);
    expect(mine().filter((x) => x.kind === "payment_completed")).toHaveLength(1);
  });

  it("approve → authorized without any charge → complete ≤ approval → paid, reported by Hermes", async () => {
    const u = await user();
    await u.registerPayKey();
    const p = await u.propose();
    const r = await u.approveDevice(p, { route: "merchant_account" });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ status: "authorized", route: "merchant_account", paymentMethodId: null, method: null });
    expect(tokenOf(p.id)).toBeUndefined();
    expect((await u.inst("GET", `/internal/instance/payments/${p.id}`)).json()).not.toHaveProperty("credential");

    const over = await u.inst("POST", `/internal/instance/payments/${p.id}/complete`, { reference: "COF-1", amountMinor: 1251 });
    expect(over.statusCode).toBe(403);
    expect(over.json().error.code).toBe("over_mandate");
    expect((await u.api("GET", `/v1/payments/${p.id}`)).json().status).toBe("authorized");
    for (const body of [{ reference: "", amountMinor: 1 }, { reference: "x", amountMinor: 0 }, { reference: "x\u0000y", amountMinor: 1 }, { reference: "x", amountMinor: 1, receiptUrl: "http://plain.example" }, { reference: "x", amountMinor: 1, extra: 1 }]) {
      expect((await u.inst("POST", `/internal/instance/payments/${p.id}/complete`, body)).statusCode).toBe(400);
    }
    const ok = await u.inst("POST", `/internal/instance/payments/${p.id}/complete`, { reference: "COF-1", amountMinor: 1100, receiptUrl: "https://coffee.example/r/1" });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ status: "succeeded", amountCapturedMinor: 1100, verifiedBy: "hermes", reference: "COF-1", receiptUrl: "https://coffee.example/r/1" });
    expect((await u.inst("POST", `/internal/instance/payments/${p.id}/complete`, { reference: "COF-1", amountMinor: 1100 })).statusCode).toBe(200);
    expect((await u.inst("POST", `/internal/instance/payments/${p.id}/complete`, { reference: "COF-2", amountMinor: 1100 })).statusCode).toBe(409);
    expect((await ledgerRows(u.userId)).map((l) => [l.kind, l.route, l.amountMinor])).toEqual([["purchase", "merchant_account", 1100]]);
    // One order can't complete two payments.
    const p2 = await u.propose();
    await u.approveDevice(p2, { route: "merchant_account" });
    expect((await u.inst("POST", `/internal/instance/payments/${p2.id}/complete`, { reference: "COF-1", amountMinor: 100 })).statusCode).toBe(409);
    // Completing a proposed (unapproved) payment is impossible.
    const p3 = await u.propose();
    expect((await u.inst("POST", `/internal/instance/payments/${p3.id}/complete`, { reference: "COF-3", amountMinor: 100 })).statusCode).toBe(409);
    const audit = (await u.api("GET", "/v1/audit")).json() as Array<{ action: string }>;
    for (const a of ["payment.complete_refused", "payment.complete_reported", "payment.succeeded"]) expect(audit.map((x) => x.action)).toContain(a);
  });
});

describe("merchant_account route: a merchant that shows no order number", () => {
  it("is recorded without a reference; the network-token route still needs one; reporting twice is idempotent", async () => {
    const u = await user();
    const card = await u.addCard();
    await u.registerPayKey();
    const complete = (id: string, body: Record<string, unknown>) => u.inst("POST", `/internal/instance/payments/${id}/complete`, body);
    const a = await u.propose();
    await u.approveDevice(a, { route: "merchant_account" });
    const ok = await complete(a.id, { amountMinor: 1100 });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ status: "succeeded", amountCapturedMinor: 1100, verifiedBy: "hermes", reference: null });
    expect((await complete(a.id, { amountMinor: 1100 })).statusCode).toBe(200); // retry after a timeout: same row
    expect((await complete(a.id, { reference: "COF-9", amountMinor: 1100 })).statusCode).toBe(409);
    // two reference-less payments of one user don't collide on the unique reference index
    const b = await u.propose();
    await u.approveDevice(b, { route: "merchant_account" });
    expect((await complete(b.id, { amountMinor: 900 })).statusCode).toBe(200);
    expect((await ledgerRows(u.userId)).map((l) => l.amountMinor).sort()).toEqual([1100, 900]);
    // the token route verifies the order against its reference: refused without one, and still authorized
    const n = await u.propose();
    await u.approveDevice(n, { route: "network_token", methodId: card.id });
    const refused = await complete(n.id, { amountMinor: 1250 });
    expect(refused.statusCode).toBe(400);
    expect((await u.api("GET", `/v1/payments/${n.id}`)).json().status).toBe("authorized");
  });
});

describe("merchant_api route (Duffel balance, verified with Duffel)", () => {
  const duffelRoutes = { merchantApi: { provider: "duffel", reference: OFFER, passengers: PAX }, networkToken: { networkBusinessProfile: SELLER } };

  it("verifies the order with the user's own Duffel token: amount, currency, creation time, existence, outages", async () => {
    const u = await user();
    await u.registerPayKey(); await u.connectDuffel("duffel_test_secret_A");
    const p = await u.propose({ merchant: { name: "Duffel", domain: "duffel.com" }, purpose: "YUL → YYZ", routes: duffelRoutes });
    expect(p.routes[0]).toMatchObject({ kind: "network_token", available: true });
    expect(p.routes[1]).toMatchObject({ kind: "merchant_api", available: true, label: "Your Duffel balance" });
    expect((await u.approveDevice(p, { route: "merchant_api" })).json()).toMatchObject({ status: "authorized", route: "merchant_api" });
    const complete = (reference: string, amountMinor = 1250) => u.inst("POST", `/internal/instance/payments/${p.id}/complete`, { reference, amountMinor });

    expect((await complete("not-an-order")).json().error.code).toBe("not_verified");
    expect((await complete("ord_0000Missing00000")).json().error).toMatchObject({ code: "not_verified" });
    duffelOrders.set("ord_0000Expensive0000", { status: 200, body: duffelOrder("ord_0000Expensive0000", { amount: "12.51" }) });
    const over = await complete("ord_0000Expensive0000");
    expect(over.statusCode).toBe(403);
    expect(over.json().error.code).toBe("over_mandate");
    duffelOrders.set("ord_0000UsdOrder00000", { status: 200, body: duffelOrder("ord_0000UsdOrder00000", { currency: "USD" }) });
    expect((await complete("ord_0000UsdOrder00000")).statusCode).toBe(422);
    duffelOrders.set("ord_0000OldOrder00000", { status: 200, body: duffelOrder("ord_0000OldOrder00000", { createdAt: new Date(t.clock.now() - 3600_000).toISOString() }) });
    expect((await complete("ord_0000OldOrder00000")).statusCode).toBe(422);
    duffelOrders.set("ord_0000GoodOrder0000", { status: 503 });
    const down = await complete("ord_0000GoodOrder0000");
    expect(down.statusCode).toBe(502);
    expect(down.json().error.code).toBe("verification_unavailable");
    expect((await u.api("GET", `/v1/payments/${p.id}`)).json().status).toBe("authorized");

    duffelOrders.set("ord_0000GoodOrder0000", { status: 200, body: duffelOrder("ord_0000GoodOrder0000", { amount: "11.99" }) });
    const ok = await complete("ord_0000GoodOrder0000", 1250);
    expect(ok.statusCode, ok.body).toBe(200);
    // Duffel's total is the truth, not the instance's number.
    expect(ok.json()).toMatchObject({ status: "succeeded", amountCapturedMinor: 1199, verifiedBy: "duffel", reference: "ord_0000GoodOrder0000" });
    expect(duffelSeen.at(-1)).toEqual({ url: "https://api.duffel.com/air/orders/ord_0000GoodOrder0000", auth: "Bearer duffel_test_secret_A", version: "v2" });
    expect((await ledgerRows(u.userId)).map((l) => [l.kind, l.route, l.amountMinor])).toEqual([["purchase", "merchant_api", 1199]]);
    const a = await t.ctx.db.select().from(alerts).where(sql`${alerts.kind} = 'payment.integrity' and ${alerts.userId} = ${u.userId}`);
    expect(a).toHaveLength(1); // the over-mandate Duffel order
    // The token never reaches logs, events or the payment.
    expect(t.logs.join("\n")).not.toContain("duffel_test_secret_A");
    expect(JSON.stringify(ok.json())).not.toContain("duffel_test_secret_A");
  });

  it("binds the approval to the offer Duffel confirmed and its passengers; the order must match both", async () => {
    const u = await user();
    await u.registerPayKey(); await u.connectDuffel("duffel_test_secret_B");
    const offerId = "off_0000BindTest00000";
    const p = await u.propose({ merchant: { name: "Duffel", domain: "duffel.com" }, purpose: "YUL → YYZ", routes: { merchantApi: { provider: "duffel", reference: offerId, passengers: PAX } } });
    expect(duffelSeen.at(-1)).toEqual({ url: `https://api.duffel.com/air/offers/${offerId}`, auth: "Bearer duffel_test_secret_B", version: "v2" });
    const route = p.routes.find((r) => r.kind === "merchant_api")!;
    expect(route).toMatchObject({ available: true, params: {
      provider: "duffel", reference: offerId, passengers: PAX,
      offer: { totalMinor: 1250, currency: "CAD", slices: [{ origin: "YUL", destination: "YYZ", segments: [{ origin: "YUL", destination: "YYZ", departingAt: "2026-11-12T10:20:00", arrivingAt: "2026-11-12T11:35:00", carrier: "AC", flightNumber: "8095" }] }] },
    } });
    // The signed hash covers the passengers and flights: a signature over other passengers is refused.
    const other = { ...p, routes: p.routes.map((r) => (r.kind === "merchant_api" ? { ...r, params: { ...r.params, passengers: [{ ...PAX[0]!, givenName: "Eve" }] } } : r)) };
    const ts = now();
    const forged = paymentHash(other, u.userId, "merchant_api", null);
    expect((await u.api("POST", `/v1/payments/${p.id}/approve`, { route: "merchant_api", paymentMethodId: null, ts, proof: { kind: "device", sig: u.payKey.sign(paymentApprovalString(forged, ts)) } })).statusCode).toBe(403);
    expect((await u.approveDevice(p, { route: "merchant_api" })).json()).toMatchObject({ status: "authorized", route: "merchant_api" });

    const complete = (reference: string) => u.inst("POST", `/internal/instance/payments/${p.id}/complete`, { reference, amountMinor: 1250 });
    const refused = async (id: string, o: Parameters<typeof duffelOrder>[1]) => {
      duffelOrders.set(id, { status: 200, body: duffelOrder(id, o) });
      const r = await complete(id);
      expect(r.statusCode, id).toBe(422);
      expect(r.json().error.code).toBe("not_verified");
      return r.json().error.message as string;
    };
    expect(await refused("ord_0000OtherName0000", { passengers: [{ ...PAX_DUFFEL[0]!, given_name: "Eve" }] })).toMatch(/passengers don't match/);
    await refused("ord_0000OtherBorn0000", { passengers: [{ ...PAX_DUFFEL[0]!, born_on: "1991-12-10" }] });
    await refused("ord_0000ExtraPax00000", { passengers: [...PAX_DUFFEL, { given_name: "Eve", family_name: "Mallory", born_on: "1980-01-01" }] });
    await refused("ord_0000NoPax00000000", { passengers: [] });
    expect(await refused("ord_0000OtherFlight00", { slices: [{ ...SLICES[0], segments: [{ ...SEG, marketing_carrier_flight_number: "8096" }] }] })).toMatch(/flights don't match/);
    await refused("ord_0000OtherDay00000", { slices: [{ ...SLICES[0], segments: [{ ...SEG, departing_at: "2026-11-13T10:20:00" }] }] });
    await refused("ord_0000OtherDest0000", { slices: [{ ...SLICES[0], destination: { iata_code: "YVR" }, segments: [{ ...SEG, destination: { iata_code: "YVR" } }] }] });
    await refused("ord_0000ExtraSlice000", { slices: [...SLICES, { origin: { iata_code: "YYZ" }, destination: { iata_code: "YUL" }, segments: [{ ...SEG, origin: { iata_code: "YYZ" }, destination: { iata_code: "YUL" } }] }] });
    await refused("ord_0000NoSlices00000", { slices: [] });
    expect((await u.api("GET", `/v1/payments/${p.id}`)).json().status).toBe("authorized");
    const a = await t.ctx.db.select().from(alerts).where(sql`${alerts.kind} = 'payment.integrity' and ${alerts.userId} = ${u.userId}`);
    expect(a.length).toBeGreaterThanOrEqual(9);

    // Same people (names compared case- and whitespace-insensitively), same flights → verified.
    duffelOrders.set("ord_0000Matching0000", { status: 200, body: duffelOrder("ord_0000Matching0000", { passengers: [{ given_name: " ADA ", family_name: "lovelace", born_on: "1990-12-10" }] }) });
    const ok = await complete("ord_0000Matching0000");
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ status: "succeeded", verifiedBy: "duffel", amountCapturedMinor: 1250 });
  });

  it("checks the offer with Duffel at proposal: gone, other currency, dearer, passenger count, expired, Duffel down", async () => {
    const u = await user();
    await u.registerPayKey(); await u.connectDuffel();
    const propose = (reference: string, extra: Record<string, unknown> = {}) => u.inst("POST", "/internal/instance/payments", {
      merchant: { name: "Duffel", domain: "duffel.com" }, purpose: "YUL → YYZ", amountMinor: 1250, currency: "CAD",
      routes: { merchantApi: { provider: "duffel", reference, passengers: PAX }, ...extra },
    });
    const refused = async (id: string, o: { status: number; body?: unknown }, msg: RegExp) => {
      duffelOffers.set(id, o);
      const r = await propose(id);
      expect(r.statusCode, id).toBe(422);
      expect(r.json().error).toMatchObject({ code: "not_verified", message: expect.stringMatching(msg) });
    };
    await refused("off_0000Gone000000000", { status: 404, body: { errors: [{ code: "not_found" }] } }, /no such offer/);
    await refused("off_0000Usd0000000000", { status: 200, body: duffelOffer("off_0000Usd0000000000", { currency: "USD" }) }, /in USD, not CAD/);
    await refused("off_0000Dearer0000000", { status: 200, body: duffelOffer("off_0000Dearer0000000", { amount: "12.51" }) }, /costs 12.51 CAD, more than/);
    await refused("off_0000TwoPax0000000", { status: 200, body: duffelOffer("off_0000TwoPax0000000", { passengers: 2 }) }, /for 2 passenger/);
    await refused("off_0000Expired000000", { status: 200, body: duffelOffer("off_0000Expired000000", { expiresAt: new Date(t.clock.now() - 1000).toISOString() }) }, /expired/);
    await refused("off_0000NoFlights0000", { status: 200, body: duffelOffer("off_0000NoFlights0000", { slices: [] }) }, /no readable flights/);
    await refused("off_0000OtherId000000", { status: 200, body: duffelOffer("off_0000Different000") }, /different offer/);
    // Duffel unreachable: the Duffel route is offered as unavailable (other routes still work); Duffel-only → no_route.
    duffelOffers.set("off_0000Down00000000", { status: 503 });
    const r = await propose("off_0000Down00000000", { merchantAccount: { account: "Air Test" } });
    expect(r.statusCode, r.body).toBe(200);
    const md = r.json().routes.find((x: { kind: string }) => x.kind === "merchant_api");
    expect(md).toMatchObject({ available: false, reason: expect.stringMatching(/couldn't be reached/), params: { offer: null, passengers: PAX } });
    expect((await u.approveDevice((await u.api("GET", `/v1/payments/${r.json().id}`)).json(), { route: "merchant_api" })).statusCode).toBe(400);
    expect((await propose("off_0000Down00000000")).json().error.code).toBe("no_route");
  });

  it("an approval without the bound offer (proposed before the binding) can't be approved", async () => {
    const u = await user();
    await u.registerPayKey(); await u.connectDuffel();
    const p = await u.propose({ routes: { merchantApi: { provider: "duffel", reference: OFFER, passengers: PAX } } });
    const legacy = p.routes.map((r) => (r.kind === "merchant_api" ? { ...r, params: { provider: "duffel", reference: OFFER } } : r));
    await t.ctx.db.update(mandates).set({ routes: legacy }).where(sql`${mandates.id} = ${p.id}`);
    const r = await u.approveDevice({ ...p, routes: legacy as never }, { route: "merchant_api" });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.message).toMatch(/couldn't confirm this flight offer/);
  });

  it("can't approve the Duffel route after Duffel was disconnected", async () => {
    const u = await user();
    await u.registerPayKey(); await u.connectDuffel();
    const p = await u.propose({ routes: duffelRoutes });
    await u.disconnectDuffel();
    const r = await u.approveDevice(p, { route: "merchant_api" });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.message).toMatch(/Connect Duffel/);
  });
});

describe("approval binding", () => {
  it("route/card/amount tampering, unoffered route, wrong key, old device key, clock skew, revoked device, old apps", async () => {
    const u = await user();
    const card = await u.addCard();
    const card2 = await u.addCard();
    await u.registerPayKey();
    const p = await u.propose();
    const nt = { route: "network_token" as const, methodId: card.id };
    expect((await u.approveDevice(p, nt, { signFor: { amountMinor: 1 } })).statusCode).toBe(403);
    expect((await u.approveDevice(p, { route: "network_token", methodId: card2.id }, { signFor: { methodId: card.id } })).statusCode).toBe(403);
    // Signed for the merchant account, submitted as a card token (and vice versa).
    expect((await u.approveDevice(p, nt, { signFor: { route: "merchant_account", methodId: null } })).statusCode).toBe(403);
    expect((await u.approveDevice(p, { route: "merchant_account" }, { signFor: { route: "network_token", methodId: card.id } })).statusCode).toBe(403);
    const unoffered = await u.api("POST", `/v1/payments/${p.id}/approve`, { route: "merchant_api", paymentMethodId: null, ts: now(), proof: { kind: "device", sig: "x".repeat(40) } });
    expect(unoffered.statusCode).toBe(400);
    expect((await u.api("POST", `/v1/payments/${p.id}/approve`, { route: "network_token", paymentMethodId: null, ts: now(), proof: { kind: "device", sig: "x".repeat(40) } })).statusCode).toBe(400);
    expect((await u.approveDevice(p, nt, { key: newKey() })).statusCode).toBe(403);
    expect((await u.approveDevice(p, nt, { key: u.s.key })).statusCode).toBe(403); // sign-in key isn't a payment key
    expect((await u.approveDevice(p, nt, { ts: now() - 600 })).statusCode).toBe(400);
    // Pre-v3 app builds (no route): told to update.
    const old = await u.api("POST", `/v1/payments/${p.id}/approve`, { paymentMethodId: card.id, ts: now(), proof: { kind: "device", sig: "x".repeat(40) } });
    expect(old.statusCode).toBe(410);
    expect(old.json().error.code).toBe("update_required");
    expect((await u.api("GET", `/v1/payments/${p.id}`)).json().status).toBe("proposed");
    const second = await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: u.s.email, password: "correct horse battery", device: { name: "Laptop", platform: "web", publicKey: newKey().publicKey } } });
    const h2 = { authorization: `Bearer ${second.json().accessToken}` };
    expect((await u.approveDevice(p, nt, { headers: h2 })).statusCode).toBe(403);
    expect((await u.api("DELETE", `/v1/devices/${u.s.auth.device.id}`, undefined, h2)).statusCode).toBe(204);
    expect((await u.approveDevice(p, nt)).statusCode).toBe(401);
    expect((await u.api("POST", `/v1/mandates/${p.id}/sign`, undefined, h2)).statusCode).toBe(410);
    const audit = (await u.api("GET", "/v1/audit", undefined, h2)).json() as Array<{ action: string }>;
    expect(audit.filter((a) => a.action === "payment.approve_rejected").length).toBeGreaterThanOrEqual(5);
  });

  it("payment key and passkey enrolment need a recent sign-in", async () => {
    const u = await user();
    t.clock.advance(11 * 60_000);
    const r = await u.api("POST", "/v1/devices/payment-key", { publicKey: u.payKey.publicKey });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.code).toBe("reauth_required");
    expect((await u.api("POST", "/v1/passkeys/register/options", {})).json().error.code).toBe("reauth_required");
  });

  it("capture and refund are gone from the instance API", async () => {
    const u = await user();
    const p = await u.propose();
    expect((await u.inst("POST", `/internal/instance/payments/${p.id}/capture`, {})).statusCode).toBe(404);
    expect((await u.inst("POST", `/internal/instance/payments/${p.id}/refund`, { reason: "x" })).statusCode).toBe(404);
  });
});

describe("approval with a passkey (WebAuthn, UV required)", () => {
  async function withPasskey() {
    const u = await user();
    const auth = new SoftAuthenticator(WEB, "www.test");
    const o = await u.api("POST", "/v1/passkeys/register/options", { name: "MacBook Touch ID" });
    expect(o.statusCode, o.body).toBe(200);
    expect(o.json()).toMatchObject({ rp: { id: "www.test" }, authenticatorSelection: { userVerification: "required" } });
    const v = await u.api("POST", "/v1/passkeys/register/verify", { response: auth.register(o.json()) });
    expect(v.statusCode, v.body).toBe(200);
    expect(v.json().name).toBe("MacBook Touch ID");
    return { u, auth };
  }
  const approve = async (u: U, auth: SoftAuthenticator, p: Payment, c: Choice, o: { origin?: string; optionsFor?: Choice; raise?: LimitRaise } = {}) => {
    const ts = now();
    const f = o.optionsFor ?? c;
    const opts = await u.api("POST", "/v1/passkeys/assert/options", { paymentId: p.id, route: f.route, paymentMethodId: f.methodId ?? null, ts, ...(o.raise ? { raise: o.raise } : {}) });
    expect(opts.statusCode, opts.body).toBe(200);
    const response = auth.assert(opts.json(), o);
    return { res: await u.api("POST", `/v1/payments/${p.id}/approve`, { route: c.route, paymentMethodId: c.methodId ?? null, ts, proof: { kind: "passkey", response }, ...(o.raise ? { raise: o.raise } : {}) }), response, ts };
  };

  it("caps: raise limit and approve with one passkey assertion", async () => {
    const { u, auth } = await withPasskey();
    expect((await u.api("PATCH", "/v1/settings", { spendCapPerTxn: 5, spendCapMonthly: 500 })).statusCode).toBe(200);
    const p = await u.propose({ amountMinor: 1000 });
    const raise = { ...p.overLimit!.raiseTo!, currency: p.overLimit!.currency };
    const { res } = await approve(u, auth, p, { route: "merchant_account" }, { raise });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().approvedVia).toBe("passkey");
    expect((await u.api("GET", "/v1/settings")).json().spendCapPerTxn).toBe(10);
  });

  it("approves; challenge binds the payment and route; replay, route swap, phishing origin and no-UV are rejected", async () => {
    const { u, auth } = await withPasskey();
    const card = await u.addCard();
    const p = await u.propose();
    const nt = { route: "network_token" as const, methodId: card.id };
    expect((await approve(u, auth, p, nt, { origin: "https://evil.example" })).res.statusCode).toBe(403);
    auth.userVerified = false;
    expect((await approve(u, auth, p, nt)).res.statusCode).toBe(403);
    auth.userVerified = true;
    // Passkey shown "merchant account", request switched to the card token.
    expect((await approve(u, auth, p, nt, { optionsFor: { route: "merchant_account" } })).res.statusCode).toBe(403);
    const ok = await approve(u, auth, p, nt);
    expect(ok.res.statusCode, ok.res.body).toBe(200);
    expect(ok.res.json()).toMatchObject({ status: "authorized", approvedVia: "passkey", route: "network_token" });
    const p2 = await u.propose();
    const replay = await u.api("POST", `/v1/payments/${p2.id}/approve`, { route: "network_token", paymentMethodId: card.id, ts: ok.ts, proof: { kind: "passkey", response: ok.response } });
    expect(replay.statusCode).toBe(403);
    expect((await approve(u, auth, p2, { route: "merchant_account" })).res.json()).toMatchObject({ status: "authorized", route: "merchant_account" });
    expect((await u.api("POST", "/v1/passkeys/assert/options", { paymentId: p2.id, route: "merchant_api", paymentMethodId: null, ts: now() })).statusCode).toBe(400);
    const keys = (await u.api("GET", "/v1/passkeys")).json();
    expect(keys[0].lastUsedAt).not.toBeNull();
  });

  it("a second passkey after the recent-auth window needs a passkey step-up", async () => {
    const { u, auth } = await withPasskey();
    t.clock.advance(20 * 60_000);
    expect((await u.api("POST", "/v1/passkeys/register/options", {})).statusCode).toBe(403);
    const step = (await u.api("POST", "/v1/passkeys/step-up/options", {})).json();
    const o = await u.api("POST", "/v1/passkeys/register/options", { name: "Phone", proof: auth.assert(step) });
    expect(o.statusCode, o.body).toBe(200);
  });
});

describe("user cancels an approved payment", () => {
  it("authorized network token: token revoked, credential gone, cap released, merchant can't complete", async () => {
    const u = await user({ caps: { spendCapPerTxn: 20, spendCapMonthly: 20, currency: "CAD" } });
    const card = await u.addCard(); await u.registerPayKey();
    const p = await u.propose({ amountMinor: 1500 });
    expect((await u.approveDevice(p, { route: "network_token", methodId: card.id })).json().status).toBe("authorized");
    expect(tokenOf(p.id)!.status).toBe("active");
    // While it's approved the monthly cap is used up.
    const next = await u.propose({ amountMinor: 1500 });
    expect((await u.approveDevice(next, { route: "merchant_account" })).json().error.code).toBe("over_cap");

    const r = await u.api("POST", `/v1/payments/${p.id}/cancel`);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ status: "canceled", failureReason: "You canceled this payment." });
    expect(tokenOf(p.id)!.status).toBe("deactivated");
    expect((await u.inst("GET", `/internal/instance/payments/${p.id}`)).json().credential).toBeUndefined();
    expect((await u.inst("POST", `/internal/instance/payments/${p.id}/complete`, { reference: "ORD-1", amountMinor: 1500 })).statusCode).toBe(409);
    expect((await u.approveDevice(next, { route: "merchant_account" })).json().status).toBe("authorized");
    // Idempotent-ish: a second cancel says it's already canceled.
    expect((await u.api("POST", `/v1/payments/${p.id}/cancel`)).statusCode).toBe(409);
    const audit = (await u.api("GET", "/v1/audit")).json() as Array<{ action: string; actor: string }>;
    expect(audit.find((a) => a.action === "payment.cancel")!.actor).toMatch(/^device:/);
    expect(audit.map((a) => a.action)).toContain("payment.token_revoked");
  });

  it("processing (token issue deferred) and merchant routes can be canceled; nothing else can", async () => {
    const u = await user();
    const card = await u.addCard(); await u.registerPayKey();
    fp.failNextToken.add("issueToken");
    const p = await u.propose();
    expect((await u.approveDevice(p, { route: "network_token", methodId: card.id })).json().status).toBe("processing");
    expect((await u.api("POST", `/v1/payments/${p.id}/cancel`)).json().status).toBe("canceled");
    // The deferred token is never issued afterwards.
    t.clock.advance(2 * 60_000);
    await reconcileOnce(t.ctx);
    expect(tokenOf(p.id)).toBeUndefined();
    expect((await u.api("GET", `/v1/payments/${p.id}`)).json().status).toBe("canceled");

    const acct = await u.propose();
    expect((await u.approveDevice(acct, { route: "merchant_account" })).json().status).toBe("authorized");
    expect((await u.api("POST", `/v1/payments/${acct.id}/cancel`)).json().status).toBe("canceled");
    expect((await u.inst("POST", `/internal/instance/payments/${acct.id}/complete`, { reference: "ORD-2", amountMinor: 100 })).statusCode).toBe(409);

    const proposed = await u.propose();
    const r = await u.api("POST", `/v1/payments/${proposed.id}/cancel`);
    expect(r.statusCode).toBe(409);
    expect(r.json().error.message).toMatch(/decline it instead/);
    const paid = await u.propose();
    await u.approveDevice(paid, { route: "merchant_account" });
    expect((await u.inst("POST", `/internal/instance/payments/${paid.id}/complete`, { reference: "ORD-3", amountMinor: 1250 })).statusCode).toBe(200);
    expect((await u.api("POST", `/v1/payments/${paid.id}/cancel`)).statusCode).toBe(409);
    // Someone else's payment: not found.
    const other = await user();
    expect((await other.api("POST", `/v1/payments/${acct.id}/cancel`)).statusCode).toBe(404);
  });

  it("if the seller already used the token, the payment is paid, not canceled", async () => {
    const u = await user();
    const card = await u.addCard(); await u.registerPayKey();
    const p = await u.propose();
    await u.approveDevice(p, { route: "network_token", methodId: card.id });
    fp.redeemToken(tokenOf(p.id)!.id, 1250);
    const r = await u.api("POST", `/v1/payments/${p.id}/cancel`);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ status: "succeeded", amountCapturedMinor: 1250 });
  });
});

describe("caps, currencies and concurrency", () => {
  it("per-payment and monthly caps apply to every route (net of what was actually paid), checked under a lock", async () => {
    const u = await user({ caps: { spendCapPerTxn: 20, spendCapMonthly: 30, currency: "CAD" } });
    const card = await u.addCard(); await u.registerPayKey();
    const big = await u.propose({ amountMinor: 2001 });
    for (const c of [{ route: "merchant_account" as const }, { route: "network_token" as const, methodId: card.id }]) {
      const r = await u.approveDevice(big, c);
      expect(r.statusCode).toBe(403);
      expect(r.json().error).toMatchObject({ code: "over_cap" });
      expect(r.json().error.message).toMatch(/per-purchase limit of 20\.00 CAD\. You can raise it in Settings → Spending limits\./);
      expect(r.json().error.details).toMatchObject({ kind: "per_purchase", currency: "CAD", perPurchaseMinor: 2000 });
    }
    const a = await u.propose({ amountMinor: 1500 });
    const b = await u.propose({ amountMinor: 1500 });
    const c = await u.propose({ amountMinor: 100 });
    const res = await Promise.all([u.approveDevice(a, { route: "merchant_account" }), u.approveDevice(b, { route: "network_token", methodId: card.id }), u.approveDevice(c, { route: "merchant_account" })]);
    expect(res.map((x) => x.statusCode).sort()).toEqual([200, 200, 403]);
    // Completing below the approval (or canceling) frees cap room.
    const ok = [a, b, c].filter((_, i) => res[i]!.statusCode === 200);
    const viaAccount = ok.find((p) => p.id !== b.id)!;
    expect((await u.inst("POST", `/internal/instance/payments/${viaAccount.id}/complete`, { reference: `R-${viaAccount.id}`, amountMinor: 50 })).statusCode).toBe(200);
    if (ok.some((p) => p.id === b.id)) expect((await u.inst("POST", `/internal/instance/payments/${b.id}/cancel`)).json().status).toBe("canceled");
    const d = await u.propose({ amountMinor: 1500 });
    expect((await u.approveDevice(d, { route: "merchant_account" })).statusCode).toBe(200);
  });

  it("converts other currencies with a recorded rate (rounded up) and fails closed without one", async () => {
    await t.ctx.redis.del(FX_CACHE_KEY);   // a stale rate from an earlier run
    const u = await user({ caps: { spendCapPerTxn: 100, spendCapMonthly: 500, currency: "CAD" } });
    const p = await u.propose({ amountMinor: 1000, currency: "USD" });
    expect(p.cap).toEqual({ currency: "CAD", amountMinor: 1370, fxRate: 1.37 });
    const eur = await u.propose({ amountMinor: 999, currency: "EUR" });
    expect(eur.cap.amountMinor).toBe(1499); // 9.99 × 1.5 = 14.985 → 14.99
    await t.ctx.redis.del(FX_CACHE_KEY);
    fxUp = false;
    const routes = { merchantAccount: { account: "X" } };
    try {
      const r = await u.inst("POST", "/internal/instance/payments", { merchant: { name: "X" }, purpose: "p", amountMinor: 100, currency: "USD", routes });
      expect(r.statusCode).toBe(503);
      const zz = await u.inst("POST", "/internal/instance/payments", { merchant: { name: "X" }, purpose: "p", amountMinor: 100, currency: "CAD", routes });
      expect(zz.statusCode).toBe(200);
    } finally { fxUp = true; }
    const bad = await u.inst("POST", "/internal/instance/payments", { merchant: { name: "X" }, purpose: "p", amountMinor: 100, currency: "XYZ", routes });
    expect(bad.statusCode).toBe(400);
  });

  it("caps: an over-limit proposal says so and can be approved with one signed raise", async () => {
    const u = await user({ caps: { spendCapPerTxn: 5, spendCapMonthly: 500, currency: "CAD" } });
    await u.registerPayKey();
    const p = await u.propose({ amountMinor: 1000 });
    expect(p.overLimit).toEqual({
      kind: "per_purchase", currency: "CAD", perPurchaseMinor: 500, monthlyMinor: 50000, monthUsedMinor: 0,
      raiseTo: { perPurchaseMinor: 1000, monthlyMinor: 50000 },
    });
    const c = { route: "merchant_account" as const };
    // No raise: 403 with the limit state as details.
    const plain = await u.approveDevice(p, c);
    expect(plain.statusCode).toBe(403);
    expect(plain.json().error).toMatchObject({ code: "over_cap", details: { kind: "per_purchase" } });
    const raise = { ...p.overLimit!.raiseTo!, currency: "CAD" };
    // A raise sent with other numbers than were signed is rejected, and nothing changes.
    const tampered = await u.approveDevice(p, c, { raise: { ...raise, perPurchaseMinor: 5000 }, signFor: { raise } });
    expect(tampered.statusCode).toBe(403);
    expect((await u.api("GET", "/v1/settings")).json().spendCapPerTxn).toBe(5);
    // A raise too small to cover it rolls back (limits unchanged).
    const small = { ...raise, perPurchaseMinor: 800 };
    const tooSmall = await u.approveDevice(p, c, { raise: small });
    expect(tooSmall.statusCode).toBe(403);
    expect(tooSmall.json().error.code).toBe("over_cap");
    expect((await u.api("GET", "/v1/settings")).json().spendCapPerTxn).toBe(5);
    // The signed raise approves it and raises the limit in one step.
    const ok = await u.approveDevice(p, c, { raise });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().status).toBe("authorized");
    expect((await u.api("GET", "/v1/settings")).json()).toMatchObject({ spendCapPerTxn: 10, spendCapMonthly: 500 });
    const audit = (await u.api("GET", "/v1/audit")).json() as Array<{ action: string; meta: Record<string, unknown> }>;
    expect(audit.find((a) => a.action === "settings.limits_raised")?.meta).toMatchObject({ to: { perPurchase: 10, monthly: 500, currency: "CAD" }, payment: p.id, via: "device" });
    expect(audit.some((a) => a.action === "payment.approve")).toBe(true);
  });

  it("caps: a Settings raise republishes, and declining an over-limit request tells the agent why", async () => {
    const u = await user({ caps: { spendCapPerTxn: 5, spendCapMonthly: 500, currency: "CAD" } });
    const p = await u.propose({ amountMinor: 1000 });
    expect(p.overLimit?.kind).toBe("per_purchase");
    expect((await u.api("PATCH", "/v1/settings", { spendCapPerTxn: 20 })).statusCode).toBe(200);
    expect((await u.api("GET", `/v1/payments/${p.id}`)).json().overLimit).toBeNull();
    expect((await u.api("PATCH", "/v1/settings", { spendCapPerTxn: 5 })).statusCode).toBe(200);
    const d = await u.api("POST", `/v1/payments/${p.id}/decline`);
    expect(d.json()).toMatchObject({ status: "declined", failureReason: "Declined: it is above the user's per-purchase limit of 5.00 CAD." });
    expect((await u.inst("GET", `/internal/instance/payments/${p.id}`)).json()).not.toHaveProperty("overLimit");
  });

  it("caps: limits with cents still read after the currency moves to a zero-decimal one (no 500s)", async () => {
    const u = await user({ caps: { spendCapPerTxn: 12.5, spendCapMonthly: 500.5, currency: "CAD" } });
    const before = await u.propose({ amountMinor: 2000 });
    // The caps did not change, so the PATCH is valid; republishing the open request must not throw on 12.50 JPY.
    expect((await u.api("PATCH", "/v1/settings", { currency: "JPY" })).statusCode).toBe(200);
    expect((await u.api("GET", `/v1/payments/${before.id}`)).json().overLimit).toMatchObject({ kind: "currency", raiseTo: null });
    const p = await u.propose({ amountMinor: 13, currency: "JPY" });
    // 12.50 JPY reads as 12 (rounded down: never looser than what was saved).
    expect(p.overLimit).toMatchObject({ kind: "per_purchase", currency: "JPY", perPurchaseMinor: 12, monthlyMinor: 500, raiseTo: { perPurchaseMinor: 13, monthlyMinor: 500 } });
    expect((await u.api("GET", "/v1/payments")).statusCode).toBe(200);
    expect((await u.api("POST", `/v1/payments/${p.id}/decline`)).json()).toMatchObject({ status: "declined", failureReason: "Declined: it is above the user's per-purchase limit of 12 JPY." });
  });

  it("validates proposals and limits open requests", async () => {
    const u = await user();
    const routes = { merchantAccount: { account: "X" } };
    for (const body of [
      { merchant: { name: "X" }, purpose: "p", amountMinor: 1.5, currency: "CAD", routes },
      { merchant: { name: "X" }, purpose: "p", amountMinor: 0, currency: "CAD", routes },
      { merchant: { name: "X", domain: "https://evil.example/x" }, purpose: "p", amountMinor: 1, currency: "CAD", routes },
      { merchant: "X", purpose: "p", amount: 1, currency: "CAD", routes },
      { merchant: { name: "X" }, purpose: "p", amountMinor: 1, currency: "CAD", routes: { networkToken: { networkBusinessProfile: "acct_1234567890" } } },
    ]) expect((await u.inst("POST", "/internal/instance/payments", body)).statusCode).toBe(400);
    for (let i = 0; i < 5; i++) await u.propose();
    expect((await u.inst("POST", "/internal/instance/payments", { merchant: { name: "X" }, purpose: "p", amountMinor: 1, currency: "CAD", routes })).statusCode).toBe(429);
  });
});

describe("expiry + reconciliation", () => {
  it("expires proposals and unfinished 3DS, closes stale approvals per route, never completes late", async () => {
    const u = await user();
    const card = await u.addCard(); const tds = await u.addCard("visa_3ds"); await u.registerPayKey();
    const old = await u.propose();
    t.clock.advance(16 * 60_000);
    expect((await u.api("GET", `/v1/payments/${old.id}`)).json().status).toBe("expired");
    expect((await u.approveDevice(old, { route: "merchant_account" })).statusCode).toBe(400);

    const account = await u.propose();
    await u.approveDevice(account, { route: "merchant_account" });
    const token = await u.propose();
    await u.approveDevice(token, { route: "network_token", methodId: card.id });
    const pend = await u.propose();
    await u.approveDevice(pend, { route: "network_token", methodId: tds.id });

    t.clock.advance(31 * 60_000);
    const out = await reconcileOnce(t.ctx);
    expect(out.canceled).toBeGreaterThanOrEqual(1);
    const acc = (await u.api("GET", `/v1/payments/${account.id}`)).json() as Payment;
    expect(acc).toMatchObject({ status: "canceled" });
    expect(acc.failureReason).toMatch(/in time/);
    expect((await u.inst("POST", `/internal/instance/payments/${account.id}/complete`, { reference: "LATE-1", amountMinor: 100 })).statusCode).toBe(409);
    // The seller never used the token before its limit ran out.
    const tk = (await u.api("GET", `/v1/payments/${token.id}`)).json() as Payment;
    expect(tk.status).toBe("expired");
    expect(tk.failureReason).toMatch(/Nothing was charged/);
    expect((await u.api("GET", `/v1/payments/${pend.id}`)).json().status).toBe("expired");
    expect(tokenOf(pend.id)!.status).toBe("deactivated");
  });
});

describe("webhooks", () => {
  it("rejects missing/invalid/stale signatures", async () => {
    const body = JSON.stringify({ id: "evt_x", type: "shared_payment.issued_token.used", data: { object: { id: "spt_x" } } });
    expect((await webhook(body)).statusCode).toBe(400);
    expect((await webhook(body, StripeProcessor.signPayload(body, "whsec_wrong"))).statusCode).toBe(400);
    expect((await webhook(body, StripeProcessor.signPayload(body, "whsec_test_secret", Math.floor(Date.now() / 1000) - 3600))).statusCode).toBe(400);
    expect((await webhook(body + " ", StripeProcessor.signPayload(body, "whsec_test_secret"))).statusCode).toBe(400);
  });

  it("token events re-fetch the token (the payload can lie), dedupe; setup + detach still handled", async () => {
    const u = await user();
    const card = await u.addCard(); await u.registerPayKey();
    const p = await u.propose();
    await u.approveDevice(p, { route: "network_token", methodId: card.id });
    const tk = tokenOf(p.id)!;
    // A forged "used" payload for an unused token changes nothing.
    const lie = JSON.stringify({ id: `evt_${randomBytes(4).toString("hex")}`, type: "shared_payment.issued_token.used", data: { object: { id: tk.id, usage_details: { amount_captured: { value: 1250, currency: "cad" } } } } });
    expect((await webhook(lie, StripeProcessor.signPayload(lie, "whsec_test_secret"))).statusCode).toBe(200);
    expect((await u.api("GET", `/v1/payments/${p.id}`)).json().status).toBe("authorized");
    expect((await webhook(lie, StripeProcessor.signPayload(lie, "whsec_test_secret"))).json()).toMatchObject({ duplicate: true });
    fp.redeemToken(tk.id, 1250);
    expect((await tokenEvent("used", tk.id)).statusCode).toBe(200);
    expect((await u.api("GET", `/v1/payments/${p.id}`)).json()).toMatchObject({ status: "succeeded", amountCapturedMinor: 1250, verifiedBy: "stripe" });
    // Unknown tokens are ignored (200).
    expect((await tokenEvent("active", "spt_unknown000")).statusCode).toBe(200);

    const st = (await u.api("POST", "/v1/payment-methods/setup", { surface: "web" })).json();
    fp.completeSetup(st.setupIntentId, "visa");
    const cust = [...fp.customers.entries()].find(([, v]) => v.userId === u.userId)![0];
    const sev = JSON.stringify({ id: `evt_${randomBytes(4).toString("hex")}`, type: "setup_intent.succeeded", data: { object: { id: st.setupIntentId, customer: cust } } });
    expect((await webhook(sev, StripeProcessor.signPayload(sev, "whsec_test_secret"))).statusCode).toBe(200);
    expect((await u.api("GET", "/v1/payment-methods")).json()).toHaveLength(2);
    const pmId = fp.setupIntents.get(st.setupIntentId)!.methodId!;
    const dev = JSON.stringify({ id: `evt_${randomBytes(4).toString("hex")}`, type: "payment_method.detached", data: { object: { id: pmId } } });
    expect((await webhook(dev, StripeProcessor.signPayload(dev, "whsec_test_secret"))).statusCode).toBe(200);
    expect((await u.api("GET", "/v1/payment-methods")).json()).toHaveLength(1);
  });
});

describe("pre-v3 payments (charged on Hermes' account before routes)", () => {
  it("keep their refund path and webhook sync", async () => {
    const u = await user();
    const card = await u.addCard();
    const p = await u.propose();
    // Simulate a payment approved + captured by the v2 code path.
    const cust = [...fp.customers.entries()].find(([, v]) => v.userId === u.userId)![0];
    const pi = await fp.createIntent({ customerId: cust, methodId: fp.setupIntents.size ? [...fp.methods.values()].find((m) => m.customerId === cust)!.id : "", amountMinor: 1250, currency: "CAD", description: "v2", statementSuffix: null, metadata: { payment_id: p.id }, idempotencyKey: `pay:${p.id}:authorize` });
    await fp.capture(pi.id, 1250, "v2-capture");
    await t.ctx.db.update(mandates).set({ status: "authorized", route: null, paymentMethodId: card.id, processorPaymentId: pi.id, signedAt: new Date(t.clock.now()) }).where(sql`${mandates.id} = ${p.id}`);
    const ev = JSON.stringify({ id: `evt_${randomBytes(4).toString("hex")}`, type: "payment_intent.succeeded", data: { object: { id: pi.id, metadata: { payment_id: p.id } } } });
    expect((await webhook(ev, StripeProcessor.signPayload(ev, "whsec_test_secret"))).statusCode).toBe(200);
    const paid = (await u.api("GET", `/v1/payments/${p.id}`)).json() as Payment;
    expect(paid).toMatchObject({ status: "succeeded", route: null, refundable: true, amountCapturedMinor: 1250 });
    const part = await u.api("POST", `/v1/payments/${p.id}/refund`, { amountMinor: 250, reason: "cold" });
    expect(part.json()).toMatchObject({ status: "partially_refunded", amountRefundedMinor: 250 });
    expect((await ledgerRows(u.userId)).map((l) => [l.kind, l.amountMinor])).toEqual([["capture", 1250], ["refund", -250]]);
  });
});

describe("journal + hygiene", () => {
  it("ledger and audit are append-only", async () => {
    const msg = (p: Promise<unknown>) => p.then(() => "ok", (e: { cause?: { message?: string }; message: string }) => e.cause?.message ?? e.message);
    expect(await msg(t.ctx.db.execute(sql`update ledger set amount_minor = 0`))).toMatch(/append-only/);
    expect(await msg(t.ctx.db.execute(sql`delete from audit`))).toMatch(/append-only/);
  });

  it("never logs tokens, client secrets, signatures or card numbers", async () => {
    const joined = t.logs.join("\n");
    expect(joined).not.toMatch(/_secret_/);
    expect(joined).not.toMatch(/spt_[A-Za-z0-9]{6,}/);
    expect(joined).not.toMatch(/fake_hv_/);
    expect(joined).not.toMatch(/\b4242424242424242\b/);
    expect(joined).not.toMatch(/"sig":"[A-Za-z0-9_-]{20,}/);
    expect(joined).not.toMatch(/duffel_test_/);
  });
});

describe("response headers", () => {
  it("payment responses are not cacheable and carry HSTS", async () => {
    const u = await user();
    const r = await u.api("GET", "/v1/payment-methods");
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers["strict-transport-security"]).toMatch(/max-age=31536000/);
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
  });
});

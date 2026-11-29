// Payments (v3 payment routes) in fake-processor mode (docs/PAYMENTS.md "Fake processor" + "v3 contract"). In-memory;
// mirrors the control API's endpoints, status machine, caps and events closely enough for Playwright + client tests.
// Never use in production.
//
// Routes: every proposal carries `routes` (POST /v1/test/payments without them defaults to a network token + the user's
// account at the merchant). Route options are built at proposal in the user's Settings.paymentRoutes order:
// - network_token: always available (the fake processor is "configured"); detail = default card or null.
// - merchant_api (Duffel): available only while the user's mock `duffel` connection is connected (re-checked on read and
//   approval, like control); otherwise unavailable with reason "Connect Duffel ...". Connect it in the mock with
//   POST /v1/connections/duffel/complete.
// - merchant_account: always available.
// A proposal without any available route is refused (409 no_route), like control.
// The simulated instance completes an `authorized` payment after `captureMs`: succeeded, reference "MOCK-...",
// verifiedBy stripe / duffel / hermes, receipt only for network_token / merchant_account. Routed payments are never
// refundable here (409 refund_by_merchant).
import { randomBytes, randomUUID } from "node:crypto";
import {
  COMMITTED_STATUSES, DEFAULT_ROUTE_ORDER, USER_CANCELABLE_STATUSES, PAYMENT_SIG_SKEW_S, PaymentItem, PaymentMerchant, ProposeRoutes, ROUTE_KINDS,
  SPEND_LIMIT_MAX, base64url, formatMoney, fromMinor, isAwaitingUser, limitState, methodLabel, orderRoutes, paymentApprovalString,
  paymentChallenge, paymentHash, limitMinor,
  type DuffelSlice, type LimitRaise, type MerchantApiParams, type OverLimit, type Payment, type PaymentMethod, type PaymentRoute, type RouteKind,
  type Settings,
} from "@hermes/protocol";

export type FakeCard = "visa" | "visa_3ds" | "declined";
export const FAKE_CARDS: Record<FakeCard, { brand: string; last4: string }> = {
  visa: { brand: "visa", last4: "4242" },
  visa_3ds: { brand: "visa", last4: "3184" },
  declined: { brand: "visa", last4: "0002" },
};

/** Fixed fake FX rates into CAD (the mock's stand-in for Bank of Canada daily rates). */
const TO_CAD: Record<string, number> = { CAD: 1, USD: 1.37, EUR: 1.49, GBP: 1.74, AUD: 0.9, JPY: 0.0092 };

export interface PaymentsUser {
  id: string; email: string; name: string;
  settings: Settings;
}

export interface MethodRec extends PaymentMethod { fakeCard: FakeCard }
export interface PasskeyRec { id: string; name: string; createdAt: string; lastUsedAt: string | null; credentialId: string }
export interface UserPayments {
  methods: MethodRec[];
  setupIntents: Map<string, { methodId: string | null }>;
  payments: Payment[];
  passkeys: PasskeyRec[];
  /** pending passkey registration challenge */
  regChallenge: string | null;
  /** pending step-up challenge (an assertion from an existing passkey stands in for a recent sign-in) */
  stepUpChallenge: string | null;
  regName: string | null;
  /** device id → registered payment key */
  paymentKeys: Map<string, string>;
  /** payment id → the last WebAuthn challenge issued for it (binds route, card, ts and any limit raise) */
  assertChallenges: Map<string, string>;
}

export interface PaymentsDeps {
  push: (userId: string, frame: { ch: string; kind: string; body?: unknown }) => void;
  later: (userId: string, ms: number, fn: () => void) => void;
  apiUrl: () => string;
  /** default time to live of a proposed payment */
  ttlMs: number;
  /** delay before the simulated instance completes an authorized payment */
  captureMs: number;
  /** Whether the user's mock connection (e.g. "duffel") is connected. */
  connected: (userId: string, connectionId: string) => boolean;
  /** The user's current settings (spending limits), and saving them ("raise limit and approve"). */
  settings: (userId: string) => Settings;
  saveSettings: (userId: string, s: Settings) => void;
  /** Ed25519 signature check for device-key approvals that raise a limit. */
  verifySig: (publicKey: string, message: string, sig: string) => boolean;
}

/** Mock seller profile used when a test proposal doesn't say how it can be paid. */
export const MOCK_SELLER_PROFILE = "profile_test_mockseller0000";
/** The flight every mock Duffel offer is for. */
export const MOCK_SLICE: DuffelSlice = {
  origin: "YVR", destination: "SEA",
  segments: [{ origin: "YVR", destination: "SEA", departingAt: "2026-11-12T10:20:00", arrivingAt: "2026-11-12T11:30:00", carrier: "AC", flightNumber: "8095" }],
};
/** Passenger used when a test proposal of the Duffel route doesn't name any. */
export const MOCK_PASSENGERS = [{ givenName: "Pay", familyName: "Tester", bornOn: "1990-04-02" }];
const DUFFEL_REASON = "Connect Duffel in Vixi AI → Connections to pay from your Duffel balance.";

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: Record<string, unknown>) { super(message); }
}

/** Like control: the limit state of a payment (null = fits), from the shared protocol helper. */
export function limitStateOf(capAmountMinor: number, capCurrency: string, s: Pick<Settings, "spendCapPerTxn" | "spendCapMonthly" | "currency">, usedMinor: number): OverLimit | null {
  const cur = (s.currency || "CAD").toUpperCase();
  return limitState(capAmountMinor, capCurrency, { perMinor: limitMinor(s.spendCapPerTxn, cur), monthlyMinor: limitMinor(s.spendCapMonthly, cur), currency: cur }, usedMinor, limitMinor(SPEND_LIMIT_MAX, cur));
}

/** Control's English wording (the model's reason and the clients' fallback; clients word `details` themselves). */
export function overLimitMessage(o: OverLimit): string {
  const fmt = (m: number) => formatMoney(m, o.currency);
  if (o.kind === "currency") return "Your spending limits now use a different currency than this request. Ask Vixi to request the payment again.";
  if (o.kind === "monthly") return `This would take you over your monthly limit of ${fmt(o.monthlyMinor)} (${fmt(o.monthUsedMinor)} used). You can raise it in Settings → Spending limits.`;
  if (o.kind === "both") return `This is above your per-purchase limit of ${fmt(o.perPurchaseMinor)} and would take you over your monthly limit of ${fmt(o.monthlyMinor)}. You can raise them in Settings → Spending limits.`;
  return `This is above your per-purchase limit of ${fmt(o.perPurchaseMinor)}. You can raise it in Settings → Spending limits.`;
}

function declinedOverLimit(o: OverLimit): string | null {
  const fmt = (m: number) => formatMoney(m, o.currency);
  if (o.kind === "per_purchase" || o.kind === "both") return `Declined: it is above the user's per-purchase limit of ${fmt(o.perPurchaseMinor)}.`;
  if (o.kind === "monthly") return `Declined: it would take the user over their monthly limit of ${fmt(o.monthlyMinor)} (${fmt(o.monthUsedMinor)} used).`;
  return null;
}

/** A `raise` from an approve / assert-options body (same shape control's zod accepts), or null. */
function parseRaise(v: unknown): LimitRaise | null {
  if (v === undefined || v === null) return null;
  const r = v as Record<string, unknown>;
  const int = (x: unknown) => Number.isInteger(x) && (x as number) >= 0;
  if (typeof r !== "object" || !int(r.perPurchaseMinor) || !int(r.monthlyMinor) || typeof r.currency !== "string" || r.currency.length !== 3) {
    throw new HttpError(400, "invalid", "raise: {perPurchaseMinor, monthlyMinor, currency}.");
  }
  return { perPurchaseMinor: r.perPurchaseMinor as number, monthlyMinor: r.monthlyMinor as number, currency: r.currency };
}

const nowIso = () => new Date().toISOString();
const short = () => randomUUID().replace(/-/g, "").slice(0, 12);

export function createPayments(deps: PaymentsDeps) {
  const byUser = new Map<string, UserPayments>();
  const owner = new Map<string, string>(); // payment id → user id
  const holds = new Map<string, number>(); // payment id → simulated merchant delay (mock-only test option)

  function of(userId: string): UserPayments {
    let s = byUser.get(userId);
    if (!s) {
      s = { methods: [], setupIntents: new Map(), payments: [], passkeys: [], regChallenge: null, stepUpChallenge: null, regName: null, paymentKeys: new Map(), assertChallenges: new Map() };
      byUser.set(userId, s);
    }
    return s;
  }

  const publicMethod = ({ fakeCard: _f, ...m }: MethodRec): PaymentMethod => m;

  function emit(userId: string, p: Payment) {
    // New kind + legacy `mandate` kind (same body) for old clients. Events never carry the client secret:
    // clients GET /v1/payments/:id for nextAction.
    withLimits(userId, p);
    const body = noSecret(p);
    deps.push(userId, { ch: "events", kind: "payment", body });
    deps.push(userId, { ch: "events", kind: "mandate", body });
  }
  const noSecret = (p: Payment): Payment => ({ ...p, nextAction: null });
  function methodEvent(userId: string, action: "added" | "default" | "removed", id: string) {
    deps.push(userId, { ch: "events", kind: "payment_method", body: { action, id } });
  }
  const NO_PASSKEY = () => new HttpError(409, "conflict", "Add a passkey first to approve payments in the browser.");

  function update(userId: string, p: Payment, patch: Partial<Payment>): Payment {
    Object.assign(p, patch, { updatedAt: new Date(Math.max(Date.now(), Date.parse(p.updatedAt) + 1)).toISOString() });
    if (p.status !== "requires_action") p.nextAction = null;
    emit(userId, p);
    // This month's usage may have moved: open requests get fresh limit states (like control).
    if (p.status !== "proposed") republishOpen(userId, p.id);
    return p;
  }

  /** Like control: proposed payments carry `overLimit` (computed here, never by clients); others don't. */
  function withLimits(userId: string, p: Payment): Payment {
    if (p.status !== "proposed") { delete p.overLimit; return p; }
    p.overLimit = limitStateOf(p.cap.amountMinor, p.cap.currency, deps.settings(userId), monthCommitted(userId, p.cap.currency, p.id));
    return p;
  }

  /** Re-emits open proposals with fresh `overLimit` (limits changed in Settings, or usage moved). */
  function republishOpen(userId: string, exceptId?: string) {
    for (const p of of(userId).payments) if (p.id !== exceptId && p.status === "proposed" && isAwaitingUser(p)) emit(userId, p);
  }

  /** Expire lazily too (timers can be cleared by a reset). */
  function fresh(userId: string, p: Payment): Payment {
    if ((p.status === "proposed" || p.status === "requires_action") && Date.parse(p.expiresAt) <= Date.now()) update(userId, p, { status: "expired" });
    // A Duffel connection made (or removed) while the payment waits changes whether its balance can be used.
    if (p.status === "proposed") {
      for (const r of p.routes) {
        if (r.kind !== "merchant_api") continue;
        const ok = deps.connected(userId, "duffel");
        r.available = ok; r.reason = ok ? null : DUFFEL_REASON;
      }
    }
    return withLimits(userId, p);
  }

  function capCurrency(u: PaymentsUser) { return (u.settings.currency || "CAD").toUpperCase(); }
  function convert(amountMinor: number, from: string, to: string): { amountMinor: number; fxRate: number | null } {
    if (from === to) return { amountMinor, fxRate: null };
    const a = TO_CAD[from], b = TO_CAD[to];
    if (!a || !b) throw new HttpError(422, "fx_unavailable", `We can't convert ${from} to ${to} right now, so this payment can't be checked against your spending limits.`);
    const rate = a / b;
    const major = amountMinor / 10 ** exp(from);
    return { amountMinor: Math.round(major * rate * 10 ** exp(to)), fxRate: Math.round(rate * 1e6) / 1e6 };
  }
  const exp = (c: string) => (["JPY", "KRW"].includes(c) ? 0 : 2);

  function monthCommitted(userId: string, currency: string, exceptId?: string): number {
    const start = new Date(); start.setUTCDate(1); start.setUTCHours(0, 0, 0, 0);
    return of(userId).payments
      .filter((p) => p.id !== exceptId && COMMITTED_STATUSES.includes(p.status) && Date.parse(p.createdAt) >= start.getTime() && p.cap.currency === currency)
      .reduce((n, p) => n + Math.max(0, p.cap.amountMinor - Math.round(p.amountRefundedMinor * (p.cap.amountMinor / Math.max(1, p.amountMinor)))), 0);
  }

  /** Route options for a proposal, in the user's preference order (docs/PAYMENTS.md "v3 contract" table). */
  function buildRoutes(u: PaymentsUser, r: ProposeRoutes, amountMinor: number, currency: string): PaymentRoute[] {
    const out: PaymentRoute[] = [];
    if (r.networkToken) {
      const def = of(u.id).methods.find((m) => m.isDefault);
      out.push({ kind: "network_token", available: true, reason: null, label: "Card network token", detail: def ? methodLabel(def) : null, params: r.networkToken });
    }
    if (r.merchantApi) {
      const ok = deps.connected(u.id, "duffel");
      // Control asks Duffel for the offer at proposal and binds its flights; the mock's "Duffel" offers one flight.
      const params: MerchantApiParams = { ...r.merchantApi, offer: { totalMinor: amountMinor, currency, slices: [MOCK_SLICE] } };
      out.push({ kind: "merchant_api", available: ok, reason: ok ? null : DUFFEL_REASON, label: "Your Duffel balance", detail: "Flights via Duffel", params });
    }
    if (r.merchantAccount) {
      const a = r.merchantAccount;
      out.push({ kind: "merchant_account", available: true, reason: null, label: `Your ${a.account} account`, detail: a.savedMethod ? `card on file · ${a.savedMethod}` : "card on file", params: a });
    }
    return orderRoutes(out, u.settings.paymentRoutes ?? DEFAULT_ROUTE_ORDER);
  }

  /** As if the instance proposed it (POST /internal/instance/payments). */
  function propose(u: PaymentsUser, raw: Record<string, unknown>, opts: { ttlMs?: number; captureMs?: number } = {}): Payment {
    const merchant = PaymentMerchant.safeParse(raw.merchant ?? { name: "Test Coffee Co", domain: "test.example" });
    if (!merchant.success) throw new HttpError(400, "invalid", "Invalid merchant.");
    const items = PaymentItem.array().max(50).safeParse(raw.items ?? []);
    if (!items.success) throw new HttpError(400, "invalid", "Invalid items.");
    const amountMinor = Number(raw.amountMinor);
    if (!Number.isInteger(amountMinor) || amountMinor <= 0) throw new HttpError(400, "invalid", "amountMinor must be a positive integer.");
    const currency = String(raw.currency ?? capCurrency(u)).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw new HttpError(400, "invalid", "Invalid currency.");
    const routesIn = ProposeRoutes.safeParse(raw.routes ?? {
      networkToken: { networkBusinessProfile: MOCK_SELLER_PROFILE }, merchantAccount: { account: merchant.data.name },
    });
    if (!routesIn.success) throw new HttpError(400, "invalid", `Invalid routes: ${routesIn.error.issues[0]?.message ?? "bad input"}.`);
    const st = of(u.id);
    const routes = buildRoutes(u, routesIn.data, amountMinor, currency);
    // Like control: a proposal nobody could pay is refused up front (the instance tells the user what to connect).
    if (!routes.some((r) => r.available)) {
      throw new HttpError(409, "no_route", `None of the offered ways to pay is available: ${routes.map((r) => r.reason).filter(Boolean).join(" ")}`);
    }
    const capCur = capCurrency(u);
    const conv = convert(amountMinor, currency, capCur);
    const m = merchant.data;
    const seen = st.payments.some((p) => ["authorized", "succeeded", "partially_refunded", "refunded"].includes(p.status)
      && (m.domain ? p.merchant.domain === m.domain : p.merchant.name.toLowerCase() === m.name.toLowerCase()));
    const ttl = opts.ttlMs ?? deps.ttlMs;
    const t = nowIso();
    const p: Payment = {
      id: "pay_" + short(), sessionId: raw.sessionId ? String(raw.sessionId) : null, toolCallId: raw.toolCallId ? String(raw.toolCallId) : null,
      merchant: m, purpose: String(raw.purpose ?? "Test purchase").slice(0, 300), amountMinor, currency, items: items.data,
      paymentMethodId: null, routes, route: null, reference: null, verifiedBy: null, refundable: false,
      expiresAt: new Date(Date.now() + ttl).toISOString(), status: "proposed", newMerchant: !seen,
      cap: { currency: capCur, amountMinor: conv.amountMinor, fxRate: conv.fxRate },
      amountCapturedMinor: 0, amountRefundedMinor: 0, method: null, receiptUrl: null, failureReason: null, nextAction: null,
      approvedAt: null, approvedVia: null, createdAt: t, updatedAt: t,
    };
    st.payments.unshift(p);
    owner.set(p.id, u.id);
    if (opts.captureMs !== undefined) holds.set(p.id, opts.captureMs);
    deps.later(u.id, ttl + 20, () => fresh(u.id, p));
    emit(u.id, p);
    return p;
  }

  function get(userId: string, id: string): Payment {
    const p = of(userId).payments.find((x) => x.id === id);
    if (!p) throw new HttpError(404, "not_found", "No such payment.");
    return fresh(userId, p);
  }

  function authorize(userId: string, p: Payment) {
    update(userId, p, { status: "authorized" });
    // The simulated instance places the order through the approved route and reports it: network_token = the seller
    // used the token (confirmed by "Stripe"), merchant_api = the order is "verified with Duffel", merchant_account =
    // Hermes' own report.
    // Mock-only: a proposal made with `captureMs` (POST /v1/test/payments) waits that long (≤ 0: never) instead.
    const wait = holds.get(p.id) ?? deps.captureMs;
    if (wait <= 0) return;
    deps.later(userId, wait, () => {
      if (p.status !== "authorized") return;
      const receipt = p.route === "network_token" || p.route === "merchant_account";
      update(userId, p, {
        status: "succeeded", amountCapturedMinor: p.amountMinor, reference: `MOCK-${randomBytes(4).toString("hex").toUpperCase()}`,
        verifiedBy: p.route === "network_token" ? "stripe" : p.route === "merchant_api" ? "duffel" : p.route === "merchant_account" ? "hermes" : null,
        receiptUrl: receipt ? `${deps.apiUrl()}/__mock/receipt/${p.id}` : null,
      });
    });
  }

  /** The route the user picked, checked against what this payment offers (merchant_api re-checks the connection). */
  function chosenRoute(userId: string, p: Payment, b: Record<string, unknown>): PaymentRoute {
    if (b.route === undefined || b.route === null) throw new HttpError(410, "update_required", "Update Vixi AI to approve payments.");
    const kind = String(b.route) as RouteKind;
    if (!ROUTE_KINDS.includes(kind)) throw new HttpError(400, "invalid", "Unknown payment route.");
    const r = p.routes.find((x) => x.kind === kind);
    if (!r) throw new HttpError(400, "invalid", "That way to pay isn’t offered for this payment.");
    if (kind === "merchant_api" && !deps.connected(userId, "duffel")) throw new HttpError(400, "invalid", DUFFEL_REASON);
    if (kind !== "merchant_api" && !r.available) throw new HttpError(400, "invalid", r.reason ?? "That way to pay isn’t available right now.");
    return r;
  }

  function approve(u: PaymentsUser, deviceId: string, id: string, b: Record<string, unknown>): Payment {
    const st = of(u.id);
    const p = get(u.id, id);
    if (p.status === "expired") throw new HttpError(409, "expired", "This payment request expired. Ask Vixi to try again.");
    if (p.status !== "proposed") throw new HttpError(409, "conflict", "This payment was already handled.");
    const route = chosenRoute(u.id, p, b);
    let method: MethodRec | null = null;
    if (route.kind === "network_token") {
      const pmId = String(b.paymentMethodId ?? "");
      method = st.methods.find((x) => x.id === pmId) ?? null;
      if (!method) throw new HttpError(400, "invalid", "Choose one of your saved payment methods.");
    } else if (b.paymentMethodId !== undefined && b.paymentMethodId !== null) {
      throw new HttpError(400, "invalid", "A saved card is only used for the card network token route.");
    }
    const ts = Number(b.ts);
    if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > PAYMENT_SIG_SKEW_S) throw new HttpError(400, "invalid", "Your device clock looks wrong. Check the time and try again.");
    // "Raise limit and approve": the new limits are bound into what the user signs (like control).
    const raise = parseRaise(b.raise);
    if (raise && raise.currency.toUpperCase() !== p.cap.currency) throw new HttpError(400, "invalid", "Your spending limits use a different currency now. Ask Vixi to request this payment again.");
    const hash = paymentHash(p, u.id, route.kind, method?.id ?? null);
    const proof = (b.proof ?? {}) as { kind?: string; response?: unknown; sig?: unknown };
    if (proof.kind === "passkey") {
      if (!proof.response || typeof proof.response !== "object") throw new HttpError(400, "invalid", "Missing passkey response.");
      const credId = String((proof.response as { id?: unknown }).id ?? "");
      const pk = st.passkeys.find((k) => k.credentialId === credId) ?? st.passkeys[0];
      if (!pk) throw NO_PASSKEY();
      // The mock accepts any assertion, but the challenge it issued must be for exactly this route, card, time and raise.
      const issued = st.assertChallenges.get(p.id);
      if (issued !== undefined && issued !== paymentChallenge(hash, ts, raise)) throw new HttpError(403, "forbidden", "This passkey approval doesn't match the payment.");
      st.assertChallenges.delete(p.id);
      pk.lastUsedAt = nowIso();
    } else if (proof.kind === "device") {
      if (typeof proof.sig !== "string" || proof.sig.length < 10) throw new HttpError(403, "forbidden", "Invalid approval signature.");
      const key = st.paymentKeys.get(deviceId);
      if (!key) throw new HttpError(403, "payment_key_required", "Set up biometric approval on this phone first.");
      // Mock keys sign for real when a limit is raised: the signature must cover the new limits.
      if (raise && !deps.verifySig(key, paymentApprovalString(hash, ts, raise), proof.sig)) throw new HttpError(403, "forbidden", "Invalid approval signature.");
    } else {
      throw new HttpError(400, "invalid", "Missing approval proof.");
    }
    // Server-side limits, in the cap currency; a signed raise only ever goes up and applies only if it then fits.
    const before = deps.settings(u.id);
    const cur = (before.currency || "CAD").toUpperCase();
    const after: Settings = raise ? {
      ...before,
      spendCapPerTxn: Number(fromMinor(Math.max(limitMinor(before.spendCapPerTxn, cur), raise.perPurchaseMinor), cur)),
      spendCapMonthly: Number(fromMinor(Math.max(limitMinor(before.spendCapMonthly, cur), raise.monthlyMinor), cur)),
    } : before;
    if (after.spendCapPerTxn > SPEND_LIMIT_MAX || after.spendCapMonthly > SPEND_LIMIT_MAX) throw new HttpError(400, "invalid", `Spending limits can be at most ${SPEND_LIMIT_MAX}.`);
    const state = limitStateOf(p.cap.amountMinor, p.cap.currency, after, monthCommitted(u.id, p.cap.currency, p.id));
    if (state) throw new HttpError(403, "over_cap", overLimitMessage(state), { ...state });
    if (raise) deps.saveSettings(u.id, after);
    update(u.id, p, {
      status: "processing", route: route.kind, paymentMethodId: method?.id ?? null,
      method: method ? { brand: method.brand, last4: method.last4, wallet: method.wallet } : null,
      approvedAt: nowIso(), approvedVia: proof.kind === "passkey" ? "passkey" : "device",
    });
    // network_token: the fake processor "issues a Shared Payment Token" for the chosen card.
    if (method?.fakeCard === "declined") return update(u.id, p, { status: "failed", failureReason: "Your card was declined." });
    if (method?.fakeCard === "visa_3ds") {
      return update(u.id, p, { status: "requires_action", nextAction: { type: "use_stripe_sdk", hashedValue: `fake_hv_${randomBytes(12).toString("hex")}` } });
    }
    authorize(u.id, p);
    return p;
  }

  function sync(userId: string, id: string, b: Record<string, unknown>): Payment {
    const p = get(userId, id);
    if (p.status !== "requires_action") return p;
    if (b.fake3ds === "complete") authorize(userId, p);
    else if (b.fake3ds === "fail") update(userId, p, { status: "failed", failureReason: "Your bank couldn't confirm this payment (3-D Secure failed)." });
    else if (b.fake3ds !== undefined) throw new HttpError(400, "invalid", "fake3ds must be complete or fail.");
    return p;
  }

  /** Cancel an approved payment the simulated merchant hasn't completed yet (like control: authorized / processing). */
  function cancel(userId: string, id: string): Payment {
    const p = get(userId, id);
    if (p.status === "proposed" || p.status === "requires_action") throw new HttpError(409, "conflict", "This payment isn't approved yet; decline it instead.");
    if (!USER_CANCELABLE_STATUSES.includes(p.status)) throw new HttpError(409, "conflict", `This payment is already ${p.status}.`);
    holds.delete(p.id);
    return update(userId, p, { status: "canceled", failureReason: "You canceled this payment." });
  }

  function decline(userId: string, id: string): Payment {
    const p = get(userId, id);
    if (p.status !== "proposed" && p.status !== "requires_action") throw new HttpError(409, "conflict", "This payment can no longer be declined.");
    // Tell the agent why when the request was over a spending limit (like control).
    const over = p.status === "proposed" && p.overLimit ? declinedOverLimit(p.overLimit) : null;
    return update(userId, p, { status: "declined", ...(over ? { failureReason: over } : {}) });
  }

  function refund(userId: string, id: string, b: Record<string, unknown>): Payment {
    const p = get(userId, id);
    if (p.route || !p.refundable) throw new HttpError(409, "refund_by_merchant", "Ask Vixi to request a refund from the merchant.");
    if (p.status !== "succeeded" && p.status !== "partially_refunded") throw new HttpError(409, "conflict", "Only completed payments can be refunded.");
    const left = p.amountCapturedMinor - p.amountRefundedMinor;
    const amt = b.amountMinor === undefined || b.amountMinor === null ? left : Number(b.amountMinor);
    if (!Number.isInteger(amt) || amt <= 0) throw new HttpError(400, "invalid", "Enter a refund amount above zero.");
    if (amt > left) throw new HttpError(400, "invalid", `You can refund at most ${formatMoney(left, p.currency)}.`);
    const refunded = p.amountRefundedMinor + amt;
    return update(userId, p, { amountRefundedMinor: refunded, status: refunded >= p.amountCapturedMinor ? "refunded" : "partially_refunded" });
  }

  // ---- payment methods ----
  function setup(userId: string) {
    const id = "fake_seti_" + short();
    of(userId).setupIntents.set(id, { methodId: null });
    return { setupIntentId: id, clientSecret: `fake_${id}_secret_${randomBytes(6).toString("hex")}`, customerId: "fake_cus_" + userId };
  }
  function syncMethod(userId: string, b: Record<string, unknown>): PaymentMethod {
    const st = of(userId);
    const seti = st.setupIntents.get(String(b.setupIntentId ?? ""));
    if (!seti) throw new HttpError(404, "not_found", "That card setup wasn't found. Start again.");
    if (seti.methodId) {
      const existing = st.methods.find((m) => m.id === seti.methodId);
      if (existing) return publicMethod(existing);
    }
    const card = String(b.fakeCard ?? "") as FakeCard;
    if (!FAKE_CARDS[card]) throw new HttpError(400, "invalid", "Pick one of the test cards.");
    const { brand, last4 } = FAKE_CARDS[card];
    const m: MethodRec = {
      id: "pm_fake_" + short(), brand, last4, expMonth: 12, expYear: new Date().getUTCFullYear() + 3, wallet: null,
      label: `Visa ••${last4}`, isDefault: st.methods.length === 0, createdAt: nowIso(), fakeCard: card,
    };
    st.methods.push(m);
    seti.methodId = m.id;
    methodEvent(userId, "added", m.id);
    return publicMethod(m);
  }
  function setDefault(userId: string, id: string): PaymentMethod[] {
    const st = of(userId);
    if (!st.methods.some((m) => m.id === id)) throw new HttpError(404, "not_found", "No such payment method.");
    for (const m of st.methods) m.isDefault = m.id === id;
    methodEvent(userId, "default", id);
    return st.methods.map(publicMethod);
  }
  function removeMethod(userId: string, id: string) {
    const st = of(userId);
    const m = st.methods.find((x) => x.id === id);
    if (!m) throw new HttpError(404, "not_found", "No such payment method.");
    st.methods = st.methods.filter((x) => x !== m);
    methodEvent(userId, "removed", id);
    if (m.isDefault && st.methods.length) st.methods[st.methods.length - 1]!.isDefault = true;
  }

  // ---- passkeys (any response accepted; options are valid-shaped WebAuthn JSON) ----
  function registerOptions(u: PaymentsUser, rpId: string | null, name?: string) {
    const st = of(u.id);
    st.regChallenge = base64url(randomBytes(32));
    st.regName = name?.trim().slice(0, 60) || null;
    return {
      challenge: st.regChallenge,
      rp: { name: "Vixi AI", ...(rpId ? { id: rpId } : {}) },
      user: { id: base64url(Buffer.from(u.id)), name: u.email, displayName: u.name || u.email },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      timeout: 60_000, attestation: "none",
      excludeCredentials: st.passkeys.map((k) => ({ id: k.credentialId, type: "public-key" })),
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
    };
  }
  function registerVerify(userId: string, b: Record<string, unknown>, name?: string) {
    const st = of(userId);
    const r = b.response as { id?: unknown } | undefined;
    if (!r || typeof r !== "object" || !st.regChallenge) throw new HttpError(400, "invalid", "Passkey registration failed. Try again.");
    st.regChallenge = null;
    const k: PasskeyRec = {
      id: "pk_" + short(), name: st.regName || name || `Passkey ${st.passkeys.length + 1}`, createdAt: nowIso(), lastUsedAt: null,
      credentialId: typeof r.id === "string" ? r.id : base64url(randomBytes(16)),
    };
    st.passkeys.push(k);
    st.regName = null;
    return view(k);
  }
  const view = ({ credentialId: _c, ...k }: PasskeyRec) => k;
  function assertOptions(u: PaymentsUser, rpId: string | null, b: Record<string, unknown>) {
    const st = of(u.id);
    const p = get(u.id, String(b.paymentId ?? ""));
    if (!isAwaitingUser(p) || p.status !== "proposed") throw new HttpError(409, "conflict", "This payment can no longer be approved.");
    const route = chosenRoute(u.id, p, b);
    let pmId: string | null = null;
    if (route.kind === "network_token") {
      pmId = String(b.paymentMethodId ?? "");
      if (!st.methods.some((m) => m.id === pmId)) throw new HttpError(400, "invalid", "Choose one of your saved payment methods.");
    }
    if (!st.passkeys.length) throw NO_PASSKEY();
    const ts = Number(b.ts);
    const raise = parseRaise(b.raise);
    const challenge = paymentChallenge(paymentHash(p, u.id, route.kind, pmId), ts, raise);
    st.assertChallenges.set(p.id, challenge);
    return {
      challenge,
      allowCredentials: st.passkeys.map((k) => ({ id: k.credentialId, type: "public-key" })),
      userVerification: "required", timeout: 60_000, ...(rpId ? { rpId } : {}),
    };
  }

  return {
    of, propose, get, approve, sync, decline, cancel, refund, setup, syncMethod, setDefault, removeMethod, republishOpen,
    registerOptions, registerVerify, assertOptions,
    list(userId: string, status?: string | null, limit?: number) {
      const all = of(userId).payments.map((p) => fresh(userId, p)).filter((p) => !status || p.status === status);
      return all.slice(0, limit && limit > 0 ? limit : 100).map(noSecret);
    },
    methods: (userId: string) => of(userId).methods.map(publicMethod),
    /** Methods with their fake card kind (plans/billing mock). */
    methodRecs: (userId: string) => of(userId).methods.map((m) => ({ ...m })),
    passkeys: (userId: string) => of(userId).passkeys.map(view),
    deletePasskey(userId: string, id: string) {
      const st = of(userId);
      if (!st.passkeys.some((k) => k.id === id)) throw new HttpError(404, "not_found", "No such passkey.");
      st.passkeys = st.passkeys.filter((k) => k.id !== id);
    },
    registerPaymentKey(userId: string, deviceId: string, publicKey: unknown) {
      if (typeof publicKey !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(publicKey)) throw new HttpError(400, "invalid", "Invalid payment key.");
      of(userId).paymentKeys.set(deviceId, publicKey);
    },
    /** The device's registered payment key (base64url Ed25519), if any. */
    paymentKeyOf: (userId: string, deviceId: string) => of(userId).paymentKeys.get(deviceId) ?? null,
    ownerOf: (paymentId: string) => owner.get(paymentId),
    /** POST /v1/passkeys/step-up/options: needs an existing passkey. */
    stepUpOptions(userId: string, rpId: string | null) {
      const st = of(userId);
      if (!st.passkeys.length) throw new HttpError(403, "reauth_required", "For your security, sign out and sign in again on this device, then add it within 10 minutes.");
      st.stepUpChallenge = base64url(randomBytes(32));
      return {
        challenge: st.stepUpChallenge, allowCredentials: st.passkeys.map((k) => ({ id: k.credentialId, type: "public-key" })),
        userVerification: "required", timeout: 60_000, ...(rpId ? { rpId } : {}),
      };
    },
    /** A step-up assertion (any response object, like every mock proof) for a challenge we issued; single use. */
    consumeStepUp(userId: string, proof: unknown): boolean {
      const st = of(userId);
      if (!st.stepUpChallenge || !proof || typeof proof !== "object" || !st.passkeys.length) return false;
      st.stepUpChallenge = null;
      return true;
    },
    reset() { byUser.clear(); owner.clear(); holds.clear(); },
  };
}
export type MockPayments = ReturnType<typeof createPayments>;

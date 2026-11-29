// Payment processor adapters (docs/PAYMENTS.md D1/D12). Only processor ids and display data leave this module:
// no card numbers ever exist on our side (Stripe hosted fields / PaymentSheet collect them).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import Stripe from "stripe";

export type ProcessorName = "stripe" | "fake";


const WEBHOOK_TOLERANCE_S = 300;

export interface MethodInfo {
  id: string; customerId: string | null; brand: string; last4: string; expMonth: number | null; expYear: number | null;
  wallet: "apple_pay" | "google_pay" | "link" | null; fingerprint: string | null;
}

export interface SetupIntentInfo { id: string; customerId: string | null; status: string; methodId: string | null; userId: string | null }

export interface RefundInfo { id: string; amountMinor: number; status: string }

export interface IntentInfo {
  id: string;
  /** Stripe PaymentIntent statuses. */
  status: "requires_payment_method" | "requires_confirmation" | "requires_action" | "processing" | "requires_capture" | "canceled" | "succeeded";
  amountMinor: number; currency: string; customerId: string | null; methodId: string | null;
  amountCapturableMinor: number; amountReceivedMinor: number; amountRefundedMinor: number;
  clientSecret: string | null; lastError: string | null; receiptUrl: string | null; refunds: RefundInfo[];
  metadata: Record<string, string>;
  cancellationReason: string | null;
}

export interface ProcessorEvent { id: string; type: string; objectId: string | null; objectType: string | null; customerId: string | null; metadata: Record<string, string> }


export interface CreateIntent {
  customerId: string; methodId: string; amountMinor: number; currency: string; description: string;
  statementSuffix: string | null; metadata: Record<string, string>; idempotencyKey: string;
  /** Stripe emails the receipt here in live mode (test mode never sends). */
  receiptEmail?: string | null;
}

/** A Stripe Shared Payment Token we issued to a seller (docs/PAYMENTS.md "Payment routes", network_token). */

export interface TokenInfo {
  id: string;
  status: "active" | "requires_action" | "deactivated";
  /** next_action.use_stripe_sdk.value → stripe.handleNextAction({hashedValue}) on the user's device. */
  hashedValue: string | null;
  /** What the seller has captured with it so far (minor units, in `capturedCurrency`). */
  amountCapturedMinor: number;
  capturedCurrency: string | null;
  maxAmountMinor: number;
  currency: string;
  /** Unix seconds. */
  expiresAt: number;
  sellerProfile: string | null;
  methodId: string | null;
  customerId: string | null;
  deactivatedReason: string | null;
}

export interface IssueToken {
  customerId: string; methodId: string; sellerProfile: string; amountMinor: number; currency: string;
  /** Unix seconds. */
  expiresAt: number; idempotencyKey: string;
}


export interface PaymentProcessor {
  readonly name: ProcessorName;
  readonly publishableKey: string | null;
  /** Test keys (Stripe sk_/rk_test_) or the fake processor: no real cards or money. Clients show a "Test mode" badge. */
  readonly testMode: boolean;
  /** Shared Payment Tokens (Stripe agentic commerce preview). */
  issueToken(p: IssueToken): Promise<TokenInfo>;
  retrieveToken(id: string): Promise<TokenInfo>;
  revokeToken(id: string): Promise<TokenInfo>;
  createCustomer(user: { id: string; email: string; name: string }): Promise<string>;
  /** Account deletion: blanks the customer's email, name and other personal details; only the id (and our user id metadata) stays. */
  anonymizeCustomer(customerId: string): Promise<void>;
  /** usage off_session: the card will also be charged without the user present (plan renewals, docs/BILLING.md). */
  createSetupIntent(customerId: string, userId: string, surface: "web" | "mobile", apiVersion?: string, usage?: "on_session" | "off_session"): Promise<{ id: string; clientSecret: string; ephemeralKey?: string }>;
  retrieveSetupIntent(id: string): Promise<SetupIntentInfo>;
  retrieveMethod(id: string): Promise<MethodInfo>;
  detachMethod(id: string): Promise<void>;
  createIntent(p: CreateIntent): Promise<IntentInfo>;
  retrieveIntent(id: string): Promise<IntentInfo>;
  findIntentByPayment(paymentId: string): Promise<IntentInfo | null>;
  capture(id: string, amountMinor: number, idempotencyKey: string): Promise<IntentInfo>;
  cancel(id: string, idempotencyKey: string): Promise<IntentInfo>;
  refund(intentId: string, amountMinor: number, idempotencyKey: string, metadata: Record<string, string>): Promise<RefundInfo>;
  /** Verifies the signature on the raw body; throws on any problem. */
  parseWebhook(raw: Buffer, signature: string | undefined): ProcessorEvent;
}

export class ProcessorError extends Error {
  constructor(message: string, public kind: "card" | "invalid" | "network" | "other", public intent?: IntentInfo) { super(message); }
}

// ---------------------------------------------------------------- Stripe

type Obj = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === "string" ? v : v && typeof v === "object" && typeof (v as Obj).id === "string" ? (v as Obj).id as string : null);
const num = (v: unknown): number => (typeof v === "number" ? v : 0);

function walletOf(card: Obj | undefined): MethodInfo["wallet"] {
  const t = (card?.wallet as Obj | undefined)?.type;
  return t === "apple_pay" || t === "google_pay" ? t : null;
}

export function intentFromStripe(pi: Obj): IntentInfo {
  const charge = (pi.latest_charge && typeof pi.latest_charge === "object" ? pi.latest_charge : null) as Obj | null;
  const refundsList = ((charge?.refunds as Obj | undefined)?.data as Obj[] | undefined) ?? [];
  const err = pi.last_payment_error as Obj | null;
  return {
    id: pi.id as string,
    status: pi.status as IntentInfo["status"],
    amountMinor: num(pi.amount), currency: String(pi.currency ?? "").toUpperCase(),
    customerId: str(pi.customer), methodId: str(pi.payment_method),
    amountCapturableMinor: num(pi.amount_capturable), amountReceivedMinor: num(pi.amount_received),
    amountRefundedMinor: num(charge?.amount_refunded),
    clientSecret: (pi.client_secret as string | null) ?? null,
    lastError: err ? safeDeclineMessage(err) : null,
    receiptUrl: (charge?.receipt_url as string | null) ?? null,
    refunds: refundsList.map((r) => ({ id: r.id as string, amountMinor: num(r.amount), status: String(r.status) })),
    metadata: (pi.metadata as Record<string, string>) ?? {},
    cancellationReason: (pi.cancellation_reason as string | null) ?? null,
  };
}

/** Preview API version for Shared Payment Tokens (verified in test mode 2026-10-16). */
export const SPT_API_VERSION = "2026-09-30.preview";

export function tokenFromStripe(t: Obj): TokenInfo {
  const next = t.next_action as Obj | null | undefined;
  const sdk = (next?.use_stripe_sdk ?? t.use_stripe_sdk) as Obj | null | undefined;
  const cap = (t.usage_details as Obj | undefined)?.amount_captured as Obj | undefined;
  const lim = (t.usage_limits ?? {}) as Obj;
  const status = t.status === "active" || t.status === "requires_action" ? t.status : "deactivated";
  return {
    id: String(t.id), status,
    hashedValue: status === "requires_action" && typeof sdk?.value === "string" ? sdk.value : null,
    amountCapturedMinor: num(cap?.value), capturedCurrency: typeof cap?.currency === "string" ? cap.currency.toUpperCase() : null,
    maxAmountMinor: num(lim.max_amount), currency: String(lim.currency ?? "").toUpperCase(), expiresAt: num(lim.expires_at),
    sellerProfile: ((t.seller_details as Obj | undefined)?.network_business_profile as string | undefined) ?? null,
    methodId: str(t.payment_method), customerId: str(t.customer),
    deactivatedReason: (t.deactivated_reason as string | null) ?? null,
  };
}

/** Stripe's decline messages are written for cardholders; keep only those (never raw error objects). */
function safeDeclineMessage(err: Obj): string {
  const m = typeof err.message === "string" ? err.message : "";
  if (m && m.length <= 200 && !/\d{12,}/.test(m)) return m;
  return typeof err.decline_code === "string" ? `Declined (${err.decline_code})` : "The payment could not be completed.";
}

export class StripeProcessor implements PaymentProcessor {
  readonly name = "stripe" as const;
  readonly testMode: boolean;
  private s: Stripe;
  constructor(secretKey: string, readonly publishableKey: string | null, private webhookSecret: string | null, opts: { timeoutMs?: number } = {}) {
    this.testMode = /^(sk|rk)_test_/.test(secretKey);
    this.s = new Stripe(secretKey, { maxNetworkRetries: 2, timeout: opts.timeoutMs ?? 20_000, appInfo: { name: "Vixi AI" } });
  }

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (e) { throw this.wrap(e); }
  }
  /** The same Stripe client for the billing adapter (billing-processor.ts). */
  stripeClient(): Stripe { return this.s; }
  private wrap(e: unknown): ProcessorError {
    const err = e as { type?: string; message?: string; raw?: Obj; payment_intent?: Obj };
    const pi = (err.raw?.payment_intent ?? err.payment_intent) as Obj | undefined;
    if (err.type === "StripeCardError") return new ProcessorError(safeDeclineMessage((err.raw ?? {}) as Obj), "card", pi ? intentFromStripe(pi) : undefined);
    if (err.type === "StripeInvalidRequestError") return new ProcessorError("The payment processor rejected the request.", "invalid", pi ? intentFromStripe(pi) : undefined);
    if (err.type === "StripeConnectionError" || err.type === "StripeAPIError" || err.type === "StripeRateLimitError") return new ProcessorError("The payment processor is unreachable. Try again shortly.", "network");
    return new ProcessorError("The payment processor returned an error.", "other");
  }

  async createCustomer(user: { id: string; email: string; name: string }) {
    const c = await this.call(() => this.s.customers.create({ email: user.email, name: user.name, metadata: { user_id: user.id } }, { idempotencyKey: `customer:${user.id}` }));
    return c.id;
  }

  async anonymizeCustomer(customerId: string) {
    try {
      await this.s.customers.update(customerId, { email: "", name: "", description: "", phone: "", address: "", shipping: "" });
    } catch (e) {
      const err = e as { type?: string; code?: string };
      if (err.type === "StripeInvalidRequestError" && err.code === "resource_missing") return; // already gone
      throw this.wrap(e);
    }
  }

  async createSetupIntent(customerId: string, userId: string, surface: "web" | "mobile", apiVersion?: string, usage: "on_session" | "off_session" = "on_session") {
    const si = await this.call(() => this.s.setupIntents.create({
      customer: customerId, usage, allowed_payment_method_types: ["card"], metadata: { user_id: userId, surface },
    }));
    let ephemeralKey: string | undefined;
    if (surface === "mobile") {
      const k = await this.call(() => this.s.ephemeralKeys.create({ customer: customerId }, { apiVersion: apiVersion ?? "2020-08-27" }));
      ephemeralKey = k.secret ?? undefined;
    }
    return { id: si.id, clientSecret: si.client_secret!, ephemeralKey };
  }

  async retrieveSetupIntent(id: string): Promise<SetupIntentInfo> {
    const si = await this.call(() => this.s.setupIntents.retrieve(id)) as unknown as Obj;
    return { id: si.id as string, customerId: str(si.customer), status: String(si.status), methodId: str(si.payment_method), userId: ((si.metadata as Obj | undefined)?.user_id as string) ?? null };
  }

  async retrieveMethod(id: string): Promise<MethodInfo> {
    const pm = await this.call(() => this.s.paymentMethods.retrieve(id)) as unknown as Obj;
    const card = pm.card as Obj | undefined;
    return {
      id: pm.id as string, customerId: str(pm.customer),
      brand: String(card?.display_brand ?? card?.brand ?? pm.type ?? "card"), last4: String(card?.last4 ?? "????"),
      expMonth: (card?.exp_month as number) ?? null, expYear: (card?.exp_year as number) ?? null,
      wallet: walletOf(card), fingerprint: (card?.fingerprint as string) ?? null,
    };
  }

  async detachMethod(id: string) {
    try { await this.s.paymentMethods.detach(id); } catch (e) {
      const err = e as { type?: string; code?: string };
      // Already detached is fine.
      if (!(err.type === "StripeInvalidRequestError")) throw this.wrap(e);
    }
  }

  async createIntent(p: CreateIntent): Promise<IntentInfo> {
    const pi = await this.call(() => this.s.paymentIntents.create({
      amount: p.amountMinor, currency: p.currency.toLowerCase(), customer: p.customerId, payment_method: p.methodId,
      allowed_payment_method_types: ["card"], capture_method: "manual", confirm: true, use_stripe_sdk: true,
      description: p.description.slice(0, 1000), metadata: p.metadata,
      ...(p.statementSuffix ? { statement_descriptor_suffix: p.statementSuffix } : {}),
      ...(p.receiptEmail ? { receipt_email: p.receiptEmail } : {}),
      expand: ["latest_charge.refunds"],
    }, { idempotencyKey: p.idempotencyKey }));
    return intentFromStripe(pi as unknown as Obj);
  }

  async retrieveIntent(id: string) {
    const pi = await this.call(() => this.s.paymentIntents.retrieve(id, { expand: ["latest_charge.refunds"] }));
    return intentFromStripe(pi as unknown as Obj);
  }

  async findIntentByPayment(paymentId: string) {
    if (!/^[0-9a-f-]{36}$/.test(paymentId)) return null;
    const r = await this.call(() => this.s.paymentIntents.search({ query: `metadata['payment_id']:'${paymentId}'`, limit: 1 }));
    const pi = r.data[0];
    return pi ? this.retrieveIntent(pi.id) : null;
  }

  async capture(id: string, amountMinor: number, idempotencyKey: string) {
    const pi = await this.call(() => this.s.paymentIntents.capture(id, { amount_to_capture: amountMinor, expand: ["latest_charge.refunds"] }, { idempotencyKey }));
    return intentFromStripe(pi as unknown as Obj);
  }

  async cancel(id: string, idempotencyKey: string) {
    const pi = await this.call(() => this.s.paymentIntents.cancel(id, { expand: ["latest_charge.refunds"] }, { idempotencyKey }));
    return intentFromStripe(pi as unknown as Obj);
  }

  async refund(intentId: string, amountMinor: number, idempotencyKey: string, metadata: Record<string, string>) {
    const r = await this.call(() => this.s.refunds.create({ payment_intent: intentId, amount: amountMinor, metadata }, { idempotencyKey }));
    return { id: r.id, amountMinor: r.amount, status: String(r.status) };
  }

  // Shared Payment Tokens: preview resource without typed SDK methods, so raw requests with the preview version.
  private spt(method: "GET" | "POST", path: string, params?: Record<string, unknown>, idempotencyKey?: string): Promise<Obj> {
    return this.call(() => this.s.rawRequest(method, `/v1/shared_payment/issued_tokens${path}`, params, {
      apiVersion: SPT_API_VERSION, ...(idempotencyKey ? { idempotencyKey } : {}),
    }) as Promise<Obj>);
  }

  async issueToken(p: IssueToken): Promise<TokenInfo> {
    try {
      return tokenFromStripe(await this.spt("POST", "", {
        payment_method: p.methodId, customer: p.customerId,
        seller_details: { network_business_profile: p.sellerProfile },
        usage_limits: { currency: p.currency.toLowerCase(), max_amount: p.amountMinor, expires_at: p.expiresAt },
      }, p.idempotencyKey));
    } catch (e) {
      // Stripe: "The network_id … is not a valid network ID for shared payment tokens."
      if (e instanceof ProcessorError && e.kind === "invalid") throw new ProcessorError("This merchant's card network profile wasn't accepted by Stripe.", "invalid");
      throw e;
    }
  }

  async retrieveToken(id: string) {
    if (!/^spt_[A-Za-z0-9]+$/.test(id)) throw new ProcessorError("Unknown payment token", "invalid");
    return tokenFromStripe(await this.spt("GET", `/${id}`));
  }

  async revokeToken(id: string) {
    if (!/^spt_[A-Za-z0-9]+$/.test(id)) throw new ProcessorError("Unknown payment token", "invalid");
    return tokenFromStripe(await this.spt("POST", `/${id}/revoke`, {}, `spt:${id}:revoke`));
  }

  parseWebhook(raw: Buffer, signature: string | undefined): ProcessorEvent {
    if (!this.webhookSecret) throw new ProcessorError("Webhook secret not configured", "invalid");
    if (!signature) throw new ProcessorError("Missing signature", "invalid");
    // Stripe's SDK bounds only the past; a timestamp from the future is as invalid as a stale one.
    const ts = Number(/(?:^|,)t=(\d+)/.exec(signature)?.[1]);
    if (!ts || ts - Date.now() / 1000 > WEBHOOK_TOLERANCE_S) throw new ProcessorError("Bad signature", "invalid");
    const ev = this.s.webhooks.constructEvent(raw, signature, this.webhookSecret, WEBHOOK_TOLERANCE_S) as unknown as Obj;
    const obj = ((ev.data as Obj | undefined)?.object ?? {}) as Obj;
    return {
      id: ev.id as string, type: ev.type as string, objectId: (obj.id as string) ?? null, objectType: (obj.object as string) ?? null,
      customerId: str(obj.customer), metadata: (obj.metadata as Record<string, string>) ?? {},
    };
  }

  /** Test helper: a valid Stripe-Signature header for `payload` (used by tests and the staging webhook probe). */
  static signPayload(payload: string, secret: string, timestamp = Math.floor(Date.now() / 1000)): string {
    const sig = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
    return `t=${timestamp},v1=${sig}`;
  }
}

// ---------------------------------------------------------------- Fake (tests, mocks, local dev)

export type FakeCard = "visa" | "visa_3ds" | "declined";
const FAKE_CARDS: Record<FakeCard, { brand: string; last4: string }> = {
  visa: { brand: "visa", last4: "4242" }, visa_3ds: { brand: "visa", last4: "3184" }, declined: { brand: "visa", last4: "0002" },
};

interface FakeIntent extends IntentInfo { card: FakeCard; idem: Set<string> }

/** Deterministic in-memory processor with the same state machine as Stripe for the paths we use. */
export class FakeProcessor implements PaymentProcessor {
  readonly name = "fake" as const;
  readonly publishableKey = null;
  readonly testMode = true;
  customers = new Map<string, { userId: string }>();
  setupIntents = new Map<string, { customerId: string; userId: string; status: string; methodId: string | null }>();
  methods = new Map<string, MethodInfo & { card: FakeCard; detached: boolean }>();
  intents = new Map<string, FakeIntent>();
  private idem = new Map<string, string>();
  /** Inject failures: next call of this op throws a network error. */
  failNext = new Set<"createIntent" | "capture" | "cancel" | "refund" | "retrieveIntent">();
  calls: string[] = [];
  /** Each saved card gets its own fingerprint (otherwise all fake cards of one kind are "the same card"). */
  uniqueFingerprints = false;
  constructor(private webhookSecret = "whsec_fake_test_secret") {}

  private id(prefix: string) { return `${prefix}_${randomBytes(8).toString("hex")}`; }
  private maybeFail(op: "createIntent" | "capture" | "cancel" | "refund" | "retrieveIntent") {
    this.calls.push(op);
    if (this.failNext.delete(op)) throw new ProcessorError("The payment processor is unreachable. Try again shortly.", "network");
  }

  async createCustomer(user: { id: string }) {
    const key = `customer:${user.id}`;
    const hit = this.idem.get(key);
    if (hit) return hit;
    const id = this.id("cus"); this.customers.set(id, { userId: user.id }); this.idem.set(key, id); return id;
  }
  /** Customer ids whose personal details were blanked (account deletion). */
  anonymized = new Set<string>();
  async anonymizeCustomer(customerId: string) { this.anonymized.add(customerId); }
  async createSetupIntent(customerId: string, userId: string, surface: "web" | "mobile") {
    const id = this.id("fake_seti");
    this.setupIntents.set(id, { customerId, userId, status: "requires_payment_method", methodId: null });
    return { id, clientSecret: `${id}_secret_${randomBytes(6).toString("hex")}`, ...(surface === "mobile" ? { ephemeralKey: `ek_fake_${randomBytes(6).toString("hex")}` } : {}) };
  }
  /** Fake-mode equivalent of the user completing the hosted card form. */
  completeSetup(setupIntentId: string, card: FakeCard) {
    const si = this.setupIntents.get(setupIntentId);
    if (!si) throw new ProcessorError("Unknown setup", "invalid");
    if (si.status === "succeeded") return si.methodId!;
    const pmId = this.id("pm");
    const c = FAKE_CARDS[card];
    this.methods.set(pmId, { id: pmId, customerId: si.customerId, brand: c.brand, last4: c.last4, expMonth: 12, expYear: 2034, wallet: null, fingerprint: this.uniqueFingerprints ? `fp_${card}_${randomBytes(4).toString("hex")}` : `fp_${card}`, card, detached: false });
    si.status = "succeeded"; si.methodId = pmId;
    return pmId;
  }
  async retrieveSetupIntent(id: string) {
    const si = this.setupIntents.get(id);
    if (!si) throw new ProcessorError("Unknown setup intent", "invalid");
    return { id, customerId: si.customerId, status: si.status, methodId: si.methodId, userId: si.userId };
  }
  async retrieveMethod(id: string) {
    const m = this.methods.get(id);
    if (!m) throw new ProcessorError("Unknown payment method", "invalid");
    const { card: _c, detached, ...info } = m;
    return { ...info, customerId: detached ? null : info.customerId };
  }
  async detachMethod(id: string) { const m = this.methods.get(id); if (m) m.detached = true; }

  async createIntent(p: CreateIntent) {
    this.maybeFail("createIntent");
    const hit = this.idem.get(p.idempotencyKey);
    if (hit) return this.snapshot(this.intents.get(hit)!);
    const m = this.methods.get(p.methodId);
    if (!m || m.detached || m.customerId !== p.customerId) throw new ProcessorError("The payment processor rejected the request.", "invalid");
    const id = this.id("pi");
    const base: FakeIntent = {
      id, status: "requires_capture", amountMinor: p.amountMinor, currency: p.currency.toUpperCase(), customerId: p.customerId, methodId: p.methodId,
      amountCapturableMinor: p.amountMinor, amountReceivedMinor: 0, amountRefundedMinor: 0, clientSecret: `${id}_secret_fake`, lastError: null,
      receiptUrl: null, refunds: [], metadata: { ...p.metadata }, cancellationReason: null, card: m.card, idem: new Set(),
    };
    if (m.card === "visa_3ds") { base.status = "requires_action"; base.amountCapturableMinor = 0; }
    this.intents.set(id, base); this.idem.set(p.idempotencyKey, id);
    if (m.card === "declined") {
      base.status = "requires_payment_method"; base.amountCapturableMinor = 0; base.lastError = "Your card was declined.";
      throw new ProcessorError("Your card was declined.", "card", this.snapshot(base));
    }
    return this.snapshot(base);
  }
  /** Fake-mode equivalent of the user finishing (or failing) 3-D Secure in Stripe.js. */
  complete3ds(intentId: string, ok: boolean) {
    const pi = this.intents.get(intentId);
    if (!pi || pi.status !== "requires_action") return;
    if (ok) { pi.status = "requires_capture"; pi.amountCapturableMinor = pi.amountMinor; }
    else { pi.status = "requires_payment_method"; pi.lastError = "We are unable to authenticate your payment method."; }
  }
  async retrieveIntent(id: string) {
    this.maybeFail("retrieveIntent");
    const pi = this.intents.get(id);
    if (!pi) throw new ProcessorError("Unknown payment intent", "invalid");
    return this.snapshot(pi);
  }
  async findIntentByPayment(paymentId: string) {
    for (const pi of this.intents.values()) if (pi.metadata.payment_id === paymentId) return this.snapshot(pi);
    return null;
  }
  async capture(id: string, amountMinor: number, key: string) {
    this.maybeFail("capture");
    const pi = this.intents.get(id)!;
    if (pi.idem.has(key)) return this.snapshot(pi);
    if (pi.status !== "requires_capture") throw new ProcessorError("This payment can't be captured.", "invalid", this.snapshot(pi));
    if (amountMinor > pi.amountCapturableMinor) throw new ProcessorError("Amount exceeds the authorization.", "invalid", this.snapshot(pi));
    pi.idem.add(key);
    pi.status = "succeeded"; pi.amountReceivedMinor = amountMinor; pi.amountCapturableMinor = 0;
    pi.receiptUrl = `https://pay.stripe.com/receipts/fake/${pi.id}`;
    return this.snapshot(pi);
  }
  async cancel(id: string, key: string) {
    this.maybeFail("cancel");
    const pi = this.intents.get(id)!;
    if (pi.idem.has(key) || pi.status === "canceled") return this.snapshot(pi);
    if (pi.status === "succeeded") throw new ProcessorError("This payment can't be canceled.", "invalid", this.snapshot(pi));
    pi.idem.add(key);
    pi.status = "canceled"; pi.amountCapturableMinor = 0; pi.cancellationReason = "requested_by_customer";
    return this.snapshot(pi);
  }
  async refund(intentId: string, amountMinor: number, key: string) {
    this.maybeFail("refund");
    const pi = this.intents.get(intentId)!;
    const hit = this.idem.get(key);
    if (hit) return pi.refunds.find((r) => r.id === hit)!;
    if (pi.status !== "succeeded" || amountMinor > pi.amountReceivedMinor - pi.amountRefundedMinor) throw new ProcessorError("Refund exceeds the captured amount.", "invalid");
    const r = { id: this.id("re"), amountMinor, status: "succeeded" };
    pi.refunds.push(r); pi.amountRefundedMinor += amountMinor; this.idem.set(key, r.id);
    return r;
  }
  // ---- Shared Payment Tokens (same shape/states as Stripe's preview API)
  tokens = new Map<string, TokenInfo & { card: FakeCard; idemKey: string }>();
  /** Clock for token expiry (tests point it at their mutable clock). */
  now: () => number = () => Date.now();
  failNextToken = new Set<"issueToken" | "retrieveToken" | "revokeToken">();
  private maybeFailToken(op: "issueToken" | "retrieveToken" | "revokeToken") {
    this.calls.push(op);
    if (this.failNextToken.delete(op)) throw new ProcessorError("The payment processor is unreachable. Try again shortly.", "network");
  }
  private tokenSnapshot(t: TokenInfo & { card: FakeCard; idemKey: string }): TokenInfo {
    if (t.status !== "deactivated" && t.expiresAt * 1000 <= this.now()) { t.status = "deactivated"; t.deactivatedReason = "expired"; t.hashedValue = null; }
    const { card: _c, idemKey: _k, ...info } = t;
    return { ...info };
  }
  async issueToken(p: IssueToken): Promise<TokenInfo> {
    this.maybeFailToken("issueToken");
    const hit = this.idem.get(p.idempotencyKey);
    if (hit) return this.tokenSnapshot(this.tokens.get(hit)!);
    const m = this.methods.get(p.methodId);
    if (!m || m.detached || m.customerId !== p.customerId) throw new ProcessorError("The payment processor rejected the request.", "invalid");
    if (!/^profile_(test_)?[A-Za-z0-9]{10,}$/.test(p.sellerProfile) || p.sellerProfile.includes("invalid")) {
      throw new ProcessorError("This merchant's card network profile wasn't accepted by Stripe.", "invalid");
    }
    if (m.card === "declined") throw new ProcessorError("Your card was declined.", "card");
    const id = this.id("spt");
    const t = {
      id, status: m.card === "visa_3ds" ? "requires_action" as const : "active" as const,
      hashedValue: m.card === "visa_3ds" ? `fake_hv_${randomBytes(6).toString("hex")}` : null,
      amountCapturedMinor: 0, capturedCurrency: p.currency.toUpperCase(), maxAmountMinor: p.amountMinor, currency: p.currency.toUpperCase(),
      expiresAt: p.expiresAt, sellerProfile: p.sellerProfile, methodId: p.methodId, customerId: p.customerId, deactivatedReason: null,
      card: m.card, idemKey: p.idempotencyKey,
    };
    this.tokens.set(id, t); this.idem.set(p.idempotencyKey, id);
    return this.tokenSnapshot(t);
  }
  async retrieveToken(id: string) {
    this.maybeFailToken("retrieveToken");
    const t = this.tokens.get(id);
    if (!t) throw new ProcessorError("Unknown payment token", "invalid");
    return this.tokenSnapshot(t);
  }
  async revokeToken(id: string) {
    this.maybeFailToken("revokeToken");
    const t = this.tokens.get(id);
    if (!t) throw new ProcessorError("Unknown payment token", "invalid");
    const s = this.tokenSnapshot(t);
    if (s.status !== "deactivated") { t.status = "deactivated"; t.deactivatedReason = "revoked"; t.hashedValue = null; }
    return this.tokenSnapshot(t);
  }
  /** Fake-mode equivalent of the user finishing (or failing) the card's authentication for a token. */
  completeToken3ds(id: string, ok: boolean) {
    const t = this.tokens.get(id);
    if (!t || t.status !== "requires_action") return;
    t.hashedValue = null;
    if (ok) t.status = "active"; else { t.status = "deactivated"; t.deactivatedReason = "authentication_failed"; }
  }
  /** Test helper: the seller charges `amountMinor` with the token (as Stripe would after the seller's PaymentIntent). */
  redeemToken(id: string, amountMinor: number) {
    const t = this.tokens.get(id);
    if (!t) throw new ProcessorError("Unknown payment token", "invalid");
    const s = this.tokenSnapshot(t);
    if (s.status !== "active") throw new ProcessorError("This token can't be used.", "invalid");
    if (amountMinor > t.maxAmountMinor - t.amountCapturedMinor) throw new ProcessorError("Amount exceeds the token's limit.", "invalid");
    t.amountCapturedMinor += amountMinor;
    t.status = "deactivated"; t.deactivatedReason = "consumed";
    return this.tokenSnapshot(t);
  }

  parseWebhook(raw: Buffer, signature: string | undefined): ProcessorEvent {
    if (!signature) throw new ProcessorError("Missing signature", "invalid");
    const parts =Object.fromEntries(signature.split(",").map((kv) => kv.split("=") as [string, string]));
    const t = Number(parts.t);
    const expected = createHmac("sha256", this.webhookSecret).update(`${t}.${raw.toString("utf8")}`).digest();
    const given = Buffer.from(parts.v1 ?? "", "hex");
    if (!t || Math.abs(Date.now() / 1000 - t) > WEBHOOK_TOLERANCE_S || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new ProcessorError("Bad signature", "invalid");
    }
    const ev = JSON.parse(raw.toString("utf8")) as Obj;
    const obj = ((ev.data as Obj | undefined)?.object ?? {}) as Obj;
    return { id: ev.id as string, type: ev.type as string, objectId: (obj.id as string) ?? null, objectType: (obj.object as string) ?? null, customerId: str(obj.customer), metadata: (obj.metadata as Record<string, string>) ?? {} };
  }
  private snapshot(pi: FakeIntent): IntentInfo {
    const { card: _c, idem: _i, ...info } = pi;
    return { ...info, metadata: { ...info.metadata }, refunds: info.refunds.map((r) => ({ ...r })) };
  }
}

export function makeProcessor(env: { PAYMENTS_PROCESSOR: "stripe" | "fake" | "none"; STRIPE_SECRET_KEY?: string; STRIPE_PUBLISHABLE_KEY?: string; STRIPE_WEBHOOK_SECRET?: string; STRIPE_LIVE_ENABLED: boolean },
  log: { error: (o: object, m: string) => void }): PaymentProcessor | null {
  if (env.PAYMENTS_PROCESSOR === "fake") return new FakeProcessor(env.STRIPE_WEBHOOK_SECRET ?? undefined);
  if (env.PAYMENTS_PROCESSOR !== "stripe") return null;
  const key = env.STRIPE_SECRET_KEY;
  if (!key) { log.error({}, "PAYMENTS_PROCESSOR=stripe but STRIPE_SECRET_KEY is missing; payments disabled"); return null; }
  const live = key.startsWith("sk_live_") || key.startsWith("rk_live_");
  if (live && !env.STRIPE_LIVE_ENABLED) { log.error({}, "Live Stripe key refused (STRIPE_LIVE_ENABLED is not set); payments disabled"); return null; }
  if (env.STRIPE_PUBLISHABLE_KEY && live !== env.STRIPE_PUBLISHABLE_KEY.startsWith("pk_live_")) {
    log.error({}, "Stripe secret and publishable keys are from different modes; payments disabled"); return null;
  }
  return new StripeProcessor(key, env.STRIPE_PUBLISHABLE_KEY ?? null, env.STRIPE_WEBHOOK_SECRET ?? null);
}

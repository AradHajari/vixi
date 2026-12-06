// Plans + billing for the mock backends (docs/BILLING.md "fake processor"). In-memory, same API shapes and rules as
// control: card-required 1-month trial (one per account and per card), upgrade now, downgrade/interval at period
// end, cancel/resume at period end, 3-D Secure via `fake3ds`, invoices, usage (tokens/requests only).
// Shared by packages/mock-api and apps/mobile/e2e/mock-server.ts, so it imports protocol by relative path (the mobile
// mock runs under Node's type stripping). Never use in production.
import { createHash } from "node:crypto";
import {
  alreadySubscribedMessage, classifyChange, effectivePlanOf, formatPlanPrice, freeBilling, manageFor, PAST_DUE_GRACE_DAYS, planDef, planPriceMinor, PLAN_RANK,
  STORE_PRODUCT_IDS, TRIAL_DAYS, upgradeMessage, hasFeature,
  type Billing, type BillingInterval, type BillingInvoice, type BillingSource, type GatedFeature, type PaidPlanId, type PlanId, type PlanSource,
  type SourceStatus, type SubscribeResult, type UsageDay,
} from "../../protocol/src/billing.ts";

export type MockCard = "visa" | "visa_3ds" | "declined";
export interface MockMethod { id: string; brand: string; last4: string; label: string; expMonth: number | null; expYear: number | null; isDefault: boolean; fakeCard: MockCard }

export class BillingError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;
  // No TS parameter properties: the mobile mock runs this file under Node's type stripping.
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) { super(message); this.status = status; this.code = code; this.details = details; }
}

/** An App Store / Google Play subscription in the mock (verify endpoints accept mock tokens, see billingRoute). */
export interface StoreSub { provider: "apple" | "google"; externalId: string; productId: string; plan: PaidPlanId; interval: BillingInterval; status: SourceStatus; expiresAt: number; cancelAtPeriodEnd: boolean }
const PRODUCTS: Record<string, { plan: PaidPlanId; interval: BillingInterval }> = Object.fromEntries(
  (["plus", "pro"] as const).flatMap((plan) => (["month", "year"] as const).map((interval) => [STORE_PRODUCT_IDS[plan][interval], { plan, interval }])),
);

interface Sub {
  id: string; plan: PaidPlanId; interval: BillingInterval; status: "trialing" | "active" | "past_due" | "canceled" | "incomplete";
  trialEnd: number | null; periodStart: number; periodEnd: number; cancelAtPeriodEnd: boolean; endedAt: number | null;
  methodId: string; scheduled: { plan: PaidPlanId; interval: BillingInterval } | null;
  /** The scheduled change a cancel dropped; resume brings it back. */
  resumeChange?: { plan: PaidPlanId; interval: BillingInterval } | null;
  /** First failed renewal (grace clock) and why the plan ended. */
  pastDueSince?: number | null; endReason?: "payment_failed" | "canceled" | null;
  pending: { kind: "setup" | "payment"; secret: string; apply?: () => void } | null;
}
interface UserBilling { subs: Sub[]; trialUsed: boolean; invoices: Array<BillingInvoice & { subId: string }>; complimentary: boolean; store: StoreSub[] }

export interface BillingDeps {
  now?: () => number;
  /** Hermes team accounts get Pro without a subscription (like control: role admin). */
  complimentary?: (userId: string) => boolean;
  methods: (userId: string) => MockMethod[];
  push: (userId: string, frame: { ch: string; kind: string; body?: unknown }) => void;
  /** Used for invoice links (`/__mock/invoice/<id>`). */
  apiUrl: () => string;
}

const DAY = 86_400_000;
const rid = (p: string) => `${p}_${Math.random().toString(16).slice(2, 14)}`;

export function createBilling(deps: BillingDeps) {
  const now = deps.now ?? (() => Date.now());
  const users = new Map<string, UserBilling>();
  /** Card fingerprints (= method ids here) that already had a trial, across accounts. */
  const trialCards = new Set<string>();
  const of = (userId: string) => {
    let u = users.get(userId);
    if (!u) { u = { subs: [], trialUsed: false, invoices: [], complimentary: deps.complimentary?.(userId) ?? false, store: [] }; users.set(userId, u); }
    return u;
  };
  const current = (u: UserBilling) => u.subs.find((s) => s.status === "trialing" || s.status === "active" || s.status === "past_due") ?? null;
  const addPeriod = (from: number, interval: BillingInterval) => {
    const d = new Date(from);
    if (interval === "month") d.setUTCMonth(d.getUTCMonth() + 1); else d.setUTCFullYear(d.getUTCFullYear() + 1);
    return d.getTime();
  };
  const method = (userId: string, id?: string) => {
    const ms = deps.methods(userId);
    const m = id ? ms.find((x) => x.id === id) : ms.find((x) => x.isDefault) ?? ms[0];
    if (!m) throw id ? new BillingError(404, "not_found", "Payment method not found") : new BillingError(400, "card_required", "Add a card to start your plan. You won't be charged during the free trial.");
    return m;
  };
  const invoice = (userId: string, sub: Sub, amountMinor: number, paid: boolean) => {
    const id = rid("in");
    const inv = {
      id, subId: sub.id, number: `HRM-${String(of(userId).invoices.length + 1).padStart(4, "0")}`, status: paid ? "paid" as const : "open" as const,
      amountMinor, currency: "CAD", date: new Date(now()).toISOString(),
      hostedUrl: `${deps.apiUrl()}/__mock/invoice/${id}`, pdfUrl: `${deps.apiUrl()}/__mock/invoice/${id}?pdf=1`,
    };
    of(userId).invoices.unshift(inv);
    return inv;
  };
  const charges = (userId: string, sub: Sub) => method(userId, sub.methodId).fakeCard;

  type MockSource = PlanSource & { view: BillingSource; store?: StoreSub };
  /** Entitled sources (website plan + store plans), like control's entitlement(). */
  function sourcesOf(userId: string): MockSource[] {
    const u = of(userId);
    const t = now();
    const out: MockSource[] = [];
    const sub = current(u);
    if (sub) {
      const status: SourceStatus = sub.status === "past_due" ? "grace" : sub.status === "trialing" ? "trialing" : sub.cancelAtPeriodEnd ? "canceled" : "active";
      out.push({
        provider: "stripe", plan: sub.plan, status: sub.status === "past_due" ? "grace" : "active", expiresAt: null,
        view: { provider: "stripe", plan: sub.plan, interval: sub.interval, status, renewsAt: sub.cancelAtPeriodEnd ? null : new Date(sub.periodEnd).toISOString(), expiresAt: new Date(sub.periodEnd).toISOString(), cancelAtPeriodEnd: sub.cancelAtPeriodEnd, sandbox: true, manage: manageFor("stripe") },
      });
    }
    for (const s of u.store) {
      const src: MockSource = {
        provider: s.provider, plan: s.plan, status: s.status, expiresAt: s.expiresAt, store: s,
        view: { provider: s.provider, plan: s.plan, interval: s.interval, status: s.status, renewsAt: s.status === "active" || s.status === "trialing" ? new Date(s.expiresAt).toISOString() : null, expiresAt: new Date(s.expiresAt).toISOString(), cancelAtPeriodEnd: s.cancelAtPeriodEnd, sandbox: true, manage: manageFor(s.provider, s.productId, "dev.tavix.app") },
      };
      out.push(src);
    }
    return out.filter((s) => effectivePlanOf([s], t).plan !== "free");
  }

  function view(userId: string): Billing {
    const b = viewInner(userId);
    const srcs = sourcesOf(userId);
    const win = effectivePlanOf(srcs, now()).source;
    if (win?.store) {
      const s = win.store;
      return {
        ...freeBilling(!of(userId).trialUsed), plan: s.plan, status: s.status === "trialing" ? "trialing" : s.status === "grace" ? "past_due" : "active",
        interval: s.interval, trialEndsAt: s.status === "trialing" ? new Date(s.expiresAt).toISOString() : null, currentPeriodEnd: new Date(s.expiresAt).toISOString(),
        cancelAtPeriodEnd: s.cancelAtPeriodEnd, sources: srcs.map((x) => x.view),
      };
    }
    return { ...b, sources: srcs.map((x) => x.view) };
  }
  function storeSource(userId: string) { return sourcesOf(userId).find((s) => s.provider !== "stripe") ?? null; }

  function viewInner(userId: string): Billing {
    const u = of(userId);
    const sub = current(u);
    if (!sub) {
      if (u.complimentary) return { ...freeBilling(!u.trialUsed), plan: "pro", status: "active", complimentary: true };
      const last = u.subs[0];
      if (last && last.status === "canceled" && last.endedAt) return { ...freeBilling(!u.trialUsed), status: "canceled", endedAt: new Date(last.endedAt).toISOString(), endedReason: last.endReason ?? "canceled" };
      return freeBilling(!u.trialUsed);
    }
    const m = deps.methods(userId).find((x) => x.id === sub.methodId);
    const next = sub.scheduled ?? { plan: sub.plan, interval: sub.interval };
    return {
      plan: sub.plan, status: sub.status === "trialing" ? "trialing" : sub.status === "past_due" ? "past_due" : "active", interval: sub.interval,
      trialEndsAt: sub.status === "trialing" && sub.trialEnd ? new Date(sub.trialEnd).toISOString() : null,
      currentPeriodEnd: new Date(sub.periodEnd).toISOString(), cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      scheduledChange: sub.scheduled ? { ...sub.scheduled, at: new Date(sub.periodEnd).toISOString() } : null,
      paymentMethod: m ? { id: m.id, label: m.label, brand: m.brand, last4: m.last4, expMonth: m.expMonth, expYear: m.expYear } : null,
      trialEligible: !u.trialUsed,
      nextCharge: sub.cancelAtPeriodEnd ? null : { amountMinor: planPriceMinor(next.plan, next.interval), currency: "CAD", at: new Date(sub.periodEnd).toISOString() },
      endedAt: null, endedReason: null, complimentary: false, sources: [],
      pastDue: sub.status === "past_due" ? (() => {
        const since = sub.pastDueSince ?? now();
        return { since: new Date(since).toISOString(), retryAt: new Date(Math.max(now(), since) + DAY).toISOString(), endsAt: new Date(since + PAST_DUE_GRACE_DAYS * DAY).toISOString() };
      })() : null,
    };
  }
  const publish = (userId: string) => deps.push(userId, { ch: "events", kind: "billing", body: view(userId) });
  const result = (userId: string, sub?: Sub): SubscribeResult => {
    publish(userId);
    return { billing: view(userId), ...(sub?.pending ? { clientSecret: sub.pending.secret, intentType: sub.pending.kind } : {}) };
  };
  const plan = (userId: string): PlanId => {
    const p = effectivePlanOf(sourcesOf(userId), now()).plan;
    return p !== "free" ? p : of(userId).complimentary ? "pro" : "free";
  };
  const storeManaged = (userId: string) => {
    const s = storeSource(userId);
    if (s && !current(of(userId))) throw new BillingError(409, "store_managed", `Your Vixi AI ${planDef(s.plan).name} plan is billed through ${s.provider === "apple" ? "the App Store" : "Google Play"}. Manage it there.`, { source: s.view });
  };

  /** `POST /v1/billing/purchase-intent`. */
  function purchaseIntent(userId: string, b: Record<string, unknown>) {
    const provider = b.provider;
    if ((provider !== "stripe" && provider !== "apple" && provider !== "google") || (b.plan !== "plus" && b.plan !== "pro")) throw new BillingError(400, "invalid", "Choose a store and Plus or Pro.");
    const srcs = sourcesOf(userId);
    const other = srcs.find((s) => s.provider !== provider);
    if (other) throw new BillingError(409, "already_subscribed", alreadySubscribedMessage(other.view), { source: other.view });
    const same = srcs.find((s) => s.provider === provider);
    return { ok: true, appAccountToken: userId.toLowerCase(), obfuscatedAccountId: createHash("sha256").update(userId.toLowerCase()).digest("hex"), existing: same?.view ?? null };
  }
  /** Mock store purchase: Apple `signedTransaction` = "mock:<productId>" (or a real-looking JWS, treated as Plus monthly); Google any token. */
  function storePurchase(userId: string, provider: "apple" | "google", productId: string, externalId: string): Billing {
    const p = PRODUCTS[productId];
    if (!p) throw new BillingError(400, "invalid", "That product isn't a Vixi AI plan.");
    const u = of(userId);
    u.store = u.store.filter((s) => s.externalId !== externalId);
    const t = now();
    u.store.unshift({ provider, externalId, productId, plan: p.plan, interval: p.interval, status: "active", expiresAt: p.interval === "year" ? addPeriod(t, "year") : addPeriod(t, "month"), cancelAtPeriodEnd: false });
    publish(userId);
    return view(userId);
  }
  /** Mock-only: change a store subscription's state (cancel / grace / expire / refund). */
  function setStoreStatus(userId: string, status: SourceStatus) {
    const s = of(userId).store[0];
    if (s) { s.status = status; s.cancelAtPeriodEnd = status === "canceled"; if (status === "expired" || status === "refunded") s.expiresAt = Math.min(s.expiresAt, now()); }
    publish(userId);
    return view(userId);
  }

  function subscribe(userId: string, b: Record<string, unknown>): SubscribeResult {
    const p = b.plan, interval = b.interval;
    if ((p !== "plus" && p !== "pro") || (interval !== "month" && interval !== "year")) throw new BillingError(400, "invalid", "Choose Plus or Pro, monthly or yearly.");
    const u = of(userId);
    const cur = current(u);
    const store = storeSource(userId);
    if (store && !cur) throw new BillingError(409, "already_subscribed", alreadySubscribedMessage(store.view), { source: store.view });
    if (cur) throw new BillingError(409, "conflict", `You're already on Vixi AI ${planDef(cur.plan).name}. Change your plan instead.`);
    const m = method(userId, typeof b.paymentMethodId === "string" ? b.paymentMethodId : undefined);
    u.subs = u.subs.filter((s) => s.status !== "incomplete");
    const trial = !u.trialUsed && !trialCards.has(m.id);
    if (!trial && b.acceptNoTrial !== true) {
      throw new BillingError(409, "trial_unavailable", u.trialUsed
        ? `You've already had a free trial, so Vixi AI ${planDef(p).name} starts today at ${formatPlanPrice(planPriceMinor(p, interval))}/${interval}.`
        : `This card was already used for a Vixi AI free trial, so Vixi AI ${planDef(p).name} starts today at ${formatPlanPrice(planPriceMinor(p, interval))}/${interval}.`);
    }
    const t = now();
    const sub: Sub = {
      id: rid("sub"), plan: p, interval, status: trial ? "trialing" : "active", trialEnd: trial ? t + TRIAL_DAYS * DAY : null,
      periodStart: t, periodEnd: trial ? t + TRIAL_DAYS * DAY : addPeriod(t, interval), cancelAtPeriodEnd: false, endedAt: null,
      methodId: m.id, scheduled: null, pending: null,
    };
    if (trial) {
      u.trialUsed = true; trialCards.add(m.id);
      invoice(userId, sub, 0, true);
      if (m.fakeCard === "visa_3ds") sub.pending = { kind: "setup", secret: `fake_seti_${sub.id}_secret` };
    } else if (m.fakeCard === "declined") {
      throw new BillingError(402, "payment_failed", "Your card was declined. Your plan wasn't started.");
    } else if (m.fakeCard === "visa_3ds") {
      const inv = invoice(userId, sub, planPriceMinor(p, interval), false);
      sub.status = "incomplete";
      sub.pending = { kind: "payment", secret: `fake_pi_${inv.id}_secret`, apply: () => { sub.status = "active"; inv.status = "paid"; } };
    } else {
      invoice(userId, sub, planPriceMinor(p, interval), true);
    }
    u.subs.unshift(sub);
    return result(userId, sub);
  }

  function change(userId: string, b: Record<string, unknown>): SubscribeResult {
    const to = { plan: b.plan as PlanId, interval: b.interval as BillingInterval };
    if (!["free", "plus", "pro"].includes(to.plan) || !["month", "year"].includes(to.interval)) throw new BillingError(400, "invalid", "Choose a plan and billing period.");
    const u = of(userId);
    storeManaged(userId);
    if (u.complimentary && !current(u)) throw new BillingError(409, "conflict", "Your plan is provided by Vixi AI, so there is nothing to change.");
    const sub = current(u);
    if (!sub) throw new BillingError(409, "conflict", "Start a plan first.");
    const kind = classifyChange({ plan: sub.plan, interval: sub.interval }, to);
    if (kind === "cancel") { if (!sub.cancelAtPeriodEnd) { sub.cancelAtPeriodEnd = true; sub.resumeChange = sub.scheduled; sub.scheduled = null; } return result(userId); }
    if (kind === "none") { sub.scheduled = null; sub.resumeChange = null; sub.cancelAtPeriodEnd = false; return result(userId); }
    if (kind === "upgrade") {
      const apply = () => {
        if (to.interval !== sub.interval && sub.status !== "trialing") { sub.periodStart = now(); sub.periodEnd = addPeriod(now(), to.interval); }
        sub.plan = to.plan as PaidPlanId; sub.interval = to.interval; sub.scheduled = null; sub.cancelAtPeriodEnd = false;
      };
      if (sub.status === "trialing") { apply(); return result(userId); }
      const left = Math.max(0, sub.periodEnd - now()) / Math.max(1, sub.periodEnd - sub.periodStart);
      const due = Math.max(0, Math.round(planPriceMinor(to.plan, to.interval) - planPriceMinor(sub.plan, sub.interval) * left));
      const card = charges(userId, sub);
      if (card === "declined") throw new BillingError(402, "payment_failed", "Your card was declined.");
      const inv = invoice(userId, sub, due, card === "visa");
      if (card === "visa_3ds") { sub.pending = { kind: "payment", secret: `fake_pi_${inv.id}_secret`, apply: () => { apply(); inv.status = "paid"; } }; return result(userId, sub); }
      apply();
      return result(userId);
    }
    sub.scheduled = { plan: to.plan as PaidPlanId, interval: to.interval };
    sub.cancelAtPeriodEnd = false;
    return result(userId);
  }

  function cancel(userId: string): Billing {
    storeManaged(userId);
    const u = of(userId);
    if (u.complimentary && !current(u)) throw new BillingError(409, "conflict", "Your plan is provided by Vixi AI, so there is nothing to change.");
    const sub = current(u);
    if (sub && !sub.cancelAtPeriodEnd) { sub.cancelAtPeriodEnd = true; sub.resumeChange = sub.scheduled; sub.scheduled = null; }
    publish(userId);
    return view(userId);
  }
  function resume(userId: string): Billing {
    storeManaged(userId);
    const sub = current(of(userId));
    if (!sub) throw new BillingError(409, "conflict", "That plan already ended. Start a new one from Plans.");
    sub.cancelAtPeriodEnd = false;
    // Bring back the switch the cancel dropped (only a downgrade / interval change is ever scheduled).
    const back = sub.resumeChange;
    if (back) {
      const kind = classifyChange({ plan: sub.plan, interval: sub.interval }, back);
      if (kind !== "none" && kind !== "upgrade") sub.scheduled = back;
    }
    sub.resumeChange = null;
    publish(userId);
    return view(userId);
  }
  function setMethod(userId: string, b: Record<string, unknown>): Billing {
    const sub = current(of(userId));
    if (!sub) throw new BillingError(409, "conflict", "You don't have a paid plan to update.");
    const m = method(userId, String(b.paymentMethodId ?? ""));
    sub.methodId = m.id;
    if (sub.status === "past_due" && m.fakeCard === "visa") {
      sub.status = "active"; sub.pastDueSince = null;
      for (const i of of(userId).invoices) if (i.subId === sub.id && i.status === "open") i.status = "paid";
    }
    publish(userId);
    return view(userId);
  }
  function sync(userId: string, b: Record<string, unknown>): Billing {
    const u = of(userId);
    const sub = u.subs[0];
    if (sub?.pending) {
      if (b.fake3ds === "complete") { sub.pending.apply?.(); sub.pending = null; }
      else if (b.fake3ds === "fail") {
        if (sub.pending.kind === "payment" && sub.status === "incomplete") { sub.status = "canceled"; sub.endedAt = now(); }
        sub.pending = null;
      }
    }
    publish(userId);
    return view(userId);
  }
  const invoices = (userId: string): BillingInvoice[] => of(userId).invoices.map(({ subId: _s, ...i }) => i);
  const findInvoice = (id: string) => {
    for (const u of users.values()) { const i = u.invoices.find((x) => x.id === id); if (i) return i; }
    return null;
  };

  /** Mock-only: demo activity (deterministic per user) so the chart has something to show. */
  function usage(userId: string, days: number) {
    let seed = [...userId].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) % 1000) / 1000;
    const out: UsageDay[] = [];
    const t = now();
    for (let i = days - 1; i >= 0; i--) {
      const date = new Date(t - i * DAY).toISOString().slice(0, 10);
      const active = rnd() > 0.35;
      const requests = active ? Math.round(5 + rnd() * 60) : 0;
      out.push({
        date, requests, inputTokens: requests * Math.round(800 + rnd() * 1200), outputTokens: requests * Math.round(200 + rnd() * 500),
        cacheReadTokens: requests * Math.round(6000 + rnd() * 20000), cacheWriteTokens: requests * Math.round(300 + rnd() * 1500),
      });
    }
    const totals = out.reduce((a, d) => ({
      inputTokens: a.inputTokens + d.inputTokens, outputTokens: a.outputTokens + d.outputTokens, cacheReadTokens: a.cacheReadTokens + d.cacheReadTokens,
      cacheWriteTokens: a.cacheWriteTokens + d.cacheWriteTokens, requests: a.requests + d.requests,
    }), { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0 });
    return { days: out, totals };
  }

  /** Mock-only clock jump for a user's plan: runs trial end / renewals / scheduled changes / period end. */
  function advance(userId: string, ms: number) {
    const u = of(userId);
    const sub = current(u);
    if (!sub) return view(userId);
    const target = now() + ms;
    // Jump the subscription's own times back by `ms` instead of moving the real clock.
    sub.periodStart -= ms; sub.periodEnd -= ms; if (sub.trialEnd) sub.trialEnd -= ms;
    while (current(u) === sub && sub.periodEnd <= now()) {
      if (sub.cancelAtPeriodEnd) { sub.status = "canceled"; sub.endedAt = sub.periodEnd; break; }
      if (sub.scheduled) { sub.plan = sub.scheduled.plan; sub.interval = sub.scheduled.interval; sub.scheduled = null; }
      const card = charges(userId, sub);
      const start = sub.periodEnd;
      sub.periodStart = start; sub.periodEnd = addPeriod(start, sub.interval); sub.trialEnd = null;
      if (card === "declined") { sub.status = "past_due"; sub.pastDueSince = now(); invoice(userId, sub, planPriceMinor(sub.plan, sub.interval), false); break; }
      sub.status = "active"; invoice(userId, sub, planPriceMinor(sub.plan, sub.interval), true);
    }
    void target;
    publish(userId);
    return view(userId);
  }
  /** Mock-only: end a past-due plan as if every retry failed (the open renewal is voided, like control does). */
  function lapse(userId: string) {
    const u = of(userId);
    const sub = current(u);
    if (sub) {
      sub.status = "canceled"; sub.endedAt = now(); sub.endReason = "payment_failed";
      for (const i of u.invoices) if (i.subId === sub.id && i.status === "open") i.status = "void";
    }
    publish(userId);
    return view(userId);
  }
  function setComplimentary(userId: string, on: boolean) { of(userId).complimentary = on; publish(userId); return view(userId); }

  /** 403 upgrade_required unless the user's plan includes the feature. */
  function requireFeature(userId: string, f: GatedFeature) {
    if (!hasFeature(plan(userId), f)) throw new BillingError(403, "upgrade_required", upgradeMessage(f));
  }

  return {
    view, subscribe, change, cancel, resume, setMethod, sync, invoices, findInvoice, usage, advance, lapse, setComplimentary,
    purchaseIntent, storePurchase, setStoreStatus, storeSource,
    plan, requireFeature, rank: (userId: string) => PLAN_RANK[plan(userId)], reset: () => { users.clear(); trialCards.clear(); },
  };
}
export type MockBilling = ReturnType<typeof createBilling>;

/** Routes /v1/billing* for a mock server. Returns undefined when the path isn't a billing route. */
export function billingRoute(b: MockBilling, userId: string, method: string, path: string, body: Record<string, unknown>, query: URLSearchParams):
  { status: number; body: unknown } | undefined {
  const ok = (v: unknown) => ({ status: 200, body: v });
  if (method === "GET" && path === "/v1/billing") return ok(b.view(userId));
  if (method === "POST" && path === "/v1/billing/subscribe") return ok(b.subscribe(userId, body));
  if (method === "POST" && path === "/v1/billing/change") return ok(b.change(userId, body));
  if (method === "POST" && path === "/v1/billing/cancel") return ok(b.cancel(userId));
  if (method === "POST" && path === "/v1/billing/resume") return ok(b.resume(userId));
  if (method === "PUT" && path === "/v1/billing/payment-method") return ok(b.setMethod(userId, body));
  if (method === "POST" && path === "/v1/billing/sync") return ok(b.sync(userId, body));
  if (method === "GET" && path === "/v1/billing/invoices") return ok(b.invoices(userId));
  if (method === "POST" && path === "/v1/billing/portal") {
    const s = b.storeSource(userId);
    if (s && !b.view(userId).sources.some((x) => x.provider === "stripe")) return ok({ url: s.view.manage.url, kind: s.view.manage.kind });
    return ok({ url: "https://billing.stripe.com/p/session/test_mock", kind: "stripe_portal" });
  }
  if (method === "POST" && path === "/v1/billing/purchase-intent") return ok(b.purchaseIntent(userId, body));
  if (method === "POST" && path === "/v1/billing/apple/verify") {
    const jws = String(body.signedTransaction ?? "");
    if (jws.length < 6) throw new BillingError(400, "invalid", "We couldn't verify this App Store purchase.");
    // Mobile fake store: "fake-jws.<productId>.<tx>.<appAccountToken>"; tests: "mock:<productId>"; anything else = Plus monthly.
    const fake = jws.startsWith("fake-jws.") ? jws.split(".") : null;
    if (fake && fake[3] && fake[3].toLowerCase() !== userId.toLowerCase()) throw new BillingError(403, "forbidden", "This App Store purchase was made from a different Vixi AI account.");
    const productId = fake ? fake[1]! : jws.startsWith("mock:") ? jws.slice(5) : STORE_PRODUCT_IDS.plus.month;
    return ok(b.storePurchase(userId, "apple", productId, `apple_${fake?.[2] ?? productId}`));
  }
  if (method === "POST" && path === "/v1/billing/google/verify") {
    const token = String(body.purchaseToken ?? "");
    if (token.length < 10) throw new BillingError(400, "invalid", "We couldn't find that Google Play purchase.");
    return ok(b.storePurchase(userId, "google", String(body.productId ?? ""), token));
  }
  if (method === "GET" && path === "/v1/billing/usage") return ok(b.usage(userId, Math.min(90, Math.max(1, Number(query.get("days") ?? 30) || 30))));
  return undefined;
}

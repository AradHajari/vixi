// Payments (docs/PAYMENTS.md, v3 "Payment routes"): payment requests proposed by the instance with the routes that
// work for the merchant (network token → merchant API → merchant account), approved by the user with a passkey or a
// biometric-bound device key over a hash of the whole request incl. the chosen route, then completed by the merchant:
// Stripe Shared Payment Token used by the seller, a Duffel order verified with the user's Duffel token, or the
// instance's report of an order in the user's own merchant account. Hermes' own Stripe account never charges for
// purchases any more; pre-v3 rows (route null, a PaymentIntent on our account) keep their refund/sync/cleanup paths.
// Money is integer minor units. Every transition is audited and published to the user's devices.
import {
  COMMITTED_STATUSES, PAYMENT_SIG_SKEW_S, ROUTE_NAMES, PAYMENT_TTL_MS, PaymentItem, ProposePayment, ROUTE_PROPOSE_KEY, TERMINAL_STATUSES,
  canonicalJson, formatMoney, fromMinor, limitMinor, limitState, orderRoutes, paymentApprovalString, paymentChallenge, paymentHash, toMinor,
  type CompletePayment, type DuffelOfferSummary, type DuffelPassenger, type DuffelSlice, type InstancePayment, type LimitRaise, type MerchantApiParams,
  type OverLimit, type Payment, type PaymentProof, type PaymentRoute, type PaymentStatus, type RouteKind, type Settings,
} from "@hermes/protocol";
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Ctx } from "../context";
import { alerts, chatSessions, connections, ledger, mandates, paymentCustomers, paymentMethods } from "../db/schema";
import { HttpError, conflict, forbidden, invalid, notConfigured, notFound } from "../lib/errors";
import { writeAudit } from "./audit";
import { convertForCap } from "./fx";
import { notifyUser } from "./notify";
import { verifyPaymentKeySignature, verifyPaymentPasskey } from "./passkeys";
import { FakeProcessor, ProcessorError, type IntentInfo, type PaymentProcessor, type TokenInfo } from "./processor";
import { CAP_MAX, getSettings, raiseLimits } from "./settings";

type Row = typeof mandates.$inferSelect;
type MethodRow = typeof paymentMethods.$inferSelect;

/** `details` is the payment's limit state, so clients word the error themselves (localized) from numbers. */
const overCap = (state: OverLimit) => new HttpError(403, "over_cap", overLimitMessage(state), { ...state });
const overMandate = () => new HttpError(403, "over_mandate", "The final price is higher than what the user approved. Cancel this payment and request a new one.");
const notVerified = (m: string) => new HttpError(422, "not_verified", m);

import { checkDuffelOffer, DUFFEL_API, DUFFEL_UNAVAILABLE, duffelBound, duffelConnection, verifyDuffelOrder as verifyDuffelOrderImpl } from "./payments-duffel";
export { DUFFEL_API };

export function processorOrThrow(ctx: Ctx): PaymentProcessor {
  if (!ctx.processor) throw notConfigured("Payments aren't set up on this server yet.");
  return ctx.processor;
}

// ------------------------------------------------------------------ DTOs

function summary(m: MethodRow | undefined) {
  return m ? { brand: m.brand, last4: m.last4, wallet: m.wallet ?? null } : null;
}

const routesOf = (r: Row) => (r.routes as PaymentRoute[] | null) ?? [];
const REFUNDABLE: PaymentStatus[] = ["succeeded", "partially_refunded"];

export function paymentDto(r: Row, method?: MethodRow, opts: { clientSecret?: string | null; hashedValue?: string | null } = {}): Payment {
  const action = r.status !== "requires_action" ? null
    : opts.hashedValue ? { type: "use_stripe_sdk" as const, hashedValue: opts.hashedValue }
    : opts.clientSecret ? { type: "use_stripe_sdk" as const, clientSecret: opts.clientSecret } : null;
  return {
    id: r.id, sessionId: r.sessionId, toolCallId: r.toolCallId,
    merchant: { name: r.merchant, domain: r.merchantDomain }, purpose: r.purpose,
    amountMinor: r.amountMinor, currency: r.currency, items: (r.items as PaymentItem[]) ?? [],
    paymentMethodId: r.paymentMethodId, routes: routesOf(r), route: r.route ?? null, reference: r.routeReference,
    verifiedBy: r.verifiedBy ?? null, refundable: !r.route && !!r.processorPaymentId && REFUNDABLE.includes(r.status),
    expiresAt: r.expiresAt.toISOString(), status: r.status, newMerchant: r.newMerchant,
    cap: { currency: r.capCurrency, amountMinor: r.capAmountMinor, fxRate: r.fxRate },
    amountCapturedMinor: r.amountCapturedMinor, amountRefundedMinor: r.amountRefundedMinor,
    method: summary(method), receiptUrl: r.receiptUrl, failureReason: r.failureReason,
    nextAction: action,
    approvedAt: r.signedAt?.toISOString() ?? null, approvedVia: r.approvedVia ?? null,
    createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
  };
}

/** What the instance (and so, filtered again by the plugin, the model) may see. */
export function instanceDto(p: Payment, credential?: InstancePayment["credential"]): InstancePayment {
  const { nextAction: _n, paymentMethodId: _m, overLimit: _o, ...rest } = p;
  return credential ? { ...rest, credential } : rest;
}

async function methodsFor(ctx: Ctx, userId: string): Promise<Map<string, MethodRow>> {
  const rows = await ctx.db.select().from(paymentMethods).where(eq(paymentMethods.userId, userId));
  return new Map(rows.map((m) => [m.id, m]));
}

async function methodOf(ctx: Ctx, r: Row): Promise<MethodRow | undefined> {
  if (!r.paymentMethodId) return undefined;
  const [m] = await ctx.db.select().from(paymentMethods).where(eq(paymentMethods.id, r.paymentMethodId));
  return m;
}

async function dtoWithMethod(ctx: Ctx, r: Row, opts: { clientSecret?: string | null; hashedValue?: string | null } = {}): Promise<Payment> {
  return paymentDto(r, await methodOf(ctx, r), opts);
}

/** For a payment in requires_action, the 3DS handle comes live from the processor (never stored). */
async function userDto(ctx: Ctx, r: Row): Promise<Payment> {
  if (r.status === "requires_action" && ctx.processor) {
    if (r.tokenId) {
      const hv = await ctx.processor.retrieveToken(r.tokenId).then((t) => t.hashedValue, () => null);
      return dtoWithMethod(ctx, r, { hashedValue: hv });
    }
    if (r.processorPaymentId) {
      const secret = await ctx.processor.retrieveIntent(r.processorPaymentId).then((pi) => pi.clientSecret, () => null);
      return dtoWithMethod(ctx, r, { clientSecret: secret });
    }
  }
  const [p] = await withLimits(ctx, r.userId, [await dtoWithMethod(ctx, r)]);
  return p!;
}

// ------------------------------------------------------------------ spending limits

const monthStartOf = (now: number) => { const d = new Date(now); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)); };

/** A payment's limit state against settings `s` and this month's committed spend `used` (excluding the payment). */
function stateOf(capAmountMinor: number, capCurrency: string, s: Settings, used: number): OverLimit | null {
  const sc = s.currency.toUpperCase();
  return limitState(capAmountMinor, capCurrency, {
    perMinor: limitMinor(s.spendCapPerTxn, sc), monthlyMinor: limitMinor(s.spendCapMonthly, sc), currency: sc,
  }, used, limitMinor(CAP_MAX, sc));
}

/** Adds `overLimit` to proposed payments (user clients only): one settings read and one usage query for the batch.
 *  Proposed rows never count as committed, so one usage figure is right for all of them. */
async function withLimits(ctx: Ctx, userId: string, ps: Payment[]): Promise<Payment[]> {
  if (!ps.some((p) => p.status === "proposed")) return ps;
  const s = await getSettings(ctx.db, userId);
  const used = await monthCommitted(ctx.db, userId, monthStartOf(ctx.clock.now()), null);
  return ps.map((p) => (p.status === "proposed" ? { ...p, overLimit: stateOf(p.cap.amountMinor, p.cap.currency, s, used) } : p));
}

/** The approval-time check, inside the approval transaction (after the per-user lock). */
async function limitCheck(tx: Pick<Ctx["db"], "select">, userId: string, cur: Row, s: Settings, now: number): Promise<OverLimit | null> {
  const used = await monthCommitted(tx, userId, monthStartOf(now), cur.id);
  return stateOf(cur.capAmountMinor, cur.capCurrency, s, used);
}

const fmtCap = (m: number, cur: string) => `${fromMinor(m, cur)} ${cur}`;

/** English wording for the plugin/model and as the clients' fallback (they render `details` localized). */
function overLimitMessage(o: OverLimit): string {
  const fmt = (m: number) => fmtCap(m, o.currency);
  if (o.kind === "currency") return "Your spending limits now use a different currency than this request. Ask Vixi to request the payment again.";
  if (o.kind === "monthly") return `This would take you over your monthly limit of ${fmt(o.monthlyMinor)} (${fmt(o.monthUsedMinor)} used). You can raise it in Settings → Spending limits.`;
  if (o.kind === "both") return `This is above your per-purchase limit of ${fmt(o.perPurchaseMinor)} and would take you over your monthly limit of ${fmt(o.monthlyMinor)}. You can raise them in Settings → Spending limits.`;
  return `This is above your per-purchase limit of ${fmt(o.perPurchaseMinor)}. You can raise it in Settings → Spending limits.`;
}

/** Why a declined over-limit payment was declined, for the model (passed on as the tool's `reason`). */
function declinedOverLimit(o: OverLimit): string | null {
  const fmt = (m: number) => fmtCap(m, o.currency);
  if (o.kind === "per_purchase" || o.kind === "both") return `Declined: it is above the user's per-purchase limit of ${fmt(o.perPurchaseMinor)}.`;
  if (o.kind === "monthly") return `Declined: it would take the user over their monthly limit of ${fmt(o.monthlyMinor)} (${fmt(o.monthUsedMinor)} used).`;
  return null;
}

async function publishRows(ctx: Ctx, userId: string, rows: Row[]) {
  const ps = await withLimits(ctx, userId, await Promise.all(rows.map((r) => dtoWithMethod(ctx, r))));
  await ctx.events.eventBatch(userId, ps.map((p) => ({ kind: "payment" as const, body: p })));
}

/** Re-publishes the user's open proposals with fresh `overLimit` (limits changed, or this month's usage moved). */
export async function republishOpen(ctx: Ctx, userId: string) {
  const rows = await ctx.db.select().from(mandates)
    .where(and(eq(mandates.userId, userId), eq(mandates.status, "proposed"), gte(mandates.expiresAt, new Date(ctx.clock.now()))))
    .orderBy(desc(mandates.createdAt)).limit(ctx.env.MAX_OPEN_PAYMENT_REQUESTS);
  if (rows.length) await publishRows(ctx, userId, rows);
}

async function publish(ctx: Ctx, r: Row) {
  // Devices get the user DTO minus the 3DS handle; they fetch it with GET /v1/payments/:id when needed.
  await publishRows(ctx, r.userId, [r]);
  // Any change to an approved/paid/ended payment may move this month's usage, so open proposals get fresh limits.
  if (r.status !== "proposed") await republishOpen(ctx, r.userId);
}

// ------------------------------------------------------------------ routes

const NO_PROCESSOR = "Card payments aren't set up on this server.";

async function buildRoutes(ctx: Ctx, userId: string, body: Omit<z.infer<typeof ProposePayment>, "auto">, order: readonly RouteKind[]): Promise<PaymentRoute[]> {
  const out: PaymentRoute[] = [];
  const rt = body.routes;
  if (rt.networkToken) {
    const [def] = ctx.processor ? await ctx.db.select().from(paymentMethods)
      .where(and(eq(paymentMethods.userId, userId), isNull(paymentMethods.removedAt), eq(paymentMethods.processor, ctx.processor.name)))
      .orderBy(desc(paymentMethods.isDefault), desc(paymentMethods.createdAt)).limit(1) : [];
    out.push({
      kind: "network_token", available: !!ctx.processor, reason: ctx.processor ? null : NO_PROCESSOR, label: ROUTE_NAMES.network_token.title,
      detail: def ? `${def.brand[0]!.toUpperCase()}${def.brand.slice(1)} ••${def.last4}` : null, params: rt.networkToken,
    });
  }
  if (rt.merchantApi) {
    const { reason, offer } = await checkDuffelOffer(ctx, userId, body);
    const params: MerchantApiParams = { provider: "duffel", reference: rt.merchantApi.reference, passengers: rt.merchantApi.passengers, offer };
    out.push({ kind: "merchant_api", available: !reason, reason, label: "Your Duffel balance", detail: "Flights via Duffel", params });
  }
  if (rt.merchantAccount) {
    const a = rt.merchantAccount;
    out.push({
      kind: "merchant_account", available: true, reason: null, label: `${a.account}’s own saved card on its site`,
      detail: a.savedMethod ?? null, params: { account: a.account, savedMethod: a.savedMethod ?? null },
    });
  }
  return orderRoutes(out, order);
}

/** Re-checks a route right before approval (a connection may have been removed since the proposal). */
async function routeUsable(ctx: Ctx, userId: string, kind: RouteKind): Promise<string | null> {
  if (kind === "network_token") return ctx.processor ? null : NO_PROCESSOR;
  if (kind === "merchant_api") return (await duffelConnection(ctx, userId)) ? null : DUFFEL_UNAVAILABLE;
  return null;
}

/** The approval hash for a stored payment (also used for the passkey challenge). */
export function rowHash(r: Row, userId: string, route: RouteKind, paymentMethodId: string | null): string {
  return paymentHash({
    id: r.id, merchant: { name: r.merchant, domain: r.merchantDomain }, purpose: r.purpose, amountMinor: r.amountMinor,
    currency: r.currency, items: (r.items as PaymentItem[]) ?? [], expiresAt: r.expiresAt.toISOString(), routes: routesOf(r),
  }, userId, route, paymentMethodId);
}

// ------------------------------------------------------------------ propose / read

export async function proposePayment(ctx: Ctx, userId: string, body: Omit<z.infer<typeof ProposePayment>, "auto">, actor: string, opts: { auto?: boolean } = {}): Promise<Payment & { auto?: { approved: boolean; reason: string | null } }> {
  const now = ctx.clock.now();
  const open = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(mandates)
    .where(and(eq(mandates.userId, userId), eq(mandates.status, "proposed"), gte(mandates.expiresAt, new Date(now))));
  if ((open[0]?.n ?? 0) >= ctx.env.MAX_OPEN_PAYMENT_REQUESTS) {
    throw new HttpError(429, "rate_limited", "Too many payment requests are waiting for approval. Ask the user to answer them first.");
  }
  const s = await getSettings(ctx.db, userId);
  const routes = await buildRoutes(ctx, userId, body, s.paymentRoutes);
  if (!routes.some((r) => r.available)) {
    throw new HttpError(409, "no_route", `None of the offered ways to pay is available: ${routes.map((r) => r.reason).filter(Boolean).join(" ")}`);
  }
  const capCurrency = s.currency.toUpperCase();
  const cap = await convertForCap(ctx, body.amountMinor, body.currency, capCurrency);
  const items = body.items.map((i) => ({ name: i.name, quantity: i.quantity, unitAmountMinor: i.unitAmountMinor }));
  const expiresAt = new Date(now + PAYMENT_TTL_MS);
  // Whole seconds so the ISO string the device hashes round-trips through Postgres exactly.
  expiresAt.setUTCMilliseconds(0);
  const merchantMatch = body.merchant.domain
    ? eq(mandates.merchantDomain, body.merchant.domain)
    : sql`lower(${mandates.merchant}) = ${body.merchant.name.toLowerCase()}`;
  const prior = await ctx.db.select({ id: mandates.id }).from(mandates)
    .where(and(eq(mandates.userId, userId), merchantMatch, inArray(mandates.status, ["succeeded", "partially_refunded", "refunded"]))).limit(1);
  const [r] = await ctx.db.insert(mandates).values({
    userId, sessionId: body.sessionId, toolCallId: body.toolCallId, merchant: body.merchant.name, merchantDomain: body.merchant.domain,
    purpose: body.purpose, amountMinor: body.amountMinor, currency: body.currency, items, expiresAt, newMerchant: prior.length === 0,
    capCurrency, capAmountMinor: cap.amountMinor, fxRate: cap.rate, processor: ctx.processor?.name ?? null, routes,
    createdAt: new Date(now), updatedAt: new Date(now),
  }).returning();
  await writeAudit(ctx.db, {
    userId, actor, action: "payment.propose", target: r!.id,
    meta: { merchant: r!.merchant, domain: r!.merchantDomain, amountMinor: r!.amountMinor, currency: r!.currency, routes: routes.map((x) => `${x.kind}${x.available ? "" : "(unavailable)"}`) },
  });
  // Owner rule (2026-11-22, overrides the 2026-11-09 Auto policy): every payment, in every mode including Auto, waits for the
  // user's own approval on their device (passkey / biometric / password). Nothing is approved here or by the agent. `opts.auto`
  // (an Auto chat asked) only changes the answer: the plugin shows the reason, and an older plugin that sent `auto: true`
  // simply waits like Manual does.
  await publish(ctx, r!);
  void notifyPaymentRequest(ctx, userId, r!);
  if (!opts.auto) return paymentDto(r!);
  return { ...(await dtoWithMethod(ctx, r!)), auto: { approved: false, reason: AUTO_NEVER_APPROVES } };
}

/** Why Auto mode does not pay on its own (shown to the user by the plugin, wording addressed to "the user" like control's other reasons). */
export const AUTO_NEVER_APPROVES = "Every payment needs the user's approval on their own device (Face ID, fingerprint or passkey), also in Auto mode, so the user approves this payment in the Vixi app.";

async function loadRow(ctx: Ctx, userId: string, id: string): Promise<Row> {
  const [r] = await ctx.db.select().from(mandates).where(and(eq(mandates.id, id), eq(mandates.userId, userId)));
  if (!r) throw notFound("Payment not found");
  return expireIfDue(ctx, r);
}

async function setRow(ctx: Ctx, r: Row, patch: Partial<Row>, from: PaymentStatus[]): Promise<Row | null> {
  const [u] = await ctx.db.update(mandates).set({ ...patch, updatedAt: new Date(ctx.clock.now()) })
    .where(and(eq(mandates.id, r.id), inArray(mandates.status, from))).returning();
  return u ?? null;
}

/** Revokes a payment's Shared Payment Token; best effort (already deactivated / unreachable is fine here). */
async function revokeToken(ctx: Ctx, r: Row, actor: string) {
  if (!r.tokenId || !ctx.processor) return;
  try {
    await ctx.processor.revokeToken(r.tokenId);
    await writeAudit(ctx.db, { userId: r.userId, actor, action: "payment.token_revoked", target: r.id });
  } catch (e) {
    ctx.log.warn({ payment: r.id, err: e instanceof ProcessorError ? e.message : String(e) }, "token revoke failed");
  }
}

/** Proposed past expiry → expired. requires_action 15 min after approval → cancel/revoke + expired. */
async function expireIfDue(ctx: Ctx, r: Row): Promise<Row> {
  const now = ctx.clock.now();
  if (r.status === "proposed" && r.expiresAt.getTime() <= now) {
    const u = await setRow(ctx, r, { status: "expired" }, ["proposed"]);
    if (u) { await writeAudit(ctx.db, { userId: r.userId, actor: "system", action: "payment.expire", target: r.id }); await publish(ctx, u); return u; }
  }
  if (r.status === "requires_action" && r.signedAt && r.signedAt.getTime() + PAYMENT_TTL_MS <= now) {
    if (r.tokenId) await revokeToken(ctx, r, "system");
    else if (r.processorPaymentId && ctx.processor) await ctx.processor.cancel(r.processorPaymentId, `pay:${r.id}:cancel`).catch(() => undefined);
    const u = await setRow(ctx, r, { status: "expired", failureReason: "Bank confirmation wasn't completed in time." }, ["requires_action"]);
    if (u) { await writeAudit(ctx.db, { userId: r.userId, actor: "system", action: "payment.expire", target: r.id }); await publish(ctx, u); return u; }
  }
  return r;
}

export async function getPayment(ctx: Ctx, userId: string, id: string): Promise<Payment> {
  return userDto(ctx, await loadRow(ctx, userId, id));
}

/** Instance view. The Shared Payment Token is included only while an approved network_token payment waits for the seller. */
export async function getInstancePayment(ctx: Ctx, userId: string, id: string, actor: string): Promise<InstancePayment> {
  let r = await loadRow(ctx, userId, id);
  // Hand out only a token Stripe still considers usable (it may have expired or been used meanwhile).
  if (r.route === "network_token" && r.status === "authorized" && r.tokenId) r = await refreshToken(ctx, r, "processor").catch(() => r);
  const p = await dtoWithMethod(ctx, r);
  if (r.route === "network_token" && r.status === "authorized" && r.tokenId) {
    await writeAudit(ctx.db, { userId, actor, action: "payment.credential_read", target: r.id });
    return instanceDto(p, { type: "shared_payment_token", id: r.tokenId });
  }
  return instanceDto(p);
}

export async function listPayments(ctx: Ctx, userId: string, opts: { status?: string; limit?: number } = {}): Promise<Payment[]> {
  const statuses = opts.status?.split(",").filter(Boolean) as PaymentStatus[] | undefined;
  const rows = await ctx.db.select().from(mandates)
    .where(and(eq(mandates.userId, userId), statuses?.length ? inArray(mandates.status, statuses) : undefined))
    .orderBy(desc(mandates.createdAt)).limit(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  const nowMs = ctx.clock.now();
  const expiredProposedIds = rows.filter((r) => r.status === "proposed" && r.expiresAt.getTime() <= nowMs).map((r) => r.id);
  const expiredMap = new Map<string, Row>();
  if (expiredProposedIds.length) {
    const updated = await ctx.db.update(mandates)
      .set({ status: "expired", updatedAt: new Date(nowMs) })
      .where(and(eq(mandates.userId, userId), eq(mandates.status, "proposed"), inArray(mandates.id, expiredProposedIds), lte(mandates.expiresAt, new Date(nowMs))))
      .returning();
    if (updated.length) {
      await Promise.all(updated.map((u) => writeAudit(ctx.db, { userId, actor: "system", action: "payment.expire", target: u.id })));
      await publishRows(ctx, userId, updated);
      await republishOpen(ctx, userId);
      for (const u of updated) expiredMap.set(u.id, u);
    }
  }
  const ms = await methodsFor(ctx, userId);
  const all: Payment[] = [];
  for (const r0 of rows) {
    const r = expiredMap.get(r0.id) ?? (r0.status === "requires_action" ? await expireIfDue(ctx, r0) : r0);
    all.push(paymentDto(r, r.paymentMethodId ? ms.get(r.paymentMethodId) : undefined));
  }
  const out = await withLimits(ctx, userId, all);
  if (statuses?.length) return out.filter((p) => statuses.includes(p.status));
  return out;
}

// ------------------------------------------------------------------ approval

/** Cap-currency amount currently committed this UTC month (pending + paid, net of refunds), excluding `excludeId`. */
async function monthCommitted(tx: Pick<Ctx["db"], "select">, userId: string, monthStart: Date, excludeId: string | null): Promise<number> {
  const rows = await tx.select().from(mandates)
    .where(and(eq(mandates.userId, userId), inArray(mandates.status, [...COMMITTED_STATUSES]), gte(mandates.signedAt, monthStart)));
  let total = 0;
  for (const r of rows) {
    if (r.id === excludeId) continue;
    if (r.status === "succeeded" || r.status === "partially_refunded") {
      total += Math.ceil(r.capAmountMinor * Math.max(0, r.amountCapturedMinor - r.amountRefundedMinor) / r.amountMinor);
    } else total += r.capAmountMinor;
  }
  return total;
}

export interface ApproveInput { route: RouteKind; paymentMethodId: string | null; ts: number; proof: PaymentProof; raise?: LimitRaise | null }

export async function approvePayment(ctx: Ctx, userId: string, id: string, b: ApproveInput, callingDeviceId: string): Promise<Payment> {
  const now = ctx.clock.now();
  if (Math.abs(now / 1000 - b.ts) > PAYMENT_SIG_SKEW_S) throw invalid("Approval timestamp out of range — check this device's clock.");
  const r = await loadRow(ctx, userId, id);
  if (r.status === "expired") throw invalid("This payment request expired. Ask Vixi to try again.");
  if (r.status !== "proposed") throw conflict(`This payment is already ${r.status}.`);
  const option = routesOf(r).find((x) => x.kind === b.route);
  if (!option || !option.available) throw invalid("That way to pay isn't offered for this payment.");
  // Pre-binding Duffel proposals (no verified offer / passengers) can't be approved any more.
  if (b.route === "merchant_api" && !duffelBound(option.params as MerchantApiParams)) throw invalid("Duffel couldn't confirm this flight offer. Ask Vixi to request the payment again.");
  const unusable = await routeUsable(ctx, userId, b.route);
  if (unusable) throw invalid(unusable);

  let method: MethodRow | undefined;
  if (b.route === "network_token") {
    const processor = processorOrThrow(ctx);
    if (!b.paymentMethodId) throw invalid("Choose a saved card.");
    [method] = await ctx.db.select().from(paymentMethods)
      .where(and(eq(paymentMethods.id, b.paymentMethodId), eq(paymentMethods.userId, userId), isNull(paymentMethods.removedAt)));
    if (!method) throw invalid("Choose a saved card.");
    if (method.processor !== processor.name) throw invalid("That card belongs to a different processor.");
  }

  // "Raise limit and approve": the new limits are part of what the user signs, in this payment's limit currency.
  const raise = b.raise ?? null;
  if (raise && raise.currency.toUpperCase() !== r.capCurrency) throw invalid("Your spending limits use a different currency now. Ask Vixi to request this payment again.");
  const hash = rowHash(r, userId, b.route, method?.id ?? null);
  const deny = async (reason: string) => {
    await writeAudit(ctx.db, { userId, actor: `device:${callingDeviceId}`, action: "payment.approve_rejected", target: r.id, meta: { reason, route: b.route } });
    return forbidden("Approval could not be verified on this device.");
  };
  let via: "passkey" | "device"; let passkeyId: string | null = null; let signature: string;
  if (b.proof.kind === "passkey") {
    const ok = await verifyPaymentPasskey(ctx, userId, b.proof.response, paymentChallenge(hash, b.ts, raise)).catch(() => null);
    if (!ok) throw await deny("bad_passkey");
    via = "passkey"; passkeyId = ok.passkeyId; signature = `passkey:${ok.credentialId}`;
  } else if (b.proof.kind === "device") {
    const bad = await verifyPaymentKeySignature(ctx, userId, callingDeviceId, paymentApprovalString(hash, b.ts, raise), b.proof.sig);
    if (bad) throw await deny(bad);
    via = "device"; signature = b.proof.sig;
  } else {
    throw invalid("Unknown approval proof.");
  }

  return userDto(ctx, await finalizeApproval(ctx, userId, r, {
    route: b.route, method, hash, via, passkeyId, signature, signedByDevice: callingDeviceId, actor: `device:${callingDeviceId}`, raise,
  }));
}

interface Approval {
  route: RouteKind; method: MethodRow | undefined; hash: string; via: "passkey" | "device";
  passkeyId: string | null; signature: string; signedByDevice: string | null; actor: string;
  /** Limits the user raised in this same signed approval. */
  raise: LimitRaise | null;
}

/** The user's signed approval (passkey / biometric device key; there is no other kind: owner rule 2026-11-22, Auto never approves): limits re-checked under a per-user
 * advisory lock (so two approvals can't both squeeze under the monthly limit), the signed limit raise applied in the same
 * transaction, the row moved on, audit, events, and the Shared Payment Token for a network_token payment. Throws
 * `over_cap` (details = the fresh limit state) / `conflict` with the row and the limits untouched. */
async function finalizeApproval(ctx: Ctx, userId: string, r: Row, a: Approval): Promise<Row> {
  const now = ctx.clock.now();
  const { row: approved, raised } = await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${userId}, 7319))`);
    const [cur] = await tx.select().from(mandates).where(eq(mandates.id, r.id)).for("update");
    if (!cur || cur.status !== "proposed") throw conflict("This payment was already handled.");
    if (cur.expiresAt.getTime() <= now) throw invalid("This payment request expired. Ask Vixi to try again.");
    // A raise only ever goes up (max of current and signed); if it still doesn't cover the payment (another approval
    // landed meanwhile) the throw below rolls the raise back too.
    const raised = a.raise ? await raiseLimits(tx, userId, a.raise) : null;
    const state = await limitCheck(tx, userId, cur, raised?.to ?? await getSettings(tx, userId), now);
    if (state) throw overCap(state);
    const [u] = await tx.update(mandates).set({
      // Merchant routes move no money through Hermes: approved = authorized, waiting for the merchant.
      status: a.route === "network_token" ? "processing" : "authorized",
      route: a.route, paymentMethodId: a.method?.id ?? null, approvalHash: a.hash, approvedVia: a.via, signedByDevice: a.signedByDevice,
      passkeyId: a.passkeyId, signature: a.signature, signedAt: new Date(now), updatedAt: new Date(now),
    }).where(and(eq(mandates.id, cur.id), eq(mandates.status, "proposed"))).returning();
    return { row: u!, raised };
  });
  if (raised) {
    const limits = (x: Settings) => ({ perPurchase: x.spendCapPerTxn, monthly: x.spendCapMonthly, currency: x.currency });
    await writeAudit(ctx.db, { userId, actor: a.actor, action: "settings.limits_raised", target: r.id, meta: { from: limits(raised.from), to: limits(raised.to), payment: r.id, via: a.via } });
  }
  await writeAudit(ctx.db, {
    userId, actor: a.actor, action: "payment.approve", target: r.id,
    meta: { via: a.via, route: a.route, amountMinor: r.amountMinor, currency: r.currency, ...(a.method ? { method: `${a.method.brand} ${a.method.last4}` } : {}) },
  });
  if (a.route !== "network_token") await writeAudit(ctx.db, { userId, actor: "system", action: "payment.authorized", target: r.id, meta: { from: "proposed", route: a.route } });
  await publish(ctx, approved);
  return a.route === "network_token" ? await issueSpt(ctx, approved, a.method!) : approved;
}

/** A payment was proposed: the user's devices hear it as a REQUEST ("Approve CA$4.99 at Prime Video"), never as a receipt.
 * Push only (the card waits in the chat too). Never awaited and never throws: a failed push changes nothing. */
export async function notifyPaymentRequest(ctx: Ctx, userId: string, r: Row): Promise<void> {
  try {
    const web = ctx.env.HERMES_WEB_URL.replace(/\/$/, "");
    await notifyUser(ctx, userId, {
      kind: "approval", subject: `Approve ${formatMoney(r.amountMinor, r.currency)} at ${r.merchant}`.slice(0, 120),
      text: `Vixi is asking to pay ${formatMoney(r.amountMinor, r.currency)} at ${r.merchant}${r.merchantDomain ? ` (${r.merchantDomain})` : ""} for: ${r.purpose.slice(0, 200)}. Nothing is paid until you approve it on this device.`,
      url: r.sessionId ? `${web}/app?s=${encodeURIComponent(r.sessionId)}` : `${web}/app/payments`,
      email: false, push: true, data: { paymentId: r.id, ...(r.sessionId ? { sessionId: r.sessionId } : {}) },
    });
  } catch (err) { ctx.log.warn({ err: String(err), payment: r.id }, "payment request notice failed"); }
}

/** The receipt: sent only once a payment is COMPLETED (the merchant order recorded with its final amount, or the processor
 * confirmed the capture), by push and email (merchant, amount, time, chat). Never for a payment that is merely approved or
 * authorized. Never awaited and never throws: a failed notice changes nothing. */
export async function notifyPaymentCompleted(ctx: Ctx, userId: string, r: Row): Promise<void> {
  try {
    const s = await getSettings(ctx.db, userId);
    const timeZone = s.timeZone;
    const [chat] = r.sessionId ? await ctx.db.select({ title: chatSessions.title }).from(chatSessions).where(and(eq(chatSessions.userId, userId), eq(chatSessions.id, r.sessionId))) : [];
    const amount = formatMoney(r.amountCapturedMinor > 0 ? r.amountCapturedMinor : r.amountMinor, r.currency);
    const at = r.completedAt ?? new Date(ctx.clock.now());
    let when = `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;
    try { if (timeZone) when = `${new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "medium", timeStyle: "short" }).format(at)} (${timeZone})`; } catch { /* unknown zone: UTC */ }
    const web = ctx.env.HERMES_WEB_URL.replace(/\/$/, "");
    const where = r.sessionId ? `the chat "${(chat?.title || "Untitled chat").slice(0, 80)}"` : "a Vixi chat";
    await notifyUser(ctx, userId, {
      kind: "payment_completed", subject: `Vixi completed a payment of ${amount} at ${r.merchant}`.slice(0, 120),
      text: `Vixi completed a payment you approved. Merchant: ${r.merchant}${r.merchantDomain ? ` (${r.merchantDomain})` : ""}. Amount: ${amount}. Time: ${when}. From ${where}. For: ${r.purpose.slice(0, 200)}. If you did not expect this, open Vixi > Settings > Payments.`,
      url: r.sessionId ? `${web}/app?s=${encodeURIComponent(r.sessionId)}` : `${web}/app`,
      data: { paymentId: r.id, ...(r.sessionId ? { sessionId: r.sessionId } : {}) },
    });
  } catch (err) { ctx.log.warn({ err: String(err), payment: r.id }, "payment receipt notice failed"); }
}

async function customerId(ctx: Ctx, userId: string): Promise<string | null> {
  const [c] = await ctx.db.select().from(paymentCustomers).where(eq(paymentCustomers.userId, userId));
  return c?.customerId ?? null;
}

/** Issues (idempotently) the Shared Payment Token for an approved network_token payment. */
async function issueSpt(ctx: Ctx, r: Row, method: MethodRow): Promise<Row> {
  const processor = processorOrThrow(ctx);
  const cust = await customerId(ctx, r.userId);
  if (!cust) return markFailed(ctx, r, "No payment profile for this account.");
  const params = routesOf(r).find((x) => x.kind === "network_token")!.params as { networkBusinessProfile: string };
  // Same parameters on every retry (idempotency key): the limit runs out 15 min after approval.
  const expiresAt = Math.floor(r.signedAt!.getTime() / 1000) + PAYMENT_TTL_MS / 1000;
  try {
    const t = await processor.issueToken({
      customerId: cust, methodId: method.processorMethodId, sellerProfile: params.networkBusinessProfile,
      amountMinor: r.amountMinor, currency: r.currency, expiresAt, idempotencyKey: `pay:${r.id}:spt`,
    });
    const [withToken] = await ctx.db.update(mandates).set({ tokenId: t.id, updatedAt: new Date(ctx.clock.now()) })
      .where(and(eq(mandates.id, r.id), or(isNull(mandates.tokenId), eq(mandates.tokenId, t.id)))).returning();
    if (!withToken) return r;
    if (!r.tokenId) await writeAudit(ctx.db, { userId: r.userId, actor: "processor", action: "payment.token_issued", target: r.id, meta: { status: t.status } });
    // Canceled (by the user) or ended while the token was being issued: it must never reach the seller.
    if (RANK[withToken.status] === 9) { await revokeToken(ctx, withToken, "system"); return withToken; }
    return await applyToken(ctx, withToken, t, "processor");
  } catch (e) {
    if (e instanceof ProcessorError) {
      if (e.kind === "network") { ctx.log.warn({ payment: r.id }, "token issue deferred: processor unreachable"); return r; }
      return markFailed(ctx, r, e.message);
    }
    throw e;
  }
}

async function markFailed(ctx: Ctx, r: Row, reason: string): Promise<Row> {
  const u = await setRow(ctx, r, { status: "failed", failureReason: reason.slice(0, 300) }, ["processing", "requires_action", "authorized", "proposed"]);
  if (!u) return r;
  await writeAudit(ctx.db, { userId: r.userId, actor: "system", action: "payment.failed", target: r.id, meta: { reason: reason.slice(0, 300) } });
  await publish(ctx, u);
  return u;
}

// ------------------------------------------------------------------ status helpers

const RANK: Record<PaymentStatus, number> = {
  proposed: 0, processing: 1, requires_action: 2, authorized: 3, succeeded: 4, partially_refunded: 5, refunded: 6,
  declined: 9, expired: 9, failed: 9, canceled: 9,
};

async function integrityAlert(ctx: Ctx, r: Row, field: string, message = "does not match the approved request") {
  ctx.log.error({ payment: r.id, mismatch: field }, "processor state does not match the approved payment");
  await ctx.db.insert(alerts).values({ kind: "payment.integrity", severity: "critical", message: `Payment ${r.id}: ${field} ${message}`, userId: r.userId });
  await writeAudit(ctx.db, { userId: r.userId, actor: "system", action: "payment.integrity_mismatch", target: r.id, meta: { field } });
}

/** Writes a status/amount patch (monotonic), the purchase journal row, audit and the event. */
async function applyPatch(ctx: Ctx, r: Row, patch: Partial<Row>, actor: string): Promise<Row> {
  const changed = (Object.keys(patch) as Array<keyof Row>).some((k) => String(patch[k]) !== String(r[k]));
  if (patch.status === "succeeded" && r.route && (patch.amountCapturedMinor ?? 0) > 0) {
    await ctx.db.insert(ledger).values({
      userId: r.userId, mandateId: r.id, kind: "purchase", route: r.route, merchant: r.merchant, amountMinor: patch.amountCapturedMinor!,
      currency: r.currency, reference: `pay:${r.id}`, createdAt: new Date(ctx.clock.now()),
    }).onConflictDoNothing();
  }
  if (!changed) return r;
  const [u] = await ctx.db.update(mandates).set({ ...patch, updatedAt: new Date(ctx.clock.now()) }).where(eq(mandates.id, r.id)).returning();
  if (u!.status !== r.status) {
    await writeAudit(ctx.db, { userId: r.userId, actor, action: `payment.${u!.status}`, target: r.id, meta: { from: r.status, route: r.route, capturedMinor: u!.amountCapturedMinor, currency: r.currency } });
  }
  await publish(ctx, u!);
  if (u!.status === "succeeded" && r.status !== "succeeded") void notifyPaymentCompleted(ctx, r.userId, u!);
  return u!;
}

// ------------------------------------------------------------------ network token (SPT) state → our state

/** Applies a Shared Payment Token snapshot: integrity checks, monotonic status, captured amount, journal, events. */
export async function applyToken(ctx: Ctx, r: Row, t: TokenInfo, actor: string): Promise<Row> {
  const m = await methodOf(ctx, r);
  const cust = await customerId(ctx, r.userId);
  const params = routesOf(r).find((x) => x.kind === "network_token")?.params as { networkBusinessProfile?: string } | undefined;
  const mismatch = t.id !== r.tokenId ? "token"
    : t.maxAmountMinor !== r.amountMinor ? "amount"
    : t.currency !== r.currency ? "currency"
    : (params?.networkBusinessProfile && t.sellerProfile && t.sellerProfile !== params.networkBusinessProfile) ? "seller"
    : (m && t.methodId && t.methodId !== m.processorMethodId) ? "method"
    : (cust && t.customerId && t.customerId !== cust) ? "customer"
    : t.amountCapturedMinor > r.amountMinor ? "captured_over_mandate"
    : (t.amountCapturedMinor > 0 && t.capturedCurrency && t.capturedCurrency !== r.currency) ? "captured_currency" : null;
  if (mismatch) {
    await integrityAlert(ctx, r, `token ${mismatch}`);
    if (t.status !== "deactivated") await revokeToken(ctx, r, "system");
    if (t.amountCapturedMinor > 0) {
      // Money moved anyway: record what Stripe says, flagged above.
      return applyPatch(ctx, r, { status: "succeeded", amountCapturedMinor: t.amountCapturedMinor, verifiedBy: "stripe", completedAt: r.completedAt ?? new Date(ctx.clock.now()) }, actor);
    }
    return markFailed(ctx, r, "The payment didn't match what you approved, so it was stopped.");
  }
  if (t.amountCapturedMinor > 0) {
    if (RANK[r.status] === 9) await integrityAlert(ctx, r, "token used", `after the payment was ${r.status}`);
    return applyPatch(ctx, r, {
      status: "succeeded", amountCapturedMinor: Math.max(r.amountCapturedMinor, t.amountCapturedMinor), verifiedBy: "stripe",
      completedAt: r.completedAt ?? new Date(ctx.clock.now()), failureReason: null,
    }, actor);
  }
  const expired = t.status !== "deactivated" && t.expiresAt * 1000 <= ctx.clock.now();
  let next: PaymentStatus; let reason: string | null = null;
  if (expired || (t.status === "deactivated" && t.deactivatedReason === "expired")) {
    if (expired) await revokeToken(ctx, r, "system");
    next = "expired"; reason = "The merchant didn't take the payment before the approval ran out. Nothing was charged.";
  } else if (t.status === "deactivated") {
    if (t.deactivatedReason === "revoked") next = "canceled";
    else { next = "failed"; reason = "Your bank didn't confirm the payment. Nothing was charged."; }
  } else next = t.status === "requires_action" ? "requires_action" : "authorized";
  // Never move backwards (stale webhooks); keep a user/system terminal reason (declined/expired) over canceled.
  let status: PaymentStatus = next;
  if (RANK[r.status] === 9) status = r.status;
  else if (RANK[next] < RANK[r.status]) status = r.status;
  return applyPatch(ctx, r, { status, failureReason: status !== r.status && reason ? reason : r.failureReason }, actor);
}

async function refreshToken(ctx: Ctx, r: Row, actor: string): Promise<Row> {
  if (!r.tokenId || !ctx.processor) return r;
  return applyToken(ctx, r, await ctx.processor.retrieveToken(r.tokenId), actor);
}

// ------------------------------------------------------------------ pre-v3 PaymentIntent state → our state (legacy rows)

function mapIntent(pi: IntentInfo): { status: PaymentStatus; reason: string | null } {
  switch (pi.status) {
    case "requires_action": return { status: "requires_action", reason: null };
    case "processing": case "requires_confirmation": return { status: "processing", reason: null };
    case "requires_capture": return { status: "authorized", reason: null };
    case "succeeded":
      if (pi.amountRefundedMinor > 0 && pi.amountRefundedMinor >= pi.amountReceivedMinor) return { status: "refunded", reason: null };
      return { status: pi.amountRefundedMinor > 0 ? "partially_refunded" : "succeeded", reason: null };
    case "canceled": return pi.lastError ? { status: "failed", reason: pi.lastError } : { status: "canceled", reason: null };
    case "requires_payment_method": return { status: "failed", reason: pi.lastError ?? "The payment could not be completed." };
  }
}

/** Applies a processor PaymentIntent snapshot to a pre-v3 payment (refunds, late webhooks, cleanup). */
export async function applyIntent(ctx: Ctx, r: Row, pi: IntentInfo, actor: string): Promise<Row> {
  const m = await methodOf(ctx, r);
  const cust = await customerId(ctx, r.userId);
  const mismatch = r.route ? "route" : pi.amountMinor !== r.amountMinor ? "amount" : pi.currency !== r.currency ? "currency"
    : (pi.metadata.payment_id && pi.metadata.payment_id !== r.id) ? "payment_id"
    : (cust && pi.customerId && pi.customerId !== cust) ? "customer"
    : (m && pi.methodId && pi.methodId !== m.processorMethodId) ? "method"
    : pi.amountReceivedMinor > r.amountMinor ? "captured_over_mandate" : null;
  if (mismatch) {
    await integrityAlert(ctx, r, `processor ${mismatch}`);
    if (pi.status === "requires_capture" || pi.status === "requires_action") await ctx.processor?.cancel(pi.id, `pay:${r.id}:cancel`).catch(() => undefined);
    if (r.route) return r;
    return markFailed(ctx, { ...r, processorPaymentId: r.processorPaymentId ?? pi.id }, "The payment didn't match what you approved, so it was stopped.");
  }
  const { status: mapped, reason } = mapIntent(pi);
  let status = mapped;
  if (RANK[r.status] === 9 && r.status !== mapped && !(r.status === "failed" && mapped === "failed")) status = r.status;
  else if (RANK[mapped] < RANK[r.status] && RANK[r.status] !== 9) status = r.status;
  const patch: Partial<Row> = {
    status, processorPaymentId: pi.id,
    amountAuthorizedMinor: Math.max(r.amountAuthorizedMinor, pi.status === "requires_capture" ? pi.amountCapturableMinor : 0),
    amountCapturedMinor: Math.max(r.amountCapturedMinor, pi.amountReceivedMinor),
    amountRefundedMinor: Math.max(r.amountRefundedMinor, pi.amountRefundedMinor),
    receiptUrl: pi.receiptUrl ?? r.receiptUrl,
    failureReason: status === "failed" ? (reason ?? r.failureReason) : r.failureReason,
    usedAt: pi.amountReceivedMinor > 0 && !r.usedAt ? new Date(ctx.clock.now()) : r.usedAt,
  };
  if (pi.amountReceivedMinor > 0) {
    await ctx.db.insert(ledger).values({ userId: r.userId, mandateId: r.id, kind: "capture", merchant: r.merchant, amountMinor: pi.amountReceivedMinor, currency: r.currency, reference: pi.id, createdAt: new Date(ctx.clock.now()) }).onConflictDoNothing();
  }
  for (const rf of pi.refunds) {
    if (rf.status !== "succeeded") continue;
    await ctx.db.insert(ledger).values({ userId: r.userId, mandateId: r.id, kind: "refund", merchant: r.merchant, amountMinor: -rf.amountMinor, currency: r.currency, reference: rf.id, createdAt: new Date(ctx.clock.now()) }).onConflictDoNothing();
  }
  return applyPatch(ctx, r, patch, actor);
}

async function refreshIntent(ctx: Ctx, r: Row, actor: string): Promise<Row> {
  if (!r.processorPaymentId || !ctx.processor) return r;
  return applyIntent(ctx, r, await ctx.processor.retrieveIntent(r.processorPaymentId), actor);
}

const refresh = (ctx: Ctx, r: Row, actor: string) => (r.tokenId ? refreshToken(ctx, r, actor) : refreshIntent(ctx, r, actor));

// ------------------------------------------------------------------ user actions

/** After the client finished 3-D Secure (or to pull the latest state). `fake3ds` only with the fake processor. */
export async function syncPayment(ctx: Ctx, userId: string, id: string, b: { fake3ds?: "complete" | "fail" }): Promise<Payment> {
  const r = await loadRow(ctx, userId, id);
  if (b.fake3ds) {
    if (!(ctx.processor instanceof FakeProcessor)) throw invalid("fake3ds is only available with the test processor");
    if (r.tokenId) ctx.processor.completeToken3ds(r.tokenId, b.fake3ds === "complete");
    else if (r.processorPaymentId) ctx.processor.complete3ds(r.processorPaymentId, b.fake3ds === "complete");
  }
  return userDto(ctx, await refresh(ctx, r, "processor"));
}

export async function declinePayment(ctx: Ctx, userId: string, id: string, actor: string): Promise<Payment> {
  const r = await loadRow(ctx, userId, id);
  if (r.status !== "proposed" && r.status !== "requires_action") throw conflict(`This payment is already ${r.status}.`);
  if (r.status === "requires_action") {
    if (r.tokenId) await revokeToken(ctx, r, actor);
    else if (r.processorPaymentId) await processorOrThrow(ctx).cancel(r.processorPaymentId, `pay:${r.id}:cancel`).catch(() => undefined);
  }
  // Tell the agent why when the request was over a spending limit, so it can offer something cheaper.
  let failureReason = r.failureReason;
  if (r.status === "proposed") {
    const state = await limitCheck(ctx.db, userId, r, await getSettings(ctx.db, userId), ctx.clock.now());
    failureReason = (state && declinedOverLimit(state)) ?? failureReason;
  }
  const u = await setRow(ctx, r, { status: "declined", failureReason }, ["proposed", "requires_action"]);
  if (!u) throw conflict("This payment was already handled.");
  await writeAudit(ctx.db, { userId, actor, action: "payment.decline", target: r.id });
  await publish(ctx, u);
  return userDto(ctx, u);
}

/** The user cancels a payment they approved that the merchant hasn't completed yet (`authorized`, or `processing`
 *  while the card token is being issued): the Shared Payment Token is revoked and the cap released. If the seller
 *  already used the token, Stripe's state wins (succeeded) and nothing is canceled. */
export async function cancelApprovedPayment(ctx: Ctx, userId: string, id: string, actor: string): Promise<Payment> {
  const r = await loadRow(ctx, userId, id);
  if (r.status !== "authorized" && r.status !== "processing") {
    throw conflict(r.status === "proposed" || r.status === "requires_action" ? "This payment isn't approved yet; decline it instead." : `This payment is already ${r.status}.`);
  }
  const u = r.route ? await cancelRouted(ctx, r, actor, "You canceled this payment.") : await cancelLegacy(ctx, r, actor);
  if (u.status === r.status) throw conflict("This payment changed meanwhile; refresh and try again.");
  return userDto(ctx, u);
}

/** Only pre-v3 payments Hermes charged itself can be refunded here; routed purchases are refunded by the merchant. */
export async function refundPayment(ctx: Ctx, userId: string, id: string, b: { amountMinor?: number; reason?: string }, actor: string): Promise<Payment> {
  let r = await loadRow(ctx, userId, id);
  if (r.route || !r.processorPaymentId) {
    throw new HttpError(409, "refund_by_merchant", `Refunds for this payment come from ${r.merchant}. Ask Vixi to request a refund from the merchant.`);
  }
  const processor = processorOrThrow(ctx);
  r = await refreshIntent(ctx, r, "processor").catch(() => r);
  if (r.status !== "succeeded" && r.status !== "partially_refunded") throw conflict(`Only paid payments can be refunded (this one is ${r.status}).`);
  const remaining = r.amountCapturedMinor - r.amountRefundedMinor;
  const amount = b.amountMinor ?? remaining;
  if (!Number.isInteger(amount) || amount <= 0 || amount > remaining) throw invalid(`Refund must be between 0 and ${fromMinor(remaining, r.currency)} ${r.currency}.`);
  const reason = (b.reason ?? "").replace(/[\r\n]+/g, " ").slice(0, 200);
  try {
    await processor.refund(r.processorPaymentId!, amount, `pay:${r.id}:refund:${r.amountRefundedMinor}:${amount}`, { payment_id: r.id, reason });
  } catch (e) {
    if (e instanceof ProcessorError) throw new HttpError(502, "payment_failed", e.message);
    throw e;
  }
  await writeAudit(ctx.db, { userId, actor, action: "payment.refund_requested", target: r.id, meta: { amountMinor: amount, currency: r.currency, reason } });
  return userDto(ctx, await refreshIntent(ctx, r, "processor"));
}

// ------------------------------------------------------------------ instance actions

/** The merchant completed the purchase (instance report). Verified per route; never above the approval. */
export async function completePayment(ctx: Ctx, userId: string, id: string, b: CompletePayment, actor: string): Promise<InstancePayment> {
  let r = await loadRow(ctx, userId, id);
  if (!r.route) throw conflict("This payment has no merchant route to complete.");
  // A merchant that shows no order number is recorded without one, on the merchant-account route only: the
  // network-token and Duffel routes verify the order against the reference.
  const reference = b.reference?.trim() || null;
  if (reference === null && r.route !== "merchant_account") throw invalid("This route needs the merchant's order reference.");
  const receiptUrl = b.receiptUrl ?? null;
  if (r.status === "succeeded" && (r.routeReference ?? null) === reference) return instanceDto(await dtoWithMethod(ctx, r));
  if (r.route === "network_token" && r.status === "processing") r = await refreshToken(ctx, r, "processor").catch(() => r);
  if (r.status !== "authorized" && !(r.route === "network_token" && r.status === "succeeded" && !r.routeReference)) {
    throw conflict(r.routeReference ? "This payment was already completed with another reference." : `This payment is ${r.status}; it can't be completed.`);
  }
  if (b.amountMinor > r.amountMinor) {
    await writeAudit(ctx.db, { userId, actor, action: "payment.complete_refused", target: r.id, meta: { route: r.route, amountMinor: b.amountMinor, approvedMinor: r.amountMinor } });
    throw overMandate();
  }
  await writeAudit(ctx.db, { userId, actor, action: "payment.complete_reported", target: r.id, meta: { route: r.route, amountMinor: b.amountMinor, reference: reference?.slice(0, 100) ?? null } });

  if (r.route === "network_token") {
    // The instance's word only records the seller's order reference; "paid" comes from Stripe (token usage).
    const [u] = await guardReference(ctx, () => ctx.db.update(mandates).set({ routeReference: reference, receiptUrl: receiptUrl ?? r.receiptUrl, updatedAt: new Date(ctx.clock.now()) })
      .where(and(eq(mandates.id, r.id), isNull(mandates.routeReference))).returning());
    const row = u ?? r;
    const after = await refreshToken(ctx, row, "processor").catch((e) => {
      ctx.log.warn({ payment: r.id, err: e instanceof ProcessorError ? e.message : String(e) }, "token refresh after complete failed");
      return row;
    });
    if (after === row && u) await publish(ctx, row);
    return instanceDto(await dtoWithMethod(ctx, after));
  }

  let captured = b.amountMinor; let verifiedBy: "duffel" | "hermes" = "hermes";
  if (r.route === "merchant_api") {
    captured = await verifyDuffelOrderImpl(ctx, r, reference, actor, integrityAlert);
    verifiedBy = "duffel";
  }
  const now = new Date(ctx.clock.now());
  const [u] = await guardReference(ctx, () => ctx.db.update(mandates).set({
    status: "succeeded", amountCapturedMinor: captured, routeReference: reference, receiptUrl, verifiedBy, completedAt: now, usedAt: now, updatedAt: now,
  }).where(and(eq(mandates.id, r.id), eq(mandates.status, "authorized"))).returning());
  if (!u) throw conflict("This payment was already handled.");
  await ctx.db.insert(ledger).values({ userId, mandateId: r.id, kind: "purchase", route: r.route, merchant: r.merchant, amountMinor: captured, currency: r.currency, reference: `pay:${r.id}`, createdAt: now }).onConflictDoNothing();
  await writeAudit(ctx.db, { userId, actor, action: "payment.succeeded", target: r.id, meta: { from: "authorized", route: r.route, capturedMinor: captured, currency: r.currency, verifiedBy } });
  await publish(ctx, u);
  void notifyPaymentCompleted(ctx, userId, u);
  return instanceDto(await dtoWithMethod(ctx, u));
}

/** An order reference completes at most one payment per user and route (unique index). */
async function guardReference<T>(_ctx: Ctx, fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) {
    const code = (e as { code?: string; cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code;
    if (code === "23505") throw conflict("That order reference was already reported for another payment.");
    throw e;
  }
}

export async function cancelPayment(ctx: Ctx, userId: string, id: string, actor: string): Promise<InstancePayment> {
  const r = await loadRow(ctx, userId, id);
  if (r.status === "proposed") {
    const u = await setRow(ctx, r, { status: "canceled" }, ["proposed"]);
    if (u) { await writeAudit(ctx.db, { userId, actor, action: "payment.cancel", target: r.id }); await publish(ctx, u); return instanceDto(await dtoWithMethod(ctx, u)); }
  }
  if (r.route && (r.status === "authorized" || r.status === "requires_action" || r.status === "processing")) {
    const u = await cancelRouted(ctx, r, actor, null);
    return instanceDto(await dtoWithMethod(ctx, u));
  }
  if (!r.route && (r.status === "authorized" || r.status === "requires_action" || r.status === "processing")) {
    return instanceDto(await dtoWithMethod(ctx, await cancelLegacy(ctx, r, actor)));
  }
  if (TERMINAL_STATUSES.includes(r.status)) return instanceDto(await dtoWithMethod(ctx, r));
  throw conflict(`This payment is ${r.status}.`);
}

async function cancelRouted(ctx: Ctx, r: Row, actor: string, reason: string | null): Promise<Row> {
  if (r.tokenId) {
    await revokeToken(ctx, r, actor);
    // If the seller already used the token, Stripe's state wins (succeeded).
    const t = await ctx.processor?.retrieveToken(r.tokenId).catch(() => null);
    if (t && t.amountCapturedMinor > 0) return applyToken(ctx, r, t, actor);
  }
  const u = await setRow(ctx, r, { status: "canceled", failureReason: reason ?? r.failureReason }, ["authorized", "requires_action", "processing"]);
  if (!u) return r;
  await writeAudit(ctx.db, { userId: r.userId, actor, action: "payment.cancel", target: r.id, meta: { route: r.route } });
  await publish(ctx, u);
  return u;
}

async function cancelLegacy(ctx: Ctx, r: Row, actor: string): Promise<Row> {
  if (!r.processorPaymentId) {
    const u = await setRow(ctx, r, { status: "canceled" }, ["processing", "authorized", "requires_action"]);
    if (u) { await writeAudit(ctx.db, { userId: r.userId, actor, action: "payment.cancel", target: r.id }); await publish(ctx, u); return u; }
    return r;
  }
  try {
    const pi = await processorOrThrow(ctx).cancel(r.processorPaymentId, `pay:${r.id}:cancel`);
    await writeAudit(ctx.db, { userId: r.userId, actor, action: "payment.cancel", target: r.id });
    return applyIntent(ctx, r, pi, actor);
  } catch (e) {
    if (e instanceof ProcessorError) throw new HttpError(502, "payment_failed", e.message);
    throw e;
  }
}

// ------------------------------------------------------------------ jobs + webhooks

/** Every RECONCILE_INTERVAL_MS: expire requests, close approvals the merchant never completed, retry deferred token
 *  issuing, re-sync tokens (and pre-v3 intents). */
export async function reconcileOnce(ctx: Ctx): Promise<{ expired: number; canceled: number; synced: number; retried: number }> {
  const out = { expired: 0, canceled: 0, synced: 0, retried: 0 };
  const now = ctx.clock.now();
  const due = await ctx.db.select().from(mandates).where(or(
    and(eq(mandates.status, "proposed"), lt(mandates.expiresAt, new Date(now))),
    and(eq(mandates.status, "requires_action"), lt(mandates.signedAt, new Date(now - PAYMENT_TTL_MS))),
  )).limit(200);
  for (const r of due) { const u = await expireIfDue(ctx, r); if (u.status !== r.status) out.expired++; }

  // Approved but never completed by the merchant within the window (merchant routes; legacy holds).
  const stale = await ctx.db.select().from(mandates).where(and(eq(mandates.status, "authorized"), lt(mandates.signedAt, new Date(now - ctx.env.PAYMENT_CAPTURE_WINDOW_MS)))).limit(100);
  for (const r of stale) {
    try {
      const u = r.route === "network_token" ? await refreshToken(ctx, r, "reconcile").then((x) => (x.status === "authorized" ? cancelRouted(ctx, x, "system:capture_window", "The merchant didn't complete the purchase in time. Nothing was charged.") : x))
        : r.route ? await cancelRouted(ctx, r, "system:capture_window", "Vixi didn't confirm the purchase in time, so the approval was closed.")
        : await cancelLegacy(ctx, r, "system:capture_window");
      if (u.status !== r.status) out.canceled++;
    } catch (err) { ctx.log.warn({ payment: r.id, err: String(err) }, "close stale approval failed"); }
  }

  if (!ctx.processor) return out;
  const pending = await ctx.db.select().from(mandates)
    .where(and(inArray(mandates.status, ["processing", "requires_action", "authorized"]), lt(mandates.updatedAt, new Date(now - 60_000)))).limit(100);
  for (const r of pending) {
    try {
      if (r.route === "network_token") {
        if (r.tokenId) { await refreshToken(ctx, r, "reconcile"); out.synced++; continue; }
        if (r.status !== "processing") continue;
        const m = await methodOf(ctx, r);
        if (!m || m.removedAt) { await markFailed(ctx, r, "The card was removed."); continue; }
        if (r.signedAt && r.signedAt.getTime() + PAYMENT_TTL_MS < now) { await markFailed(ctx, r, "The payment processor couldn't be reached in time."); continue; }
        await issueSpt(ctx, r, m); out.retried++;
      } else if (!r.route) {
        if (r.processorPaymentId) { await refreshIntent(ctx, r, "reconcile"); out.synced++; }
        else if (r.status === "processing") await markFailed(ctx, r, "The payment processor couldn't be reached in time.");
      }
    } catch (err) { ctx.log.warn({ payment: r.id, err: String(err) }, "reconcile failed"); }
  }
  return out;
}

export async function paymentForProcessorEvent(ctx: Ctx, intentId: string | null, paymentId: string | null): Promise<Row | null> {
  if (intentId) {
    const [r] = await ctx.db.select().from(mandates).where(eq(mandates.processorPaymentId, intentId));
    if (r) return r;
  }
  if (paymentId && /^[0-9a-f-]{36}$/.test(paymentId)) {
    const [r] = await ctx.db.select().from(mandates).where(eq(mandates.id, paymentId));
    if (r && !r.route && (!r.processorPaymentId || r.processorPaymentId === intentId)) return r;
  }
  return null;
}

export async function syncFromIntentId(ctx: Ctx, intentId: string, paymentId: string | null, actor: string) {
  const r = await paymentForProcessorEvent(ctx, intentId, paymentId);
  if (!r || !ctx.processor) return null;
  const pi = await ctx.processor.retrieveIntent(intentId);
  return applyIntent(ctx, r, pi, actor);
}

/** shared_payment.issued_token.* webhooks: re-fetch the token (never trust the payload) and apply it. */
export async function syncFromTokenId(ctx: Ctx, tokenId: string, actor: string) {
  const [r] = await ctx.db.select().from(mandates).where(eq(mandates.tokenId, tokenId));
  if (!r || !ctx.processor) return null;
  return refreshToken(ctx, r, actor);
}

// ------------------------------------------------------------------ ledger (journal)

export const ledgerDto = (l: typeof ledger.$inferSelect) => ({
  id: l.id, paymentId: l.mandateId, kind: l.kind, route: l.route ?? null, merchant: l.merchant, amountMinor: l.amountMinor, currency: l.currency,
  reference: l.reference, createdAt: l.createdAt.toISOString(),
});

export async function listLedger(ctx: Ctx, userId: string) {
  const rows = await ctx.db.select().from(ledger).where(eq(ledger.userId, userId)).orderBy(desc(ledger.createdAt)).limit(500);
  return rows.map(ledgerDto);
}

export { ProposePayment, ROUTE_PROPOSE_KEY };

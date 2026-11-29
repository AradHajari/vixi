// Saved payment methods (docs/PAYMENTS.md D12): a processor customer per user, SetupIntents for saving, and only
// processor ids + brand/last4/expiry/wallet/fingerprint stored here.
import type { PaymentMethod } from "@hermes/protocol";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Ctx } from "../context";
import { paymentCustomers, paymentMethods, subscriptions, trials, users } from "../db/schema";
import { conflict, forbidden, invalid, notFound } from "../lib/errors";
import { writeAudit } from "./audit";
import { processorOrThrow } from "./payments";
import { FakeProcessor, ProcessorError, type FakeCard } from "./processor";

type MethodRow = typeof paymentMethods.$inferSelect;

const BRAND_NAMES: Record<string, string> = {
  visa: "Visa", mastercard: "Mastercard", amex: "American Express", american_express: "American Express", discover: "Discover",
  jcb: "JCB", unionpay: "UnionPay", union_pay: "UnionPay", diners: "Diners Club", diners_club: "Diners Club", cartes_bancaires: "Cartes Bancaires", eftpos_au: "EFTPOS",
};
export function methodLabelOf(m: Pick<MethodRow, "brand" | "last4" | "wallet">): string {
  const key = m.brand?.toLowerCase();
  const brand = !key ? "Card" : BRAND_NAMES[key] ?? key.split("_").map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
  return `${brand} ••${m.last4}${m.wallet === "apple_pay" ? " (Apple Pay)" : m.wallet === "google_pay" ? " (Google Pay)" : ""}`;
}

export const methodDto = (m: MethodRow, trialAvailable?: boolean): PaymentMethod => ({
  id: m.id, brand: m.brand, last4: m.last4, expMonth: m.expMonth, expYear: m.expYear, wallet: m.wallet ?? null,
  label: methodLabelOf(m), isDefault: m.isDefault, createdAt: m.createdAt.toISOString(),
  ...(trialAvailable === undefined ? {} : { trialAvailable }),
});

/**
 * The card half of the free-trial rule (billing.ts trialClaimFor): a card can start a trial unless another account
 * already claimed one with it. The account half is `Billing.trialEligible`; clients combine them with `trialFor`.
 * A card without a fingerprint counts as available (subscribe decides). One indexed query for the whole list.
 */
async function withTrialAvailability(ctx: Ctx, userId: string, rows: MethodRow[]): Promise<PaymentMethod[]> {
  const fps = [...new Set(rows.map((m) => m.fingerprint).filter((f): f is string => !!f))];
  const claimed = fps.length ? await ctx.db.select({ fingerprint: trials.fingerprint, userId: trials.userId }).from(trials).where(inArray(trials.fingerprint, fps)) : [];
  const byOther = new Set(claimed.filter((t) => t.userId !== userId).map((t) => t.fingerprint));
  return rows.map((m) => methodDto(m, !(m.fingerprint && byOther.has(m.fingerprint))));
}

async function wrapProcessor<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) {
    if (e instanceof ProcessorError) throw invalid(e.message);
    throw e;
  }
}

export async function ensureCustomer(ctx: Ctx, userId: string): Promise<string> {
  const p = processorOrThrow(ctx);
  const [c] = await ctx.db.select().from(paymentCustomers).where(eq(paymentCustomers.userId, userId));
  if (c && c.processor === p.name) return c.customerId;
  const [u] = await ctx.db.select().from(users).where(eq(users.id, userId));
  if (!u) throw notFound("User not found");
  const id = await wrapProcessor(() => p.createCustomer({ id: u.id, email: u.email, name: u.name }));
  await ctx.db.insert(paymentCustomers).values({ userId, processor: p.name, customerId: id })
    .onConflictDoUpdate({ target: paymentCustomers.userId, set: { processor: p.name, customerId: id } });
  return id;
}

export async function listMethods(ctx: Ctx, userId: string): Promise<PaymentMethod[]> {
  const rows = await ctx.db.select().from(paymentMethods)
    .where(and(eq(paymentMethods.userId, userId), isNull(paymentMethods.removedAt))).orderBy(desc(paymentMethods.isDefault), desc(paymentMethods.createdAt));
  return withTrialAvailability(ctx, userId, rows);
}

export async function startSetup(ctx: Ctx, userId: string, surface: "web" | "mobile", apiVersion?: string, usage?: "on_session" | "off_session") {
  const p = processorOrThrow(ctx);
  const customerId = await ensureCustomer(ctx, userId);
  const si = await wrapProcessor(() => p.createSetupIntent(customerId, userId, surface, apiVersion, usage));
  await writeAudit(ctx.db, { userId, actor: "user", action: "payment_method.setup_started", target: si.id, meta: { surface, usage: usage ?? "on_session" } });
  return { setupIntentId: si.id, clientSecret: si.clientSecret, customerId, ...(si.ephemeralKey ? { ephemeralKey: si.ephemeralKey } : {}) };
}

/** Records the method a completed SetupIntent saved. Safe to call repeatedly (client + webhook). */
export async function syncSetup(ctx: Ctx, userId: string, setupIntentId: string, fakeCard?: FakeCard, actor = "user"): Promise<PaymentMethod> {
  const p = processorOrThrow(ctx);
  if (fakeCard) {
    if (!(p instanceof FakeProcessor)) throw invalid("fakeCard is only available with the test processor");
    p.completeSetup(setupIntentId, fakeCard);
  }
  const customerId = await ensureCustomer(ctx, userId);
  const si = await wrapProcessor(() => p.retrieveSetupIntent(setupIntentId));
  if (si.customerId !== customerId) throw forbidden("That card setup belongs to another account.");
  if (si.status !== "succeeded" || !si.methodId) throw conflict("The card wasn't saved yet. Finish adding it, then try again.");
  return upsertMethod(ctx, userId, si.methodId, actor);
}

export async function upsertMethod(ctx: Ctx, userId: string, processorMethodId: string, actor: string): Promise<PaymentMethod> {
  const p = processorOrThrow(ctx);
  const info = await wrapProcessor(() => p.retrieveMethod(processorMethodId));
  const customerId = await ensureCustomer(ctx, userId);
  if (info.customerId !== customerId) throw forbidden("That payment method belongs to another account.");
  const [existing] = await ctx.db.select().from(paymentMethods).where(and(eq(paymentMethods.processor, p.name), eq(paymentMethods.processorMethodId, info.id)));
  if (existing) {
    if (existing.userId !== userId) throw forbidden("That payment method belongs to another account.");
    return (await withTrialAvailability(ctx, userId, [existing]))[0]!;
  }
  const active = await ctx.db.select().from(paymentMethods).where(and(eq(paymentMethods.userId, userId), isNull(paymentMethods.removedAt)));
  const [row] = await ctx.db.insert(paymentMethods).values({
    userId, processor: p.name, processorMethodId: info.id, brand: info.brand, last4: info.last4, expMonth: info.expMonth, expYear: info.expYear,
    wallet: info.wallet, fingerprint: info.fingerprint, isDefault: active.length === 0, createdAt: new Date(ctx.clock.now()),
  }).onConflictDoNothing().returning();
  if (!row) {
    const [again] = await ctx.db.select().from(paymentMethods).where(and(eq(paymentMethods.processor, p.name), eq(paymentMethods.processorMethodId, info.id)));
    return (await withTrialAvailability(ctx, userId, [again!]))[0]!;
  }
  await writeAudit(ctx.db, { userId, actor, action: "payment_method.add", target: row.id, meta: { brand: row.brand, last4: row.last4, wallet: row.wallet } });
  await ctx.events.event(userId, "payment_method", { action: "added", id: row.id });
  return (await withTrialAvailability(ctx, userId, [row]))[0]!;
}

export async function setDefaultMethod(ctx: Ctx, userId: string, id: string): Promise<PaymentMethod[]> {
  const [m] = await ctx.db.select().from(paymentMethods).where(and(eq(paymentMethods.id, id), eq(paymentMethods.userId, userId), isNull(paymentMethods.removedAt)));
  if (!m) throw notFound("Payment method not found");
  await ctx.db.transaction(async (tx) => {
    await tx.update(paymentMethods).set({ isDefault: false }).where(eq(paymentMethods.userId, userId));
    await tx.update(paymentMethods).set({ isDefault: true }).where(eq(paymentMethods.id, id));
  });
  await writeAudit(ctx.db, { userId, actor: "user", action: "payment_method.default", target: id });
  await ctx.events.event(userId, "payment_method", { action: "default", id });
  return listMethods(ctx, userId);
}

const OPEN_SUB_STATUSES = ["trialing", "active", "past_due", "incomplete", "unpaid", "paused"];

export async function removeMethod(ctx: Ctx, userId: string, id: string, actor = "user") {
  const [m] = await ctx.db.select().from(paymentMethods).where(and(eq(paymentMethods.id, id), eq(paymentMethods.userId, userId), isNull(paymentMethods.removedAt)));
  if (!m) throw notFound("Payment method not found");
  // A card that a plan is billed to stays until another card takes over (a plan set to cancel bills nothing).
  const [billed] = await ctx.db.select({ id: subscriptions.id }).from(subscriptions).where(and(
    eq(subscriptions.userId, userId), eq(subscriptions.paymentMethodId, m.id), eq(subscriptions.cancelAtPeriodEnd, false), inArray(subscriptions.status, OPEN_SUB_STATUSES),
  )).limit(1);
  if (billed) throw conflict("Your plan is billed to this card. Choose another card for your plan first.");
  if (ctx.processor && ctx.processor.name === m.processor) await wrapProcessor(() => ctx.processor!.detachMethod(m.processorMethodId));
  await markRemoved(ctx, m, actor);
}

/** Also used by the payment_method.detached webhook. */
export async function markRemoved(ctx: Ctx, m: MethodRow, actor: string) {
  const now = new Date(ctx.clock.now());
  const [u] = await ctx.db.update(paymentMethods).set({ removedAt: now, isDefault: false }).where(and(eq(paymentMethods.id, m.id), isNull(paymentMethods.removedAt))).returning();
  if (!u) return;
  if (m.isDefault) {
    const [next] = await ctx.db.select().from(paymentMethods).where(and(eq(paymentMethods.userId, m.userId), isNull(paymentMethods.removedAt))).orderBy(asc(paymentMethods.createdAt)).limit(1);
    if (next) await ctx.db.update(paymentMethods).set({ isDefault: true }).where(eq(paymentMethods.id, next.id));
  }
  await writeAudit(ctx.db, { userId: m.userId, actor, action: "payment_method.remove", target: m.id, meta: { brand: m.brand, last4: m.last4 } });
  await ctx.events.event(m.userId, "payment_method", { action: "removed", id: m.id });
}

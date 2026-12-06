import { eq, sql } from "drizzle-orm";
import type { Stripe } from "stripe";
import { getDb, type Db } from "@/db";
import { auditEvent, billingCustomer, stripeEvent, subscription } from "@/db/schema/app";
import { planForUser } from "../instances";
import { requestSync } from "../jobs";
import { logger } from "../logger";
import { memberUserIds } from "../orgs";
import { planFromPrice } from "./catalog";
import { applyOrgSubscription } from "./org-seats";

/**
 * Stripe webhooks. Every handled event is reduced to "re-read this subscription from Stripe and
 * store what Stripe says": the payload is never trusted for state, so out-of-order and repeated
 * deliveries converge on the same row. Each event id is processed once (dedupe row written in the
 * same transaction), and writes for one subscription are serialised with an advisory lock.
 */

export const HANDLED_EVENTS = new Set<string>([
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
  "customer.subscription.trial_will_end",
  "invoice.paid",
  "invoice.payment_failed",
]);

const TERMINAL = new Set(["canceled", "incomplete_expired"]);

export type WebhookOutcome = "processed" | "duplicate" | "ignored";

function idOf(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === "string" ? value : value.id;
}

/** The subscription id an event is about, if any. */
export function subscriptionIdFromEvent(event: Stripe.Event): string | null {
  const obj = event.data.object as unknown as Record<string, unknown>;
  if (event.type.startsWith("customer.subscription.")) return idOf(obj.id as string);
  if (event.type === "checkout.session.completed") {
    return obj.mode === "subscription" ? idOf(obj.subscription as string | { id: string } | null) : null;
  }
  if (event.type.startsWith("invoice.")) {
    // API 2025-03+ moved the subscription onto invoice.parent.subscription_details.
    const parent = obj.parent as { subscription_details?: { subscription?: string | { id: string } } } | undefined;
    return idOf(parent?.subscription_details?.subscription ?? (obj.subscription as string | null | undefined));
  }
  return null;
}

function toDate(seconds: number | null | undefined): Date | null {
  return typeof seconds === "number" && seconds > 0 ? new Date(seconds * 1000) : null;
}

export interface ProcessDeps {
  stripe: Stripe;
  db?: Db;
  /** Called after commit with users whose entitlement may have changed. */
  onPlanMaybeChanged?: (userId: string) => Promise<void>;
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Store a personal plan's subscription as Stripe has it (under the caller's lock), mark the trial
 * used and audit a change. Returns the user whose plan may have changed, or null when it was skipped.
 */
async function applyPersonalSubscription(
  tx: Tx,
  sub: Stripe.Subscription,
  event: Stripe.Event,
  who: { userId: string; customerId: string; trialUsed: boolean },
): Promise<string | null> {
  const { userId, customerId } = who;
  const item = sub.items.data[0];
  const price = item?.price;
  const mapped = price ? planFromPrice(price) : null;
  if (!item || !price || !mapped || mapped.plan === "team") {
    logger.warn({ subscription: sub.id, price: price?.id }, "stripe: subscription price is not a personal Vixi plan");
    return null;
  }

  const existing = await tx.select().from(subscription).where(eq(subscription.id, sub.id)).limit(1);
  const prev = existing[0];
  if (prev && TERMINAL.has(prev.status) && !TERMINAL.has(sub.status)) {
    logger.warn({ subscription: sub.id, prev: prev.status, next: sub.status }, "stripe: ignoring snapshot after terminal state");
    return null;
  }
  const row = {
    id: sub.id,
    userId,
    stripeCustomerId: customerId,
    plan: mapped.plan,
    interval: mapped.interval,
    status: sub.status,
    priceId: price.id,
    currentPeriodEnd: toDate(item.current_period_end),
    cancelAtPeriodEnd: sub.cancel_at_period_end || Boolean(sub.cancel_at),
    trialEnd: toDate(sub.trial_end),
    stripeEventCreated: event.created,
  };
  await tx
    .insert(subscription)
    .values(row)
    .onConflictDoUpdate({ target: subscription.id, set: { ...row, updatedAt: new Date() } });
  if (sub.trial_end && !who.trialUsed) {
    await tx.update(billingCustomer).set({ trialUsedAt: new Date() }).where(eq(billingCustomer.userId, userId));
  }
  if (!prev || prev.status !== sub.status || prev.plan !== mapped.plan) {
    await tx.insert(auditEvent).values({
      userId,
      action: "billing.subscription",
      data: { subscription: sub.id, from: prev?.status ?? null, to: sub.status, plan: mapped.plan, event: event.type },
    });
  }
  return userId;
}

export async function processStripeEvent(event: Stripe.Event, deps: ProcessDeps): Promise<WebhookOutcome> {
  const db = deps.db ?? getDb();
  if (!HANDLED_EVENTS.has(event.type)) {
    // Recorded so a replay is cheap; nothing else to do.
    await db.insert(stripeEvent).values({ id: event.id, type: event.type }).onConflictDoNothing();
    return "ignored";
  }
  const subId = subscriptionIdFromEvent(event);
  // Fetch outside the transaction (network), then write under the lock.
  const sub = subId ? await deps.stripe.subscriptions.retrieve(subId, { expand: ["items.data.price"] }) : null;

  let affectedUser: string | null = null;
  let affectedOrg: string | null = null;
  const outcome = await db.transaction(async (tx) => {
    const fresh = await tx
      .insert(stripeEvent)
      .values({ id: event.id, type: event.type })
      .onConflictDoNothing()
      .returning({ id: stripeEvent.id });
    if (fresh.length === 0) return "duplicate" as const;
    if (!sub) return "processed" as const;

    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${sub.id}))`);
    const customerId = idOf(sub.customer);
    if (!customerId) throw new Error(`Subscription ${sub.id} has no customer`);
    const owner = await tx
      .select({ userId: billingCustomer.userId, trialUsedAt: billingCustomer.trialUsedAt })
      .from(billingCustomer)
      .where(eq(billingCustomer.stripeCustomerId, customerId))
      .limit(1);
    const userId = owner[0]?.userId;
    if (!userId) {
      // An organization's Team subscription, or a customer we never created (another integration
      // on the account, or a deleted user).
      const orgId = await applyOrgSubscription(tx, sub, customerId, event);
      if (orgId) {
        affectedOrg = orgId;
        return "processed" as const;
      }
      logger.warn({ subscription: sub.id, customer: customerId, event: event.id }, "stripe: subscription for unknown customer");
      return "processed" as const;
    }
    affectedUser = await applyPersonalSubscription(tx, sub, event, { userId, customerId, trialUsed: Boolean(owner[0]?.trialUsedAt) });
    return "processed" as const;
  });

  if (outcome === "processed" && affectedUser) {
    await (deps.onPlanMaybeChanged ?? defaultPlanChanged)(affectedUser);
  }
  if (outcome === "processed" && affectedOrg) {
    for (const memberId of await memberUserIds(affectedOrg, db)) {
      await (deps.onPlanMaybeChanged ?? defaultPlanChanged)(memberId);
    }
  }
  return outcome;
}

async function defaultPlanChanged(userId: string): Promise<void> {
  const plan = await planForUser(userId);
  logger.info({ userId, plan }, "stripe: entitlement updated");
  // The provisioner compares the plan with what it last applied, so this is safe to send always.
  await requestSync(userId, "plan-changed");
}

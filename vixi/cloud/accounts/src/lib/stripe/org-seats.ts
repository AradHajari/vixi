import { eq } from "drizzle-orm";
import type { Stripe } from "stripe";
import { getDb, type Db } from "@/db";
import { auditEvent, orgBillingCustomer, orgSubscription } from "@/db/schema/app";
import { recordAudit } from "../audit";
import { logger } from "../logger";
import { entitledOrgSubscription, memberCount } from "../orgs";
import { planFromPrice } from "./catalog";
import { getStripe } from "./client";

/**
 * The Team plan's seats and Stripe state: the quantity follows the member count, and the webhook
 * stores the organization's subscription. Checkout and the portal are in org-billing.ts (routes
 * only), so membership changes never import the HTTP layer.
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const TERMINAL = new Set(["canceled", "incomplete_expired"]);

function toDate(seconds: number | null | undefined): Date | null {
  return typeof seconds === "number" && seconds > 0 ? new Date(seconds * 1000) : null;
}

/**
 * Keep the Team subscription's quantity equal to the member count. Prorated, so a member who joins
 * mid-period is charged for the rest of it and one who leaves is credited.
 */
export async function syncSeats(orgId: string): Promise<void> {
  const stripe = getStripe();
  if (!stripe) return;
  const sub = await entitledOrgSubscription(orgId);
  if (!sub) return;
  const seats = Math.max(await memberCount(orgId), 1);
  if (seats === sub.seats) return;
  await stripe.subscriptions.update(sub.id, {
    items: [{ id: sub.itemId, quantity: seats }],
    proration_behavior: "create_prorations",
  });
  await getDb().update(orgSubscription).set({ seats }).where(eq(orgSubscription.id, sub.id));
  await recordAudit({ userId: null, orgId, action: "billing.seats", data: { from: sub.seats, to: seats } });
  logger.info({ orgId, from: sub.seats, to: seats }, "team billing: seats updated");
}

/**
 * Inside the webhook transaction: store an organization's Team subscription as Stripe has it.
 * Returns the organization id, or null when the customer is not an organization's.
 */
export async function applyOrgSubscription(tx: Tx, sub: Stripe.Subscription, customerId: string, event: Stripe.Event): Promise<string | null> {
  const owner = await tx.select({ orgId: orgBillingCustomer.orgId }).from(orgBillingCustomer).where(eq(orgBillingCustomer.stripeCustomerId, customerId)).limit(1);
  const orgId = owner[0]?.orgId;
  if (!orgId) return null;
  const item = sub.items.data[0];
  const price = item?.price;
  const mapped = price ? planFromPrice(price) : null;
  if (!item || !price || mapped?.plan !== "team") {
    logger.warn({ subscription: sub.id, price: price?.id, orgId }, "stripe: organization subscription is not the Team plan");
    return null;
  }
  const prev = (await tx.select().from(orgSubscription).where(eq(orgSubscription.id, sub.id)).limit(1))[0];
  if (prev && TERMINAL.has(prev.status) && !TERMINAL.has(sub.status)) {
    logger.warn({ subscription: sub.id, prev: prev.status, next: sub.status }, "stripe: ignoring snapshot after terminal state");
    return orgId;
  }
  const row = {
    id: sub.id,
    orgId,
    stripeCustomerId: customerId,
    itemId: item.id,
    interval: mapped.interval,
    status: sub.status,
    priceId: price.id,
    seats: item.quantity ?? 1,
    currentPeriodEnd: toDate(item.current_period_end),
    cancelAtPeriodEnd: sub.cancel_at_period_end || Boolean(sub.cancel_at),
    stripeEventCreated: event.created,
  };
  await tx.insert(orgSubscription).values(row).onConflictDoUpdate({ target: orgSubscription.id, set: { ...row, updatedAt: new Date() } });
  if (!prev || prev.status !== sub.status) {
    await tx.insert(auditEvent).values({
      userId: null,
      orgId,
      action: "billing.team_subscription",
      data: { subscription: sub.id, from: prev?.status ?? null, to: sub.status, seats: row.seats, event: event.type },
    });
  }
  return orgId;
}

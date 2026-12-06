import { eq } from "drizzle-orm";
import type { Stripe } from "stripe";
import { getDb, type Db } from "@/db";
import { auditEvent, orgBillingCustomer, orgSubscription } from "@/db/schema/app";
import { organization } from "@/db/schema/auth";
import { ApiError, type ApiUser } from "../api";
import { recordAudit } from "../audit";
import { logger } from "../logger";
import { entitledOrgSubscription, memberCount } from "../orgs";
import type { BillingInterval } from "../plans";
import { planFromPrice, resolvePrice } from "./catalog";
import { getStripe } from "./client";

/**
 * The Team plan: one Stripe subscription per organization, priced per seat, with the quantity
 * kept equal to the member count (prorated). Members get the Team plan while it is live. Without
 * Stripe keys the whole thing is off and organizations work on their members' own plans.
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const TERMINAL = new Set(["canceled", "incomplete_expired"]);

function stripeOrThrow(): Stripe {
  const s = getStripe();
  if (!s) throw new ApiError(503, "billing_disabled", "Billing isn't set up on this server.");
  return s;
}

function baseUrl(): string {
  return new URL(process.env.VIXI_BASE_URL ?? "http://localhost").origin;
}

function toDate(seconds: number | null | undefined): Date | null {
  return typeof seconds === "number" && seconds > 0 ? new Date(seconds * 1000) : null;
}

async function ensureOrgCustomer(stripe: Stripe, orgId: string, u: ApiUser): Promise<string> {
  const db = getDb();
  const existing = await db.select().from(orgBillingCustomer).where(eq(orgBillingCustomer.orgId, orgId)).limit(1);
  if (existing[0]) return existing[0].stripeCustomerId;
  const org = (await db.select().from(organization).where(eq(organization.id, orgId)).limit(1))[0];
  if (!org) throw new ApiError(404, "not_found", "That organization no longer exists.");
  const customer = await stripe.customers.create(
    { email: u.email, name: org.name, metadata: { vixi_org_id: orgId } },
    { idempotencyKey: `vixi:org-customer:${orgId}` },
  );
  await db.insert(orgBillingCustomer).values({ orgId, stripeCustomerId: customer.id }).onConflictDoNothing();
  const row = await db.select().from(orgBillingCustomer).where(eq(orgBillingCustomer.orgId, orgId)).limit(1);
  if (!row[0]) throw new Error("org billing customer insert failed");
  return row[0].stripeCustomerId;
}

/** Stripe Checkout for the Team plan, one seat per current member. */
export async function createTeamCheckout(u: ApiUser, orgId: string, interval: BillingInterval): Promise<string> {
  const stripe = stripeOrThrow();
  if (await entitledOrgSubscription(orgId)) {
    throw new ApiError(409, "already_subscribed", "Your organization is already on Team. Use Manage billing to change it.");
  }
  const price = await resolvePrice(stripe, "team", interval);
  const customer = await ensureOrgCustomer(stripe, orgId, u);
  const seats = Math.max(await memberCount(orgId), 1);
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer,
    client_reference_id: orgId,
    line_items: [{ price: price.id, quantity: seats }],
    payment_method_collection: "always",
    allow_promotion_codes: true,
    billing_address_collection: "auto",
    customer_update: { address: "auto", name: "auto" },
    tax_id_collection: { enabled: true },
    subscription_data: { metadata: { vixi_org_id: orgId, vixi_plan: "team" } },
    success_url: `${baseUrl()}/org/billing?checkout=success`,
    cancel_url: `${baseUrl()}/org/billing?checkout=cancel`,
  });
  if (!session.url) throw new Error("Stripe returned a checkout session without a URL");
  await recordAudit({ userId: u.id, orgId, action: "billing.team_checkout", data: { seats, interval } });
  return session.url;
}

export async function createTeamPortal(orgId: string): Promise<string> {
  const stripe = stripeOrThrow();
  const row = (await getDb().select().from(orgBillingCustomer).where(eq(orgBillingCustomer.orgId, orgId)).limit(1))[0];
  if (!row) throw new ApiError(404, "no_billing", "Your organization has no billing account yet.");
  const session = await stripe.billingPortal.sessions.create({ customer: row.stripeCustomerId, return_url: `${baseUrl()}/org/billing` });
  return session.url;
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

import { and, desc, eq, inArray } from "drizzle-orm";
import type { Stripe } from "stripe";
import { getDb } from "@/db";
import { billingCustomer, subscription } from "@/db/schema/app";
import { ApiError, type ApiUser } from "../api";
import { currentEntitlement, ENTITLED_STATUSES } from "../instances";
import { PLANS, type BillingInterval, type PersonalPlanId } from "../plans";
import { resolvePrice } from "./catalog";
import { getStripe } from "./client";

function stripeOrThrow(): Stripe {
  const s = getStripe();
  if (!s) throw new ApiError(503, "billing_disabled", "Billing isn't set up on this server.");
  return s;
}

function baseUrl(): string {
  return new URL(process.env.VIXI_BASE_URL ?? "http://localhost").origin;
}

/** The user's Stripe customer, created once (idempotent on the user id). */
export async function ensureCustomer(stripe: Stripe, u: ApiUser): Promise<{ customerId: string; trialUsed: boolean }> {
  const db = getDb();
  const existing = await db.select().from(billingCustomer).where(eq(billingCustomer.userId, u.id)).limit(1);
  if (existing[0]) return { customerId: existing[0].stripeCustomerId, trialUsed: Boolean(existing[0].trialUsedAt) };
  const customer = await stripe.customers.create(
    { email: u.email, name: u.name || undefined, metadata: { vixi_user_id: u.id } },
    { idempotencyKey: `vixi:customer:${u.id}` },
  );
  await db.insert(billingCustomer).values({ userId: u.id, stripeCustomerId: customer.id }).onConflictDoNothing();
  const row = await db.select().from(billingCustomer).where(eq(billingCustomer.userId, u.id)).limit(1);
  if (!row[0]) throw new Error("billing customer insert failed");
  return { customerId: row[0].stripeCustomerId, trialUsed: Boolean(row[0].trialUsedAt) };
}

export async function activeSubscription(userId: string) {
  const rows = await getDb()
    .select()
    .from(subscription)
    .where(and(eq(subscription.userId, userId), inArray(subscription.status, [...ENTITLED_STATUSES])))
    .orderBy(desc(subscription.updatedAt))
    .limit(1);
  return rows[0];
}

/** Stripe Checkout for a new paid plan. Plan changes and cancellation go through the portal. */
export async function createCheckout(u: ApiUser, plan: PersonalPlanId, interval: BillingInterval): Promise<string> {
  const stripe = stripeOrThrow();
  if (!u.emailVerified) throw new ApiError(403, "email_unverified", "Confirm your email before choosing a plan.");
  if (await activeSubscription(u.id)) {
    throw new ApiError(409, "already_subscribed", "You already have a plan. Use Manage billing to change it.");
  }
  const ent = await currentEntitlement(u.id);
  if (ent.billedBy === "apple" || ent.billedBy === "google") {
    const store = ent.billedBy === "apple" ? "the App Store" : "Google Play";
    throw new ApiError(409, "already_subscribed", `You already have a plan through ${store}. Manage or cancel it there.`);
  }
  const price = await resolvePrice(stripe, plan, interval);
  const { customerId, trialUsed } = await ensureCustomer(stripe, u);
  const trialDays = !trialUsed && PLANS[plan].trialDays > 0 ? PLANS[plan].trialDays : undefined;
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer: customerId,
    client_reference_id: u.id,
    line_items: [{ price: price.id, quantity: 1 }],
    // A card is collected even for a trial, so the plan continues without interruption.
    payment_method_collection: "always",
    allow_promotion_codes: true,
    billing_address_collection: "auto",
    customer_update: { address: "auto", name: "auto" },
    subscription_data: {
      metadata: { vixi_user_id: u.id, vixi_plan: plan },
      ...(trialDays
        ? { trial_period_days: trialDays, trial_settings: { end_behavior: { missing_payment_method: "cancel" } } }
        : {}),
    },
    success_url: `${baseUrl()}/billing?checkout=success`,
    cancel_url: `${baseUrl()}/billing?checkout=cancelled`,
  });
  if (!session.url) throw new Error("Stripe returned a checkout session without a URL");
  return session.url;
}

export async function createPortal(u: ApiUser): Promise<string> {
  const stripe = stripeOrThrow();
  const { customerId } = await ensureCustomer(stripe, u);
  const session = await stripe.billingPortal.sessions.create({ customer: customerId, return_url: `${baseUrl()}/billing` });
  return session.url;
}

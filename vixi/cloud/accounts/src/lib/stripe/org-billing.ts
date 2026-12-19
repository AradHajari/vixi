import { eq } from "drizzle-orm";
import type { Stripe } from "stripe";
import { getDb } from "@/db";
import { orgBillingCustomer } from "@/db/schema/app";
import { organization } from "@/db/schema/auth";
import { ApiError, type ApiUser } from "../api";
import { recordAudit } from "../audit";
import { entitledOrgSubscription, memberCount } from "../orgs";
import type { BillingInterval } from "../plans";
import { resolvePrice } from "./catalog";
import { getStripe } from "./client";

/**
 * The Team plan: one Stripe subscription per organization, priced per seat, with the quantity
 * kept equal to the member count (prorated). Members get the Team plan while it is live. Without
 * Stripe keys the whole thing is off and organizations work on their members' own plans.
 */



function stripeOrThrow(): Stripe {
  const s = getStripe();
  if (!s) throw new ApiError(503, "billing_disabled", "Billing isn't set up on this server.");
  return s;
}

function baseUrl(): string {
  return new URL(process.env.VIXI_BASE_URL ?? "http://localhost").origin;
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
    success_url: `${baseUrl()}/org?checkout=success`,
    cancel_url: `${baseUrl()}/org`,
  });
  if (!session.url) throw new Error("Stripe returned a checkout session without a URL");
  await recordAudit({ userId: u.id, orgId, action: "billing.team_checkout", data: { seats, interval } });
  return session.url;
}

export async function createTeamPortal(orgId: string): Promise<string> {
  const stripe = stripeOrThrow();
  const row = (await getDb().select().from(orgBillingCustomer).where(eq(orgBillingCustomer.orgId, orgId)).limit(1))[0];
  if (!row) throw new ApiError(404, "no_billing", "Your organization has no billing account yet.");
  const session = await stripe.billingPortal.sessions.create({ customer: row.stripeCustomerId, return_url: `${baseUrl()}/org` });
  return session.url;
}


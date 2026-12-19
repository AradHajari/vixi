import { Stripe } from "stripe";

let client: Stripe | null | undefined;

/** The Stripe client, or null when billing is not configured (self-host without Stripe). */
export function getStripe(): Stripe | null {
  if (client !== undefined) return client;
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  client = key
    ? new Stripe(key, { maxNetworkRetries: 2, timeout: 20_000, appInfo: { name: "vixi-accounts" } })
    : null;
  return client;
}

export function setStripeForTests(s: Stripe | null | undefined): void {
  client = s;
}

export function billingEnabled(): boolean {
  return getStripe() !== null;
}

import type { Stripe } from "stripe";
import {
  PAID_PLAN_IDS,
  PLANS,
  priceLookupKey,
  type BillingInterval,
  type PaidPlanId,
} from "../plans";

/**
 * Stripe prices are found by lookup key and must match the catalogue exactly (CAD, amount,
 * interval, recurring). A mismatch is refused, so a price edited in the Dashboard can never charge
 * a different amount than the site shows.
 */

export class PriceDriftError extends Error {}

const CACHE_MS = 10 * 60 * 1000;
let cache: { at: number; prices: Map<string, Stripe.Price> } | undefined;

export function clearPriceCache(): void {
  cache = undefined;
}

export function checkPrice(price: Stripe.Price, plan: PaidPlanId, interval: BillingInterval): void {
  const expected = PLANS[plan].priceCents[interval];
  const problems: string[] = [];
  if (!price.active) problems.push("inactive");
  if (price.currency !== "cad") problems.push(`currency ${price.currency}`);
  if (price.unit_amount !== expected) problems.push(`amount ${price.unit_amount} != ${expected}`);
  if (price.type !== "recurring" || price.recurring?.interval !== interval || price.recurring.interval_count !== 1) {
    problems.push("recurrence");
  }
  if (problems.length) throw new PriceDriftError(`Stripe price ${price.id} for ${plan}/${interval}: ${problems.join(", ")}`);
}

export async function resolvePrice(stripe: Stripe, plan: PaidPlanId, interval: BillingInterval): Promise<Stripe.Price> {
  const key = priceLookupKey(plan, interval);
  if (!cache || Date.now() - cache.at > CACHE_MS) {
    const keys = PAID_PLAN_IDS.flatMap((p) => [priceLookupKey(p, "month"), priceLookupKey(p, "year")]);
    const list = await stripe.prices.list({ lookup_keys: keys, active: true, limit: keys.length });
    cache = { at: Date.now(), prices: new Map(list.data.map((p) => [p.lookup_key ?? "", p])) };
  }
  const price = cache.prices.get(key);
  if (!price) throw new PriceDriftError(`No active Stripe price with lookup key ${key}. Run pnpm stripe:setup.`);
  checkPrice(price, plan, interval);
  return price;
}

/** Map a Stripe price back to our plan, or null for a price that is not one of ours. */
export function planFromPrice(price: Pick<Stripe.Price, "lookup_key">): { plan: PaidPlanId; interval: BillingInterval } | null {
  for (const plan of PAID_PLAN_IDS) {
    for (const interval of ["month", "year"] as const) {
      if (price.lookup_key === priceLookupKey(plan, interval)) return { plan, interval };
    }
  }
  return null;
}

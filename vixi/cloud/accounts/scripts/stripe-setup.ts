/**
 * Create (or check) the Vixi products and prices in a Stripe account: Plus and Pro, CAD, monthly
 * and yearly, found by lookup key `vixi_<plan>_<monthly|yearly>`. Idempotent: an existing price
 * with the right amount is kept; a drifted one is replaced by a new price that takes over the
 * lookup key (Stripe prices are immutable). Run once per Stripe account (test and live):
 *
 *   STRIPE_SECRET_KEY=sk_test_... pnpm stripe:setup
 */
import { Stripe } from "stripe";
import { HANDLED_EVENTS } from "../src/lib/stripe/webhook";
import { PAID_PLAN_IDS, PLANS, priceLookupKey, type BillingInterval } from "../src/lib/plans";

const key = process.env.STRIPE_SECRET_KEY?.trim();
if (!key) {
  console.error("Set STRIPE_SECRET_KEY first.");
  process.exit(1);
}
const stripe = new Stripe(key);

async function product(plan: (typeof PAID_PLAN_IDS)[number]): Promise<Stripe.Product> {
  const found = await stripe.products.search({ query: `metadata['vixi_plan']:'${plan}'` });
  const existing = found.data[0];
  const fields = { name: `Vixi ${PLANS[plan].name}`, description: PLANS[plan].summary };
  if (existing) return stripe.products.update(existing.id, { ...fields, active: true });
  return stripe.products.create({ ...fields, metadata: { vixi_plan: plan }, tax_code: "txcd_10103001" });
}

async function main(): Promise<void> {
  for (const plan of PAID_PLAN_IDS) {
    const prod = await product(plan);
    for (const interval of ["month", "year"] as BillingInterval[]) {
      const lookup = priceLookupKey(plan, interval);
      const amount = PLANS[plan].priceCents[interval];
      const current = (await stripe.prices.list({ lookup_keys: [lookup], active: true, limit: 1 })).data[0];
      const ok =
        current &&
        current.currency === "cad" &&
        current.unit_amount === amount &&
        current.recurring?.interval === interval &&
        current.recurring.interval_count === 1 &&
        current.product === prod.id;
      if (ok) {
        console.log(`ok       ${lookup}  ${current.id}  CAD ${(amount / 100).toFixed(2)}/${interval}`);
        continue;
      }
      const created = await stripe.prices.create({
        product: prod.id,
        currency: "cad",
        unit_amount: amount,
        recurring: { interval, interval_count: 1 },
        tax_behavior: "exclusive",
        lookup_key: lookup,
        transfer_lookup_key: true,
        metadata: { vixi_plan: plan, vixi_interval: interval },
      });
      if (current) await stripe.prices.update(current.id, { active: false });
      console.log(`created  ${lookup}  ${created.id}  CAD ${(amount / 100).toFixed(2)}/${interval}`);
    }
  }
  console.log("\nWebhook endpoint: https://app.<domain>/api/stripe/webhook");
  console.log(`Events: ${[...HANDLED_EVENTS].join(", ")}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

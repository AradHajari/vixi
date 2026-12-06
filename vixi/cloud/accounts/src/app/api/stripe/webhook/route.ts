import { json } from "@/lib/api";
import { logger } from "@/lib/logger";
import { getStripe } from "@/lib/stripe/client";
import { processStripeEvent } from "@/lib/stripe/webhook";

export const dynamic = "force-dynamic";

/** Stripe signature auth. Answers 400 for a bad signature and 500 (Stripe retries) on failure. */
export async function POST(req: Request): Promise<Response> {
  const stripe = getStripe();
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!stripe || !secret) return json({ error: "billing_disabled" }, { status: 503 });
  const signature = req.headers.get("stripe-signature");
  if (!signature) return json({ error: "missing_signature" }, { status: 400 });
  const raw = await req.text();
  let event;
  try {
    event = await stripe.webhooks.constructEventAsync(raw, signature, secret);
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "stripe webhook: bad signature");
    return json({ error: "invalid_signature" }, { status: 400 });
  }
  try {
    const outcome = await processStripeEvent(event, { stripe });
    return json({ received: true, outcome });
  } catch (err) {
    logger.error({ err, event: event.id, type: event.type }, "stripe webhook: processing failed");
    return json({ error: "processing_failed" }, { status: 500 });
  }
}

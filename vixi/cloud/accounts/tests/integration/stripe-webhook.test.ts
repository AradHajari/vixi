import { eq } from "drizzle-orm";
import { Stripe } from "stripe";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as webhook } from "@/app/api/stripe/webhook/route";
import { getDb } from "@/db";
import { auditEvent, billingCustomer, subscription } from "@/db/schema/app";
import { planForUser } from "@/lib/instances";
import { setStripeForTests } from "@/lib/stripe/client";
import { BASE, installFakes, resetDb, signUpVerified, type Harness } from "./helpers";

const SECRET = "whsec_test_secret_for_vitest_only";
const real = new Stripe("sk_test_unused", { apiVersion: "2026-11-18" as Stripe.LatestApiVersion });

type SubState = { status: Stripe.Subscription.Status; lookup: string; amount: number; interval: "month" | "year"; trialEnd?: number };

/**
 * A Stripe client whose subscription lookups come from a table, so the handler's re-fetch sees the
 * state each test sets. Signature checks use the real SDK.
 */
function fakeStripe(subs: Map<string, SubState>): Stripe {
  return {
    webhooks: real.webhooks,
    subscriptions: {
      retrieve: async (id: string) => {
        const s = subs.get(id);
        if (!s) throw new Error(`no subscription ${id}`);
        return {
          id,
          object: "subscription",
          customer: "cus_vixi_1",
          status: s.status,
          cancel_at_period_end: false,
          cancel_at: null,
          trial_end: s.trialEnd ?? null,
          items: {
            data: [
              {
                current_period_end: 1_900_000_000,
                price: { id: `price_${s.lookup}`, lookup_key: s.lookup, unit_amount: s.amount, currency: "cad", recurring: { interval: s.interval } },
              },
            ],
          },
        };
      },
    },
  } as unknown as Stripe;
}

function signed(event: Record<string, unknown>, secret = SECRET): Request {
  const payload = JSON.stringify(event);
  const header = real.webhooks.generateTestHeaderString({ payload, secret });
  return new Request(`${BASE}/api/stripe/webhook`, { method: "POST", headers: { "stripe-signature": header, "content-type": "application/json" }, body: payload });
}

function subEvent(id: string, type: string, subId: string, created = Math.floor(Date.now() / 1000)) {
  return { id, object: "event", type, created, api_version: "2026-11-18", data: { object: { id: subId, object: "subscription", customer: "cus_vixi_1" } } };
}

let h: Harness;
let userId: string;
const subs = new Map<string, SubState>();

beforeEach(async () => {
  await resetDb();
  h = installFakes();
  subs.clear();
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  setStripeForTests(fakeStripe(subs));
  ({ userId } = await signUpVerified(h, "pay@example.com"));
  await getDb().insert(billingCustomer).values({ userId, stripeCustomerId: "cus_vixi_1" });
});
afterEach(() => {
  setStripeForTests(undefined);
  delete process.env.STRIPE_WEBHOOK_SECRET;
});

describe("Stripe webhook", () => {
  it("rejects missing and forged signatures", async () => {
    const event = subEvent("evt_forged", "customer.subscription.created", "sub_1");
    const noSig = await webhook(new Request(`${BASE}/api/stripe/webhook`, { method: "POST", body: JSON.stringify(event) }));
    expect(noSig.status).toBe(400);
    const forged = await webhook(signed(event, "whsec_someone_else"));
    expect(forged.status).toBe(400);
    expect(await getDb().select().from(subscription)).toHaveLength(0);
  });

  it("activates a plan from a signed event and requests a sync", async () => {
    subs.set("sub_1", { status: "trialing", lookup: "vixi_plus_monthly", amount: 1499, interval: "month", trialEnd: 1_800_000_000 });
    const res = await webhook(signed(subEvent("evt_1", "customer.subscription.created", "sub_1")));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, outcome: "processed" });
    expect(await planForUser(userId)).toBe("plus");
    const [row] = await getDb().select().from(subscription).where(eq(subscription.id, "sub_1"));
    expect(row).toMatchObject({ plan: "plus", interval: "month", status: "trialing", userId });
    const [cust] = await getDb().select().from(billingCustomer).where(eq(billingCustomer.userId, userId));
    expect(cust?.trialUsedAt).toBeInstanceOf(Date);
    expect(h.jobs).toContainEqual({ userId, reason: "plan-changed" });
  });

  it("is idempotent: a replayed event changes nothing", async () => {
    subs.set("sub_1", { status: "active", lookup: "vixi_pro_yearly", amount: 29990, interval: "year" });
    const event = subEvent("evt_dup", "customer.subscription.updated", "sub_1");
    expect(await (await webhook(signed(event))).json()).toMatchObject({ outcome: "processed" });
    const jobsAfterFirst = h.jobs.length;
    expect(await (await webhook(signed(event))).json()).toMatchObject({ outcome: "duplicate" });
    expect(h.jobs.length).toBe(jobsAfterFirst);
    expect(await getDb().select().from(auditEvent).where(eq(auditEvent.action, "billing.subscription"))).toHaveLength(1);
  });

  it("follows the subscription's current state, whatever order events arrive in", async () => {
    subs.set("sub_1", { status: "active", lookup: "vixi_plus_monthly", amount: 1499, interval: "month" });
    await webhook(signed(subEvent("evt_a", "customer.subscription.created", "sub_1")));
    expect(await planForUser(userId)).toBe("plus");

    // Cancelled; a stale "updated" event delivered late re-fetches and sees the terminal state.
    subs.set("sub_1", { status: "canceled", lookup: "vixi_plus_monthly", amount: 1499, interval: "month" });
    await webhook(signed(subEvent("evt_b", "customer.subscription.deleted", "sub_1")));
    await webhook(signed(subEvent("evt_c", "customer.subscription.updated", "sub_1", 1)));
    expect(await planForUser(userId)).toBe("free");

    // A terminal subscription is never revived by a later snapshot.
    subs.set("sub_1", { status: "active", lookup: "vixi_plus_monthly", amount: 1499, interval: "month" });
    await webhook(signed(subEvent("evt_d", "customer.subscription.updated", "sub_1")));
    expect(await planForUser(userId)).toBe("free");
  });

  it("finds the subscription on invoice events (parent.subscription_details)", async () => {
    subs.set("sub_inv", { status: "past_due", lookup: "vixi_plus_monthly", amount: 1499, interval: "month" });
    const event = {
      id: "evt_inv",
      object: "event",
      type: "invoice.payment_failed",
      created: 1,
      data: { object: { id: "in_1", object: "invoice", parent: { subscription_details: { subscription: "sub_inv" } } } },
    };
    expect((await webhook(signed(event))).status).toBe(200);
    const [row] = await getDb().select().from(subscription).where(eq(subscription.id, "sub_inv"));
    expect(row?.status).toBe("past_due");
    // past_due keeps the plan while Stripe retries the card.
    expect(await planForUser(userId)).toBe("plus");
  });

  it("ignores events it does not handle and prices that are not Vixi plans", async () => {
    const ignored = await webhook(signed({ id: "evt_x", object: "event", type: "charge.refunded", created: 1, data: { object: {} } }));
    expect(await ignored.json()).toMatchObject({ outcome: "ignored" });
    subs.set("sub_other", { status: "active", lookup: "someone_elses_price", amount: 100, interval: "month" });
    await webhook(signed(subEvent("evt_o", "customer.subscription.created", "sub_other")));
    expect(await planForUser(userId)).toBe("free");
  });
});

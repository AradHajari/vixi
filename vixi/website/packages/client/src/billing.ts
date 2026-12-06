// Plan checkout logic shared by web and mobile (docs/BILLING.md): subscribe on a saved card; if no free trial is
// available, ask before charging today; confirm 3-D Secure when the processor asks; then re-sync from the server.
import type { Billing, BillingInterval, PaidPlanId, PlanId, SubscribeResult } from "@hermes/protocol";

export interface PlanCheckoutDeps {
  subscribe(body: { plan: PaidPlanId; interval: BillingInterval; paymentMethodId?: string; acceptNoTrial?: boolean }): Promise<SubscribeResult>;
  changePlan(plan: PlanId, interval: BillingInterval): Promise<SubscribeResult>;
  syncBilling(body?: { fake3ds?: "complete" | "fail" }): Promise<Billing>;
  /** "This card already had a trial; start today at CA$14.99/month?" → true to continue. */
  confirmNoTrial(message: string): Promise<boolean>;
  /**
   * Confirms a SetupIntent (trial: authorize future charges) or PaymentIntent (charged today) with the bank.
   * Stripe mode: Stripe.js / the mobile SDK. Fake mode: a simulated bank dialog returning its choice.
   * Resolves the fake3ds choice in fake mode, or undefined after a real confirmation; throws on failure/cancel.
   */
  confirmIntent(clientSecret: string, kind: "setup" | "payment"): Promise<"complete" | "fail" | undefined>;
}

export type CheckoutOutcome = { status: "done"; billing: Billing } | { status: "cancelled" };

function isTrialUnavailable(e: unknown): e is { code: string; message: string } {
  return !!e && typeof e === "object" && (e as { code?: unknown }).code === "trial_unavailable";
}

async function finish(deps: PlanCheckoutDeps, r: SubscribeResult): Promise<Billing> {
  if (!r.clientSecret || !r.intentType) return r.billing;
  const fake = await deps.confirmIntent(r.clientSecret, r.intentType);
  return deps.syncBilling(fake ? { fake3ds: fake } : {});
}

/**
 * Start a paid plan (trial when eligible). `acceptNoTrial`: the checkout already showed "charged today" for this card
 * (`trialFor` was false), so subscribe without the trial and without asking again. `confirmNoTrial` stays the fallback
 * for a trial that became unavailable meanwhile (e.g. the card was just claimed by another account).
 */
export async function startPlan(deps: PlanCheckoutDeps, plan: PaidPlanId, interval: BillingInterval, paymentMethodId?: string, acceptNoTrial?: boolean): Promise<CheckoutOutcome> {
  let r: SubscribeResult;
  try {
    r = await deps.subscribe({ plan, interval, paymentMethodId, ...(acceptNoTrial ? { acceptNoTrial: true } : {}) });
  } catch (e) {
    if (!isTrialUnavailable(e)) throw e;
    if (!(await deps.confirmNoTrial(e.message))) return { status: "cancelled" };
    r = await deps.subscribe({ plan, interval, paymentMethodId, acceptNoTrial: true });
  }
  return { status: "done", billing: await finish(deps, r) };
}

/** Change plan (upgrade now, downgrade/interval at period end, Free = cancel at period end). */
export async function switchPlan(deps: PlanCheckoutDeps, plan: PlanId, interval: BillingInterval): Promise<Billing> {
  return finish(deps, await deps.changePlan(plan, interval));
}

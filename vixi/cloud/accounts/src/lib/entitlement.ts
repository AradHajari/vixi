/** Subscription states that grant the paid plan. `past_due` keeps it while Stripe retries. */
export const ENTITLED_STATUSES = ["active", "trialing", "past_due"] as const;

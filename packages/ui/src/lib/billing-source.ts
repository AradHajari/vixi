import { uiText } from "./ui-text";
import { PROVIDER_LABEL, type Billing, type BillingSource } from "@hermes/protocol";

/**
 * The App Store / Google Play subscription that sets the account's plan, or null when the plan is billed by Stripe (or
 * there is none). The server answers 409 store_managed to every Stripe action (change, cancel, card) for such a plan,
 * so the billing page shows where to manage it instead of those controls.
 */
export function storeManagedSource(b: Pick<Billing, "plan" | "sources">): BillingSource | null {
  const live = (b.sources ?? []).filter((s) => s.status !== "expired" && s.status !== "refunded");
  const own = [...live].sort((x, y) => Number(y.plan === b.plan) - Number(x.plan === b.plan))[0];
  return own && own.provider !== "stripe" ? own : null;
}

export const storeManagedText = (s: BillingSource) =>
  uiText("billingSource.storeManaged", "Billed through {provider}. Change or cancel it there; changes show up here automatically.", { provider: PROVIDER_LABEL[s.provider] });

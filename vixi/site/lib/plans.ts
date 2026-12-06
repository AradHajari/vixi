/**
 * Personal plans: the one place prices live. Copy (names, lines, features) is in messages/en/pricing.json under
 * pricing.plans.<id>. Prices are in Canadian dollars; yearly = 10 × monthly ("2 months free").
 * Change a price here and both the cards and the structured data follow.
 */
import { APP_URL } from "./site";

export const CURRENCY = "CAD";
export const CURRENCY_PREFIX = "CA$";

export type PlanId = "free" | "plus" | "pro";

export type Plan = {
  id: PlanId;
  /** Price per month on monthly billing; null = free. */
  monthly: number | null;
  /** Price per year on yearly billing; null = free. */
  yearly: number | null;
  /** Number of feature lines in pricing.plans.<id>.features. */
  featureCount: number;
  featured?: boolean;
  /** Where the button goes. */
  href: string;
};

export const PLANS: Plan[] = [
  { id: "free", monthly: null, yearly: null, featureCount: 5, href: "/downloads" },
  { id: "plus", monthly: 14.99, yearly: 149.9, featureCount: 5, featured: true, href: APP_URL },
  { id: "pro", monthly: 29.99, yearly: 299.9, featureCount: 5, href: APP_URL },
];

/** "CA$14.99", "CA$149.90". */
export const formatPrice = (n: number) => `${CURRENCY_PREFIX}${n.toFixed(2)}`;

/**
 * The plan catalogue: the one place plan facts live. Prices are Canadian dollars in cents and are
 * tax-exclusive. Stripe prices are found by lookup key (`vixi_<plan>_<interval>`) and checked
 * against these amounts before use, so a drifted Stripe price is refused instead of charged.
 */

export const PLAN_IDS = ["free", "plus", "pro", "team"] as const;
export type PlanId = (typeof PLAN_IDS)[number];
/** Plans with a Stripe price. Team is bought by an organization, per seat (quantity = members). */
export const PAID_PLAN_IDS = ["plus", "pro", "team"] as const;
export type PaidPlanId = (typeof PAID_PLAN_IDS)[number];
/** Plans a person buys for themselves on /billing. */
export const PERSONAL_PLAN_IDS = ["plus", "pro"] as const;
export type PersonalPlanId = (typeof PERSONAL_PLAN_IDS)[number];
export type BillingInterval = "month" | "year";

export interface Plan {
  id: PlanId;
  name: string;
  /** User-facing description of the model tier. Model ids never appear in UI copy. */
  intelligence: string;
  summary: string;
  priceCents: { month: number; year: number };
  /** Default model alias (LiteLLM) and all aliases the plan's key may use. */
  defaultModel: string;
  models: readonly string[];
  /** Daily model allowance in USD, enforced by the LiteLLM key budget. */
  dailyUsd: number;
  /** Whether the owner may keep their Vixi awake (no sleep when idle). */
  keepAwake: boolean;
  trialDays: number;
  features: readonly string[];
}

const FAST = "claude-haiku-5-5";
const BEST = "claude-sonnet-5-5";

/** User-facing names for the model aliases (raw ids never appear in UI copy). */
export const MODEL_INFO: Record<string, { label: string; tier: "best" | "fast" }> = {
  [BEST]: { label: "Best", tier: "best" },
  [FAST]: { label: "Fast", tier: "fast" },
  "gemini-pro": { label: "Gemini", tier: "best" },
  "gemini-flash": { label: "Gemini Fast", tier: "fast" },
};

export function describeModel(id: string): { id: string; label: string; tier: "best" | "fast" } {
  return { id, ...(MODEL_INFO[id] ?? { label: id, tier: "best" }) };
}

export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: "free",
    name: "Free",
    intelligence: "Everyday",
    summary: "Your own private Vixi, on the web and in the apps.",
    priceCents: { month: 0, year: 0 },
    defaultModel: FAST,
    models: [FAST],
    dailyUsd: 0.5,
    keepAwake: false,
    trialDays: 0,
    features: ["Your own private Vixi", "Web, desktop and mobile apps", "All connections"],
  },
  plus: {
    id: "plus",
    name: "Plus",
    intelligence: "Smarter",
    summary: "A smarter model and a bigger daily allowance.",
    priceCents: { month: 1499, year: 14990 },
    defaultModel: BEST,
    models: [BEST, FAST],
    dailyUsd: 5,
    keepAwake: false,
    trialDays: 30,
    features: ["Everything in Free", "Smarter model", "10× the daily allowance"],
  },
  pro: {
    id: "pro",
    name: "Pro",
    intelligence: "Most capable",
    summary: "The most capable setup, and Vixi can stay awake around the clock.",
    priceCents: { month: 2999, year: 29990 },
    defaultModel: BEST,
    models: [BEST, FAST],
    dailyUsd: 15,
    keepAwake: true,
    trialDays: 30,
    features: ["Everything in Plus", "30× the daily allowance", "Keep Vixi awake", "Priority support"],
  },
  team: {
    id: "team",
    name: "Team",
    intelligence: "Most capable",
    summary: "Pro for everyone in your organization, with admin controls, single sign-on and team skills.",
    // Per seat; the organization pays for one seat per member.
    priceCents: { month: 3499, year: 34990 },
    defaultModel: BEST,
    models: [BEST, FAST],
    dailyUsd: 15,
    keepAwake: true,
    trialDays: 0,
    features: ["Everything in Pro, for every member", "Single sign-on (SAML, OIDC)", "Policies and audit log", "Team skills"],
  },
};

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && (PLAN_IDS as readonly string[]).includes(value);
}

export function isPaidPlanId(value: unknown): value is PaidPlanId {
  return typeof value === "string" && (PAID_PLAN_IDS as readonly string[]).includes(value);
}

export function isPersonalPlanId(value: unknown): value is PersonalPlanId {
  return typeof value === "string" && (PERSONAL_PLAN_IDS as readonly string[]).includes(value);
}

export function priceLookupKey(plan: PaidPlanId, interval: BillingInterval): string {
  return `vixi_${plan}_${interval === "month" ? "monthly" : "yearly"}`;
}

/** Parse "free=0.5,plus=5,pro=15" style overrides. Unknown plans or bad numbers throw. */
export function parsePlanMap(raw: string | undefined): Partial<Record<PlanId, string>> {
  if (!raw) return {};
  const out: Partial<Record<PlanId, string>> = {};
  for (const part of raw.split(",")) {
    const [key, value] = part.split("=").map((s) => s.trim());
    if (!key || !value) continue;
    if (!isPlanId(key)) throw new Error(`Unknown plan in override: ${key}`);
    out[key] = value;
  }
  return out;
}

export interface EffectivePlan extends Plan {}

/** The plan with deployment overrides applied (daily allowance and default model). */
export function effectivePlan(
  id: PlanId,
  overrides: { dailyUsd?: string | undefined; models?: string | undefined } = {},
): EffectivePlan {
  const base = PLANS[id];
  const daily = parsePlanMap(overrides.dailyUsd)[id];
  const model = parsePlanMap(overrides.models)[id];
  const dailyUsd = daily === undefined ? base.dailyUsd : Number(daily);
  if (!Number.isFinite(dailyUsd) || dailyUsd < 0) throw new Error(`Bad daily allowance for ${id}: ${daily}`);
  const defaultModel = model ?? base.defaultModel;
  const models = base.models.includes(defaultModel) ? base.models : [defaultModel, ...base.models];
  return { ...base, dailyUsd, defaultModel, models };
}

export function formatCad(cents: number): string {
  return new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(cents / 100);
}

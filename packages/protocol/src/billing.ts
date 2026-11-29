// Hermes plans and billing (docs/BILLING.md). Single source of plan data for control, web, mobile and the mocks.
// User-facing copy NEVER names models: plans are described by intelligence level ("Everyday" / "Smarter" / "Most
// capable") and features. `models` is internal (control + instance only). Each plan's daily usage allowance and the words
// that explain it live in plan-usage.ts (owner policy 2026-11-09: the AI states the plan, the limit and why it stopped).
import { z } from "zod";
import type { PaymentMethod, PaymentsConfig } from "./payments.ts";
import { NEON_HIGH, NEON_LOW, NEON_MEDIUM } from "./models.ts";

export const PLAN_IDS = ["free", "plus", "pro"] as const;
export type PlanId = (typeof PLAN_IDS)[number];
export type PaidPlanId = Exclude<PlanId, "free">;
export const BILLING_INTERVALS = ["month", "year"] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

export const PlanIdSchema = z.enum(PLAN_IDS);
export const PaidPlanIdSchema = z.enum(["plus", "pro"]);
export const IntervalSchema = z.enum(BILLING_INTERVALS);

/** Days of free trial on a paid plan (card required; first charge on day 31). */
export const TRIAL_DAYS = 30;
/** The in-app "trial ends soon" notice starts this long before the first charge (Stripe's trial_will_end timing). */
export const TRIAL_REMINDER_MS = 3 * 24 * 3600_000;
export const PLAN_CURRENCY = "CAD";
/** A failed renewal keeps the paid plan this long (past_due) while payment is retried; then the plan moves to Free. */
export const PAST_DUE_GRACE_DAYS = 14;
/** Our own retries (days after the first failure) when the processor isn't retrying the invoice itself. */
export const PAST_DUE_RETRY_DAYS = [1, 3, 5, 7, 10] as const;

export type Intelligence = "Everyday" | "Smarter" | "Most capable";

/** What clients get in `GET /v1/config` → `plans` (no model ids). Prices in CAD minor units (cents). */
export interface PlanInfo {
  id: PlanId;
  name: string;
  tagline: string;
  intelligence: Intelligence;
  currency: "CAD";
  prices: { month: number; year: number };
  /** 0 for Free. */
  trialDays: number;
  /** Short feature list, plan-specific first ("Everything in Plus" style lines included). */
  features: string[];
}

/** Internal plan definition: PlanInfo + the models behind it (never sent to UI clients). */
export interface PlanDef extends PlanInfo {
  models: { default: string; allowed: readonly string[] };
}

export const PLANS: readonly PlanDef[] = [
  {
    id: "free", name: "Free", tagline: "Your own Vixi, every day.", intelligence: "Everyday", currency: "CAD",
    prices: { month: 0, year: 0 }, trialDays: 0,
    features: [
      "Everyday intelligence",
      "Your own private Vixi in the cloud",
      "Web app and Android app (iPhone coming soon)",
      "All connections",
      "In-chat payments, always with your approval",
    ],
    models: { default: "gemini-3.8-flash", allowed: ["gemini-3.8-flash"] },
  },
  {
    id: "plus", name: "Plus", tagline: "Smarter help for more of your day.", intelligence: "Smarter", currency: "CAD",
    prices: { month: 1499, year: 14990 }, trialDays: TRIAL_DAYS,
    features: [
      "Smarter intelligence",
      "Everything in Free",
      "Priority wake",
    ],
    models: { default: "gemini-3.8-flash", allowed: ["gemini-3.8-flash"] },
  },
  {
    id: "pro", name: "Pro", tagline: "The most capable Vixi.", intelligence: "Most capable", currency: "CAD",
    prices: { month: 2999, year: 29990 }, trialDays: TRIAL_DAYS,
    features: [
      "Most capable intelligence",
      "Everything in Plus",
      "Always-on option (keep awake)",
      "Best-of-two coding",
      "Multiple computers",
      "Early features and priority support",
    ],
    // Top plan: neon only for chat. Best = neon thinking high, Default (no pick) = neon thinking medium, Fast = neon thinking low; background work (titles, side tasks) = low (models.ts).
    // `gemini-4-neon` (chats locked to it before the levels) and flash (server-side utilities) stay allowed but are not offered.
    models: { default: NEON_MEDIUM, allowed: [NEON_HIGH, NEON_MEDIUM, NEON_LOW, "gemini-4-neon", "gemini-3.8-flash"] },
  },
];

export function planDef(id: PlanId): PlanDef {
  return PLANS.find((p) => p.id === id) ?? PLANS[0]!;
}
/** The client-safe view of a plan (drops `models`). */
export function planInfo(p: PlanDef): PlanInfo {
  const { models: _m, ...info } = p;
  return { ...info, prices: { ...info.prices }, features: [...info.features] };
}
export const PUBLIC_PLANS: readonly PlanInfo[] = PLANS.map(planInfo);

/** Image generation model on every plan's model key (the instance's `image_generate` tool; docs/FILES.md). Not a chat
 * model: never in `models.allowed`. Billed per image in usage like any other request. */
export const IMAGE_MODELS: readonly string[] = ["gemini-nano-banana-2.1"];

export const PLAN_RANK: Record<PlanId, number> = { free: 0, plus: 1, pro: 2 };
export const isPaidPlan = (p: PlanId): p is PaidPlanId => p !== "free";

/** Stripe Price lookup keys (control resolves prices by these, never by hard-coded ids). */
export const PRICE_LOOKUP_KEYS: Record<PaidPlanId, Record<BillingInterval, string>> = {
  plus: { month: "plus_monthly", year: "plus_yearly" },
  pro: { month: "pro_monthly", year: "pro_yearly" },
};
export function lookupKeyFor(plan: PaidPlanId, interval: BillingInterval): string {
  return PRICE_LOOKUP_KEYS[plan][interval];
}
export function planFromLookupKey(key: string | null | undefined): { plan: PaidPlanId; interval: BillingInterval } | null {
  for (const plan of ["plus", "pro"] as const) {
    for (const interval of BILLING_INTERVALS) if (PRICE_LOOKUP_KEYS[plan][interval] === key) return { plan, interval };
  }
  return null;
}

/**
 * How a plan change is applied (docs/BILLING.md): a higher plan is immediate and prorated; a lower paid plan or an
 * interval change on the same plan waits for the end of the period; Free means cancel at period end.
 */
export type ChangeKind = "none" | "upgrade" | "downgrade" | "interval" | "cancel";
export function classifyChange(from: { plan: PlanId; interval: BillingInterval | null }, to: { plan: PlanId; interval: BillingInterval }): ChangeKind {
  if (to.plan === "free") return from.plan === "free" ? "none" : "cancel";
  if (from.plan === to.plan) return from.interval === to.interval ? "none" : "interval";
  return PLAN_RANK[to.plan] > PLAN_RANK[from.plan] ? "upgrade" : "downgrade";
}

/** Server-side feature gates. */
export type GatedFeature = "keepAwake" | "bestOfTwo" | "multipleComputers";
export const FEATURE_PLAN: Record<GatedFeature, PaidPlanId> = { keepAwake: "pro", bestOfTwo: "pro", multipleComputers: "pro" };
const FEATURE_LABEL: Record<GatedFeature, string> = {
  keepAwake: "Keeping Vixi awake", bestOfTwo: "Best-of-two coding", multipleComputers: "Connecting more than one computer",
};
export function hasFeature(plan: PlanId, f: GatedFeature): boolean {
  return PLAN_RANK[plan] >= PLAN_RANK[FEATURE_PLAN[f]];
}
/** The friendly error text for a gated feature ("upgrade_required"). */
export function upgradeMessage(f: GatedFeature): string {
  const p = planDef(FEATURE_PLAN[f]);
  return `${FEATURE_LABEL[f]} is part of Vixi AI ${p.name}. Upgrade to ${p.name} to turn it on — it starts with a 1-month free trial.`;
}

// ---------------------------------------------------------------- API shapes

export type BillingStatus = "free" | "trialing" | "active" | "past_due" | "canceled";

export interface BillingPaymentMethod { id: string; label: string; brand: string; last4: string; expMonth: number | null; expYear: number | null }

/** `GET /v1/billing` */
export interface Billing {
  /** The plan the user has right now (entitlements follow it). */
  plan: PlanId;
  /**
   * free: on Free; trialing / active / past_due: a paid plan (past_due = a renewal payment failed and is being retried);
   * canceled: back on Free because a paid plan ended (see `endedAt`).
   */
  status: BillingStatus;
  interval: BillingInterval | null;
  trialEndsAt: string | null;
  /** End of the current billing period (= the first charge while trialing). */
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** A downgrade / interval change waiting for the end of the period. */
  scheduledChange: { plan: PlanId; interval: BillingInterval; at: string } | null;
  /** The card the subscription is charged to. */
  paymentMethod: BillingPaymentMethod | null;
  /** Whether a free trial is still available to this account (one per account and per card). */
  trialEligible: boolean;
  /** What the next charge will be (minor units, CAD) and when; null on Free or when canceling. */
  nextCharge: { amountMinor: number; currency: string; at: string } | null;
  /** When the last paid plan ended (status "canceled"). */
  endedAt: string | null;
  /** Why the last paid plan ended (status "canceled"): the renewal was never paid, or it was canceled. */
  endedReason: "payment_failed" | "canceled" | null;
  /**
   * A renewal payment failed (status "past_due"): since when, the next retry (null: none planned), and when the plan
   * moves to Free if it still isn't paid (PAST_DUE_GRACE_DAYS after the first failure).
   */
  pastDue: { since: string; retryAt: string | null; endsAt: string | null } | null;
  /** Granted by Hermes (team accounts); there is nothing to manage. */
  complimentary: boolean;
  /**
   * Every subscription that grants a plan right now, one per store (website = Stripe, iPhone = App Store, Android =
   * Google Play). `plan` above is the highest of them (effectivePlanOf). Empty on Free and for complimentary plans.
   * The top-level fields (status, interval, currentPeriodEnd, ...) describe the source that won.
   */
  sources: BillingSource[];
}

export const SubscribeBody = z.object({
  plan: PaidPlanIdSchema,
  interval: IntervalSchema,
  /** A saved card (`PaymentMethod.id`); defaults to the default saved card. */
  paymentMethodId: z.string().uuid().optional(),
  /** Subscribe even though no free trial is available (charged today). */
  acceptNoTrial: z.boolean().optional(),
});
export type SubscribeBody = z.infer<typeof SubscribeBody>;

/** `POST /v1/billing/subscribe` response. When `clientSecret` is set the client confirms it with Stripe.js / the mobile SDK, then calls `POST /v1/billing/sync`. */
export interface SubscribeResult {
  billing: Billing;
  clientSecret?: string;
  intentType?: "setup" | "payment";
}

export const ChangePlanBody = z.object({ plan: PlanIdSchema, interval: IntervalSchema });
export type ChangePlanBody = z.infer<typeof ChangePlanBody>;

export interface BillingInvoice {
  id: string; number: string | null;
  status: "draft" | "open" | "paid" | "uncollectible" | "void";
  amountMinor: number; currency: string; date: string;
  hostedUrl: string | null; pdfUrl: string | null;
}

export interface UsageDay {
  date: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; requests: number;
}
export interface UsageTotals { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; requests: number }
/** `GET /v1/billing/usage?days=30` — activity only (no cost, no model names, no limits). Costs: `GET /v1/usage` (usage.ts). */
export interface UsageReport { days: UsageDay[]; totals: UsageTotals }

export function emptyTotals(): UsageTotals {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0 };
}

// ---------------------------------------------------------------- display helpers (shared by web + mobile)

/** Plan prices with an explicit currency: 1499 → "CA$14.99" (2 decimals; whole amounts keep ".00" off: 0 → "CA$0"). */
export function formatPlanPrice(amountMinor: number, currency = PLAN_CURRENCY): string {
  const whole = amountMinor % 100 === 0;
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "symbol", minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 }).format(amountMinor / 100);
  } catch {
    return `${(amountMinor / 100).toFixed(whole ? 0 : 2)} ${currency}`;
  }
}

export function planPriceMinor(plan: PlanId, interval: BillingInterval): number {
  return planDef(plan).prices[interval];
}
/** Yearly saving vs 12 × monthly, in minor units. */
export function yearlySavingMinor(plan: PlanId): number {
  const p = planDef(plan).prices;
  return Math.max(0, p.month * 12 - p.year);
}
export function intervalLabel(i: BillingInterval | null): string {
  return i === "year" ? "yearly" : i === "month" ? "monthly" : "";
}
/** "Plus · Trial" / "Pro · Monthly" / "Free". */
export function billingSummary(b: Pick<Billing, "plan" | "status" | "interval">): string {
  const name = planDef(b.plan).name;
  if (b.plan === "free") return name;
  if (b.status === "trialing") return `${name} · Free trial`;
  return `${name} · ${b.interval === "year" ? "Yearly" : "Monthly"}`;
}
/** Calendar days from `now` to `iso` in the viewer's time zone (0 = today, 1 = tomorrow). DST-safe. */
export function calendarDaysUntil(iso: string, now = Date.now()): number {
  const a = new Date(now), b = new Date(iso);
  return Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86_400_000);
}
/** Calendar days left in a trial (0 = ends today, 1 = tomorrow; matches the date shown), or null when not trialing. */
export function trialDaysLeft(b: Pick<Billing, "status" | "trialEndsAt">, now = Date.now()): number | null {
  if (b.status !== "trialing" || !b.trialEndsAt) return null;
  return Math.max(0, calendarDaysUntil(b.trialEndsAt, now));
}
/** Whether starting a plan with this saved card gets the free trial (account AND card). */
export function trialFor(b: Pick<Billing, "trialEligible">, m: Pick<PaymentMethod, "trialAvailable"> | null | undefined): boolean {
  return b.trialEligible && m?.trialAvailable !== false;
}
/** Whether payments run against a test processor (Stripe test keys or the fake processor): show a "Test mode" badge. */
export function paymentsTestMode(c: Pick<PaymentsConfig, "processor" | "publishableKey" | "testMode"> | null | undefined): boolean {
  if (!c) return false;
  return c.testMode ?? (c.processor === "fake" || !!c.publishableKey?.startsWith("pk_test_"));
}
/** The "your trial ends soon" banner shows in the last 3 days of a trial that will convert. */
export function trialEndingSoon(b: Pick<Billing, "status" | "trialEndsAt" | "cancelAtPeriodEnd">, now = Date.now()): boolean {
  if (b.status !== "trialing" || !b.trialEndsAt || b.cancelAtPeriodEnd) return false;
  const left = Date.parse(b.trialEndsAt) - now;
  return left > 0 && left <= TRIAL_REMINDER_MS;
}

/** Free-plan Billing (used by control for users without a subscription, and by the mocks). */
export function freeBilling(trialEligible = true): Billing {
  return {
    plan: "free", status: "free", interval: null, trialEndsAt: null, currentPeriodEnd: null, cancelAtPeriodEnd: false,
    scheduledChange: null, paymentMethod: null, trialEligible, nextCharge: null, endedAt: null, endedReason: null, pastDue: null,
    complimentary: false, sources: [],
  };
}

// ---------------------------------------------------------------- subscription sources (web, App Store, Google Play)
// One plan per user on the server, purchasable on the website (Stripe) or in the iOS/Android apps (StoreKit / Play
// Billing, verified by control). Every store purchase is a "source"; the plan the user gets everywhere is the highest
// source that is entitled right now (effectivePlanOf). docs/runbooks/in-app-purchases.md.

export const SUBSCRIPTION_PROVIDERS = ["stripe", "apple", "google"] as const;
export type SubscriptionProvider = (typeof SUBSCRIPTION_PROVIDERS)[number];
export const SubscriptionProviderSchema = z.enum(SUBSCRIPTION_PROVIDERS);

/**
 * active / trialing: paid (or free trial) and renewing.
 * grace: a renewal payment failed and the store/processor is retrying; the plan is kept until `expiresAt` (null: until
 *   the store says otherwise).
 * canceled: auto-renew is off; the plan is kept until `expiresAt`, then it is over (cancelAtPeriodEnd = true).
 * expired / refunded: over, no plan.
 */
export const SOURCE_STATUSES = ["active", "trialing", "grace", "canceled", "expired", "refunded"] as const;
export type SourceStatus = (typeof SOURCE_STATUSES)[number];

/** A store renewal that is a little late (notification delay) keeps the plan this long past `expiresAt`. */
export const STORE_RENEWAL_LEEWAY_MS = 2 * 3600_000;

/** What the plan computation needs from a source (times in ms since epoch). */
export interface PlanSource {
  provider: SubscriptionProvider;
  plan: PaidPlanId;
  status: SourceStatus;
  /** End of the paid period / grace period. null = no end known (Stripe: the processor's status is authoritative). */
  expiresAt: number | null;
  /** A downgrade that applies at the end of the period (store "downgrade at renewal", Stripe scheduled change). */
  scheduledPlan?: PaidPlanId | null;
  scheduledAt?: number | null;
}

/** Whether a source grants its plan at `now` (also a QA comp row, control services/qa-comp.ts: status "canceled" = ends exactly at expiresAt). */
export function sourceEntitles(s: Pick<PlanSource, "status" | "expiresAt">, now: number): boolean {
  switch (s.status) {
    case "active": case "trialing":
      return s.expiresAt === null || now < s.expiresAt + STORE_RENEWAL_LEEWAY_MS;
    case "grace":
      return s.expiresAt === null || now < s.expiresAt;
    case "canceled":
      return s.expiresAt !== null && now < s.expiresAt;
    default:
      return false;
  }
}

/** The plan a source grants at `now` (a scheduled downgrade whose time has come applies). */
export function sourcePlanAt(s: PlanSource, now: number): PaidPlanId {
  return s.scheduledPlan && s.scheduledAt != null && now >= s.scheduledAt ? s.scheduledPlan : s.plan;
}

const PROVIDER_ORDER: Record<SubscriptionProvider, number> = { stripe: 0, apple: 1, google: 2 };

/**
 * THE effective plan: the highest plan among the sources that are entitled at `now`; Free when none. Ties go to the
 * source that lasts longest (no end > later end), then stripe > apple > google (so the website can manage it).
 */
export function effectivePlanOf<S extends PlanSource>(sources: readonly S[], now: number): { plan: PlanId; source: S | null } {
  let best: S | null = null;
  let bestPlan: PaidPlanId | null = null;
  const end = (s: S) => (s.expiresAt === null ? Infinity : s.expiresAt);
  for (const s of sources) {
    if (!sourceEntitles(s, now)) continue;
    const p = sourcePlanAt(s, now);
    if (!best || !bestPlan || PLAN_RANK[p] > PLAN_RANK[bestPlan]
      || (PLAN_RANK[p] === PLAN_RANK[bestPlan] && (end(s) > end(best) || (end(s) === end(best) && PROVIDER_ORDER[s.provider] < PROVIDER_ORDER[best.provider])))) {
      best = s; bestPlan = p;
    }
  }
  return best && bestPlan ? { plan: bestPlan, source: best } : { plan: "free", source: null };
}

export type ManageKind = "stripe_portal" | "apple_settings" | "google_play";
export interface BillingSourceManage { kind: ManageKind | null; url?: string }
export const STORE_MANAGE_URLS = {
  apple: "https://apps.apple.com/account/subscriptions",
  google: "https://play.google.com/store/account/subscriptions",
} as const;
/** Where a source is managed. Stripe: `POST /v1/billing/portal` (or the in-app billing page); stores: their deep link. */
export function manageFor(provider: SubscriptionProvider, productId?: string | null, packageName?: string | null): BillingSourceManage {
  if (provider === "apple") return { kind: "apple_settings", url: STORE_MANAGE_URLS.apple };
  if (provider === "google") {
    const q = productId && packageName ? `?sku=${encodeURIComponent(productId)}&package=${encodeURIComponent(packageName)}` : "";
    return { kind: "google_play", url: `${STORE_MANAGE_URLS.google}${q}` };
  }
  return { kind: "stripe_portal" };
}

/** One entry of `Billing.sources`. */
export interface BillingSource {
  provider: SubscriptionProvider;
  /** The plan this source grants right now. */
  plan: PaidPlanId;
  interval: BillingInterval | null;
  status: SourceStatus;
  /** When it renews (null when it won't: canceled, grace, or unknown). */
  renewsAt: string | null;
  /** When the paid period / grace period ends (null: unknown / processor-managed). */
  expiresAt: string | null;
  cancelAtPeriodEnd: boolean;
  /** Sandbox / test purchase (staging, TestFlight, Play license testers). */
  sandbox: boolean;
  manage: BillingSourceManage;
}

export const PROVIDER_LABEL: Record<SubscriptionProvider, string> = { stripe: "tavix.dev", apple: "the App Store", google: "Google Play" };
/** "You already have Plus through the App Store. Manage it there." */
export function alreadySubscribedMessage(s: Pick<BillingSource, "provider" | "plan">): string {
  const name = planDef(s.plan).name;
  return s.provider === "stripe"
    ? `You already have ${name} through ${PROVIDER_LABEL.stripe}. Manage it in Billing on the website.`
    : `You already have ${name} through ${PROVIDER_LABEL[s.provider]}. Manage it there.`;
}
/** Error code + `error.details` of a 409 when another store already provides the plan. */
export interface AlreadySubscribedDetails { source: BillingSource }

/** In-app product ids (same ids in App Store Connect and Play Console; Play base plan ids are free-form). */
export const STORE_PRODUCT_IDS: Record<PaidPlanId, Record<BillingInterval, string>> = {
  plus: { month: "tavix_plus_monthly", year: "tavix_plus_yearly" },
  pro: { month: "tavix_pro_monthly", year: "tavix_pro_yearly" },
};

/** `POST /v1/billing/purchase-intent` (before starting a purchase on any store). 409 already_subscribed when another store provides a plan. */
export const PurchaseIntentBody = z.object({ provider: SubscriptionProviderSchema, plan: PaidPlanIdSchema });
export type PurchaseIntentBody = z.infer<typeof PurchaseIntentBody>;
export interface PurchaseIntentResult {
  ok: true;
  /** StoreKit: pass as `appAccountToken` (= the user id, lowercase UUID). */
  appAccountToken: string;
  /** Play Billing: pass as `obfuscatedAccountId` (= lowercase hex SHA-256 of the user id). */
  obfuscatedAccountId: string;
  /** A source of the same provider that is already active (the store handles the upgrade/downgrade). */
  existing: BillingSource | null;
}

/** `POST /v1/billing/apple/verify`: a StoreKit 2 `Transaction.jwsRepresentation`. Returns `Billing`. */
export const AppleVerifyBody = z.object({ signedTransaction: z.string().min(20).max(20_000) });
export type AppleVerifyBody = z.infer<typeof AppleVerifyBody>;
/** `POST /v1/billing/google/verify`: from the Play Billing `Purchase`. Returns `Billing`. */
export const GoogleVerifyBody = z.object({ productId: z.string().min(1).max(200), purchaseToken: z.string().min(10).max(4096) });
export type GoogleVerifyBody = z.infer<typeof GoogleVerifyBody>;

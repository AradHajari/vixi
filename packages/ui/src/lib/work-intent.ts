/**
 * Where sign-in and sign-up send people, including the Vixi AI for Work path from the site:
 *
 *   /teams, /pricing "For teams" → /signup?plan=work[&tier=team|business][&interval=month|year]  (lib/work.ts)
 *   → after sign-up or sign-in → /app/work/onboarding?plan=<tier>&interval=<interval>
 *   → the wizard (create company → verify domain → connect apps → pick kits → invite); its seat checkout uses that
 *     plan and interval (POST /orgs/current/billing/checkout). Someone already in an org goes on to /app/work.
 *
 * An explicit `next` (an invite link, a deep link the app sent to sign-in) always wins over the plan intent.
 */
import type { BillingInterval, PlanId } from "@hermes/protocol";
import { safeNext } from "./format";

export type WorkTier = "team" | "business";
export type WorkIntent = { tier: WorkTier; interval: BillingInterval };

type Params = { get(name: string): string | null };

const PERSONAL_PLANS: readonly PlanId[] = ["free", "plus", "pro"];

const interval = (p: Params): BillingInterval => (p.get("interval") === "year" ? "year" : "month");

/** The site's "plan=work" intent; `plan=team|business` is accepted too. Null when the person came for a personal plan. */
export function workIntent(p: Params): WorkIntent | null {
  const plan = p.get("plan");
  if (plan !== "work" && plan !== "team" && plan !== "business") return null;
  const tier = p.get("tier") ?? plan;
  return { tier: tier === "business" ? "business" : "team", interval: interval(p) };
}

export function workOnboardingHref(w: WorkIntent): string {
  return `/app/work/onboarding?plan=${w.tier}&interval=${w.interval}`;
}

/** Reads the plan/interval the onboarding wizard was opened with (defaults: Team, monthly). */
export function onboardingPlan(p: Params | null | undefined): WorkIntent & { fromSite: boolean } {
  const plan = p?.get("plan");
  return { tier: plan === "business" ? "business" : "team", interval: p ? interval(p) : "month", fromSite: plan === "team" || plan === "business" };
}

/** A personal plan from the query (`plan=plus`), else Free. */
export function personalPlan(p: Params): PlanId {
  const q = p.get("plan");
  return PERSONAL_PLANS.includes(q as PlanId) ? (q as PlanId) : "free";
}

/** Where a new account goes: a paid personal plan continues to Plan & billing to add a card and start the trial. */
export function signupNext(plan: PlanId, iv: BillingInterval, next: string): string {
  return plan === "free" ? next : `/app/billing?start=${plan}&interval=${iv}`;
}

/** The page to land on after signing in or up. */
export function authNext(mode: "signin" | "signup", p: Params, plan: PlanId): string {
  const w = workIntent(p);
  if (!w && mode === "signup" && plan !== "free") return signupNext(plan, interval(p), "/app");
  const explicit = p.get("next");
  if (explicit) return safeNext(explicit);
  return w ? workOnboardingHref(w) : "/app";
}

/** Query to carry when switching between /signin and /signup, so the intent (invite, plan, education role) survives. */
export function switchQuery(p: Params): string {
  const q = new URLSearchParams();
  for (const k of ["next", "plan", "tier", "interval", "for"]) { const v = p.get(k); if (v) q.set(k, v); }
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** True when the person is on their way to accept a Vixi AI for Work invite. */
export const isInviteNext = (next: string) => next.startsWith("/app/work/join");

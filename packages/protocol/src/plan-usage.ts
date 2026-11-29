// Plan usage limits (owner policy 2026-11-09, QA-014; docs/BILLING.md "Plan usage limits").
//
// One allowance of AI use per plan per day covers EVERYTHING Vixi does for a person: every chat, its research teams
// (helpers), automations, images. Research teams have no budget of their own: they use as much of the allowance as the
// task needs. When the allowance is used up, the whole chat stops (the turn, its helpers, new messages) until the
// window resets or the person upgrades. Vixi cannot raise it. The model key's LiteLLM budget is the hard wall (it
// refuses every model call past the limit); the instance stops runs and refuses new turns with the words below, and
// the assistant is told the plan, the limit and the rules (instance prompt section).
//
// Amounts are US dollars of model use at list prices (the same prices Settings → Usage shows). Control may override the
// defaults with PLAN_DAILY_LIMITS_USD (e.g. "free=0.5,plus=5,pro=15").
import { PLAN_IDS, planDef, type PlanId } from "./billing.ts";

/**
 * The window every plan allowance is measured over (LiteLLM `budget_duration`). LiteLLM (>= 1.6x, here 1.104.3) aligns a
 * "1d" budget to the next 00:00 in its configured timezone (UTC: services/model-proxy/config.yaml sets none), so the
 * allowance is a calendar day in UTC, not a rolling 24 hours.
 */
export const PLAN_USAGE_WINDOW = "day" as const;
export const PLAN_USAGE_WINDOW_DURATION = "1d";

/** Default daily allowance per plan, USD of model use at list prices. */
/** `null` = no daily allowance (Pro: owner 2026-11-25, "remove allowances for the top plan"). */
export const PLAN_DAILY_LIMIT_USD: Readonly<Record<PlanId, number | null>> = { free: 0.5, plus: 5, pro: null };

/** Where the assistant warns that the allowance is running low. */
export const PLAN_USAGE_WARN_FRACTION = 0.75;

/** `PLAN_DAILY_LIMITS_USD` ("free=0.5,plus=5,pro=15"; any subset) over the defaults. Bad entries are ignored. */
export function parsePlanLimits(raw: string | null | undefined): Record<PlanId, number | null> {
  const out: Record<PlanId, number | null> = { ...PLAN_DAILY_LIMIT_USD };
  for (const part of (raw ?? "").split(",")) {
    const [k, v] = part.split("=").map((s) => s.trim());
    if (!(PLAN_IDS as readonly string[]).includes(k ?? "")) continue;
    if (v === "unlimited" || v === "none") { out[k as PlanId] = null; continue; }
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) out[k as PlanId] = n;
  }
  return out;
}

/** `GET /v1/usage/plan` and `GET /internal/instance/usage`. */
export interface PlanUsage {
  /** The person's own plan (also shown for an org member, whose model use the organization pays for). */
  plan: PlanId;
  planName: string;
  /** plan: the daily allowance below applies; organization: the organization's pooled credits apply instead. */
  scope: "plan" | "organization";
  window: typeof PLAN_USAGE_WINDOW;
  /** USD per window; null when the organization's credits apply. */
  limitUsd: number | null;
  /** USD used in the current window. */
  usedUsd: number;
  /** used / limit, 0..1; null without a limit. */
  fraction: number | null;
  reached: boolean;
  /** When the current window ends (ISO); null when unknown. */
  resetsAt: string | null;
  /** The next plan up (more allowance), or null on the top plan / in an organization. */
  upgradeTo: PlanId | null;
  /** The rules in plain words, for the assistant and the app. */
  policy: string;
  /** Why work stopped, for the person (only when `reached`). */
  message: string | null;
  /**
   * The same allowance in the money Settings → Usage shows (`GET /v1/usage/plan` only; S7): CAD at the Bank of Canada rate,
   * or USD when the rate is unavailable. Optional: older servers and the instance endpoint leave it out.
   */
  display?: PlanUsageDisplay;
}

/** `PlanUsage.display`: amounts in the person's display currency. */
export interface PlanUsageDisplay {
  currency: "CAD" | "USD";
  /** The daily allowance, used and left (never below 0), in `currency`. */
  limit: number;
  used: number;
  left: number;
}

/** Converts the USD window into display money (rate = `currency` per 1 USD). */
export function planUsageDisplay(u: Pick<PlanUsage, "limitUsd" | "usedUsd">, currency: PlanUsageDisplay["currency"], rate: number): PlanUsageDisplay | undefined {
  if (u.limitUsd === null || !(rate > 0)) return undefined;
  const r = (n: number) => Math.round(n * rate * 1e4) / 1e4;
  return { currency, limit: r(u.limitUsd), used: r(Math.min(u.usedUsd, u.limitUsd)), left: r(Math.max(0, u.limitUsd - u.usedUsd)) };
}

const usd = (n: number) => `US$${n.toFixed(2)}`;

export function nextPlan(plan: PlanId): PlanId | null {
  const i = PLAN_IDS.indexOf(plan);
  return i >= 0 && i < PLAN_IDS.length - 1 ? PLAN_IDS[i + 1]! : null;
}

/** "about 3 h 20 min" / "about 12 min" / "a moment". */
export function resetsInText(resetsAt: string | null, now = Date.now()): string | null {
  if (!resetsAt) return null;
  const ms = new Date(resetsAt).getTime() - now;
  if (!Number.isFinite(ms)) return null;
  if (ms <= 60_000) return "a moment";
  const min = Math.ceil(ms / 60_000);
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `about ${h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`}`;
}

/** The rules, as the assistant states them (also shown in the app). */
export function planUsagePolicy(plan: PlanId, limitUsd: number | null, scope: PlanUsage["scope"] = "plan"): string {
  const name = planDef(plan).name;
  if (scope === "plan" && limitUsd === null) return `Plan: Vixi AI ${name}. It has no daily AI allowance: chats, research teams, automations and images are not capped per day.`;
  if (scope === "organization" || limitUsd === null) {
    return `Model use is paid from the organization's monthly AI credits (managed by its admins), not from the ${name} plan's daily allowance. When those credits are used up, Vixi stops until an admin adds more.`;
  }
  const up = nextPlan(plan);
  return [
    `Plan: Vixi AI ${name}. It includes ${usd(limitUsd)} of AI use per day (list prices; it resets every day at 00:00 UTC).`,
    "That one allowance covers everything Vixi does for this person: every chat, research teams and helpers, automations and images. Research teams have no separate budget: they use as much of the allowance as the task needs.",
    "When the allowance is used up, the whole chat stops (the reply, its helpers and new messages) until it resets. Vixi cannot raise it.",
    up ? `Upgrading to ${planDef(up).name} gives a bigger daily allowance (Settings → Billing).` : "This is the largest plan.",
    "Exact usage: Settings → Usage.",
  ].join(" ");
}

/** What the person reads when work stops at the limit. */
export function planLimitMessage(plan: PlanId, resetsAt: string | null, now = Date.now()): string {
  const name = planDef(plan).name;
  const up = nextPlan(plan);
  const when = resetsInText(resetsAt, now);
  return [
    `You've used today's AI allowance on the ${name} plan, so Vixi stopped this chat and its helpers.`,
    "The allowance covers everything Vixi does for you: chats, research teams, automations and images.",
    when ? `It resets in ${when}.` : "It resets at 00:00 UTC.",
    up ? `Upgrade to ${planDef(up).name} for a bigger daily allowance.` : "",
  ].filter(Boolean).join(" ");
}

/** Builds the DTO from the measured window. */
export function planUsage(o: { plan: PlanId; scope: PlanUsage["scope"]; limitUsd: number | null; usedUsd: number; resetsAt: string | null; now?: number }): PlanUsage {
  const limit = o.scope === "organization" ? null : o.limitUsd;
  const used = Math.max(0, Math.round(o.usedUsd * 1e4) / 1e4);
  const reached = limit !== null && used >= limit;
  return {
    plan: o.plan, planName: planDef(o.plan).name, scope: o.scope, window: PLAN_USAGE_WINDOW, limitUsd: limit, usedUsd: used,
    fraction: limit ? Math.min(1, used / limit) : null, reached, resetsAt: o.resetsAt,
    upgradeTo: o.scope === "organization" ? null : nextPlan(o.plan),
    policy: planUsagePolicy(o.plan, limit, o.scope),
    message: reached ? planLimitMessage(o.plan, o.resetsAt, o.now) : null,
  };
}

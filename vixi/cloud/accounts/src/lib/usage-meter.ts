import type { Usage } from "./usage";

/**
 * What the allowance meter shows, from the same numbers as `/api/internal/usage`. The allowance is
 * the LiteLLM key's daily budget, which resets at 00:00 UTC (`budget_duration: 1d`); before the key
 * exists (`resetsAt` null) the next reset is still the coming UTC midnight.
 */
export interface MeterView {
  /** 0–100, for the bar. */
  percent: number;
  state: "ok" | "high" | "out";
  usedLabel: string;
  allowanceLabel: string;
  resetsAt: Date;
  /** "in 5 h 12 min", "in 40 min", "in under a minute". */
  resetsIn: string;
}

/** Dollars for the meter: cents precision, with "less than a cent" spelled out. */
export function meterUsd(n: number): string {
  if (n > 0 && n < 0.01) return "under $0.01";
  return `$${n.toFixed(2)}`;
}

export function nextUtcMidnight(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

export function durationLabel(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "in under a minute";
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `in ${m} min`;
  return m === 0 ? `in ${h} h` : `in ${h} h ${m} min`;
}

export function meterView(usage: Pick<Usage, "dailyAllowanceUsd" | "spentTodayUsd" | "resetsAt">, now = new Date()): MeterView {
  const allowance = usage.dailyAllowanceUsd;
  const spent = Math.max(0, usage.spentTodayUsd);
  const ratio = allowance > 0 ? spent / allowance : spent > 0 ? 1 : 0;
  const parsed = usage.resetsAt ? new Date(usage.resetsAt) : null;
  // A reset time in the past means LiteLLM has not rolled the budget yet: the next reset is what matters.
  const resetsAt = parsed && !Number.isNaN(parsed.getTime()) && parsed > now ? parsed : nextUtcMidnight(now);
  return {
    percent: Math.min(100, Math.round(ratio * 1000) / 10),
    state: ratio >= 1 ? "out" : ratio >= 0.8 ? "high" : "ok",
    usedLabel: meterUsd(spent),
    allowanceLabel: meterUsd(allowance),
    resetsAt,
    resetsIn: durationLabel(resetsAt.getTime() - now.getTime()),
  };
}

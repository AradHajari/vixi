// Pure rules of the "Coding agents and subscriptions" screen: card state, per-project policy edits, usage numbers.
import type { AgentInfo, AgentKey, AgentUsage, UsageWindow } from "./types";

/** Where a card is in its life. Green ("working") only ever follows a passed live check. */
export type CardState = "missing" | "needs_login" | "unverified" | "checking" | "working" | "failed" | "off";

export function cardState(a: AgentInfo, checking: boolean): CardState {
  if (checking) return "checking";
  if (a.id !== "hermes" && !a.installed) return "missing";
  if (!a.enabled) return "off";
  if (!a.loggedIn && !a.keySet && a.connect.some((c) => c !== "none")) return "needs_login";
  if (a.check.state === "ok") return "working";
  if (a.check.state === "failed") return "failed";
  return "unverified";
}

/** An agent a project may use: connected, verified, on. */
export const usable = (a: AgentInfo): boolean => a.enabled && a.check.state === "ok";

/** `allow: null` = every detected agent is allowed; a list = only those; an agent not listed is never used. */
export interface Policy { allow: string[] | null; defaultAgent: string; defaultModel: string | null }
export const isAllowed = (p: Policy, id: AgentKey): boolean => p.allow === null || p.allow.includes(id);

/** Turn one agent on or off for a project. Turning the default agent off moves the default to Vixi's own agent, which can always run. */
export function togglePolicy(p: Policy, id: AgentKey, on: boolean, everyId: AgentKey[]): Partial<Policy> {
  const current: string[] = p.allow ?? everyId;
  const next = on ? (current.includes(id) ? current : [...current, id]) : current.filter((x) => x !== id);
  // All allowed again: back to null so agents the user adds later are allowed too.
  const allow = everyId.every((x) => next.includes(x)) ? null : next;
  const patch: Partial<Policy> = { allow };
  if (!on && p.defaultAgent === id) patch.defaultAgent = "hermes";
  return patch;
}

export function formatTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k`;
  return String(Math.round(n));
}
export function formatCost(usd: number): string {
  return usd > 0 && usd < 0.01 ? "<$0.01" : `$${usd.toFixed(usd >= 100 ? 0 : 2)}`;
}

export const windowTone = (w: UsageWindow): "warn" | "danger" | undefined =>
  w.status === "limited" || (w.utilization ?? 0) >= 0.95 ? "danger" : w.status === "warning" || (w.utilization ?? 0) >= 0.8 ? "warn" : undefined;

/** The one window a compact meter shows: a limited one first, then the fullest, among those that report a number. */
export function headlineWindow(u: AgentUsage | undefined): UsageWindow | null {
  const ws = (u?.windows ?? []).filter((w) => w.utilization !== null);
  if (!ws.length) return null;
  return [...ws].sort((a, b) => Number(b.status === "limited") - Number(a.status === "limited") || (b.utilization ?? 0) - (a.utilization ?? 0))[0]!;
}

/** True when the provider gave no number at all (then the screen says "not reported" and shows only what Vixi counted). */
export const notReported = (u: AgentUsage | undefined): boolean => !u || u.source === "none" || u.source === "counted";

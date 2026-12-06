// Pure rules of the account menu's USAGE section: which rows, the tightest window, colors, reset wording. No invented numbers.
import type { AgentInfo, AgentKey, AgentUsage, UsageWindow } from "./agents/types";
import { AGENT_KEYS } from "./agents/types";
import { headlineWindow } from "./agents/logic";

export interface PlanLike { fraction: number | null; resetsAt: string | null }
/** One row: `pct`/`window` are null when the provider reports no number ("Not reported"). */
export interface UsageRow { agent: AgentKey; pct: number | null; window: string | null; resetsAt: string | null; tone: "warn" | "danger" | undefined; href: string }

/** Neutral under 70 %, warn 70 to 90 %, danger over 90 % (or a window the provider says is limited). */
export function usageTone(fraction: number | null, limited = false): "warn" | "danger" | undefined {
  if (limited || (fraction ?? 0) > 0.9) return "danger";
  return (fraction ?? 0) >= 0.7 ? "warn" : undefined;
}

/** The tightest window: a limited one first, then the fullest, among those that report a number. */
export const tightestWindow = (u: AgentUsage | undefined): UsageWindow | null => headlineWindow(u);

export const isConnected = (a: AgentInfo): boolean => a.id !== "hermes" && a.installed && a.enabled && a.loggedIn;

const rowOf = (agent: AgentKey, u: AgentUsage | undefined): UsageRow => {
  const w = u && u.source !== "none" && u.source !== "counted" ? tightestWindow(u) : null;
  return { agent, pct: w ? Math.round((w.utilization ?? 0) * 100) : null, window: w?.window ?? null, resetsAt: w?.resetsAt ?? null, tone: w ? usageTone(w.utilization, w.status === "limited") : undefined, href: "/app/settings#agents" };
};

/** Vixi's own row first (when the plan reports a daily number), then every connected agent. Empty = hide the section. */
export function usageRows(agents: AgentInfo[] | null, usage: AgentUsage[] | null, plan: PlanLike | null): UsageRow[] {
  const rows: UsageRow[] = [];
  if (plan && plan.fraction !== null) rows.push({ agent: "hermes", pct: Math.round(plan.fraction * 100), window: "day", resetsAt: plan.resetsAt, tone: usageTone(plan.fraction), href: "/app/settings#usage" });
  for (const k of AGENT_KEYS) {
    const a = agents?.find((x) => x.id === k);
    if (a && isConnected(a)) rows.push(rowOf(k, usage?.find((u) => u.agent === k)));
  }
  return rows;
}

/** A node `usage.meters` item as the usage shape the screens already use. */
export interface NodeMeter { agent: string; plan?: string | null; windows?: Array<{ id: string; usedFraction: number | null; resetsAt: string | null; status?: string }>; asOf?: string }
export function metersToUsage(meters: NodeMeter[]): AgentUsage[] {
  return meters.filter((m) => (AGENT_KEYS as string[]).includes(m.agent)).map((m) => {
    const windows: UsageWindow[] = (m.windows ?? []).map((w) => ({ window: w.id, utilization: w.usedFraction, resetsAt: w.resetsAt, status: w.status === "limited" || w.status === "warning" ? w.status : "ok" }));
    return { agent: m.agent as AgentKey, plan: m.plan ?? null, source: windows.some((w) => w.utilization !== null) ? "cli" : "none", windows, session: null, week: null, month: null, byProject: [], syncedAt: m.asOf ?? null };
  });
}

/** How to word a reset: within a day "in 2 h 10 m", later a weekday and hour. */
export function resetWhen(iso: string | null, now = Date.now()): { kind: "in"; h: number; m: number } | { kind: "at"; date: Date } | null {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t) || t <= now) return null;
  const mins = Math.max(1, Math.round((t - now) / 60_000));
  return mins < 24 * 60 ? { kind: "in", h: Math.floor(mins / 60), m: mins % 60 } : { kind: "at", date: new Date(t) };
}

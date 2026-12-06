// Pure helpers for the Agents pages: templates, the form's draft, plan limits, the next wake-up and what a card says.
import type { AgentMode, AgentWakeKind, UserAgentDto, UserAgentInput } from "@hermes/client";
import { AGENT_CHECKIN_CHOICES, AGENT_DEFAULTS, AGENT_LIMITS } from "@hermes/client";

/** The fields a person edits (New agent and Settings). */
export interface AgentDraft {
  name: string; emoji: string; role: string; instructions: string;
  checkinMin: number | null; mode: AgentMode; dailyRuns: number; dailyBudgetCents: number | null;
  node: string | null; deliver: UserAgentDto["deliver"];
}

/** A starting point. Its name, role and instructions are words (app.agents.tpl.<key>), so they arrive in the person's language. */
export interface AgentTemplate { key: string; emoji: string; checkinMin: number | null }
export const AGENT_TEMPLATES: AgentTemplate[] = [
  { key: "inbox", emoji: "📬", checkinMin: 60 },
  { key: "brief", emoji: "☀️", checkinMin: 1440 },
  { key: "bills", emoji: "🧾", checkinMin: 1440 },
  { key: "research", emoji: "🔎", checkinMin: 240 },
  { key: "travel", emoji: "🧭", checkinMin: 240 },
  { key: "blank", emoji: AGENT_DEFAULTS.emoji, checkinMin: AGENT_DEFAULTS.checkinMin },
];
/** The short set the emoji picker offers (any other emoji can be typed). */
export const AGENT_EMOJI = ["🤖", "🔭", "📬", "📒", "🧭", "☀️", "🧾", "🔎", "✈️", "🛒", "🏠", "💼", "📚", "🌱", "🏃", "⭐"];

export type AgentLimits = { agents: number; dailyRunsMax: number; checkinMin: number };
/** The plan's limits (control enforces them; the form only keeps people inside). An unknown plan is not held back here. */
export const limitsFor = (plan: string | null | undefined): AgentLimits => (plan === "free" ? AGENT_LIMITS.free : AGENT_LIMITS.paid);

/** Check-in choices as the form lists them: off first, then the intervals; `locked` = shorter than the plan allows. */
export function checkinChoices(limits: AgentLimits): Array<{ value: number | null; key: string; locked: boolean }> {
  return [{ value: null, key: "off", locked: false }, ...AGENT_CHECKIN_CHOICES.map((m) => ({ value: m as number, key: checkinKey(m), locked: m < limits.checkinMin }))];
}
/** The i18n key of a check-in interval (app.agents.checkin.<key>). */
export function checkinKey(min: number | null): string {
  return min == null ? "off" : min === 30 ? "m30" : min === 60 ? "h1" : min === 240 ? "h4" : min === 1440 ? "d1" : "custom";
}

export function blankDraft(limits: AgentLimits = AGENT_LIMITS.paid): AgentDraft {
  const checkin = AGENT_DEFAULTS.checkinMin;
  return {
    name: "", emoji: AGENT_DEFAULTS.emoji, role: "", instructions: "", mode: AGENT_DEFAULTS.mode,
    checkinMin: checkin != null && checkin < limits.checkinMin ? limits.checkinMin : checkin,
    dailyRuns: Math.min(AGENT_DEFAULTS.dailyRuns, limits.dailyRunsMax), dailyBudgetCents: null, node: null, deliver: "app",
  };
}
/** A template's check-in, kept inside the plan (a faster one becomes the plan's fastest). */
export const templateCheckin = (tp: AgentTemplate, limits: AgentLimits): number | null => (tp.checkinMin != null && tp.checkinMin < limits.checkinMin ? limits.checkinMin : tp.checkinMin);

export function draftOf(a: UserAgentDto): AgentDraft {
  return { name: a.name, emoji: a.emoji, role: a.role, instructions: a.instructions, checkinMin: a.checkinMin, mode: a.mode, dailyRuns: a.dailyRuns, dailyBudgetCents: a.dailyBudgetCents, node: a.node, deliver: a.deliver };
}
const tidy = (d: AgentDraft): AgentDraft => ({ ...d, name: d.name.trim(), emoji: d.emoji.trim() || AGENT_DEFAULTS.emoji, role: d.role.trim() });
/** What POST /v1/user-agents gets. */
export function inputOf(d: AgentDraft): UserAgentInput {
  const x = tidy(d);
  return {
    name: x.name, emoji: x.emoji, role: x.role, instructions: x.instructions, mode: x.mode, checkinMin: x.checkinMin as UserAgentInput["checkinMin"], dailyRuns: x.dailyRuns,
    ...(x.dailyBudgetCents != null ? { dailyBudgetCents: x.dailyBudgetCents } : {}), ...(x.node ? { node: x.node } : {}), deliver: x.deliver,
  };
}
/** Only what changed, for PATCH (an empty object = nothing to save). */
export function patchOf(saved: UserAgentDto, d: AgentDraft): Partial<Omit<UserAgentInput, "paused">> {
  const a = draftOf(saved), b = tidy(d);
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(b) as Array<keyof AgentDraft>) if (a[k] !== b[k]) out[k] = b[k];
  return out as Partial<Omit<UserAgentInput, "paused">>;
}
/** What is wrong with the draft, as an i18n key under app.agents.problem (null = it can be saved). */
export function draftProblem(d: AgentDraft, limits: AgentLimits): "name" | "emoji" | "dailyRuns" | "dailyRunsPlan" | "budget" | null {
  if (!d.name.trim()) return "name";
  if ([...d.emoji.trim()].length > 8 || d.emoji.trim().length > 16) return "emoji";
  if (!Number.isInteger(d.dailyRuns) || d.dailyRuns < 1 || d.dailyRuns > 200) return "dailyRuns";
  if (d.dailyRuns > limits.dailyRunsMax) return "dailyRunsPlan";
  if (d.dailyBudgetCents != null && (!Number.isInteger(d.dailyBudgetCents) || d.dailyBudgetCents < 10 || d.dailyBudgetCents > 100_000)) return "budget";
  return null;
}

/** When the agent wakes up next, as the card says it. */
export type NextWake =
  | { k: "paused" }      // nothing runs until Resume
  | { k: "capped" }      // today's limit is used up: tomorrow
  | { k: "now" }         // it is working, or due this minute
  | { k: "at"; at: number }
  | { k: "off" };        // no check-ins and no routine planned: only when asked
export function nextWake(a: Pick<UserAgentDto, "state" | "status" | "capReached" | "nextWakeAt">, now = Date.now()): NextWake {
  if (a.state === "paused") return { k: "paused" };
  if (a.status === "working") return { k: "now" };
  if (a.capReached) return { k: "capped" };
  const at = a.nextWakeAt ? Date.parse(a.nextWakeAt) : NaN;
  if (!Number.isFinite(at)) return { k: "off" };
  return at - now < 60_000 ? { k: "now" } : { k: "at", at };
}

/** The one line a card shows under the name: what it does now, what it asks, or what it did last. */
export function cardLine(a: Pick<UserAgentDto, "status" | "liveRun" | "needsYou" | "lastSummary">): { k: "working" | "asks" | "last" | "none"; text: string } {
  if (a.status === "working" && a.liveRun) return { k: "working", text: a.liveRun.title };
  if (a.status === "needs_you" && a.needsYou?.question) return { k: "asks", text: a.needsYou.question };
  return a.lastSummary ? { k: "last", text: a.lastSummary } : { k: "none", text: "" };
}

/** Today's runs against the limit, 0 to 1, for the meter. */
export const runsShare = (a: Pick<UserAgentDto, "runsToday" | "dailyRuns">): number => (a.dailyRuns > 0 ? Math.min(1, a.runsToday / a.dailyRuns) : 0);

/** The glyph of a wake-up kind (components/app/icons). */
export const WAKE_ICON: Record<AgentWakeKind, string> = { checkin: "clock", task: "check-circle", message: "chat", routine: "refresh", manual: "bolt" };

/** "$1.20" for a run's or a day's cost. */
export const money = (cents: number): string => `$${(cents / 100).toFixed(2)}`;

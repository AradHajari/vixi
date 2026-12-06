// Pure helpers for the Automations pages: templates, drafts, defaults per trigger type, cron presets, status tones.
import type { AutomationDto, AutomationInput, AutomationRunStatus, Trigger, TriggerType } from "@hermes/protocol";
import { defaultCatchUp, isTimeTrigger } from "@hermes/protocol";

export type Draft = Omit<AutomationInput, "paused"> & { paused?: boolean };

export interface Template { key: string; icon: string; draft: () => Draft }
const tz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch { return undefined; } };

export const TEMPLATES: Template[] = [
  { key: "morningBrief", icon: "sun", draft: () => ({ name: "Morning brief", icon: "sun", kind: "agent", showOnCalendar: true,
    trigger: { type: "cron", cron: "0 8 * * 1-5", tz: tz() }, action: { prompt: "Summarise my day: today's meetings, important emails and the weather.", deliver: "app", silentOk: true } }) },
  { key: "inboxTriage", icon: "inbox", draft: () => ({ name: "Inbox triage", icon: "inbox", kind: "agent", showOnCalendar: true,
    trigger: { type: "cron", cron: "0 9 * * *", tz: tz() }, action: { prompt: "Sort my inbox: archive newsletters, flag anything from customers and draft replies to questions.", deliver: "app", silentOk: true } }) },
  { key: "billDue", icon: "card", draft: () => ({ name: "Bill due reminder", icon: "card", kind: "reminder",
    trigger: { type: "cron", cron: "0 9 1 * *", tz: tz() }, action: { text: "Pay the bills due this month.", deliver: "app", silentOk: true } }) },
  { key: "priceDrop", icon: "bolt", draft: () => ({ name: "Price drop watch", icon: "bolt", kind: "agent", maxRuns: 1,
    trigger: { type: "web_change", url: "https://", priceBelow: 100, everyMin: 60 }, action: { prompt: "Tell me when the price drops, with the link.", deliver: "app", silentOk: true } }) },
  { key: "meetingBrief", icon: "people", draft: () => ({ name: "Before every meeting, brief me", icon: "people", kind: "agent",
    trigger: { type: "calendar_relative", offsetMin: -15, anchor: "start", filter: { externalAttendees: true } }, action: { prompt: "Brief me on the people in this meeting, our last emails and what to decide.", deliver: "app", silentOk: true } }) },
  { key: "weeklyReview", icon: "calendar", draft: () => ({ name: "Weekly review", icon: "calendar", kind: "agent", showOnCalendar: true,
    trigger: { type: "cron", cron: "0 17 * * 5", tz: tz() }, action: { prompt: "Review my week: what got done, what slipped, and a plan for next week.", deliver: "app", silentOk: true } }) },
  { key: "invoiceEmail", icon: "receipt", draft: () => ({ name: "When an invoice arrives", icon: "receipt", kind: "agent",
    trigger: { type: "email", provider: "google", subjectContains: "invoice" }, action: { prompt: "Read the invoice, tell me the amount and the due date, and add a to-do to pay it.", deliver: "app", silentOk: true, createTodo: true } }) },
];

/** Examples per list tab; the first three of a tab are the ones its empty state offers. */
export const EXAMPLES: Record<"scheduled" | "events", string[]> = {
  scheduled: ["morningBrief", "inboxTriage", "weeklyReview", "billDue"],
  events: ["meetingBrief", "priceDrop", "invoiceEmail"],
};
export const templatesFor = (tab: "scheduled" | "events", max = 9): Template[] =>
  EXAMPLES[tab].slice(0, max).map((k) => TEMPLATES.find((t) => t.key === k)).filter((t): t is Template => !!t);

export function blankDraft(): Draft {
  return { name: "", icon: "sparkle", kind: "agent", trigger: { type: "cron", cron: "0 9 * * *", tz: tz() }, action: { prompt: "", deliver: "app", silentOk: true }, showOnCalendar: false };
}

export function draftOf(a: AutomationDto): Draft {
  return {
    name: a.name, icon: a.icon, kind: a.kind, trigger: a.trigger, action: a.action, showOnCalendar: a.showOnCalendar, color: a.color,
    maxRuns: a.maxRuns, endsAt: a.endsAt, cooldownMin: a.cooldownMin, dailyCap: a.dailyCap ?? undefined, paused: a.state === "paused",
    // Only a choice that differs from the trigger's default is kept: a policy on its default follows trigger changes.
    ...(a.catchUp !== undefined && a.catchUp !== defaultCatchUp(a.trigger.type) ? { catchUp: a.catchUp } : {}),
  };
}

/** The missed-run policy matters for triggers with a planned time (time schedules and before/after meetings). */
export const catchUpApplies = (t: TriggerType) => isTimeTrigger(t) || t === "calendar_relative";

/** Local "YYYY-MM-DDTHH:MM" (datetime-local) ↔ ISO with offset. */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(+d)) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export function fromLocalInput(v: string): string | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(+d) ? null : d.toISOString();
}

/** A sensible starting trigger when the user switches type (keeps tz/activeHours). */
export function defaultTrigger(type: TriggerType, prev?: Trigger): Trigger {
  const common = { ...(prev?.tz ? { tz: prev.tz } : {}), ...(prev?.activeHours ? { activeHours: prev.activeHours } : {}) };
  const inAnHour = new Date(Date.now() + 3_600_000); inAnHour.setMinutes(0, 0, 0);
  switch (type) {
    case "at": return { type, at: inAnHour.toISOString(), ...common };
    case "every": return { type, minutes: 60, ...common };
    case "cron": return { type, cron: "0 9 * * *", ...common, tz: prev?.tz ?? tz() };
    case "rrule": return { type, rrule: "RRULE:FREQ=WEEKLY;BYDAY=MO", dtstart: inAnHour.toISOString(), ...common };
    case "calendar_relative": return { type, offsetMin: -15, anchor: "start", filter: {}, ...common };
    case "calendar_change": return { type, on: ["invited"], filter: {}, ...common };
    case "email": return { type, provider: "google", ...common };
    case "todo": return { type, on: "overdue", ...common };
    case "web_change": return { type, url: "https://", everyMin: 60, ...common };
    case "webhook": return { type, ...common };
    case "connection_event": return { type, connection: "github", event: "issue.opened", ...common };
    case "location": return { type, place: { name: "Home", lat: 0, lng: 0, radiusM: 150 }, on: "arrive", ...common };
    case "device": return { type, on: "online", ...common };
    case "smart": return { type, condition: "", source: { kind: "search", query: "" }, everyMin: 60, ...common };
  }
}

export const TIME_TYPES: TriggerType[] = ["cron", "at", "every", "rrule"];
export const EVENT_TYPES: TriggerType[] = ["calendar_relative", "calendar_change", "email", "todo", "web_change", "webhook", "connection_event", "location", "device", "smart"];
export const isScheduled = (a: Pick<AutomationDto, "trigger">) => isTimeTrigger(a.trigger.type);

// ---------- cron presets ----------
export type CronPreset = "daily" | "weekdays" | "weekly" | "monthly" | "hourly" | "custom";
export interface CronParts { preset: CronPreset; hour: number; minute: number; dow: number[]; dom: number }

export function parseCron(expr: string): CronParts {
  const f = expr.trim().split(/\s+/);
  const base: CronParts = { preset: "custom", hour: 9, minute: 0, dow: [1], dom: 1 };
  if (f.length !== 5) return base;
  const [mi, ho, dom, mon, dow] = f as [string, string, string, string, string];
  if (/^\d+$/.test(mi) && ho === "*" && dom === "*" && mon === "*" && dow === "*") return { ...base, preset: "hourly", minute: Number(mi) };
  if (!/^\d+$/.test(mi) || !/^\d+$/.test(ho) || mon !== "*") return base;
  const t = { hour: Number(ho), minute: Number(mi) };
  if (dom === "*" && dow === "*") return { ...base, ...t, preset: "daily" };
  if (dom === "*" && dow === "1-5") return { ...base, ...t, preset: "weekdays" };
  if (dom === "*" && /^[0-6](,[0-6])*$/.test(dow)) return { ...base, ...t, preset: "weekly", dow: dow.split(",").map(Number) };
  if (/^\d+$/.test(dom) && dow === "*") return { ...base, ...t, preset: "monthly", dom: Number(dom) };
  return base;
}
export function buildCron(p: CronParts, fallback: string): string {
  switch (p.preset) {
    case "hourly": return `${p.minute} * * * *`;
    case "daily": return `${p.minute} ${p.hour} * * *`;
    case "weekdays": return `${p.minute} ${p.hour} * * 1-5`;
    case "weekly": return `${p.minute} ${p.hour} * * ${(p.dow.length ? [...p.dow].sort() : [1]).join(",")}`;
    case "monthly": return `${p.minute} ${p.hour} ${Math.min(31, Math.max(1, p.dom))} * *`;
    case "custom": return fallback;
  }
}

/** Status pill tone. */
export function statusTone(s: AutomationRunStatus | null | undefined): "ok" | "quiet" | "warn" | "bad" | "live" | "none" {
  switch (s) {
    case "ok": return "ok";
    case "silent": case "skipped": case "cancelled": return "quiet";
    case "needs_input": case "missed": return "warn";
    case "failed": return "bad";
    case "queued": case "waking": case "running": return "live";
    default: return "none";
  }
}

/** One short line of what it does. */
export function instructionOf(a: Pick<AutomationDto, "kind" | "action">): string {
  const s = a.kind === "reminder" ? a.action.text : a.kind === "run_spec" ? a.action.runSpec?.goal : a.action.prompt;
  const t = (s ?? "").trim().replace(/\s+/g, " ");
  return t.length > 80 ? `${t.slice(0, 79).trimEnd()}…` : t;
}

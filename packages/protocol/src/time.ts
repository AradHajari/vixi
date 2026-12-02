// Calendar, Todos and Automations (scheduled + conditional AI tasks). Contract: docs/TIME.md.
// Shared by control (services/control/src/services/{calendar,todos,automations}), the agent plugin (python mirrors the
// JSON shapes), packages/client and every UI. Times on the wire are ISO 8601 with offset; all-day dates are YYYY-MM-DD.
import { z } from "zod";
import { partialPatch } from "./partial.ts";
import { isValidCron, isValidTimezone } from "./cron.ts";

const Id = z.string().min(1).max(80);
const Iso = z.string().datetime({ offset: true });
/** A real calendar day: "2026-02-30" and "2026-13-01" match the shape but are not dates (Postgres would throw on the cast). */
export function isRealDate(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const y = +m[1]!, mo = +m[2]!, d = +m[3]!;
  if (y < 1 || mo < 1 || mo > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(2000 + (y % 400), mo, 0)).getUTCDate();
}
const DateOnly = z.string().refine(isRealDate, "not a real calendar date (YYYY-MM-DD)");
/** "HH:MM" on a 24-hour clock. */
const Hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "time must be HH:MM (00:00 to 23:59)");

const RR_FREQS = ["SECONDLY", "MINUTELY", "HOURLY", "DAILY", "WEEKLY", "MONTHLY", "YEARLY"];
const RR_RANGES: Record<string, [number, number]> = {
  BYSECOND: [0, 60], BYMINUTE: [0, 59], BYHOUR: [0, 23], BYMONTHDAY: [-31, 31], BYYEARDAY: [-366, 366], BYWEEKNO: [-53, 53], BYMONTH: [1, 12], BYSETPOS: [-366, 366],
};
/**
 * Syntax check of one RRULE (with or without the "RRULE:" prefix), the same grammar rrule.js and the schedule engine read.
 * Returns the FREQ, or null when the rule is not valid. No rrule library here: protocol stays dependency-free.
 */
export function rruleFreq(line: string): string | null {
  const body = line.trim().replace(/^RRULE:/i, "");
  if (!body) return null;
  const kv: Record<string, string> = {};
  for (const part of body.split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) return null;
    const k = part.slice(0, i).toUpperCase(), v = part.slice(i + 1);
    if (!v || k in kv) return null;
    kv[k] = v;
  }
  const freq = kv.FREQ?.toUpperCase();
  if (!freq || !RR_FREQS.includes(freq)) return null;
  for (const [k, v] of Object.entries(kv)) {
    if (k === "FREQ") continue;
    if (k === "INTERVAL" || k === "COUNT") { if (!/^\d{1,6}$/.test(v) || Number(v) < 1) return null; continue; }
    if (k === "UNTIL") { if (!/^\d{8}(T\d{6}Z?)?$/.test(v)) return null; continue; }
    if (k === "WKST") { if (!/^(MO|TU|WE|TH|FR|SA|SU)$/i.test(v)) return null; continue; }
    if (k === "BYDAY") { if (!v.split(",").every((x) => /^[+-]?\d{0,2}(MO|TU|WE|TH|FR|SA|SU)$/i.test(x.trim()))) return null; continue; }
    const r = RR_RANGES[k];
    if (!r) return null;
    if (!v.split(",").every((x) => /^[+-]?\d{1,3}$/.test(x.trim()) && Number(x) >= r[0] && Number(x) <= r[1] && (r[0] >= 0 || Number(x) !== 0))) return null;
  }
  if (kv.COUNT && kv.UNTIL) return null; // RFC 5545: never both
  return freq;
}
export const isValidRrule = (line: string) => rruleFreq(line) !== null;
/** Calendar event recurrence lines: RRULE/RDATE/EXDATE only, at least one RRULE or RDATE (else the event could never be shown), no sub-hourly rules. */
export function recurrenceError(lines: string[]): string | null {
  let rules = 0;
  for (const raw of lines) {
    const l = raw.trim();
    if (/^RRULE:/i.test(l)) {
      const f = rruleFreq(l);
      if (!f) return `"${l.slice(0, 60)}" is not a valid RRULE`;
      if (f === "SECONDLY" || f === "MINUTELY") return "Events can repeat hourly at most (FREQ=HOURLY); use an automation for faster schedules";
      rules++;
    } else if (/^RDATE[;:]/i.test(l)) rules++;
    else if (!/^EXDATE[;:]/i.test(l)) return `"${l.slice(0, 60)}" is not an RRULE, RDATE or EXDATE line`;
  }
  return lines.length && !rules ? "Recurrence needs an RRULE line" : null;
}
const RecurrenceLines = z.array(z.string().max(500)).max(10).superRefine((lines, ctx) => { const e = recurrenceError(lines); if (e) ctx.addIssue({ code: "custom", message: e }); });
const Tz = z.string().max(60).refine(isValidTimezone, "unknown time zone");
const Color = z.string().regex(/^#[0-9a-fA-F]{6}$/);

// ───────────────────────────── Calendar ─────────────────────────────

export const CAL_PROVIDERS = ["vixi", "google", "microsoft", "caldav", "device", "calendly"] as const;
export type CalProvider = (typeof CAL_PROVIDERS)[number];
export const CAL_ACCESS = ["owner", "writer", "reader", "freebusy"] as const;
export const CAL_KINDS = ["regular", "holidays", "birthdays", "vixi_ai", "tasks"] as const;
export const SYNC_STATES = ["synced", "pending", "error"] as const;
export type SyncState = (typeof SYNC_STATES)[number];
export const RECUR_SCOPES = ["this", "following", "all"] as const;
export type RecurScope = (typeof RECUR_SCOPES)[number];
export const RSVP = ["accepted", "declined", "tentative", "needsAction"] as const;
export type Rsvp = (typeof RSVP)[number];
export const CHANGE_ACTORS = ["user", "agent", "automation", "provider"] as const;
export type ChangeActor = (typeof CHANGE_ACTORS)[number];

export interface CalAccountDto {
  id: string; provider: CalProvider; connectionId: string | null; label: string;
  status: "ok" | "needs_auth" | "needs_write" | "error" | "syncing"; error?: string | null; lastSyncAt: string | null;
  /** True when the agent/UI can write (Google: calendar_edit tier granted). */
  canWrite: boolean;
}
export interface CalendarDto {
  id: string; accountId: string; provider: CalProvider; name: string; color: string; tz: string | null;
  access: (typeof CAL_ACCESS)[number]; kind: (typeof CAL_KINDS)[number];
  isPrimary: boolean; visible: boolean; isDefault: boolean;
}
export interface Attendee { email: string; name?: string | null; response?: Rsvp; organizer?: boolean; self?: boolean; optional?: boolean }
export interface EventDto {
  /** Stable Vixi id. Expanded recurring instances: `<masterId>~<originalStartISO>` (use it for scope edits). */
  id: string; calendarId: string; provider: CalProvider; providerEventId: string | null; htmlLink: string | null;
  title: string; notes: string | null; location: string | null; conferenceUrl: string | null;
  start: string; end: string; allDay: boolean; startDate?: string; endDate?: string; tz: string | null;
  recurrence: string[] | null; recurringEventId: string | null; originalStart: string | null;
  status: "confirmed" | "tentative" | "cancelled"; attendees: Attendee[]; organizer: Attendee | null; myResponse: Rsvp | null;
  reminders: number[] | null; color: string | null;
  source: "provider" | "user" | "agent" | "automation"; syncState: SyncState; syncError?: string | null;
  /** Can the current user edit it (calendar access + organizer rules). */
  editable: boolean; updatedAt: string;
  /** Linked todo when this is a time block. */
  todoId?: string | null;
  /** Set on write responses only: the `changes` row (POST /v1/changes/:id/undo). */
  changeId?: string | null;
}
/** A virtual occurrence of an automation drawn on the calendar ("Vixi AI tasks" layer). Read-only on the grid. */
export interface AiOccurrenceDto { automationId: string; name: string; icon: string | null; at: string; durationMin: number; kind: AutomationKind; color: string | null; triggerText: string }

export const EventInput = z.object({
  title: z.string().trim().min(1).max(500),
  calendarId: Id.optional(), // default calendar when omitted
  start: Iso.optional(), end: Iso.optional(), durationMin: z.number().int().min(1).max(60 * 24 * 14).optional(),
  allDay: z.boolean().optional(), startDate: DateOnly.optional(), endDate: DateOnly.optional(),
  tz: Tz.optional(),
  notes: z.string().max(20_000).nullable().optional(), location: z.string().max(1000).nullable().optional(),
  addVideo: z.boolean().optional(),
  attendees: z.array(z.object({ email: z.string().email(), name: z.string().max(200).optional(), optional: z.boolean().optional() })).max(200).optional(),
  recurrence: RecurrenceLines.nullable().optional(), // RFC 5545 lines: "RRULE:FREQ=WEEKLY;BYDAY=MO"
  reminders: z.array(z.number().int().min(0).max(40320)).max(5).nullable().optional(),
  color: Color.nullable().optional(),
  notifyGuests: z.boolean().optional(),
  todoId: Id.optional(),
});
export type EventInput = z.infer<typeof EventInput>;
export const EventPatch = partialPatch(EventInput).extend({ scope: z.enum(RECUR_SCOPES).default("this"), etag: z.string().max(200).optional() });
export type EventPatch = z.infer<typeof EventPatch>;
export const EventDeleteQuery = z.object({ scope: z.enum(RECUR_SCOPES).default("this"), notifyGuests: z.preprocess((v) => (v === "true" || v === "1" || v === true ? true : v === "false" || v === "0" || v === false ? false : undefined), z.boolean().optional()) });
export const RsvpBody = z.object({ response: z.enum(["accepted", "declined", "tentative"]), note: z.string().max(1000).optional(), notifyGuests: z.boolean().default(true) });
export const EventsQuery = z.object({ from: Iso, to: Iso, calendars: z.string().max(4000).optional(), q: z.string().max(200).optional(), include: z.string().max(100).optional() });
export const CalendarPatch = z.object({ visible: z.boolean().optional(), color: Color.optional(), isDefault: z.literal(true).optional(), name: z.string().trim().min(1).max(200).optional() });
export const FindTimeBody = z.object({
  durationMin: z.number().int().min(5).max(24 * 60),
  from: Iso, to: Iso,
  attendees: z.array(z.string().email()).max(50).optional(),
  workingHoursOnly: z.boolean().default(true), count: z.number().int().min(1).max(10).default(3),
  calendars: z.array(Id).max(100).optional(),
});
export interface FindTimeSlot { start: string; end: string; score: number; reason?: string }
export const QuickParseBody = z.object({ text: z.string().trim().min(1).max(500), tz: Tz.optional(), now: Iso.optional() });
export interface QuickParseResult { kind: "event" | "todo"; event?: EventInput; todo?: TodoInput; confidence: number }
export interface CalendarStatusDto { accounts: CalAccountDto[]; calendars: CalendarDto[]; settings: CalendarSettings }
export interface CalendarSettings {
  weekStart: 0 | 1 | 6; workStart: string; workEnd: string; workDays: number[]; defaultDurationMin: number;
  secondaryTz: string | null; showDeclined: boolean; showAiLayer: boolean; mirrorAiToProvider: boolean;
  todoRollover: "auto" | "ask" | "never"; morningBriefAt: string | null; eventReminderPush: boolean;
  /** Server-side quiet hours ("HH:MM" local, end exclusive, may wrap midnight): automation result pushes inside are held and sent as one digest at the end. */
  quietHours?: QuietHours | null;
}
export interface QuietHours { start: string; end: string }
export const CalendarSettingsPatch = z.object({
  weekStart: z.union([z.literal(0), z.literal(1), z.literal(6)]).optional(),
  workStart: Hm.optional(), workEnd: Hm.optional(),
  workDays: z.array(z.number().int().min(0).max(6)).max(7).optional(), defaultDurationMin: z.number().int().min(5).max(480).optional(),
  secondaryTz: Tz.nullable().optional(), showDeclined: z.boolean().optional(), showAiLayer: z.boolean().optional(),
  mirrorAiToProvider: z.boolean().optional(), todoRollover: z.enum(["auto", "ask", "never"]).optional(),
  morningBriefAt: Hm.nullable().optional(), eventReminderPush: z.boolean().optional(),
  quietHours: z.object({ start: Hm, end: Hm }).nullable().optional(),
});
export const DEFAULT_CALENDAR_SETTINGS: CalendarSettings = {
  weekStart: 0, workStart: "09:00", workEnd: "17:00", workDays: [1, 2, 3, 4, 5], defaultDurationMin: 30,
  secondaryTz: null, showDeclined: false, showAiLayer: true, mirrorAiToProvider: false, todoRollover: "auto",
  morningBriefAt: null, eventReminderPush: true,
  quietHours: null,
};

// ───────────────────────────── Todos ─────────────────────────────

export const TODO_PROVIDERS = ["vixi", "todoist", "google_tasks", "ms_todo", "caldav"] as const;
export type TodoProvider = (typeof TODO_PROVIDERS)[number];
export interface TodoListDto { id: string; name: string; color: string | null; provider: TodoProvider; isDefault: boolean; visible: boolean; syncState: SyncState }
export interface TodoDto {
  id: string; listId: string; title: string; notes: string | null;
  dueDate: string | null; dueAt: string | null; plannedFor: string | null; scheduledEventId: string | null;
  priority: 0 | 1 | 2 | 3; doneAt: string | null; sortKey: string; parentId: string | null; recurrence: string | null;
  /** `vixi` = the AI does it: the main Vixi, or the agent in `agentId` (docs/AGENTS.md). */
  assignee: "me" | "vixi"; sessionId: string | null; automationId: string | null; runStatus?: TodoRunStatus | null;
  /** The personal agent that owns it (assignee is `vixi` then); null = the main Vixi, or the person. */
  agentId: string | null;
  /** One line from the run that worked on it (its result, its question when it needs you, or why it failed). */
  runSummary?: string | null;
  createdBy: "user" | "agent"; carriedOver: boolean; syncState: SyncState; provider: TodoProvider; updatedAt: string;
  /** Set on write responses only (undo). */
  changeId?: string | null;
}
/** An AI-owned todo's work: queued (about to start), running, needs_input (waiting for the person), done, failed. */
export const TODO_RUN_STATUSES = ["queued", "running", "needs_input", "done", "failed"] as const;
export type TodoRunStatus = (typeof TODO_RUN_STATUSES)[number];
export const TodoInput = z.object({
  title: z.string().trim().min(1).max(500), notes: z.string().max(10_000).nullable().optional(),
  listId: Id.optional(), dueDate: DateOnly.nullable().optional(), dueAt: Iso.nullable().optional(), plannedFor: DateOnly.nullable().optional(),
  priority: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).optional(), parentId: Id.nullable().optional(),
  recurrence: z.string().max(500).refine(isValidRrule, "not a valid RRULE (e.g. FREQ=WEEKLY)").nullable().optional(), assignee: z.enum(["me", "vixi"]).optional(), sessionId: z.string().max(120).nullable().optional(),
  /** Give it to a personal agent (implies assignee `vixi`); null takes it back from the agent. */
  agentId: Id.nullable().optional(),
});
export type TodoInput = z.infer<typeof TodoInput>;
export const TodoPatch = partialPatch(TodoInput).extend({ done: z.boolean().optional(), sortKey: z.string().max(64).optional() });
export type TodoPatch = z.infer<typeof TodoPatch>;
export const TodosQuery = z.object({ view: z.enum(["today", "upcoming", "all", "done", "list"]).default("today"), listId: Id.optional(), date: DateOnly.optional() });
export const ReorderBody = z.object({ id: Id, before: Id.nullable().optional(), after: Id.nullable().optional() });
export const TodoListInput = z.object({ name: z.string().trim().min(1).max(120), color: Color.nullable().optional(), isDefault: z.boolean().optional(), visible: z.boolean().optional() });
export const PlanDayBody = z.object({ date: DateOnly, todoIds: z.array(Id).max(50).optional() });
export interface PlanDayProposal { date: string; blocks: Array<{ todoId: string; title: string; start: string; end: string }>; unplaced: string[] }

// Suggestions: changes to the list the AI proposes on its own; nothing changes until the person accepts (docs/AGENTS.md §2).
export const TODO_SUGGESTION_KINDS = ["add", "update", "complete", "delete"] as const;
export type TodoSuggestionKind = (typeof TODO_SUGGESTION_KINDS)[number];
const SuggestionFields = TodoInput.omit({ sessionId: true }).partial();
export interface TodoSuggestionDto {
  id: string; kind: TodoSuggestionKind;
  /** The todo it is about (update / complete / delete); null for add. */
  todoId: string | null;
  /** That todo's title when the suggestion was made (shown even if it changed since); the new title for add. */
  title: string;
  /** add: the new todo's fields. update: only what changes. */
  fields: z.infer<typeof SuggestionFields>;
  /** One short line: why. */
  reason: string;
  agentId: string | null; sessionId: string | null; createdAt: string;
}
export const TodoSuggestionInput = z.object({
  kind: z.enum(TODO_SUGGESTION_KINDS), todoId: Id.optional(), fields: SuggestionFields.optional(), reason: z.string().trim().max(300).default(""),
}).superRefine((v, ctx) => {
  if (v.kind === "add" && !v.fields?.title) ctx.addIssue({ code: "custom", path: ["fields", "title"], message: "an add suggestion needs fields.title" });
  if (v.kind !== "add" && !v.todoId) ctx.addIssue({ code: "custom", path: ["todoId"], message: `a ${v.kind} suggestion needs todoId` });
  if (v.kind === "update" && !Object.keys(v.fields ?? {}).length) ctx.addIssue({ code: "custom", path: ["fields"], message: "an update suggestion needs the fields to change" });
});
export type TodoSuggestionInput = z.infer<typeof TodoSuggestionInput>;
export const TodoSuggestBody = z.object({ suggestions: z.array(TodoSuggestionInput).min(1).max(20) });
/** At most this many open suggestions per person; the oldest are dropped. */
export const TODO_SUGGESTIONS_MAX = 20;

// ───────────────────────────── Automations ─────────────────────────────

export const AUTOMATION_KINDS = ["reminder", "agent", "run_spec"] as const;
export type AutomationKind = (typeof AUTOMATION_KINDS)[number];
export const AUTOMATION_STATES = ["active", "paused", "done", "error"] as const;
export type AutomationState = (typeof AUTOMATION_STATES)[number];
export const AUTOMATION_RUN_STATUSES = ["queued", "waking", "running", "ok", "silent", "needs_input", "failed", "missed", "skipped", "cancelled"] as const;
export type AutomationRunStatus = (typeof AUTOMATION_RUN_STATUSES)[number];
/** A run that is still doing (or about to do) work and can be stopped: POST /v1/automations/:id/runs/:runId/cancel. */
export const LIVE_RUN_STATUSES = ["queued", "waking", "running", "needs_input"] as const satisfies readonly AutomationRunStatus[];
export function isLiveRun(s: AutomationRunStatus | null | undefined): boolean { return !!s && (LIVE_RUN_STATUSES as readonly string[]).includes(s); }
export const TIME_TRIGGERS = ["at", "every", "cron", "rrule"] as const;
export const EVENT_TRIGGERS = ["calendar_relative", "calendar_change", "email", "todo", "web_change", "webhook", "connection_event", "location", "device", "smart"] as const;
export const TRIGGER_TYPES = [...TIME_TRIGGERS, ...EVENT_TRIGGERS] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];
export function isTimeTrigger(t: TriggerType): boolean { return (TIME_TRIGGERS as readonly string[]).includes(t); }
/**
 * Missed-run policy default (docs/TIME.md addendum F): every automation catches up (runs once when Vixi is back) unless
 * the user chose to skip. Where a late run is clearly useless the engine still skips it (`catchUpUntil` in the engine):
 * a one-time run more than 12 h late, a "before the meeting" run once the meeting has started.
 */
export function defaultCatchUp(_t: TriggerType): boolean { return true; }
/** How late a one-time (`at`) automation may still catch up. */
export const ONE_TIME_CATCH_UP_MS = 12 * 3600_000;

const Common = { tz: Tz.optional(), activeHours: z.object({ start: Hm, end: Hm }).optional() };
const CalFilter = z.object({ calendarIds: z.array(Id).max(50).optional(), titleContains: z.string().max(200).optional(), externalAttendees: z.boolean().optional(), hasVideo: z.boolean().optional(), minAttendees: z.number().int().min(0).max(500).optional() }).default({});
export const Trigger = z.discriminatedUnion("type", [
  z.object({ type: z.literal("at"), at: Iso, ...Common }),
  z.object({ type: z.literal("every"), minutes: z.number().int().min(1).max(60 * 24 * 31), startAt: Iso.optional(), ...Common }),
  z.object({ type: z.literal("cron"), cron: z.string().max(100).refine(isValidCron, "cron must be 5 fields"), ...Common }),
  z.object({ type: z.literal("rrule"), rrule: z.string().max(500).refine(isValidRrule, "not a valid RRULE (e.g. FREQ=WEEKLY;BYDAY=MO)"), dtstart: Iso, ...Common }),
  z.object({ type: z.literal("calendar_relative"), offsetMin: z.number().int().min(-10080).max(10080), anchor: z.enum(["start", "end"]).default("start"), filter: CalFilter, ...Common }),
  z.object({ type: z.literal("calendar_change"), on: z.array(z.enum(["created", "updated", "cancelled", "invited"])).min(1), filter: CalFilter, ...Common }),
  z.object({ type: z.literal("email"), provider: z.enum(["google", "microsoft"]).default("google"), from: z.string().max(300).optional(), subjectContains: z.string().max(300).optional(), query: z.string().max(500).optional(), hasAttachment: z.boolean().optional(), ...Common }),
  z.object({ type: z.literal("todo"), on: z.enum(["due", "overdue", "completed", "added"]), listId: Id.optional(), ...Common }),
  z.object({ type: z.literal("web_change"), url: z.string().url().max(2000), selector: z.string().max(500).optional(), contains: z.string().max(500).optional(), priceBelow: z.number().optional(), everyMin: z.number().int().min(5).max(10080).default(60), ...Common }),
  z.object({ type: z.literal("webhook"), ...Common }),
  z.object({ type: z.literal("connection_event"), connection: z.string().max(60), event: z.string().max(120), filter: z.record(z.string(), z.string().max(500)).optional(), ...Common }),
  z.object({ type: z.literal("location"), place: z.object({ name: z.string().max(200), lat: z.number(), lng: z.number(), radiusM: z.number().min(50).max(5000).default(150) }), on: z.enum(["arrive", "leave"]), ...Common }),
  z.object({ type: z.literal("device"), deviceId: z.string().max(120).optional(), on: z.enum(["online", "offline", "idle"]), ...Common }),
  z.object({ type: z.literal("smart"), condition: z.string().trim().min(3).max(1000), source: z.object({ kind: z.enum(["url", "connection", "search"]), url: z.string().url().max(2000).optional(), connection: z.string().max(60).optional(), path: z.string().max(1000).optional(), query: z.string().max(300).optional() }), everyMin: z.number().int().min(5).max(10080).default(60), ...Common }),
]);
export type Trigger = z.infer<typeof Trigger>;

export const RunSpec = z.object({
  goal: z.string().trim().min(1).max(8000),
  members: z.array(z.object({ goal: z.string().max(4000), node: z.string().max(120).optional() })).max(10).default([]),
  budget_usd: z.number().min(0).max(100).optional(),
  output_schema: z.record(z.string(), z.unknown()).optional(),
});
export type RunSpec = z.infer<typeof RunSpec>;
export const AutomationAction = z.object({
  /** reminder: just notify `text`. agent: run `prompt` in a fresh session. run_spec: start a swarm run (SWARM.md §10). */
  text: z.string().max(1000).optional(),
  prompt: z.string().max(20_000).optional(),
  runSpec: RunSpec.optional(),
  skills: z.array(z.string().max(120)).max(20).optional(),
  continuity: z.boolean().optional(),
  deliver: z.enum(["app", "telegram", "whatsapp", "email"]).default("app"),
  node: z.string().max(120).optional(),
  silentOk: z.boolean().default(true),
  createTodo: z.boolean().optional(),
  /** The approval mode of the chat it was created from (set by the instance, never by the model): every run's session gets
   *  it, so an automation made in an Auto chat runs on Auto even when the default is Ask (QA-015). Omitted = the default. */
  mode: z.enum(["manual", "smart", "auto"]).optional(),
});
export type AutomationAction = z.infer<typeof AutomationAction>;
export const AutomationInput = z.object({
  name: z.string().trim().min(1).max(120), icon: z.string().max(40).nullable().optional(),
  kind: z.enum(AUTOMATION_KINDS), trigger: Trigger, action: AutomationAction,
  showOnCalendar: z.boolean().optional(), color: Color.nullable().optional(),
  maxRuns: z.number().int().min(1).max(100_000).nullable().optional(), endsAt: Iso.nullable().optional(),
  cooldownMin: z.number().int().min(0).max(10080).optional(), dailyCap: z.number().int().min(1).max(1000).optional(),
  /** Missed runs: true = run once when back (catch up), false = skip them. Omitted = defaultCatchUp(trigger.type). */
  catchUp: z.boolean().optional(),
  paused: z.boolean().optional(),
  /** A routine of this personal agent: its runs carry the agent's role, instructions and memory (docs/AGENTS.md). */
  agentId: Id.nullable().optional(),
}).superRefine((v, ctx) => {
  if (v.kind === "reminder" && !v.action.text) ctx.addIssue({ code: "custom", path: ["action", "text"], message: "a reminder needs action.text" });
  if (v.kind === "agent" && !v.action.prompt) ctx.addIssue({ code: "custom", path: ["action", "prompt"], message: "an agent automation needs action.prompt" });
  if (v.kind === "run_spec" && !v.action.runSpec) ctx.addIssue({ code: "custom", path: ["action", "runSpec"], message: "run_spec needs action.runSpec" });
});
export type AutomationInput = z.infer<typeof AutomationInput>;
export const AutomationPatch = z.object({
  name: z.string().trim().min(1).max(120).optional(), icon: z.string().max(40).nullable().optional(),
  trigger: Trigger.optional(), action: partialPatch(AutomationAction).optional(), showOnCalendar: z.boolean().optional(), color: Color.nullable().optional(),
  maxRuns: z.number().int().min(1).max(100_000).nullable().optional(), endsAt: Iso.nullable().optional(),
  cooldownMin: z.number().int().min(0).max(10080).optional(), dailyCap: z.number().int().min(1).max(1000).optional(),
  catchUp: z.boolean().optional(),
  agentId: Id.nullable().optional(),
});
/** Body lane D / run_save_workflow posts for personal users (SWARM.md §10, agreed with the swarm integrator). */
export const AutomationFromRunBody = z.object({ name: z.string().trim().min(1).max(120), schedule: z.string().max(100).refine(isValidCron), tz: Tz.optional(), runSpec: RunSpec, sourceSessionId: z.string().max(120).optional() });
export interface AutomationDto {
  id: string; name: string; icon: string | null; kind: AutomationKind; trigger: Trigger; action: AutomationAction;
  state: AutomationState; triggerText: string; showOnCalendar: boolean; color: string | null;
  nextRunAt: string | null; lastRunAt: string | null; lastStatus: AutomationRunStatus | null; lastSummary: string | null;
  /** Runs the trigger started (what maxRuns limits); manual "Run now" runs are not counted. */
  runCount: number;
  maxRuns: number | null; endsAt: string | null; cooldownMin: number; dailyCap: number | null;
  /** Missed-run policy: true = run once when back, false = skip missed runs. */
  catchUp: boolean;
  createdBy: "user" | "agent"; sourceSessionId: string | null; memberId: string | null;
  /** The personal agent this routine belongs to; null = a plain automation. */
  agentId: string | null;
  /** Inbound webhook URL (trigger.type webhook), shown once at create and on reveal. */
  webhookUrl?: string | null; error?: string | null; createdAt: string; updatedAt: string;
  /** Set on write responses only (undo). */
  changeId?: string | null;
}
export interface AutomationRunDto {
  id: string; automationId: string; scheduledFor: string | null; firedAt: string | null; finishedAt: string | null;
  status: AutomationRunStatus; reason: Record<string, unknown> | null; sessionId: string | null; swarmRunId: string | null; summary: string | null; error: string | null; costCents: number | null;
}
export interface AutomationTestResult { ok: boolean; nextRuns?: string[]; matches?: Array<{ at: string; text: string }>; error?: string }
export const SignalBody = z.object({ kind: z.enum(["location", "device"]), automationId: Id.optional(), on: z.string().max(40), data: z.record(z.string(), z.unknown()).default({}) });
/** Plan limits (control/src/services/plan.ts consumes these). */
export const AUTOMATION_LIMITS = { free: { active: 5, minIntervalMin: 60, checkMin: 60, monthlyAgentRuns: 200 }, paid: { active: 50, minIntervalMin: 5, checkMin: 5, monthlyAgentRuns: 5000 } } as const;

// ───────────────────────────── Changes / undo / events ─────────────────────────────

export interface ChangeDto { id: string; entity: "event" | "todo" | "automation"; entityId: string; actor: ChangeActor; sessionId: string | null; summary: string; createdAt: string; undoneAt: string | null; canUndo: boolean }

/** Realtime kinds on the edge socket (services/control/src/lib/events.ts union). */
export const TIME_EVENT_KINDS = ["calendar.changed", "todo.changed", "automation.changed", "automation.run"] as const;
export type TimeEventKind = (typeof TIME_EVENT_KINDS)[number];
export interface CalendarChangedBody { from?: string; to?: string; calendarIds?: string[]; eventIds?: string[]; actor?: ChangeActor; changeId?: string }
export interface TodoChangedBody { ids: string[]; actor?: ChangeActor; changeId?: string; lists?: string[]; /** The open suggestions changed: refetch them. */ suggestions?: boolean }
export interface AutomationChangedBody { id: string; deleted?: boolean }
export interface AutomationRunBody { id: string; runId: string; status: AutomationRunStatus; summary?: string | null; sessionId?: string | null; name?: string; /** Set when the run is a personal agent's wake-up. */ agentId?: string | null }

// ───────────────────────────── Human text ─────────────────────────────

const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function hhmm(h: number, m: number): string { const ap = h >= 12 ? "pm" : "am"; const hh = h % 12 || 12; return m ? `${hh}:${String(m).padStart(2, "0")} ${ap}` : `${hh} ${ap}`; }
function every(n: number): string { if (n % 1440 === 0) return n === 1440 ? "Every day" : `Every ${n / 1440} days`; if (n % 60 === 0) return n === 60 ? "Every hour" : `Every ${n / 60} hours`; return `Every ${n} minutes`; }

/** Plain sentence for a cron (common shapes; falls back to the expression). */
export function describeCron(expr: string): string {
  const f = expr.trim().split(/\s+/); if (f.length !== 5) return expr;
  const [mi, ho, dom, mon, dow] = f as [string, string, string, string, string];
  if (/^\d+$/.test(mi) && /^\d+$/.test(ho) && mon === "*") {
    const t = hhmm(Number(ho), Number(mi));
    if (dom === "*" && dow === "*") return `Every day at ${t}`;
    if (dom === "*" && (dow === "1-5" || dow === "mon-fri")) return `Weekdays at ${t}`;
    if (dom === "*" && (dow === "0,6" || dow === "6,0" || dow === "sat,sun")) return `Weekends at ${t}`;
    if (dom === "*" && /^\d(,\d)*$/.test(dow)) return `Every ${dow.split(",").map((d) => DOW[Number(d) % 7]).join(", ")} at ${t}`;
    if (/^\d+$/.test(dom) && dow === "*") return `Monthly on day ${dom} at ${t}`;
  }
  const step = /^\*\/(\d+)$/.exec(mi); if (step && ho === "*" && dom === "*" && mon === "*" && dow === "*") return every(Number(step[1]));
  if (mi === "0" && ho === "*" && dom === "*" && mon === "*" && dow === "*") return "Every hour";
  return `Cron ${expr}`;
}

export function describeTrigger(t: Trigger): string {
  switch (t.type) {
    case "at": return `Once at ${t.at}`;
    case "every": return every(t.minutes);
    case "cron": return describeCron(t.cron);
    case "rrule": return `Repeats (${t.rrule.replace(/^RRULE:/, "")})`;
    case "calendar_relative": { const m = Math.abs(t.offsetMin); const w = m >= 60 && m % 60 === 0 ? `${m / 60} h` : `${m} min`; return `${w} ${t.offsetMin < 0 ? "before" : "after"} ${t.filter?.titleContains ? `“${t.filter.titleContains}” events` : t.filter?.externalAttendees ? "meetings with outside guests" : "each event"}${t.anchor === "end" ? " ends" : ""}`; }
    case "calendar_change": return `When an event is ${t.on.join(" or ")}`;
    case "email": return `When an email arrives${t.from ? ` from ${t.from}` : ""}${t.subjectContains ? ` about “${t.subjectContains}”` : ""}`;
    case "todo": return `When a todo is ${t.on}`;
    case "web_change": return t.priceBelow !== undefined ? `When the price at ${new URL(t.url).host} drops below ${t.priceBelow}` : t.contains ? `When ${new URL(t.url).host} shows “${t.contains}”` : `When ${new URL(t.url).host} changes`;
    case "webhook": return "When the webhook is called";
    case "connection_event": return `When ${t.connection} sends ${t.event}`;
    case "location": return `When you ${t.on} ${t.place.name}`;
    case "device": return `When a device goes ${t.on}`;
    case "smart": return `When ${t.condition.replace(/\.$/, "")}`;
  }
}

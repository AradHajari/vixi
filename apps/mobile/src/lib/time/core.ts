// Pure logic for the Expo Calendar / Today / Automations screens (no React Native imports; tested in core.test.ts).
// Grid math, the cache reducer and date helpers are the shared UI's own pure modules (packages/ui, via the @time-ui alias),
// so the phone and the web compute layouts the same way. This file adds what only the phone needs: local reminder plans,
// notification payloads and routes, the "next up" pick and foreground location transitions.
import type { AutomationDto, EventDto, TodoDto } from "@hermes/client";

export const MIN_MS = 60_000;
/** Local reminders cover this far ahead (docs/TIME.md §7.6); rescheduled on calendar.changed and on every foreground. */
export const REMINDER_HORIZON_MS = 48 * 3600_000;
/** iOS keeps at most 64 pending local notifications per app; place alerts and snoozes need room too. */
export const MAX_LOCAL_REMINDERS = 40;
export const DEFAULT_REMINDER_MIN = 10;
export const SNOOZE_MIN = 10;
export const REMINDER_PREFIX = "evrem:";

// ---------- next up ----------

const live = (e: EventDto) => e.status !== "cancelled" && e.myResponse !== "declined" && !e.allDay;

/** The event happening now or next (timed, not cancelled or declined), and whether it already started. */
export function nextEvent(events: EventDto[], now = Date.now()): { event: EventDto; inProgress: boolean } | null {
  let best: EventDto | null = null;
  for (const e of events) {
    if (!live(e) || Date.parse(e.end) <= now) continue;
    if (!best || Date.parse(e.start) < Date.parse(best.start)) best = e;
  }
  return best ? { event: best, inProgress: Date.parse(best.start) <= now } : null;
}

/** Join opens 5 minutes before the start and stays until the end. */
export const canJoin = (e: Pick<EventDto, "conferenceUrl" | "start" | "end">, now = Date.now()) =>
  !!e.conferenceUrl && Date.parse(e.start) - 5 * MIN_MS <= now && Date.parse(e.end) > now;

// ---------- local event reminders ----------

export interface ReminderData { kind: "event_reminder"; eventId: string; url: string; joinUrl?: string | null; todoId?: string | null; local: true }
export interface PlannedReminder { id: string; at: number; title: string; body: string; data: ReminderData }

const hhmm = (ms: number) => { const d = new Date(ms); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
function inWords(min: number): string {
  if (min <= 0) return "Now";
  if (min < 60) return `In ${min} min`;
  if (min % 1440 === 0) return min === 1440 ? "Tomorrow" : `In ${min / 1440} days`;
  if (min % 60 === 0) return `In ${min / 60} h`;
  return `In ${Math.floor(min / 60)} h ${min % 60} min`;
}

/**
 * The local notifications for timed events whose reminder falls in (now, now + horizon]. One per reminder offset;
 * `null` reminders mean the default (10 min), `[]` means none. The id carries the fire time, so a moved event gets a
 * new id and diffReminders replaces it. `fmt` formats a time (defaults to 24 h; the app passes Intl).
 */
export function planReminders(events: EventDto[], now = Date.now(), opts: { horizonMs?: number; max?: number; fmt?: (ms: number) => string } = {}): PlannedReminder[] {
  const horizon = now + (opts.horizonMs ?? REMINDER_HORIZON_MS);
  const fmt = opts.fmt ?? hhmm;
  const out: PlannedReminder[] = [];
  for (const e of events) {
    if (!live(e)) continue;
    const start = Date.parse(e.start);
    if (!Number.isFinite(start)) continue;
    const mins = e.reminders === null || e.reminders === undefined ? [DEFAULT_REMINDER_MIN] : e.reminders;
    for (const m of new Set(mins)) {
      const at = start - m * MIN_MS;
      if (at <= now || at > horizon) continue;
      const where = e.location ? ` · ${e.location}` : "";
      out.push({
        id: `${REMINDER_PREFIX}${e.id}:${m}:${at}`, at, title: e.title || "Event",
        body: `${inWords(m)} · ${fmt(start)}–${fmt(Date.parse(e.end))}${where}`,
        data: { kind: "event_reminder", eventId: e.id, url: `/app/calendar?event=${encodeURIComponent(e.id)}`, joinUrl: e.conferenceUrl, todoId: e.todoId ?? null, local: true },
      });
    }
  }
  return out.sort((a, b) => a.at - b.at).slice(0, opts.max ?? MAX_LOCAL_REMINDERS);
}

/** Which scheduled reminder ids to cancel and which planned ones to add (only ids with REMINDER_PREFIX are ours). */
export function diffReminders(scheduledIds: string[], plan: PlannedReminder[]): { cancel: string[]; add: PlannedReminder[] } {
  const want = new Set(plan.map((p) => p.id));
  const have = new Set(scheduledIds.filter((id) => id.startsWith(REMINDER_PREFIX)));
  return { cancel: [...have].filter((id) => !want.has(id)), add: plan.filter((p) => !have.has(p.id)) };
}

// ---------- notification payloads (push from control + our local ones) ----------

export const TIME_NOTICE_KINDS = ["event_reminder", "automation_run", "todo_due"] as const;
export type TimeNoticeKind = (typeof TIME_NOTICE_KINDS)[number];
/** Notification categories (iOS) / action sets. Control must send `categoryId` = the kind for remote pushes to show actions. */
export const NOTICE_ACTIONS = { snooze: "snooze", join: "join", done: "done" } as const;

export interface TimeNotice {
  kind: TimeNoticeKind; eventId: string | null; automationId: string | null; runId: string | null; todoId: string | null;
  sessionId: string | null; joinUrl: string | null; status: string | null; local: boolean;
}
const ID = /^[A-Za-z0-9_~:.+-]{1,200}$/;
const str = (v: unknown) => (typeof v === "string" && ID.test(v) ? v : null);
const url = (v: unknown) => (typeof v === "string" && /^https:\/\//i.test(v) ? v : null);
/** Id from a `/app/<path>/<id>` url or `?<param>=<id>`. */
function fromUrl(u: unknown, path: string | null, param?: string): string | null {
  if (typeof u !== "string") return null;
  try {
    const x = new URL(u, "https://app.invalid");
    if (param) { const q = str(x.searchParams.get(param)); if (q) return q; }
    if (!path) return null;
    const m = new RegExp(`/${path}/([^/?#]+)`).exec(x.pathname);
    return m ? str(decodeURIComponent(m[1]!)) : null;
  } catch { return null; }
}

/** A calendar / automation / todo notice from its data payload, or null for anything else (chat notices etc.). */
export function timeNotice(data: unknown): TimeNotice | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const kind = d.kind;
  if (typeof kind !== "string" || !(TIME_NOTICE_KINDS as readonly string[]).includes(kind)) return null;
  const n: TimeNotice = {
    kind: kind as TimeNoticeKind,
    eventId: str(d.eventId) ?? fromUrl(d.url, "calendar", "event"),
    automationId: str(d.automationId) ?? fromUrl(d.url, "automations"),
    runId: str(d.runId), todoId: str(d.todoId), sessionId: str(d.sessionId) ?? fromUrl(d.url, null, "s"),
    joinUrl: url(d.joinUrl) ?? url(d.conferenceUrl), status: typeof d.status === "string" ? d.status : null, local: d.local === true,
  };
  if (n.kind === "event_reminder" && !n.eventId) return null;
  if (n.kind === "automation_run" && !n.automationId && !n.sessionId) return null;
  return n;
}

/** In-app route for a tapped time notice. An automation run that has a chat opens the chat (its result lives there). */
export function routeForTimeNotice(n: TimeNotice): string {
  switch (n.kind) {
    case "event_reminder": return `/calendar?event=${encodeURIComponent(n.eventId!)}`;
    case "automation_run": return n.sessionId ? `/session/${encodeURIComponent(n.sessionId)}` : `/automations/${encodeURIComponent(n.automationId!)}`;
    case "todo_due": return "/calendar?tab=today";
  }
}

/** Which actions a notice offers: Join only with a link, Done only with a linked todo. */
export function actionsFor(n: TimeNotice): Array<keyof typeof NOTICE_ACTIONS> {
  if (n.kind === "automation_run") return [];
  const a: Array<keyof typeof NOTICE_ACTIONS> = ["snooze"];
  if (n.joinUrl) a.push("join");
  if (n.todoId) a.push("done");
  return a;
}
/** The iOS category id for a notice: one per action combination (categories are static sets of buttons). */
export function categoryFor(n: TimeNotice): string | null {
  const a = actionsFor(n);
  return a.length ? `vixi_${a.join("_")}` : null;
}
export const ALL_CATEGORIES: Array<Array<keyof typeof NOTICE_ACTIONS>> = [["snooze"], ["snooze", "join"], ["snooze", "done"], ["snooze", "join", "done"]];

// ---------- today ----------

/** "YYYY-MM-DD" in local time. */
export function localDay(d: Date | number = Date.now()): string {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
}

/** Quick todo text: "Call bank !high #Personal" → title + priority + list name (dates are left to the server's parse). */
export function parseTodoText(text: string): { title: string; priority: 0 | 1 | 2 | 3; listName: string | null } {
  let priority: 0 | 1 | 2 | 3 = 0;
  let listName: string | null = null;
  const title = text
    .replace(/(^|\s)!(high|urgent|p1|!!)(?=\s|$)/i, () => { priority = 3; return " "; })
    .replace(/(^|\s)!(medium|med|p2)(?=\s|$)/i, () => { if (!priority) priority = 2; return " "; })
    .replace(/(^|\s)!(low|p3)(?=\s|$)/i, () => { if (!priority) priority = 1; return " "; })
    .replace(/(^|\s)#([\p{L}\p{N}_-]{1,60})(?=\s|$)/u, (_m, _s, name: string) => { listName = name; return " "; })
    .replace(/\s+/g, " ").trim();
  return { title: title || text.trim(), priority, listName };
}

/** True when checking `t` leaves nothing open for today (the "All done for today" moment). */
export function lastOneDone(openToday: TodoDto[], checkedId: string): boolean {
  return openToday.length > 0 && openToday.every((t) => t.id === checkedId);
}

// ---------- automations ----------

export type RunTone = "ok" | "dim" | "warn" | "bad" | "busy";
export function runTone(status: AutomationDto["lastStatus"]): { label: string; tone: RunTone } | null {
  switch (status) {
    case null: case undefined: return null;
    case "ok": return { label: "Done", tone: "ok" };
    case "silent": return { label: "Nothing new", tone: "dim" };
    case "needs_input": return { label: "Needs you", tone: "warn" };
    case "failed": return { label: "Failed", tone: "bad" };
    case "missed": return { label: "Missed", tone: "warn" };
    case "skipped": return { label: "Skipped", tone: "dim" };
    case "cancelled": return { label: "Stopped", tone: "dim" };
    default: return { label: "Running", tone: "busy" };
  }
}
/** Automations that want the user: a run waiting on them, a failure, or the automation in error. */
export const needsAttention = (a: AutomationDto) => a.state === "error" || a.lastStatus === "needs_input" || a.lastStatus === "failed";
export const isScheduled = (a: AutomationDto) => ["at", "every", "cron", "rrule"].includes(a.trigger.type);

// ---------- location triggers (foreground checks; no background geofencing in this build) ----------

export interface LatLng { lat: number; lng: number }
export function distanceM(a: LatLng, b: LatLng): number {
  const R = 6_371_000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Arrive/leave transitions for active location automations given a fix. The first fix for an automation only records
 * where the phone is (no signal: being home when you create "when I leave home" is not a leave). A fix less accurate
 * than the radius is ignored. Returns the signals to POST and the new inside-map to persist.
 */
export function locationTransitions(autos: AutomationDto[], here: LatLng & { accuracyM?: number | null }, prev: Record<string, boolean>): { signals: Array<{ automationId: string; on: "arrive" | "leave" }>; inside: Record<string, boolean> } {
  const inside: Record<string, boolean> = {};
  const signals: Array<{ automationId: string; on: "arrive" | "leave" }> = [];
  for (const a of autos) {
    if (a.state !== "active" || a.trigger.type !== "location") continue;
    const t = a.trigger;
    const radius = t.place.radiusM ?? 150;
    if (here.accuracyM != null && here.accuracyM > Math.max(radius, 100)) { if (a.id in prev) inside[a.id] = prev[a.id]!; continue; }
    const now = distanceM(here, t.place) <= radius;
    inside[a.id] = now;
    const was = prev[a.id];
    if (was === undefined || was === now) continue;
    if (now && t.on === "arrive") signals.push({ automationId: a.id, on: "arrive" });
    if (!now && t.on === "leave") signals.push({ automationId: a.id, on: "leave" });
  }
  return { signals, inside };
}

// ---------- chat cards ----------

/** The `card` a time tool result carries (lane D: hermes_plugin/time_common.py). */
export interface TimeCard { kind: "event" | "events" | "find_time" | "todo" | "todos" | "plan_day" | "automation" | "automations"; id?: string; changeId?: string; deleted?: boolean; from?: string; to?: string; view?: string; date?: string; durationMin?: number }
export const TIME_TOOL = /^(calendar|todo|automation)_/;
export function timeCardOf(name: string, result: unknown): TimeCard | null {
  if (!TIME_TOOL.test(name) || !result || typeof result !== "object") return null;
  const c = (result as { card?: unknown }).card;
  if (!c || typeof c !== "object") return null;
  const k = (c as { kind?: unknown }).kind;
  return typeof k === "string" && ["event", "events", "find_time", "todo", "todos", "plan_day", "automation", "automations"].includes(k) ? (c as TimeCard) : null;
}

// ---------- Siri "What's next" snapshot (same shape as apps/mobile-cap src/host/time-reminders.ts WidgetSnapshot) ----------

export interface TimeSnapshot {
  v: 1; updatedAt: string; signedIn: boolean; openTodos: number;
  events: Array<{ id: string; title: string; start: string; end: string; allDay: boolean; location: string | null; joinUrl: string | null; color: string | null }>;
  todos: Array<{ id: string; title: string; dueAt: string | null; priority: number; done: boolean }>;
}
export function timeSnapshot(events: EventDto[], todos: TodoDto[], now = Date.now()): TimeSnapshot {
  const evs = events.filter((e) => e.status !== "cancelled" && e.myResponse !== "declined" && Date.parse(e.end) > now && Date.parse(e.start) < now + REMINDER_HORIZON_MS)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).slice(0, 6)
    .map((e) => ({ id: e.id, title: e.title, start: e.start, end: e.end, allDay: e.allDay, location: e.location, joinUrl: e.conferenceUrl && /^https:\/\//i.test(e.conferenceUrl) ? e.conferenceUrl : null, color: e.color }));
  const open = todos.filter((t) => !t.doneAt);
  const tds = [...open].sort((a, b) => b.priority - a.priority || (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0)).slice(0, 8)
    .map((t) => ({ id: t.id, title: t.title, dueAt: t.dueAt, priority: t.priority, done: false }));
  return { v: 1, updatedAt: new Date(now).toISOString(), signedIn: true, events: evs, todos: tds, openTodos: open.length };
}

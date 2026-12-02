// Mock of Calendar, Todos and Automations (docs/TIME.md §6) so the UI runs without control: per-user in-memory state seeded
// around "now" (a week of meetings, a daily standup series, an overnight flight, all-day items, todos in three lists and
// six automations with run history). Mutations push the realtime kinds (calendar.changed, todo.changed, automation.*).
// Test hooks (control port): POST /__mock/time/reset {email}, /__mock/time/needs-write {email, on}, /__mock/time/run {email, id, status}.
// Titles containing "fail" are refused with 502 (to see the error toast + Retry); MOCK_TIME_LATENCY (ms, default 220) delays writes.
// Tasks and agents (docs/AGENTS.md §2): seeded todos cover every owner and run status, with subtasks and three open
// suggestions. A todo handed to the AI (assignee vixi / agentId, no session) is "worked on": queued, running after
// MOCK_TODO_START_MS (1500), settled after MOCK_TODO_WORK_MS (6000): done with a result line, or failed when its title
// contains "fail", or waiting for the person when it contains "ask". An AI-owned title with "fail" is not refused.
import type http from "node:http";
import { randomUUID } from "node:crypto";
import type {
  AiOccurrenceDto, AutomationDto, AutomationRunDto, CalAccountDto, CalendarDto, CalendarSettings, ChangeDto, EventDto, FindTimeSlot,
  PlanDayProposal, QuickParseResult, TodoDto, TodoListDto, TodoSuggestionDto, Trigger,
} from "../../protocol/src/index.ts";
import { DEFAULT_CALENDAR_SETTINGS, defaultCatchUp, describeTrigger, isLiveRun } from "../../protocol/src/index.ts";
import { nextTriggerRuns } from "../../client/src/time.ts";
import { MOCK_AGENTS } from "./agents-fixture.ts";

interface Deps {
  json: (res: http.ServerResponse, status: number, body?: unknown) => void;
  err: (res: http.ServerResponse, status: number, code: string, message: string, details?: Record<string, unknown>) => void;
  push: (userId: string, frame: { ch: string; kind: string; body?: unknown }) => void;
  body: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
}

interface UserTime {
  accounts: CalAccountDto[]; calendars: CalendarDto[]; settings: CalendarSettings; events: Map<string, EventDto>;
  todos: Map<string, TodoDto>; lists: TodoListDto[]; automations: Map<string, AutomationDto>; runs: AutomationRunDto[]; changes: ChangeDto[];
  before: Map<string, unknown>;
  /** Open suggestions, oldest first. */
  suggestions: TodoSuggestionDto[];
  /** Pending steps of the simulated AI work, by todo id. */
  work: Map<string, NodeJS.Timeout[]>;
}

const MIN = 60_000;
const id = (p: string) => `${p}_${randomUUID().slice(0, 8)}`;
const iso = (d: Date | number) => new Date(d).toISOString();
const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const at = (base: Date, dayOffset: number, h: number, m = 0) => { const d = new Date(base); d.setDate(d.getDate() + dayOffset); d.setHours(h, m, 0, 0); return d; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LAT = () => Number(process.env.MOCK_TIME_LATENCY ?? 220);

function seed(): UserTime {
  const now = new Date();
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  const ts = iso(now);
  const accounts: CalAccountDto[] = [
    { id: "acc_vixi", provider: "vixi", connectionId: null, label: "Vixi AI", status: "ok", lastSyncAt: ts, canWrite: true },
    { id: "acc_google", provider: "google", connectionId: "conn_google", label: "alex@gmail.com", status: "ok", lastSyncAt: ts, canWrite: true },
  ];
  const cal = (id: string, accountId: string, provider: CalendarDto["provider"], name: string, color: string, extra: Partial<CalendarDto> = {}): CalendarDto =>
    ({ id, accountId, provider, name, color, tz: null, access: "owner", kind: "regular", isPrimary: false, visible: true, isDefault: false, ...extra });
  const calendars = [
    cal("cal_work", "acc_google", "google", "Work", "#4f7cff", { isPrimary: true, isDefault: true }),
    cal("cal_personal", "acc_google", "google", "Personal", "#16a37f"),
    cal("cal_holidays", "acc_google", "google", "Holidays", "#e0912f", { access: "reader", kind: "holidays" }),
    cal("cal_vixi", "acc_vixi", "vixi", "Vixi", "#7b6cf2"),
  ];
  const events = new Map<string, EventDto>();
  const ev = (calendarId: string, title: string, s: Date, e: Date, extra: Partial<EventDto> = {}) => {
    const c = calendars.find((x) => x.id === calendarId)!;
    const x: EventDto = {
      id: extra.id ?? id("evt"), calendarId, provider: c.provider, providerEventId: c.provider === "vixi" ? null : id("g"), htmlLink: c.provider === "google" ? "https://calendar.google.com/calendar/event?eid=mock" : null,
      title, notes: null, location: null, conferenceUrl: null, start: iso(s), end: iso(e), allDay: false, tz: null, recurrence: null, recurringEventId: null,
      originalStart: null, status: "confirmed", attendees: [], organizer: null, myResponse: null, reminders: [10], color: null, source: "provider",
      syncState: "synced", editable: c.access === "owner" || c.access === "writer", updatedAt: ts, ...extra,
    };
    events.set(x.id, x);
    return x;
  };
  const me = { email: "alex@gmail.com", name: "Alex", self: true, response: "accepted" as const };
  // Daily standup on weekdays, ±45 days: expanded instances of one master.
  for (let i = -45; i <= 45; i++) {
    const s = at(today, i, 9, 30);
    if (s.getDay() === 0 || s.getDay() === 6) continue;
    ev("cal_work", "Standup", s, at(today, i, 9, 45), {
      id: `evt_standup~${iso(s)}`, recurringEventId: "evt_standup", originalStart: iso(s), conferenceUrl: "https://meet.google.com/abc-defg-hij",
      attendees: [me, { email: "priya@acme.co", name: "Priya", response: "accepted" }, { email: "leo@acme.co", name: "Leo", response: "tentative" }], myResponse: "accepted",
      organizer: { email: "priya@acme.co", name: "Priya", organizer: true },
    });
  }
  const wd = today.getDay();
  const toDow = (d: number) => (d - wd + 7) % 7; // days until weekday d (0 = today if same)
  ev("cal_work", "Design review", at(today, 0, 11), at(today, 0, 12), {
    location: "Room 4B", conferenceUrl: "https://meet.google.com/xyz-review", notes: "Walk through the new calendar grid.\nBring the drag-create demo.",
    attendees: [me, { email: "maya@acme.co", name: "Maya", response: "accepted", organizer: true }, { email: "sam@studio.io", name: "Sam Lee", response: "needsAction" }, { email: "jo@acme.co", name: "Jo", response: "declined" }],
    organizer: { email: "maya@acme.co", name: "Maya", organizer: true }, myResponse: "needsAction",
  });
  ev("cal_personal", "Lunch with Sam", at(today, 0, 12, 30), at(today, 0, 13, 30), { location: "Nora, 12 King St" });
  ev("cal_work", "Customer call · Northwind", at(today, 0, 15), at(today, 0, 16), { conferenceUrl: "https://zoom.us/j/123456", attendees: [me, { email: "kim@northwind.com", name: "Kim", response: "accepted" }], myResponse: "accepted" });
  ev("cal_vixi", "Focus: write TIME handoff", at(today, 0, 15, 30), at(today, 0, 17), { source: "agent" });
  ev("cal_personal", "Gym", at(today, 1, 7), at(today, 1, 8));
  ev("cal_work", "1:1 with Priya", at(today, 1, 14), at(today, 1, 14, 30), { attendees: [me, { email: "priya@acme.co", name: "Priya", response: "accepted" }], myResponse: "accepted" });
  ev("cal_work", "Planning", at(today, 2, 10), at(today, 2, 11, 30));
  ev("cal_work", "Interview · Frontend", at(today, 2, 13), at(today, 2, 14));
  ev("cal_work", "Interview debrief", at(today, 2, 13, 30), at(today, 2, 14));
  ev("cal_personal", "Dentist", at(today, -1, 16), at(today, -1, 17), { location: "Smile Clinic" });
  ev("cal_work", "Board prep", at(today, -2, 10), at(today, -2, 12));
  ev("cal_personal", "Flight to Lisbon · TP 258", at(today, 3, 22), at(today, 4, 2, 30), { location: "YYZ → LIS" });
  ev("cal_personal", "Lisbon trip", at(today, 4, 0), at(today, 7, 0), { allDay: true, startDate: dayKey(at(today, 4, 0)), endDate: dayKey(at(today, 7, 0)) });
  ev("cal_work", "Team offsite", at(today, toDow(5) || 7, 0), at(today, (toDow(5) || 7) + 1, 0), { allDay: true, startDate: dayKey(at(today, toDow(5) || 7, 0)), endDate: dayKey(at(today, (toDow(5) || 7) + 1, 0)) });
  ev("cal_holidays", "Remembrance Day", at(today, 7, 0), at(today, 8, 0), { allDay: true, startDate: dayKey(at(today, 7, 0)), endDate: dayKey(at(today, 8, 0)), editable: false });
  for (let i = 5; i <= 40; i += 3) ev("cal_work", i % 2 ? "Roadmap sync" : "Product demo", at(today, i, 10 + (i % 4)), at(today, i, 11 + (i % 4)));
  for (let i = -40; i <= -3; i += 4) ev("cal_personal", "Dinner", at(today, i, 19), at(today, i, 20, 30));

  const lists: TodoListDto[] = [
    { id: "list_inbox", name: "Inbox", color: "#7b6cf2", provider: "vixi", isDefault: true, visible: true, syncState: "synced" },
    { id: "list_work", name: "Work", color: "#4f7cff", provider: "todoist", isDefault: false, visible: true, syncState: "synced" },
    { id: "list_home", name: "Home", color: "#16a37f", provider: "todoist", isDefault: false, visible: true, syncState: "synced" },
  ];
  const todos = new Map<string, TodoDto>();
  let k = 0;
  const td = (title: string, extra: Partial<TodoDto> = {}) => {
    const t: TodoDto = {
      id: id("todo"), listId: "list_inbox", title, notes: null, dueDate: null, dueAt: null, plannedFor: null, scheduledEventId: null, priority: 0, doneAt: null,
      sortKey: `a${(k++).toString(36)}`, parentId: null, recurrence: null, assignee: "me", sessionId: null, automationId: null, agentId: null, createdBy: "user", carriedOver: false,
      syncState: "synced", provider: "vixi", updatedAt: ts, ...extra,
    };
    todos.set(t.id, t);
    return t;
  };
  const tk = dayKey(today);
  td("Send invoice to Northwind", { dueDate: dayKey(at(today, -2, 0)), priority: 2, listId: "list_work", provider: "todoist" });
  td("Call the bank about the card", { dueDate: tk, dueAt: iso(at(today, 0, 16)) });
  td("Review Maya’s design doc", { plannedFor: tk, listId: "list_work", provider: "todoist", priority: 1 });
  td("Book Lisbon dinner", { plannedFor: dayKey(at(today, -1, 0)), carriedOver: true });
  td("Pick up dry cleaning", { plannedFor: tk, listId: "list_home", provider: "todoist" });
  // A task with steps (subtasks are todos with parentId).
  const trip = td("Plan the Lisbon trip", { plannedFor: tk, notes: "Flights are booked for the 6th. Keep the hotel near Alfama." });
  td("Book flights", { parentId: trip.id, doneAt: iso(at(today, -1, 18)) });
  td("Reserve the hotel", { parentId: trip.id });
  td("Sort out the airport transfer", { parentId: trip.id });
  // AI-owned: the main Vixi and each agent, one per run status.
  td("Compare e-bike prices", { assignee: "vixi", sessionId: "sess_mock_ebike", runStatus: "running", createdBy: "agent", runSummary: "Three models are under $1,500. Checking delivery times now." });
  td("Find the cheapest Lisbon airport transfer", { assignee: "vixi", agentId: MOCK_AGENTS.atlas.id, runStatus: "queued", plannedFor: tk });
  td("Chase the Northwind invoice", { assignee: "vixi", agentId: MOCK_AGENTS.ledger.id, sessionId: "sess_mock_ledger_ask", runStatus: "needs_input", listId: "list_work", provider: "todoist", priority: 2, runSummary: "Should the reminder go from your work address or the billing one?" });
  td("Cancel the unused Figma seat", { assignee: "vixi", agentId: MOCK_AGENTS.ledger.id, sessionId: "sess_mock_ledger_fail", runStatus: "failed", runSummary: "Couldn’t sign in to Figma: it asked for a code from your phone." });
  td("Summarise this week’s customer emails", { assignee: "vixi", agentId: MOCK_AGENTS.scout.id, sessionId: "sess_mock_scout_done", runStatus: "done", doneAt: iso(at(today, 0, 9, 5)), plannedFor: tk, listId: "list_work", provider: "todoist", runSummary: "12 emails, 3 need a reply today. The summary is in the chat." });
  td("Renew passport", {});
  const offsite = td("Ideas for Q1 offsite", { listId: "list_work", provider: "todoist" });
  td("Water the plants", { doneAt: iso(at(today, 0, 8, 10)), plannedFor: tk, listId: "list_home", provider: "todoist", recurrence: "FREQ=WEEKLY" });
  td("Send a birthday card to Mum", { plannedFor: dayKey(at(today, 1, 0)), listId: "list_home", provider: "todoist" });
  td("Pay electricity bill", { dueDate: dayKey(at(today, 3, 0)), recurrence: "FREQ=MONTHLY" });
  td("Renew car insurance", { dueDate: dayKey(at(today, 9, 0)), priority: 3 });
  td("Submit the expense report", { doneAt: iso(at(today, -1, 17, 40)), listId: "list_work", provider: "todoist" });
  td("Book the dentist", { doneAt: iso(at(today, -4, 11)) });
  const invoice = [...todos.values()].find((t) => t.title === "Send invoice to Northwind")!;
  const sg = (kind: TodoSuggestionDto["kind"], minsAgo: number, x: Pick<TodoSuggestionDto, "title" | "reason"> & Partial<TodoSuggestionDto>): TodoSuggestionDto =>
    ({ id: `sug_seed_${kind}`, kind, todoId: null, fields: {}, agentId: null, sessionId: null, createdAt: iso(+now - minsAgo * MIN), ...x });
  const suggestions: TodoSuggestionDto[] = [
    sg("add", 50, { title: "Book a table for Friday’s team dinner", fields: { title: "Book a table for Friday’s team dinner", plannedFor: dayKey(at(today, 1, 0)), agentId: MOCK_AGENTS.atlas.id }, reason: "Eight people said yes in the thread and nothing is reserved yet.", agentId: MOCK_AGENTS.atlas.id }),
    sg("update", 35, { todoId: invoice.id, title: invoice.title, fields: { dueDate: dayKey(at(today, 1, 0)), priority: 3 }, reason: "It is two days late and Northwind closes its books on Friday.", agentId: MOCK_AGENTS.ledger.id }),
    sg("delete", 20, { todoId: offsite.id, title: offsite.title, reason: "The offsite plan moved to the team doc last week, so this one is a duplicate." }),
  ];

  const automations = new Map<string, AutomationDto>();
  const runs: AutomationRunDto[] = [];
  const au = (name: string, icon: string, kind: AutomationDto["kind"], trigger: Trigger, action: AutomationDto["action"], extra: Partial<AutomationDto> = {}) => {
    const next = nextTriggerRuns(trigger, now, 1)[0];
    const a: AutomationDto = {
      id: id("auto"), name, icon, kind, trigger, action, state: "active", triggerText: describeTrigger(trigger), showOnCalendar: false, color: null,
      nextRunAt: next ? iso(next) : null, lastRunAt: null, lastStatus: null, lastSummary: null, runCount: 0, maxRuns: null, endsAt: null, cooldownMin: 0, dailyCap: null,
      catchUp: defaultCatchUp(trigger.type), createdBy: "user", sourceSessionId: null, memberId: null, agentId: null, createdAt: iso(at(today, -20, 9)), updatedAt: ts, ...extra,
    };
    automations.set(a.id, a);
    return a;
  };
  const mkRuns = (a: AutomationDto, statuses: AutomationRunDto["status"][], everyDays = 1) => {
    statuses.forEach((status, i) => {
      const t = +now - (i + 1) * everyDays * 86_400_000;
      runs.push({ id: id("run"), automationId: a.id, scheduledFor: iso(t), firedAt: iso(t + 2000), finishedAt: iso(t + 48_000), status, reason: null,
        sessionId: status === "skipped" || status === "missed" ? null : `sess_${a.id}_${i}`, swarmRunId: null,
        summary: status === "ok" ? "3 meetings, 2 emails need replies, rain after 4 pm." : status === "silent" ? "Nothing new." : status === "needs_input" ? "Needs you to approve sending a reply." : null,
        error: status === "failed" ? "Gmail timed out." : null, costCents: status === "ok" ? 3 : 1 });
    });
    const last = runs.filter((r) => r.automationId === a.id)[0];
    if (last) Object.assign(a, { lastRunAt: last.finishedAt, lastStatus: last.status, lastSummary: last.summary, runCount: statuses.length });
  };
  const brief = au("Morning brief", "sun", "agent", { type: "cron", cron: "0 8 * * 1-5" }, { prompt: "Summarise my day: meetings, important emails and the weather.", deliver: "app", silentOk: true }, { showOnCalendar: true });
  mkRuns(brief, ["ok", "ok", "silent", "ok", "failed", "ok"]);
  const triage = au("Inbox triage", "inbox", "agent", { type: "cron", cron: "0 9 * * *" }, { prompt: "Sort my inbox: archive newsletters, flag anything from customers.", deliver: "app", silentOk: true }, { showOnCalendar: true });
  mkRuns(triage, ["needs_input", "ok", "ok"]);
  const weekly = au("Weekly review", "calendar", "agent", { type: "cron", cron: "0 17 * * 5" }, { prompt: "Review my week: what got done, what slipped, plan next week.", deliver: "email", silentOk: false }, { showOnCalendar: true });
  mkRuns(weekly, ["ok", "ok"], 7);
  au("Before every meeting, brief me", "people", "agent", { type: "calendar_relative", offsetMin: -15, anchor: "start", filter: { externalAttendees: true } }, { prompt: "Brief me on the people in this meeting and our last emails.", deliver: "app", silentOk: true }, { nextRunAt: iso(at(today, 0, 14, 45)) });
  const price = au("Price drop: e-bike", "bolt", "agent", { type: "web_change", url: "https://shop.example.com/ebike-pro", priceBelow: 1500, everyMin: 60 }, { prompt: "Tell me when the e-bike drops below $1,500.", deliver: "telegram", silentOk: true }, { maxRuns: 1 });
  mkRuns(price, ["silent", "silent", "silent", "silent"], 0.04);
  au("Pay rent", "card", "reminder", { type: "cron", cron: "0 9 1 * *" }, { text: "Pay rent today.", deliver: "app", silentOk: true }, { state: "paused" });
  // A routine: an automation that belongs to an agent (GET /v1/automations?agentId=).
  const watch = au("Inbox watch", "inbox", "agent", { type: "cron", cron: "0 * * * *" }, { prompt: "Check my inbox and flag anything that needs me today.", deliver: "app", silentOk: true }, { agentId: MOCK_AGENTS.scout.id });
  mkRuns(watch, ["silent", "ok", "silent"], 0.04);
  runs.sort((a, b) => (b.scheduledFor ?? "").localeCompare(a.scheduledFor ?? ""));
  return { accounts, calendars, settings: { ...DEFAULT_CALENDAR_SETTINGS }, events, todos, lists, automations, runs, changes: [], before: new Map(), suggestions, work: new Map() };
}

// ---------- quick-add parsing (a small chrono-like parser; control uses chrono-node + Haiku) ----------

const DOWS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
export function quickParse(text: string, now = new Date()): QuickParseResult {
  let rest = ` ${text.trim()} `;
  let day: Date | null = null;
  let time: { h: number; m: number } | null = null;
  let durationMin: number | null = null;
  const take = (re: RegExp, fn: (m: RegExpExecArray) => void) => { const m = re.exec(rest); if (m) { fn(m); rest = rest.replace(m[0], " "); } };
  take(/\s(today|tonight)\b/i, (m) => { day = new Date(now); if (/tonight/i.test(m[1]!)) time ??= { h: 20, m: 0 }; });
  take(/\stomorrow\b/i, () => { day = new Date(now); day.setDate(day.getDate() + 1); });
  take(/\s(?:on\s+|next\s+)?(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/i, (m) => { const d = DOWS.indexOf(m[1]!.toLowerCase().slice(0, 3)); day = new Date(now); day.setDate(day.getDate() + (((d - now.getDay() + 7) % 7) || 7)); });
  take(/\s(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i, (m) => { let h = Number(m[1]) % 12; if (/pm/i.test(m[3]!)) h += 12; time = { h, m: Number(m[2] ?? 0) }; });
  if (!time) take(/\s(?:at\s+)?(\d{1,2}):(\d{2})\b/, (m) => { time = { h: Number(m[1]), m: Number(m[2]) }; });
  take(/\sfor\s+(\d+)\s*(h|hours?|m|min|minutes?)\b/i, (m) => { durationMin = Number(m[1]) * (/^h/i.test(m[2]!) ? 60 : 1); });
  let priority: 0 | 1 | 2 | 3 = 0;
  take(/\s!(high|urgent|1)\b/i, () => { priority = 3; });
  take(/\s!(med|medium|2)\b/i, () => { priority = 2; });
  let list: string | null = null;
  take(/\s#(\w+)/, (m) => { list = m[1]!; });
  let location: string | null = null;
  take(/\s(?:at|@)\s+([A-Z][\w'’&\- ]+?)\s*$/, (m) => { location = m[1]!.trim(); });
  const title = rest.replace(/\s+/g, " ").trim() || text.trim();
  const t = time as { h: number; m: number } | null;
  if (t) {
    const d = new Date(day ?? now);
    d.setHours(t.h, t.m, 0, 0);
    if (!day && +d < +now) d.setDate(d.getDate() + 1);
    const dur = durationMin ?? 60;
    return { kind: "event", confidence: 0.86, event: { title, start: iso(d), end: iso(+d + dur * MIN), ...(location ? { location } : {}) } };
  }
  const due = day as Date | null;
  return { kind: "todo", confidence: 0.8, todo: { title, ...(due ? { dueDate: dayKey(due) } : {}), ...(priority ? { priority } : {}), ...(list ? { listId: `#${list}` } : {}) } };
}

export function createTimeMock(d: Deps) {
  const users = new Map<string, UserTime>();
  const needsWrite = new Set<string>();
  const of = (uid: string) => { let u = users.get(uid); if (!u) users.set(uid, (u = seed())); return u; };
  const occurrences = (u: UserTime, from: number, to: number): AiOccurrenceDto[] => {
    const out: AiOccurrenceDto[] = [];
    for (const a of u.automations.values()) {
      if (!a.showOnCalendar || a.state !== "active") continue;
      const runs = nextTriggerRuns(a.trigger, new Date(from - 1), 200).filter((x) => +x < to);
      for (const r of runs) out.push({ automationId: a.id, name: a.name, icon: a.icon, at: iso(r), durationMin: 15, kind: a.kind, color: a.color, triggerText: a.triggerText });
    }
    return out;
  };
  const change = (uid: string, u: UserTime, entity: ChangeDto["entity"], entityId: string, summary: string, before: unknown): ChangeDto => {
    const c: ChangeDto = { id: id("chg"), entity, entityId, actor: "user", sessionId: null, summary, createdAt: iso(Date.now()), undoneAt: null, canUndo: true };
    u.changes.unshift(c);
    u.before.set(c.id, before);
    return c;
  };
  const calChanged = (uid: string, ids: string[]) => d.push(uid, { ch: "events", kind: "calendar.changed", body: { eventIds: ids, actor: "user" } });
  const todoChanged = (uid: string, ids: string[], extra: { suggestions?: boolean; actor?: "user" | "agent" } = {}) => d.push(uid, { ch: "events", kind: "todo.changed", body: { ids, actor: "user", ...extra } });

  // ----- todos: the AI's work on a todo it owns, simulated -----
  const START_MS = () => Number(process.env.MOCK_TODO_START_MS ?? 1500), WORK_MS = () => Number(process.env.MOCK_TODO_WORK_MS ?? 6000);
  const stopWork = (u: UserTime, tid: string) => { for (const x of u.work.get(tid) ?? []) clearTimeout(x); u.work.delete(tid); };
  /** queued → running (a chat to open) → done with a result line / failed ("fail" in the title) / needs you ("ask"). */
  function startWork(uid: string, u: UserTime, t: TodoDto) {
    stopWork(u, t.id);
    Object.assign(t, { runStatus: "queued", runSummary: null, updatedAt: iso(Date.now()) });
    const who = Object.values(MOCK_AGENTS).find((a) => a.id === t.agentId)?.name ?? "Vixi";
    const step = (ms: number, fn: () => void) => { const x = setTimeout(() => { if (u.todos.get(t.id) !== t || t.assignee !== "vixi") return; fn(); t.updatedAt = iso(Date.now()); todoChanged(uid, [t.id], { actor: "agent" }); }, ms); x.unref?.(); return x; };
    u.work.set(t.id, [
      step(START_MS(), () => Object.assign(t, { runStatus: "running", sessionId: `sess_todo_${t.id}` })),
      step(START_MS() + WORK_MS(), () => {
        if (/fail/i.test(t.title)) Object.assign(t, { runStatus: "failed", runSummary: `${who} hit an error: the site didn’t answer. Try again.` });
        else if (/\bask/i.test(t.title)) Object.assign(t, { runStatus: "needs_input", runSummary: "Which one should I pick: the cheapest, or the fastest?" });
        else Object.assign(t, { runStatus: "done", doneAt: iso(Date.now()), runSummary: "Done. The details are in the chat." });
        u.work.delete(t.id);
      }),
    ]);
  }
  /** Is this create / patch a hand-off to the AI (docs/AGENTS.md §2)? */
  const aiOwned = (x: Record<string, unknown>) => x.assignee === "vixi" || (typeof x.agentId === "string" && !!x.agentId);
  function createTodo(uid: string, u: UserTime, x: Record<string, unknown>): TodoDto {
    const listId = typeof x.listId === "string" && x.listId.startsWith("#") ? u.lists.find((l) => l.name.toLowerCase() === String(x.listId).slice(1).toLowerCase())?.id : x.listId as string | undefined;
    const list = u.lists.find((l) => l.id === listId) ?? u.lists.find((l) => l.isDefault)!;
    const agentId = typeof x.agentId === "string" && x.agentId ? x.agentId : null;
    const t: TodoDto = {
      id: id("todo"), listId: list.id, title: String(x.title ?? "").trim() || "Untitled", notes: (x.notes as string) ?? null, dueDate: (x.dueDate as string) ?? null, dueAt: (x.dueAt as string) ?? null,
      plannedFor: (x.plannedFor as string) ?? null, scheduledEventId: null, priority: (x.priority as TodoDto["priority"]) ?? 0, doneAt: null,
      // Like control: a new todo is filed at the end of its list (the app moves a new task to where it showed it).
      sortKey: String(x.sortKey ?? `z${Date.now().toString(36)}`), parentId: (x.parentId as string) ?? null, recurrence: (x.recurrence as string) ?? null,
      assignee: agentId ? "vixi" : (x.assignee as TodoDto["assignee"]) ?? "me", sessionId: (x.sessionId as string) ?? null, automationId: null, agentId,
      createdBy: "user", carriedOver: false, syncState: "synced", provider: list.provider, updatedAt: iso(Date.now()),
    };
    u.todos.set(t.id, t);
    if (t.assignee === "vixi" && !t.sessionId) startWork(uid, u, t);
    return t;
  }
  function patchTodo(uid: string, u: UserTime, t: TodoDto, x: Record<string, unknown>) {
    const wasAi = t.assignee === "vixi", oldAgent = t.agentId;
    for (const k of ["title", "notes", "listId", "dueDate", "dueAt", "plannedFor", "priority", "parentId", "recurrence", "assignee", "sortKey", "sessionId"] as const) if (k in x) (t as unknown as Record<string, unknown>)[k] = x[k];
    if ("agentId" in x) { t.agentId = typeof x.agentId === "string" && x.agentId ? x.agentId : null; if (t.agentId) t.assignee = "vixi"; }
    if ("done" in x) { t.doneAt = x.done ? iso(Date.now()) : null; if (x.done) stopWork(u, t.id); }
    if (x.assignee === "me" && !(typeof x.agentId === "string" && x.agentId)) { stopWork(u, t.id); Object.assign(t, { agentId: null, sessionId: null, runStatus: null, runSummary: null }); } // taken back
    else if (t.assignee === "vixi" && !t.doneAt && !x.sessionId && (!wasAi || ("agentId" in x && t.agentId !== oldAgent))) { t.sessionId = null; startWork(uid, u, t); } // handed over
    t.updatedAt = iso(Date.now());
  }
  /** A todo and its subtasks, removed. Answers what was removed (the undo log keeps it). */
  function removeTodo(u: UserTime, t: TodoDto): TodoDto[] {
    const gone = [t, ...[...u.todos.values()].filter((x) => x.parentId === t.id)];
    for (const x of gone) { stopWork(u, x.id); u.todos.delete(x.id); }
    return gone.map((x) => ({ ...x }));
  }
  /** Open suggestions; one whose todo is gone is dropped at read. */
  const openSuggestions = (u: UserTime) => (u.suggestions = u.suggestions.filter((s) => !s.todoId || u.todos.has(s.todoId)));
  const autoChanged = (uid: string, aid: string, deleted = false) => d.push(uid, { ch: "events", kind: "automation.changed", body: { id: aid, ...(deleted ? { deleted } : {}) } });
  const refreshNext = (a: AutomationDto) => { const n = nextTriggerRuns(a.trigger, new Date(), 1)[0]; a.nextRunAt = a.state === "active" && n ? iso(n) : a.state === "active" ? a.nextRunAt : null; a.triggerText = describeTrigger(a.trigger); };

  function guardWrite(res: http.ServerResponse, uid: string, u: UserTime, calendarId: string, title?: string): boolean {
    const c = u.calendars.find((x) => x.id === calendarId);
    if (!c) { d.err(res, 404, "not_found", "No such calendar."); return false; }
    if (c.access === "reader" || c.access === "freebusy") { d.err(res, 403, "read_only", `“${c.name}” is read-only.`); return false; }
    if (c.provider === "google" && needsWrite.has(uid)) { d.err(res, 403, "needs_access", "Vixi needs permission to edit your Google Calendar.", { connection: "google", access: "calendar_edit" }); return false; }
    if (title && /\bfail\b/i.test(title)) { d.err(res, 502, "provider_error", "Google didn’t answer. Try again."); return false; }
    return true;
  }

  function eventFromInput(u: UserTime, b: Record<string, unknown>, base?: EventDto): EventDto {
    const calId = String(b.calendarId ?? base?.calendarId ?? u.calendars.find((c) => c.isDefault)?.id ?? "cal_vixi");
    const c = u.calendars.find((x) => x.id === calId)!;
    const start = typeof b.start === "string" ? b.start : base?.start ?? iso(Date.now());
    const end = typeof b.end === "string" ? b.end : typeof b.durationMin === "number" ? iso(Date.parse(start) + b.durationMin * MIN) : base && typeof b.start === "string" ? iso(Date.parse(start) + (Date.parse(base.end) - Date.parse(base.start))) : base?.end ?? iso(Date.parse(start) + 30 * MIN);
    const ts = iso(Date.now());
    const pick = <K extends keyof EventDto>(k: K, dflt: EventDto[K]): EventDto[K] => (k in b ? (b[k] as EventDto[K]) : base ? base[k] : dflt);
    const attendees = Array.isArray(b.attendees) ? (b.attendees as Array<{ email: string; name?: string; optional?: boolean }>).map((a) => ({ ...a, response: "needsAction" as const })) : base?.attendees ?? [];
    return {
      id: base?.id ?? id("evt"), calendarId: calId, provider: c.provider, providerEventId: base?.providerEventId ?? (c.provider === "vixi" ? null : id("g")),
      htmlLink: c.provider === "google" ? "https://calendar.google.com/calendar/event?eid=mock" : null,
      title: String(b.title ?? base?.title ?? "Untitled"), notes: pick("notes", null), location: pick("location", null),
      conferenceUrl: b.addVideo ? "https://meet.google.com/new-mock" : base?.conferenceUrl ?? null,
      start, end, allDay: pick("allDay", false), startDate: pick("startDate", undefined), endDate: pick("endDate", undefined), tz: pick("tz", null),
      recurrence: pick("recurrence", null), recurringEventId: base?.recurringEventId ?? null, originalStart: base?.originalStart ?? null,
      status: "confirmed", attendees, organizer: base?.organizer ?? null, myResponse: base?.myResponse ?? null, reminders: pick("reminders", [10]), color: pick("color", null),
      source: base?.source ?? "user", syncState: "synced", editable: true, updatedAt: ts, todoId: (b.todoId as string | undefined) ?? base?.todoId ?? null,
    };
  }

  function findTime(u: UserTime, b: Record<string, unknown>): FindTimeSlot[] {
    const dur = Number(b.durationMin ?? 30) * MIN;
    const from = Math.max(Date.parse(String(b.from)), Date.now()), to = Date.parse(String(b.to));
    const count = Number(b.count ?? 3);
    const busy = [...u.events.values()].filter((e) => !e.allDay && e.status !== "cancelled" && e.myResponse !== "declined").map((e) => [Date.parse(e.start), Date.parse(e.end)] as const);
    const out: FindTimeSlot[] = [];
    const t = new Date(from); t.setMinutes(Math.ceil(t.getMinutes() / 30) * 30, 0, 0);
    for (let s = +t; s + dur <= to && out.length < count * 4; s += 30 * MIN) {
      const x = new Date(s);
      if (b.workingHoursOnly !== false && (x.getDay() === 0 || x.getDay() === 6 || x.getHours() < 9 || x.getHours() * 60 + x.getMinutes() + dur / MIN > 17 * 60)) continue;
      if (busy.some(([a, e]) => a < s + dur && s < e)) continue;
      if (out.some((o) => Math.abs(Date.parse(o.start) - s) < 3 * 3600_000)) continue; // spread them out
      out.push({ start: iso(s), end: iso(s + dur), score: 1 - out.length * 0.1, reason: x.getHours() < 12 ? "Morning, nothing nearby" : "Afternoon, no back-to-backs" });
    }
    return out.slice(0, count);
  }

  function planDay(u: UserTime, date: string, ids?: string[]): PlanDayProposal {
    const open = [...u.todos.values()].filter((t) => !t.doneAt && t.assignee === "me" && !t.scheduledEventId && (ids ? ids.includes(t.id) : (t.plannedFor && t.plannedFor <= date) || (t.dueDate && t.dueDate <= date)));
    const [y, m, dd] = date.split("-").map(Number) as [number, number, number];
    const day = new Date(y, m - 1, dd);
    const startAt = Math.max(+at(day, 0, 9), Date.now());
    const blocks: PlanDayProposal["blocks"] = [];
    const unplaced: string[] = [];
    const busy = [...u.events.values()].filter((e) => !e.allDay).map((e) => [Date.parse(e.start), Date.parse(e.end)] as const);
    let s = Math.ceil(startAt / (30 * MIN)) * 30 * MIN;
    for (const t of open) {
      const dur = (t.priority >= 2 ? 60 : 30) * MIN;
      while (s + dur <= +at(day, 0, 18) && (busy.some(([a, e]) => a < s + dur && s < e) || blocks.some((bk) => Date.parse(bk.start) < s + dur && s < Date.parse(bk.end)))) s += 15 * MIN;
      if (s + dur > +at(day, 0, 18)) { unplaced.push(t.id); continue; }
      blocks.push({ todoId: t.id, title: t.title, start: iso(s), end: iso(s + dur) });
      s += dur;
    }
    return { date, blocks, unplaced };
  }

  function testTrigger(u: UserTime, t: Trigger) {
    const runs = nextTriggerRuns(t, new Date(), 5);
    if (runs.length) return { ok: true, nextRuns: runs.map(iso) };
    if (t.type === "rrule") return { ok: true, nextRuns: [1, 2, 3, 4, 5].map((i) => iso(+at(new Date(), i * 7, 9))) };
    if (t.type === "calendar_relative") {
      const evs = [...u.events.values()].filter((e) => Date.parse(e.start) > Date.now() && !e.allDay && (!t.filter?.titleContains || e.title.toLowerCase().includes(t.filter.titleContains.toLowerCase())) && (!t.filter?.externalAttendees || e.attendees.some((a) => !/acme\.co|gmail\.com/.test(a.email)))).sort((a, b) => a.start.localeCompare(b.start)).slice(0, 5);
      return { ok: true, nextRuns: evs.map((e) => iso(Date.parse(t.anchor === "end" ? e.end : e.start) + t.offsetMin * MIN)), matches: evs.map((e) => ({ at: e.start, text: e.title })) };
    }
    if (t.type === "email") return { ok: true, matches: [{ at: iso(Date.now() - 86_400_000), text: `${t.from ?? "billing@acme.co"}: “${t.subjectContains ?? "Invoice #2041"}”` }, { at: iso(Date.now() - 3 * 86_400_000), text: `${t.from ?? "billing@acme.co"}: “${t.subjectContains ?? "Your receipt"}”` }] };
    if (t.type === "web_change" || t.type === "smart") return { ok: true, matches: [{ at: iso(Date.now()), text: t.type === "web_change" ? "Now $1,649 (no match yet)" : "Checked: not yet" }] };
    return { ok: true, matches: [] };
  }

  const parseUrl = (url: URL) => url.pathname;

  return {
    /** The user's todo store (lists + todos), for the workspaces mock's next-up lists. */
    store: (uid: string) => of(uid),
    hooks: {
      reset: (uid: string) => { const u = users.get(uid); if (u) for (const tid of [...u.work.keys()]) stopWork(u, tid); users.delete(uid); needsWrite.delete(uid); },
      needsWrite: (uid: string, on: boolean) => { if (on) needsWrite.add(uid); else needsWrite.delete(uid); const u = of(uid); for (const a of u.accounts) if (a.provider === "google") { a.canWrite = !on; a.status = on ? "needs_write" : "ok"; } },
      run: (uid: string, aid: string, status: AutomationRunDto["status"]) => {
        const u = of(uid); const a = u.automations.get(aid) ?? [...u.automations.values()][0]!;
        const r: AutomationRunDto = { id: id("run"), automationId: a.id, scheduledFor: iso(Date.now()), firedAt: iso(Date.now()), finishedAt: iso(Date.now()), status, reason: null, sessionId: `sess_${a.id}_now`, swarmRunId: null, summary: status === "ok" ? "Done: here is your brief." : null, error: status === "failed" ? "It failed." : null, costCents: 2 };
        u.runs.unshift(r); Object.assign(a, { lastRunAt: r.finishedAt, lastStatus: status, lastSummary: r.summary, runCount: a.runCount + 1 });
        d.push(uid, { ch: "events", kind: "automation.run", body: { id: a.id, runId: r.id, status, summary: r.summary, sessionId: r.sessionId, name: a.name } });
        return r;
      },
    },
    /** True when handled. Paths under /v1/calendar, /v1/todos, /v1/todo-lists, /v1/automations, /v1/changes. */
    async handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, uid: string): Promise<boolean> {
      const p = parseUrl(url), m = req.method ?? "GET";
      if (!/^\/v1\/(calendar|todos|todo-lists|automations|changes)(\/|$)/.test(p)) return false;
      const u = of(uid);
      const q = url.searchParams;
      let mm: RegExpExecArray | null;
      const b = m === "GET" || m === "DELETE" ? {} : await d.body(req).catch(() => ({}));
      if (m !== "GET") await sleep(LAT());
      const json = (s: number, v?: unknown) => { d.json(res, s, v); return true; };

      // ----- calendar -----
      if (m === "GET" && p === "/v1/calendar/status") return json(200, { accounts: u.accounts, calendars: u.calendars, settings: u.settings });
      if (m === "GET" && p === "/v1/calendar/calendars") return json(200, u.calendars);
      if (m === "PATCH" && p === "/v1/calendar/settings") { u.settings = { ...u.settings, ...(b as Partial<CalendarSettings>) }; return json(200, u.settings); }
      if (m === "PATCH" && (mm = /^\/v1\/calendar\/calendars\/([^/]+)$/.exec(p))) {
        const c = u.calendars.find((x) => x.id === decodeURIComponent(mm![1]!));
        if (!c) { d.err(res, 404, "not_found", "No such calendar."); return true; }
        if ((b as { isDefault?: boolean }).isDefault) for (const x of u.calendars) x.isDefault = false;
        Object.assign(c, b);
        calChanged(uid, []);
        return json(200, c);
      }
      if (m === "GET" && p === "/v1/calendar/events") {
        const from = Date.parse(q.get("from") ?? ""), to = Date.parse(q.get("to") ?? "");
        if (!Number.isFinite(from) || !Number.isFinite(to)) { d.err(res, 400, "invalid", "from and to are required."); return true; }
        const cals = q.get("calendars")?.split(",").filter(Boolean);
        const text = q.get("q")?.toLowerCase();
        const events = [...u.events.values()].filter((e) => Date.parse(e.end) > from && Date.parse(e.start) < to && (!cals || cals.includes(e.calendarId)) && (!text || e.title.toLowerCase().includes(text)));
        return json(200, { events, ...(q.get("include")?.includes("ai") ? { occurrences: occurrences(u, from, to) } : {}) });
      }
      if (m === "POST" && p === "/v1/calendar/events") {
        const e = eventFromInput(u, b);
        if (!guardWrite(res, uid, u, e.calendarId, e.title)) return true;
        e.source = "user";
        u.events.set(e.id, e);
        if (e.todoId) { const t = u.todos.get(e.todoId); if (t) { t.scheduledEventId = e.id; t.plannedFor = e.start.slice(0, 10); todoChanged(uid, [t.id]); } }
        change(uid, u, "event", e.id, `Created “${e.title}”`, null);
        calChanged(uid, [e.id]);
        return json(201, e);
      }
      if ((mm = /^\/v1\/calendar\/events\/([^/]+)$/.exec(p))) {
        const eid = decodeURIComponent(mm[1]!);
        const e = u.events.get(eid);
        if (!e) { d.err(res, 404, "not_found", "That event is gone."); return true; }
        const scope = (q.get("scope") ?? (b as { scope?: string }).scope ?? "this") as "this" | "following" | "all";
        const series = e.recurringEventId ? [...u.events.values()].filter((x) => x.recurringEventId === e.recurringEventId && (scope === "all" || (scope === "following" && x.start >= e.start))) : [e];
        const targets = scope === "this" ? [e] : series;
        if (m === "PATCH") {
          const next = eventFromInput(u, b, e);
          if (!guardWrite(res, uid, u, next.calendarId, next.title) || !guardWrite(res, uid, u, e.calendarId)) return true;
          const dStart = Date.parse(next.start) - Date.parse(e.start), dEnd = Date.parse(next.end) - Date.parse(e.end);
          change(uid, u, "event", e.id, `Changed “${e.title}”`, targets.map((x) => ({ ...x })));
          const out: EventDto[] = [];
          for (const x of targets) {
            const y = x.id === e.id ? next : { ...eventFromInput(u, { ...b, start: iso(Date.parse(x.start) + dStart), end: iso(Date.parse(x.end) + dEnd) }, x) };
            u.events.set(y.id, y); out.push(y);
          }
          calChanged(uid, out.map((x) => x.id));
          return json(200, next);
        }
        if (m === "DELETE") {
          if (!guardWrite(res, uid, u, e.calendarId)) return true;
          change(uid, u, "event", e.id, `Deleted “${e.title}”`, targets.map((x) => ({ ...x })));
          for (const x of targets) u.events.delete(x.id);
          calChanged(uid, targets.map((x) => x.id));
          return json(204);
        }
      }
      if (m === "POST" && (mm = /^\/v1\/calendar\/events\/([^/]+)\/rsvp$/.exec(p))) {
        const e = u.events.get(decodeURIComponent(mm[1]!));
        if (!e) { d.err(res, 404, "not_found", "That event is gone."); return true; }
        e.myResponse = (b as { response: EventDto["myResponse"] }).response;
        e.attendees = e.attendees.map((a) => (a.self ? { ...a, response: e.myResponse ?? undefined } : a));
        calChanged(uid, [e.id]);
        return json(200, e);
      }
      if (m === "POST" && p === "/v1/calendar/find-time") return json(200, { slots: findTime(u, b) });
      if (m === "POST" && p === "/v1/calendar/sync") { for (const a of u.accounts) a.lastSyncAt = iso(Date.now()); return json(204); }
      if (m === "POST" && p === "/v1/calendar/parse") return json(200, quickParse(String((b as { text?: string }).text ?? ""), (b as { now?: string }).now ? new Date(String((b as { now?: string }).now)) : new Date()));

      // ----- todos -----
      if (m === "GET" && p === "/v1/todos") {
        const view = q.get("view") ?? "today", listId = q.get("listId");
        const all = [...u.todos.values()].filter((t) => !listId || t.listId === listId);
        const cutoff = Date.now() - 7 * 86_400_000;
        return json(200, view === "done" ? all.filter((t) => t.doneAt) : all.filter((t) => !t.doneAt || Date.parse(t.doneAt) > cutoff));
      }
      if (m === "POST" && p === "/v1/todos/plan-day") return json(200, planDay(u, String((b as { date?: string }).date ?? new Date().toISOString().slice(0, 10)), (b as { todoIds?: string[] }).todoIds));
      if (m === "POST" && p === "/v1/todos/reorder") {
        const t = u.todos.get(String((b as { id?: string }).id));
        if (!t) { d.err(res, 404, "not_found", "That todo is gone."); return true; }
        const before = u.todos.get(String((b as { before?: string }).before ?? "")), after = u.todos.get(String((b as { after?: string }).after ?? ""));
        t.sortKey = after && before ? `${after.sortKey}V` : before ? `${before.sortKey.slice(0, -1)}${String.fromCharCode(before.sortKey.charCodeAt(before.sortKey.length - 1) - 1)}z` : after ? `${after.sortKey}V` : t.sortKey;
        if (typeof (b as { sortKey?: string }).sortKey === "string") t.sortKey = String((b as { sortKey?: string }).sortKey);
        todoChanged(uid, [t.id]);
        return json(200, t);
      }
      // Suggestions (before /v1/todos/:id, which would read "suggestions" as an id).
      if (m === "GET" && p === "/v1/todos/suggestions") return json(200, { suggestions: openSuggestions(u) });
      if (m === "POST" && (mm = /^\/v1\/todos\/suggestions\/([^/]+)\/(accept|dismiss)$/.exec(p))) {
        const s = openSuggestions(u).find((x) => x.id === decodeURIComponent(mm![1]!));
        if (!s) { d.err(res, 404, "not_found", "That suggestion is gone."); return true; }
        u.suggestions = u.suggestions.filter((x) => x !== s);
        if (mm[2] === "dismiss") { todoChanged(uid, [], { suggestions: true }); return json(200, { ok: true }); }
        // Accept applies it as the person, so it is in the undo log.
        const t = s.todoId ? u.todos.get(s.todoId) : undefined;
        let out: { ok: true; todo?: TodoDto | null; changeId?: string | null };
        if (s.kind === "add") {
          const made = createTodo(uid, u, { ...s.fields, title: s.fields.title ?? s.title });
          out = { ok: true, todo: made, changeId: change(uid, u, "todo", made.id, `Added “${made.title}”`, null).id };
        } else if (!t) { d.err(res, 404, "not_found", "That todo is gone."); return true; }
        else if (s.kind === "delete") {
          out = { ok: true, changeId: change(uid, u, "todo", t.id, `Deleted “${t.title}”`, removeTodo(u, t)).id };
        } else {
          const c = change(uid, u, "todo", t.id, s.kind === "complete" ? `Completed “${t.title}”` : `Changed “${t.title}”`, { ...t });
          patchTodo(uid, u, t, s.kind === "complete" ? { done: true } : s.fields);
          out = { ok: true, todo: t, changeId: c.id };
        }
        todoChanged(uid, [out.todo?.id ?? s.todoId ?? ""].filter(Boolean), { suggestions: true });
        return json(200, { ...out, ...(out.todo ? { todo: { ...out.todo, changeId: out.changeId } } : {}) });
      }
      if (m === "POST" && (mm = /^\/v1\/todos\/([^/]+)\/run$/.exec(p))) {
        const t = u.todos.get(decodeURIComponent(mm[1]!));
        if (!t) { d.err(res, 404, "not_found", "That todo is gone."); return true; }
        if (t.assignee !== "vixi") { d.err(res, 400, "invalid", "Only a task that Vixi or an agent owns can be started."); return true; }
        if (t.runStatus === "queued" || t.runStatus === "running") { d.err(res, 409, "already_running", "It is already being worked on."); return true; }
        t.doneAt = null;
        startWork(uid, u, t);
        todoChanged(uid, [t.id]);
        return json(200, t);
      }
      if (m === "POST" && p === "/v1/todos") {
        const x = b as Record<string, unknown>;
        if (!aiOwned(x) && /\bfail\b/i.test(String(x.title ?? ""))) { d.err(res, 502, "provider_error", "Todoist didn’t answer. Try again."); return true; }
        const t = createTodo(uid, u, x);
        const c = change(uid, u, "todo", t.id, `Added “${t.title}”`, null);
        todoChanged(uid, [t.id]);
        return json(201, { ...t, changeId: c.id });
      }
      if ((mm = /^\/v1\/todos\/([^/]+)$/.exec(p))) {
        const t = u.todos.get(decodeURIComponent(mm[1]!));
        if (!t) { d.err(res, 404, "not_found", "That todo is gone."); return true; }
        if (m === "PATCH") {
          const x = b as Record<string, unknown>;
          if (t.assignee !== "vixi" && /\bfail\b/i.test(t.title) && "done" in x) { d.err(res, 502, "provider_error", "Todoist didn’t answer. Try again."); return true; }
          const c = change(uid, u, "todo", t.id, `Changed “${t.title}”`, { ...t });
          patchTodo(uid, u, t, x);
          todoChanged(uid, [t.id]);
          return json(200, { ...t, changeId: c.id });
        }
        // Like control: {ok, changeId}; undoing the change brings the todo back with its subtasks.
        if (m === "DELETE") { const c = change(uid, u, "todo", t.id, `Deleted “${t.title}”`, removeTodo(u, t)); todoChanged(uid, [t.id]); return json(200, { ok: true, changeId: c.id }); }
      }
      if (m === "GET" && p === "/v1/todo-lists") return json(200, u.lists);
      if (m === "POST" && p === "/v1/todo-lists") { const l: TodoListDto = { id: id("list"), name: String((b as { name?: string }).name ?? "List"), color: null, provider: "vixi", isDefault: false, visible: true, syncState: "synced" }; u.lists.push(l); return json(201, l); }
      if (m === "PATCH" && (mm = /^\/v1\/todo-lists\/([^/]+)$/.exec(p))) { const l = u.lists.find((x) => x.id === mm![1]); if (!l) { d.err(res, 404, "not_found", "No such list."); return true; } if ((b as { isDefault?: boolean }).isDefault) for (const x of u.lists) x.isDefault = false; Object.assign(l, b); return json(200, l); }

      // ----- automations -----
      if (m === "GET" && p === "/v1/automations/occurrences") return json(200, occurrences(u, Date.parse(q.get("from") ?? ""), Date.parse(q.get("to") ?? "")));
      if (m === "GET" && p === "/v1/automations") return json(200, [...u.automations.values()].filter((a) => !q.get("agentId") || a.agentId === q.get("agentId")).sort((a, c) => a.createdAt.localeCompare(c.createdAt)));
      if (m === "POST" && p === "/v1/automations") {
        const x = b as Record<string, unknown>;
        if (!x.name || !x.trigger || !x.kind) { d.err(res, 400, "invalid", "Name, kind and trigger are required."); return true; }
        const a: AutomationDto = {
          id: id("auto"), name: String(x.name), icon: (x.icon as string) ?? null, kind: x.kind as AutomationDto["kind"], trigger: x.trigger as Trigger, action: (x.action as AutomationDto["action"]) ?? { deliver: "app", silentOk: true },
          state: x.paused ? "paused" : "active", triggerText: "", showOnCalendar: !!x.showOnCalendar, color: (x.color as string) ?? null, nextRunAt: null, lastRunAt: null, lastStatus: null,
          lastSummary: null, runCount: 0, maxRuns: (x.maxRuns as number) ?? null, endsAt: (x.endsAt as string) ?? null, cooldownMin: (x.cooldownMin as number) ?? 0, dailyCap: (x.dailyCap as number) ?? null,
          catchUp: typeof x.catchUp === "boolean" ? x.catchUp : defaultCatchUp((x.trigger as Trigger).type), createdBy: "user", sourceSessionId: null, memberId: null, agentId: typeof x.agentId === "string" && x.agentId ? x.agentId : null, webhookUrl: (x.trigger as Trigger).type === "webhook" ? `http://127.0.0.1:4710/v1/hooks/a/mock/${randomUUID().slice(0, 12)}` : null,
          createdAt: iso(Date.now()), updatedAt: iso(Date.now()),
        };
        refreshNext(a);
        u.automations.set(a.id, a);
        change(uid, u, "automation", a.id, `Created “${a.name}”`, null);
        autoChanged(uid, a.id);
        return json(201, a);
      }
      if (m === "POST" && (mm = /^\/v1\/automations\/([^/]+)(?:\/runs\/([^/]+))?\/cancel$/.exec(p))) {
        const a = u.automations.get(decodeURIComponent(mm[1]!));
        if (!a) { d.err(res, 404, "not_found", "That automation is gone."); return true; }
        const runId = mm[2] ? decodeURIComponent(mm[2]) : null;
        const mine = u.runs.filter((r) => r.automationId === a.id && (!runId || r.id === runId));
        if (runId && !mine.length) { d.err(res, 404, "not_found", "No such run."); return true; }
        const stopped = mine.filter((r) => isLiveRun(r.status));
        for (const r of stopped) {
          Object.assign(r, { status: "cancelled", finishedAt: iso(Date.now()) });
          d.push(uid, { ch: "events", kind: "automation.run", body: { id: a.id, runId: r.id, status: "cancelled", sessionId: r.sessionId, name: a.name } });
        }
        if (stopped.length) { a.lastStatus = "cancelled"; autoChanged(uid, a.id); }
        return json(200, runId ? mine[0] : { cancelled: stopped.length, runs: stopped });
      }
      if (m === "POST" && (mm = /^\/v1\/automations\/([^/]+)\/webhook\/rotate$/.exec(p))) {
        const a = u.automations.get(decodeURIComponent(mm[1]!));
        if (!a) { d.err(res, 404, "not_found", "That automation is gone."); return true; }
        if (a.trigger.type !== "webhook") { d.err(res, 400, "invalid", "Only a webhook automation has a webhook address."); return true; }
        return json(200, { ...a, webhookUrl: `http://127.0.0.1:4710/v1/hooks/a/${a.id}/${randomUUID().slice(0, 12)}` });
      }
      if ((mm = /^\/v1\/automations\/([^/]+)(?:\/(pause|resume|run|test|runs))?$/.exec(p))) {
        const aid = decodeURIComponent(mm[1]!), verb = mm[2];
        const a = u.automations.get(aid);
        if (verb === "test" && m === "POST") {
          const t = ((b as { trigger?: Trigger }).trigger ?? a?.trigger) as Trigger | undefined;
          if (!t) { d.err(res, 404, "not_found", "No such automation."); return true; }
          return json(200, testTrigger(u, t));
        }
        if (!a) { d.err(res, 404, "not_found", "That automation is gone."); return true; }
        if (m === "GET" && !verb) return json(200, a);
        if (m === "GET" && verb === "runs") return json(200, u.runs.filter((r) => r.automationId === a.id).slice(0, Number(q.get("limit") ?? 50)));
        if (m === "POST" && (verb === "pause" || verb === "resume")) { a.state = verb === "pause" ? "paused" : "active"; refreshNext(a); a.updatedAt = iso(Date.now()); autoChanged(uid, a.id); return json(200, a); }
        if (m === "POST" && verb === "run") {
          const r: AutomationRunDto = { id: id("run"), automationId: a.id, scheduledFor: null, firedAt: iso(Date.now()), finishedAt: null, status: "running", reason: { manual: true }, sessionId: `sess_${a.id}_manual`, swarmRunId: null, summary: null, error: null, costCents: null };
          u.runs.unshift(r);
          d.push(uid, { ch: "events", kind: "automation.run", body: { id: a.id, runId: r.id, status: "running", name: a.name } });
          setTimeout(() => {
            if (r.status === "cancelled") return;
            Object.assign(r, { status: "ok", finishedAt: iso(Date.now()), summary: a.kind === "reminder" ? a.action.text ?? "Reminder sent." : "Done. 2 things need you, the rest is handled.", costCents: 2 });
            Object.assign(a, { lastRunAt: r.finishedAt, lastStatus: "ok", lastSummary: r.summary }); // manual runs are not counted
            d.push(uid, { ch: "events", kind: "automation.run", body: { id: a.id, runId: r.id, status: "ok", summary: r.summary, sessionId: r.sessionId, name: a.name } });
            autoChanged(uid, a.id);
          }, 2500);
          return json(200, r);
        }
        if (m === "PATCH" && !verb) {
          const x = b as Record<string, unknown>;
          change(uid, u, "automation", a.id, `Changed “${a.name}”`, { ...a });
          for (const k of ["name", "icon", "trigger", "showOnCalendar", "color", "maxRuns", "endsAt", "cooldownMin", "dailyCap", "catchUp", "agentId"] as const) if (k in x) (a as unknown as Record<string, unknown>)[k] = x[k];
          if (x.action) a.action = { ...a.action, ...(x.action as object) };
          refreshNext(a); a.updatedAt = iso(Date.now());
          autoChanged(uid, a.id);
          return json(200, a);
        }
        if (m === "DELETE" && !verb) { change(uid, u, "automation", a.id, `Deleted “${a.name}”`, { ...a }); u.automations.delete(a.id); autoChanged(uid, a.id, true); return json(204); }
      }
      if (m === "POST" && p === "/v1/automations/signal") return json(204);

      // ----- changes -----
      if (m === "GET" && p === "/v1/changes") return json(200, u.changes.filter((c) => !q.get("entity") || c.entity === q.get("entity")).slice(0, 100));
      if (m === "POST" && (mm = /^\/v1\/changes\/([^/]+)\/undo$/.exec(p))) {
        const c = u.changes.find((x) => x.id === mm![1]);
        if (!c || c.undoneAt) { d.err(res, 409, "cannot_undo", "That change can’t be undone any more."); return true; }
        const before = u.before.get(c.id);
        if (c.entity === "event") {
          if (before === null) u.events.delete(c.entityId);
          else for (const e of before as EventDto[]) u.events.set(e.id, e);
          calChanged(uid, [c.entityId]);
        } else if (c.entity === "todo") {
          // null = it was added (remove it); a list = a delete (the todo and its subtasks come back); else the todo before the change.
          const cur = u.todos.get(c.entityId);
          if (before === null) { if (cur) removeTodo(u, cur); }
          else for (const t of Array.isArray(before) ? before as TodoDto[] : [before as TodoDto]) { stopWork(u, t.id); u.todos.set(t.id, { ...t }); }
          todoChanged(uid, [c.entityId]);
        } else {
          if (before === null) u.automations.delete(c.entityId); else u.automations.set(c.entityId, before as AutomationDto);
          autoChanged(uid, c.entityId, before === null);
        }
        c.undoneAt = iso(Date.now()); c.canUndo = false;
        return json(200, { ok: true, change: c });
      }
      return false;
    },
  };
}

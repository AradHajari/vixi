// Calendar, Todos and Automations client (docs/TIME.md §6). Types are the @hermes/protocol DTOs (packages/protocol/src/time.ts);
// request bodies are their zod inputs written as plain types so callers needn't depend on zod. Every method maps to one
// public control endpoint. Realtime kinds: TIME_EVENT_KINDS (calendar.changed, todo.changed, automation.changed, automation.run).
import type {
  AiOccurrenceDto, AutomationDto, AutomationInput, AutomationRunDto, AutomationTestResult, CalendarDto, CalendarSettings,
  CalendarStatusDto, ChangeDto, EventDto, EventInput, FindTimeSlot, PlanDayProposal, QuickParseResult, RecurScope, TodoDto, TodoInput,
  TodoListDto, Trigger, AutomationAction, TodoSuggestionDto,
} from "@hermes/protocol";

export type {
  AiOccurrenceDto, AutomationDto, AutomationInput, AutomationRunDto, AutomationTestResult, CalAccountDto, CalendarDto, CalendarSettings,
  CalendarStatusDto, ChangeDto, EventDto, EventInput, FindTimeSlot, PlanDayProposal, QuickParseResult, RecurScope, TodoDto, TodoInput,
  TodoListDto, Trigger, AutomationAction, AutomationKind, AutomationRunStatus, AutomationState, TriggerType, Rsvp, SyncState,
  CalendarChangedBody, TodoChangedBody, AutomationChangedBody, AutomationRunBody, TimeEventKind,
  TodoSuggestionDto, TodoSuggestionKind, TodoRunStatus,
} from "@hermes/protocol";
export { TIME_EVENT_KINDS, describeTrigger, describeCron, isTimeTrigger, DEFAULT_CALENDAR_SETTINGS, defaultCatchUp, isLiveRun, LIVE_RUN_STATUSES } from "@hermes/protocol";

type Req = <T>(path: string, init?: RequestInit & { json?: unknown }) => Promise<T>;

/** `?a=1&b=2` from the defined values. */
const qs = (o: Record<string, string | number | boolean | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};
const enc = encodeURIComponent;

export type EventPatchInput = Partial<EventInput> & { etag?: string };
export interface EventsQueryInput { from: string; to: string; calendars?: string[]; q?: string; includeAi?: boolean }
export interface EventsResult { events: EventDto[]; occurrences?: AiOccurrenceDto[] }
export interface FindTimeInput { durationMin: number; from: string; to: string; attendees?: string[]; workingHoursOnly?: boolean; count?: number; calendars?: string[] }
export type TodoPatchInput = Partial<TodoInput> & { done?: boolean; sortKey?: string };
export interface TodosQueryInput { view?: "today" | "upcoming" | "all" | "done" | "list"; listId?: string; date?: string }
export interface TodoListInputBody { name: string; color?: string | null; isDefault?: boolean; visible?: boolean }
export type AutomationPatchInput = Partial<Omit<AutomationInput, "action">> & { action?: Partial<AutomationAction> };
/** POST /v1/changes/:id/undo answers the undone change. */
export type UndoResult = ChangeDto;

/** Lists may come bare or wrapped (`{events:[…]}`): accept both so the client survives either server shape. */
function list<T>(v: unknown, key: string): T[] {
  if (Array.isArray(v)) return v as T[];
  const w = v && typeof v === "object" ? (v as Record<string, unknown>)[key] : undefined;
  return Array.isArray(w) ? (w as T[]) : [];
}

export class TimeApi {
  constructor(private req: Req) {}

  // ---------- calendar ----------
  calendarStatus() { return this.req<CalendarStatusDto>("/v1/calendar/status"); }
  async calendars() { return list<CalendarDto>(await this.req("/v1/calendar/calendars"), "calendars"); }
  updateCalendar(id: string, patch: { visible?: boolean; color?: string; isDefault?: true; name?: string }) {
    return this.req<CalendarDto>(`/v1/calendar/calendars/${enc(id)}`, { method: "PATCH", json: patch });
  }
  async events(q: EventsQueryInput): Promise<EventsResult> {
    const r = await this.req<unknown>(`/v1/calendar/events${qs({ from: q.from, to: q.to, calendars: q.calendars?.join(","), q: q.q, include: q.includeAi ? "ai" : undefined })}`);
    const occ = r && typeof r === "object" && !Array.isArray(r) ? (r as { occurrences?: AiOccurrenceDto[] }).occurrences : undefined;
    return { events: list<EventDto>(r, "events"), ...(occ ? { occurrences: occ } : {}) };
  }
  /** One event by id (instance ids `<master>~<originalStart>` too), e.g. a chat card outside the loaded range. */
  event(id: string) { return this.req<EventDto>(`/v1/calendar/events/${enc(id)}`); }
  createEvent(input: EventInput) { return this.req<EventDto>("/v1/calendar/events", { method: "POST", json: input }); }
  updateEvent(id: string, patch: EventPatchInput, scope: RecurScope = "this") {
    return this.req<EventDto>(`/v1/calendar/events/${enc(id)}${qs({ scope })}`, { method: "PATCH", json: { ...patch, scope } });
  }
  deleteEvent(id: string, scope: RecurScope = "this", notifyGuests?: boolean) {
    return this.req<{ ok: true; changeId?: string | null } | undefined>(`/v1/calendar/events/${enc(id)}${qs({ scope, notifyGuests })}`, { method: "DELETE" });
  }
  rsvp(id: string, response: "accepted" | "declined" | "tentative", opts: { note?: string; notifyGuests?: boolean } = {}) {
    return this.req<EventDto>(`/v1/calendar/events/${enc(id)}/rsvp`, { method: "POST", json: { response, ...opts } });
  }
  async findTime(body: FindTimeInput) { return list<FindTimeSlot>(await this.req("/v1/calendar/find-time", { method: "POST", json: body }), "slots"); }
  sync() { return this.req<void>("/v1/calendar/sync", { method: "POST", json: {} }); }
  parse(text: string, tz?: string, now?: string) { return this.req<QuickParseResult>("/v1/calendar/parse", { method: "POST", json: { text, tz, now } }); }
  /** PATCH of the user's CalendarSettings (lane A stores them; GET comes with calendarStatus().settings). */
  updateSettings(patch: Partial<CalendarSettings>) { return this.req<CalendarSettings>("/v1/calendar/settings", { method: "PATCH", json: patch }); }

  // ---------- todos ----------
  async todos(q: TodosQueryInput = {}) { return list<TodoDto>(await this.req(`/v1/todos${qs({ view: q.view, listId: q.listId, date: q.date })}`), "todos"); }
  createTodo(input: TodoInput) { return this.req<TodoDto>("/v1/todos", { method: "POST", json: input }); }
  updateTodo(id: string, patch: TodoPatchInput) { return this.req<TodoDto>(`/v1/todos/${enc(id)}`, { method: "PATCH", json: patch }); }
  deleteTodo(id: string) { return this.req<void>(`/v1/todos/${enc(id)}`, { method: "DELETE" }); }
  reorderTodo(id: string, pos: { before?: string | null; after?: string | null }) { return this.req<TodoDto>("/v1/todos/reorder", { method: "POST", json: { id, ...pos } }); }
  async todoLists() { return list<TodoListDto>(await this.req("/v1/todo-lists"), "lists"); }
  createTodoList(input: TodoListInputBody) { return this.req<TodoListDto>("/v1/todo-lists", { method: "POST", json: input }); }
  updateTodoList(id: string, patch: Partial<TodoListInputBody>) { return this.req<TodoListDto>(`/v1/todo-lists/${enc(id)}`, { method: "PATCH", json: patch }); }
  /** Starts (or retries) the AI's work on a todo it owns: the main Vixi, or the todo's agent. Answers the todo, `runStatus: "queued"`. */
  runTodo(id: string) { return this.req<TodoDto>(`/v1/todos/${enc(id)}/run`, { method: "POST", json: {} }); }
  /** Changes the AI proposed on its own, oldest first. Nothing has changed until one is accepted. */
  async todoSuggestions() { return list<TodoSuggestionDto>(await this.req("/v1/todos/suggestions"), "suggestions"); }
  /** Applies a suggestion (the todo it made or changed comes back, with `changeId` for undo; none for a delete). */
  acceptTodoSuggestion(id: string) { return this.req<{ ok: true; todo?: TodoDto | null; changeId?: string | null }>(`/v1/todos/suggestions/${enc(id)}/accept`, { method: "POST", json: {} }); }
  dismissTodoSuggestion(id: string) { return this.req<{ ok: true }>(`/v1/todos/suggestions/${enc(id)}/dismiss`, { method: "POST", json: {} }); }
  /** Proposes time blocks for open todos (PlanDayBody → PlanDayProposal). Nothing is created until the blocks are accepted. */
  planDay(date: string, todoIds?: string[]) { return this.req<PlanDayProposal>("/v1/todos/plan-day", { method: "POST", json: { date, todoIds } }); }

  // ---------- automations ----------
  /** Every automation the person sees (an agent's routines included, `agentId` set); `agentId` narrows to one agent's routines. */
  async automations(q: { agentId?: string } = {}) { return list<AutomationDto>(await this.req(`/v1/automations${qs({ agentId: q.agentId })}`), "automations"); }
  automation(id: string) { return this.req<AutomationDto>(`/v1/automations/${enc(id)}`); }
  createAutomation(input: AutomationInput) { return this.req<AutomationDto>("/v1/automations", { method: "POST", json: input }); }
  updateAutomation(id: string, patch: AutomationPatchInput) { return this.req<AutomationDto>(`/v1/automations/${enc(id)}`, { method: "PATCH", json: patch }); }
  deleteAutomation(id: string) { return this.req<void>(`/v1/automations/${enc(id)}`, { method: "DELETE" }); }
  /** New webhook address for a webhook automation; the URL comes back once (GET never returns it). */
  rotateAutomationWebhook(id: string) { return this.req<AutomationDto>(`/v1/automations/${enc(id)}/webhook/rotate`, { method: "POST", json: {} }); }
  pauseAutomation(id: string) { return this.req<AutomationDto>(`/v1/automations/${enc(id)}/pause`, { method: "POST", json: {} }); }
  resumeAutomation(id: string) { return this.req<AutomationDto>(`/v1/automations/${enc(id)}/resume`, { method: "POST", json: {} }); }
  runAutomation(id: string) { return this.req<AutomationRunDto>(`/v1/automations/${enc(id)}/run`, { method: "POST", json: {} }); }
  /** Stops a live run (its agent turn and team run). Idempotent: a finished run comes back as it is (check `status === "cancelled"`). */
  cancelAutomationRun(id: string, runId: string) { return this.req<AutomationRunDto>(`/v1/automations/${enc(id)}/runs/${enc(runId)}/cancel`, { method: "POST", json: {} }); }
  /** Stops every live run of an automation; `cancelled` 0 = nothing was running. */
  cancelAutomation(id: string) { return this.req<{ cancelled: number; runs: AutomationRunDto[] }>(`/v1/automations/${enc(id)}/cancel`, { method: "POST", json: {} }); }
  /** Dry run of a saved automation, or of a draft `trigger` (overrides the saved one; id "draft" for an unsaved one). */
  testAutomation(id: string, trigger?: Trigger) { return this.req<AutomationTestResult>(`/v1/automations/${enc(id)}/test`, { method: "POST", json: trigger ? { trigger } : {} }); }
  async automationRuns(id: string, limit = 50) { return list<AutomationRunDto>(await this.req(`/v1/automations/${enc(id)}/runs${qs({ limit })}`), "runs"); }
  async occurrences(from: string, to: string) { return list<AiOccurrenceDto>(await this.req(`/v1/automations/occurrences${qs({ from, to })}`), "occurrences"); }
  signal(body: { kind: "location" | "device"; automationId?: string; on: string; data?: Record<string, unknown> }) {
    return this.req<void>("/v1/automations/signal", { method: "POST", json: body });
  }

  // ---------- changes / undo ----------
  async changes(entity?: "event" | "todo" | "automation") { return list<ChangeDto>(await this.req(`/v1/changes${qs({ entity })}`), "changes"); }
  undo(changeId: string) { return this.req<UndoResult>(`/v1/changes/${enc(changeId)}/undo`, { method: "POST", json: {} }); }
}

// ---------- local next-run preview (time triggers; the server's `test` is the truth, this keeps the editor instant) ----------

function cronField(f: string, lo: number, hi: number): Set<number> | null {
  if (f === "*") return null;
  const out = new Set<number>();
  for (const part of f.split(",")) {
    const m = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part);
    if (!m) return new Set();
    const a = m[1] === "*" ? lo : Number(m[1]);
    const b = m[2] !== undefined ? Number(m[2]) : m[1] === "*" || m[3] ? hi : a;
    const step = m[3] ? Number(m[3]) : 1;
    for (let v = a; v <= b; v += step) out.add(v === 7 && hi === 6 ? 0 : v);
  }
  return out;
}

/** The next `n` local times a 5-field cron fires after `from` (minute resolution, searches up to `horizonDays`). */
export function nextCronRuns(expr: string, from: Date, n = 5, horizonDays = 400): Date[] {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return [];
  const [mi, ho, dom, mon, dow] = [cronField(f[0]!, 0, 59), cronField(f[1]!, 0, 23), cronField(f[2]!, 1, 31), cronField(f[3]!, 1, 12), cronField(f[4]!, 0, 6)];
  const out: Date[] = [];
  const d = new Date(from); d.setSeconds(0, 0); d.setMinutes(d.getMinutes() + 1);
  const end = +from + horizonDays * 86_400_000;
  while (out.length < n && +d < end) {
    const dayOk = (!mon || mon.has(d.getMonth() + 1)) && (dom && dow ? dom.has(d.getDate()) || dow.has(d.getDay()) : (!dom || dom.has(d.getDate())) && (!dow || dow.has(d.getDay())));
    if (!dayOk) { d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); continue; }
    if (ho && !ho.has(d.getHours())) { d.setHours(d.getHours() + 1, 0, 0, 0); continue; }
    if (!mi || mi.has(d.getMinutes())) out.push(new Date(d));
    d.setMinutes(d.getMinutes() + 1);
  }
  return out;
}

/** Next runs of a time trigger (at / every / cron); [] for event triggers and rrule (ask the server). */
export function nextTriggerRuns(t: Trigger, from = new Date(), n = 5): Date[] {
  switch (t.type) {
    case "at": { const at = new Date(t.at); return +at > +from ? [at] : []; }
    case "every": {
      const step = t.minutes * 60_000;
      const start = t.startAt ? Date.parse(t.startAt) : +from;
      const k = Math.max(0, Math.ceil((+from - start) / step));
      return Array.from({ length: n }, (_, i) => new Date(start + (k + i) * step)).filter((d) => +d > +from || n === 0);
    }
    case "cron": return nextCronRuns(t.cron, from, n);
    default: return [];
  }
}

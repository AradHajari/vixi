// The calendar/todos/automations client cache as a pure reducer (unit tested in time-store.test.ts). The React side
// (components/calendar/use-time.ts) owns fetching, realtime and persistence; everything that changes state goes through
// `reduce`, so optimistic edits, server confirmations, rollbacks and realtime refreshes compose predictably.
import type {
  AiOccurrenceDto, AutomationDto, CalAccountDto, CalendarDto, CalendarSettings, EventDto, TodoDto, TodoListDto, TodoSuggestionDto,
} from "@hermes/protocol";
import { DEFAULT_CALENDAR_SETTINGS } from "@hermes/protocol";

/** A proposal drawn on the grid until accepted or discarded (find-time slots, plan-my-day blocks, Ask Vixi). */
export interface Ghost { id: string; title: string; start: string; end: string; source: "find_time" | "plan_day" | "ask"; todoId?: string; reason?: string }

/** One optimistic change waiting for the server. `before` is what to put back on failure (null = it did not exist). */
export interface PendingOp<T> { kind: "create" | "update" | "delete"; before: T | null; error?: string | null }

export interface TimeState {
  /** Cached events by id (expanded instances included). */
  events: Record<string, EventDto>;
  /** Fetched [from, to) windows (ms), merged. A window not covered here is fetched before it is trusted. */
  loaded: Array<[number, number]>;
  occurrences: AiOccurrenceDto[];
  accounts: CalAccountDto[];
  calendars: CalendarDto[];
  settings: CalendarSettings;
  statusLoaded: boolean;
  todos: Record<string, TodoDto>;
  todosLoaded: boolean;
  lists: TodoListDto[];
  automations: Record<string, AutomationDto>;
  automationsLoaded: boolean;
  pendingEvents: Record<string, PendingOp<EventDto>>;
  pendingTodos: Record<string, PendingOp<TodoDto>>;
  ghosts: Ghost[];
  /** Changes to the list the AI proposed on its own (docs/AGENTS.md §2), oldest first. Nothing changed until one is accepted. */
  suggestions: TodoSuggestionDto[];
  suggestionsLoaded: boolean;
}

export const EMPTY_TIME: TimeState = {
  events: {}, loaded: [], occurrences: [], accounts: [], calendars: [], settings: DEFAULT_CALENDAR_SETTINGS, statusLoaded: false,
  todos: {}, todosLoaded: false, lists: [], automations: {}, automationsLoaded: false, pendingEvents: {}, pendingTodos: {}, ghosts: [],
  suggestions: [], suggestionsLoaded: false,
};

export type TimeAction =
  | { t: "status"; accounts: CalAccountDto[]; calendars: CalendarDto[]; settings: CalendarSettings }
  | { t: "settings"; settings: CalendarSettings }
  | { t: "calendar"; calendar: CalendarDto }
  | { t: "events"; from: number; to: number; events: EventDto[]; occurrences?: AiOccurrenceDto[] }
  | { t: "event.optimistic"; id: string; after: EventDto | null }
  | { t: "event.confirm"; id: string; event: EventDto | null }
  | { t: "event.fail"; id: string; error: string }
  | { t: "event.rollback"; id: string }
  | { t: "event.upsert"; event: EventDto }
  | { t: "event.remove"; id: string }
  | { t: "todos"; todos: TodoDto[]; replace?: boolean }
  | { t: "lists"; lists: TodoListDto[] }
  | { t: "todo.optimistic"; id: string; after: TodoDto | null }
  | { t: "todo.confirm"; id: string; todo: TodoDto | null }
  | { t: "todo.fail"; id: string; error: string }
  | { t: "todo.rollback"; id: string }
  | { t: "automations"; automations: AutomationDto[] }
  | { t: "automation.upsert"; automation: AutomationDto }
  | { t: "automation.remove"; id: string }
  | { t: "ghosts"; ghosts: Ghost[] }
  | { t: "ghost.remove"; id: string }
  | { t: "evict"; keepFrom: number; keepTo: number }
  | { t: "suggestions"; suggestions: TodoSuggestionDto[] }
  | { t: "suggestion.remove"; id: string }
  | { t: "suggestion.restore"; suggestion: TodoSuggestionDto };

/** Merges [from, to) into a sorted list of disjoint windows. */
export function mergeWindow(list: Array<[number, number]>, from: number, to: number): Array<[number, number]> {
  const all = [...list, [from, to] as [number, number]].sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  for (const w of all) {
    const last = out[out.length - 1];
    if (last && w[0] <= last[1]) last[1] = Math.max(last[1], w[1]);
    else out.push([w[0], w[1]]);
  }
  return out;
}
/** Is [from, to) fully inside the fetched windows? */
export function covered(list: Array<[number, number]>, from: number, to: number): boolean {
  return list.some(([a, b]) => a <= from && b >= to);
}
const overlaps = (e: EventDto, from: number, to: number) => Date.parse(e.end) > from && Date.parse(e.start) < to || (Date.parse(e.start) >= from && Date.parse(e.start) < to);

function omit<T>(r: Record<string, T>, id: string): Record<string, T> {
  if (!(id in r)) return r;
  const n = { ...r };
  delete n[id];
  return n;
}

export function reduce(s: TimeState, a: TimeAction): TimeState {
  switch (a.t) {
    case "status": return { ...s, accounts: a.accounts, calendars: a.calendars, settings: { ...DEFAULT_CALENDAR_SETTINGS, ...a.settings }, statusLoaded: true };
    case "settings": return { ...s, settings: { ...s.settings, ...a.settings } };
    case "calendar": return { ...s, calendars: s.calendars.map((c) => (c.id === a.calendar.id ? a.calendar : a.calendar.isDefault ? { ...c, isDefault: false } : c)) };
    case "events": {
      // The server is the truth for the window: drop cached events in it it no longer returns, except ones with a pending
      // local change (the optimistic version stays on screen until that change settles).
      const events: Record<string, EventDto> = {};
      for (const [id, e] of Object.entries(s.events)) if (s.pendingEvents[id] || !overlaps(e, a.from, a.to)) events[id] = e;
      for (const e of a.events) if (!s.pendingEvents[e.id]) events[e.id] = e;
      const occurrences = a.occurrences
        ? [...s.occurrences.filter((o) => { const t = Date.parse(o.at); return t < a.from || t >= a.to; }), ...a.occurrences]
        : s.occurrences;
      return { ...s, events, occurrences, loaded: mergeWindow(s.loaded, a.from, a.to) };
    }
    case "event.optimistic": {
      const before = s.pendingEvents[a.id] ? s.pendingEvents[a.id]!.before : s.events[a.id] ?? null;
      const kind = !before ? "create" : a.after ? "update" : "delete";
      const events = a.after ? { ...s.events, [a.id]: { ...a.after, syncState: "pending" as const } } : omit(s.events, a.id);
      return { ...s, events, pendingEvents: { ...s.pendingEvents, [a.id]: { kind, before, error: null } } };
    }
    case "event.confirm": {
      // `id` may be a temporary id (create): the server's event replaces it under its real id.
      let events = omit(s.events, a.id);
      if (a.event) events = { ...events, [a.event.id]: a.event };
      return { ...s, events, pendingEvents: omit(s.pendingEvents, a.id) };
    }
    case "event.fail": {
      const p = s.pendingEvents[a.id];
      if (!p) return s;
      const cur = s.events[a.id];
      const events = cur ? { ...s.events, [a.id]: { ...cur, syncState: "error" as const, syncError: a.error } } : s.events;
      return { ...s, events, pendingEvents: { ...s.pendingEvents, [a.id]: { ...p, error: a.error } } };
    }
    case "event.rollback": {
      const p = s.pendingEvents[a.id];
      if (!p) return s;
      const events = p.before ? { ...s.events, [a.id]: p.before } : omit(s.events, a.id);
      return { ...s, events, pendingEvents: omit(s.pendingEvents, a.id) };
    }
    case "event.upsert": return s.pendingEvents[a.event.id] ? s : { ...s, events: { ...s.events, [a.event.id]: a.event } };
    case "event.remove": return s.pendingEvents[a.id] ? s : { ...s, events: omit(s.events, a.id) };
    case "todos": {
      const base: Record<string, TodoDto> = {};
      if (!a.replace) Object.assign(base, s.todos);
      else for (const [id, t] of Object.entries(s.todos)) if (s.pendingTodos[id]) base[id] = t;
      for (const t of a.todos) if (!s.pendingTodos[t.id]) base[t.id] = t;
      return { ...s, todos: base, todosLoaded: true };
    }
    case "lists": return { ...s, lists: a.lists };
    case "todo.optimistic": {
      const before = s.pendingTodos[a.id] ? s.pendingTodos[a.id]!.before : s.todos[a.id] ?? null;
      const kind = !before ? "create" : a.after ? "update" : "delete";
      const todos = a.after ? { ...s.todos, [a.id]: { ...a.after, syncState: "pending" as const } } : omit(s.todos, a.id);
      return { ...s, todos, pendingTodos: { ...s.pendingTodos, [a.id]: { kind, before, error: null } } };
    }
    case "todo.confirm": {
      let todos = omit(s.todos, a.id);
      if (a.todo) todos = { ...todos, [a.todo.id]: a.todo };
      return { ...s, todos, pendingTodos: omit(s.pendingTodos, a.id) };
    }
    case "todo.fail": {
      const p = s.pendingTodos[a.id];
      if (!p) return s;
      const cur = s.todos[a.id];
      const todos = cur ? { ...s.todos, [a.id]: { ...cur, syncState: "error" as const } } : s.todos;
      return { ...s, todos, pendingTodos: { ...s.pendingTodos, [a.id]: { ...p, error: a.error } } };
    }
    case "todo.rollback": {
      const p = s.pendingTodos[a.id];
      if (!p) return s;
      const todos = p.before ? { ...s.todos, [a.id]: p.before } : omit(s.todos, a.id);
      return { ...s, todos, pendingTodos: omit(s.pendingTodos, a.id) };
    }
    case "automations": return { ...s, automations: Object.fromEntries(a.automations.map((x) => [x.id, x])), automationsLoaded: true };
    case "automation.upsert": return { ...s, automations: { ...s.automations, [a.automation.id]: a.automation } };
    case "automation.remove": return { ...s, automations: omit(s.automations, a.id), occurrences: s.occurrences.filter((o) => o.automationId !== a.id) };
    case "ghosts": return { ...s, ghosts: a.ghosts };
    case "ghost.remove": return { ...s, ghosts: s.ghosts.filter((g) => g.id !== a.id) };
    case "suggestions": return { ...s, suggestions: a.suggestions, suggestionsLoaded: true };
    case "suggestion.remove": return s.suggestions.some((x) => x.id === a.id) ? { ...s, suggestions: s.suggestions.filter((x) => x.id !== a.id) } : s;
    // A failed accept / dismiss puts the card back where it was (the list is oldest first).
    case "suggestion.restore": return s.suggestions.some((x) => x.id === a.suggestion.id) ? s
      : { ...s, suggestions: [...s.suggestions, a.suggestion].sort((x, y) => x.createdAt.localeCompare(y.createdAt)) };
    case "evict": {
      // Keep the cache bounded (±45 days around what is on screen); pending ones always stay.
      const events: Record<string, EventDto> = {};
      for (const [id, e] of Object.entries(s.events)) if (s.pendingEvents[id] || overlaps(e, a.keepFrom, a.keepTo)) events[id] = e;
      const loaded = s.loaded.map(([x, y]) => [Math.max(x, a.keepFrom), Math.min(y, a.keepTo)] as [number, number]).filter(([x, y]) => y > x);
      return { ...s, events, loaded, occurrences: s.occurrences.filter((o) => { const t = Date.parse(o.at); return t >= a.keepFrom && t < a.keepTo; }) };
    }
  }
}

/** What is persisted between launches (no pending ops: those are retried or dropped, never resurrected silently). */
export function snapshot(s: TimeState): Pick<TimeState, "events" | "loaded" | "occurrences" | "accounts" | "calendars" | "settings" | "todos" | "lists" | "automations" | "suggestions"> {
  const events: Record<string, EventDto> = {};
  for (const [id, e] of Object.entries(s.events)) if (!s.pendingEvents[id]) events[id] = e;
  const todos: Record<string, TodoDto> = {};
  for (const [id, t] of Object.entries(s.todos)) if (!s.pendingTodos[id]) todos[id] = t;
  return { events, loaded: [], occurrences: s.occurrences, accounts: s.accounts, calendars: s.calendars, settings: s.settings, todos, lists: s.lists, automations: s.automations, suggestions: s.suggestions };
}
/** A cached snapshot back into state. `loaded` starts empty so every window revalidates once. */
export function hydrate(raw: unknown): TimeState {
  if (!raw || typeof raw !== "object") return EMPTY_TIME;
  const r = raw as Partial<TimeState>;
  const rec = <T>(v: unknown): Record<string, T> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, T>) : {});
  const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  return {
    ...EMPTY_TIME, events: rec(r.events), occurrences: arr(r.occurrences), accounts: arr(r.accounts), calendars: arr(r.calendars),
    settings: { ...DEFAULT_CALENDAR_SETTINGS, ...(r.settings ?? {}) }, statusLoaded: arr(r.calendars).length > 0,
    todos: rec(r.todos), todosLoaded: Object.keys(rec(r.todos)).length > 0, lists: arr(r.lists), automations: rec(r.automations),
    automationsLoaded: Object.keys(rec(r.automations)).length > 0, suggestions: arr(r.suggestions),
  };
}

// ---------- selectors ----------

/** Visible events in [from, to): calendar toggled on, declined hidden unless the setting says otherwise, cancelled hidden. */
export function visibleEvents(s: TimeState, from: number, to: number): EventDto[] {
  const hidden = new Set(s.calendars.filter((c) => !c.visible).map((c) => c.id));
  return Object.values(s.events).filter((e) => !hidden.has(e.calendarId) && e.status !== "cancelled"
    && (s.settings.showDeclined || e.myResponse !== "declined") && overlaps(e, from, to));
}

export type TodoSection = "overdue" | "today" | "vixi" | "anytime" | "done";
/** An AI-owned todo whose work is not finished (queued, running, waiting for the person, or failed). */
export function isAiActive(t: Pick<TodoDto, "assignee" | "runStatus">): boolean { return t.assignee === "vixi" && !!t.runStatus && t.runStatus !== "done"; }
const dueDay = (t: TodoDto): string | null => t.dueDate ?? (t.dueAt ? localDay(t.dueAt) : null);
const bySort = (a: TodoDto, b: TodoDto) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : 1);
const byDoneDesc = (a: TodoDto, b: TodoDto) => (b.doneAt ?? "").localeCompare(a.doneAt ?? "");
/** The Today panel's sections for local date `today` (YYYY-MM-DD), each sorted by sortKey. */
export function todaySections(todos: TodoDto[], today: string, listId?: string | null): Record<TodoSection, TodoDto[]> {
  const out: Record<TodoSection, TodoDto[]> = { overdue: [], today: [], vixi: [], anytime: [], done: [] };
  for (const t of todos) {
    if (listId && t.listId !== listId) continue;
    if (t.parentId) continue;
    if (t.doneAt) { if (localDay(t.doneAt) === today) out.done.push(t); continue; }
    if (isAiActive(t)) { out.vixi.push(t); continue; }
    const due = dueDay(t);
    if (due && due < today) out.overdue.push(t);
    else if (due === today || t.plannedFor === today || (t.plannedFor && t.plannedFor < today)) out.today.push(t);
    else if (!due && !t.plannedFor) out.anytime.push(t);
  }
  for (const k of Object.keys(out) as TodoSection[]) out[k].sort(k === "done" ? byDoneDesc : bySort);
  return out;
}
function localDay(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// ---------- Tasks page (components/tasks) ----------

export type TaskView = "today" | "upcoming" | "all" | "done";
/** One titled group of a Tasks view. `day`: the date an Upcoming group is for. */
export interface TaskGroup { key: string; kind: "overdue" | "today" | "vixi" | "upcoming" | "day" | "anytime" | "doneToday" | "doneYesterday" | "doneEarlier"; day?: string; items: TodoDto[] }

/** The day an open todo with a date in the future shows under (its planned day, else its due day). */
export function upcomingDay(t: TodoDto, today: string): string | null {
  if (t.plannedFor && t.plannedFor > today) return t.plannedFor;
  const due = dueDay(t);
  return due && due > today ? due : null;
}
/** The day a todo is set for, as the editor's Day control shows it: the due day when it has one, else the planned day. */
export function taskDay(t: Pick<TodoDto, "dueDate" | "dueAt" | "plannedFor">): string | null {
  return t.dueDate ?? (t.dueAt ? localDay(t.dueAt) : null) ?? t.plannedFor;
}
function prevDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const x = new Date(y, m - 1, d - 1);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
}
/**
 * The groups of a Tasks view, empty ones left out. Today: Overdue, Today, With Vixi. Upcoming: one group per day.
 * All: Overdue, Today, With Vixi, Upcoming, Anytime. Done: Today, Yesterday, Earlier (newest first). Subtasks never
 * appear on their own (they are drawn under their parent).
 */
export function taskGroups(todos: TodoDto[], view: TaskView, today: string, listId?: string | null): TaskGroup[] {
  const top = todos.filter((t) => !t.parentId && (!listId || t.listId === listId));
  const out: TaskGroup[] = [];
  const add = (g: TaskGroup) => { if (g.items.length) out.push(g); };
  if (view === "done") {
    const yesterday = prevDay(today);
    const g: Record<"doneToday" | "doneYesterday" | "doneEarlier", TodoDto[]> = { doneToday: [], doneYesterday: [], doneEarlier: [] };
    for (const t of top) {
      if (!t.doneAt) continue;
      const d = localDay(t.doneAt);
      g[d >= today ? "doneToday" : d === yesterday ? "doneYesterday" : "doneEarlier"].push(t);
    }
    for (const k of ["doneToday", "doneYesterday", "doneEarlier"] as const) add({ key: k, kind: k, items: g[k].sort(byDoneDesc) });
    return out;
  }
  if (view === "upcoming") {
    const days = new Map<string, TodoDto[]>();
    for (const t of top) {
      if (t.doneAt) continue;
      const d = upcomingDay(t, today);
      const due = dueDay(t);
      if (!d || (due && due <= today) || (t.plannedFor && t.plannedFor <= today)) continue;
      const list = days.get(d);
      if (list) list.push(t); else days.set(d, [t]);
    }
    for (const d of [...days.keys()].sort()) add({ key: `day:${d}`, kind: "day", day: d, items: days.get(d)!.sort(bySort) });
    return out;
  }
  const sec = todaySections(top, today);
  add({ key: "overdue", kind: "overdue", items: sec.overdue });
  add({ key: "today", kind: "today", items: sec.today });
  add({ key: "vixi", kind: "vixi", items: sec.vixi });
  if (view === "all") {
    const shown = new Set([...sec.overdue, ...sec.today, ...sec.vixi, ...sec.anytime].map((t) => t.id));
    const later = top.filter((t) => !t.doneAt && !shown.has(t.id)).sort((a, b) => (upcomingDay(a, today) ?? "").localeCompare(upcomingDay(b, today) ?? "") || bySort(a, b));
    add({ key: "upcoming", kind: "upcoming", items: later });
    add({ key: "anytime", kind: "anytime", items: sec.anytime });
  }
  return out;
}

/**
 * The patch that sets a todo's day from the editor's one Day control. A todo with a due day keeps having one (its time
 * of day too), so it does not turn into a plan; any other todo is planned for the day. `null` clears every date.
 */
export function dayPatch(t: Pick<TodoDto, "dueDate" | "dueAt" | "plannedFor">, day: string | null): { plannedFor?: string | null; dueDate?: string | null; dueAt?: string | null } {
  if (day === null) return { plannedFor: null, dueDate: null, dueAt: null };
  if (!t.dueDate && !t.dueAt) return { plannedFor: day };
  const out: { plannedFor?: string | null; dueDate?: string | null; dueAt?: string | null } = { dueDate: day };
  if (t.dueAt) {
    const at = new Date(t.dueAt);
    const [y, m, d] = day.split("-").map(Number) as [number, number, number];
    out.dueAt = new Date(y, m - 1, d, at.getHours(), at.getMinutes(), 0, 0).toISOString();
  }
  // A plan for a day after the new due day would hide it from that day: the due day is the day now.
  if (t.plannedFor && t.plannedFor !== day) out.plannedFor = null;
  return out;
}

/** Subtasks by parent id, in their order (open and done together: a ticked step stays where it is). */
export function subtasksByParent(todos: TodoDto[]): Map<string, TodoDto[]> {
  const m = new Map<string, TodoDto[]>();
  for (const t of todos) {
    if (!t.parentId) continue;
    const l = m.get(t.parentId);
    if (l) l.push(t); else m.set(t.parentId, [t]);
  }
  for (const l of m.values()) l.sort(bySort);
  return m;
}

/**
 * What a todo looks like right after a patch, before the server answers. Mirrors the owner rules of docs/AGENTS.md §2:
 * an agent implies `assignee: "vixi"`; a todo that becomes AI-owned (or changes agent) is queued; taking it back clears
 * the agent, its chat and its run state.
 */
export function applyTodoPatch(before: TodoDto, patch: Partial<TodoDto> & { done?: boolean }, now: string = new Date().toISOString()): TodoDto {
  const { done, ...rest } = patch;
  const after: TodoDto = { ...before, ...rest };
  if (done !== undefined) after.doneAt = done ? now : null;
  if (rest.agentId) after.assignee = "vixi";
  if (rest.assignee === "me" && !rest.agentId) Object.assign(after, { agentId: null, sessionId: null, runStatus: null, runSummary: null });
  else if (after.assignee === "vixi") {
    const handedOver = before.assignee !== "vixi" || ("agentId" in rest && (rest.agentId ?? null) !== (before.agentId ?? null));
    if (handedOver && !rest.sessionId) Object.assign(after, { sessionId: null, runStatus: "queued", runSummary: null });
  }
  return after;
}

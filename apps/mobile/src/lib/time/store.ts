// Calendar / todos / automations cache for the Expo app. State changes go through the shared UI's pure reducer
// (packages/ui/src/lib/time-store.ts) so optimistic edits, confirmations, rollbacks and realtime refreshes behave the same
// as on the web. Fetching, AsyncStorage persistence and realtime refetches live here. docs/TIME.md §7.7.
import { HermesApiError, type AutomationDto, type AutomationPatchInput, type CalendarSettings, type EventDto, type EventInput, type RecurScope, type TodoDto, type TodoInput, type TodoPatchInput } from "@hermes/client";
import { useRef, useSyncExternalStore } from "react";
import { EMPTY_TIME, covered, hydrate, reduce, snapshot, type TimeAction, type TimeState } from "@time-ui/lib/time-store";
import { addDays } from "@time-ui/components/calendar/dates";
import { keyBetween } from "@time-ui/components/calendar/layout";
import { toast } from "@/components/Toast";
import { hermes } from "../hermes";
import { cacheStore } from "../storage";
import { localDay } from "./core";

const KEY = "vixi.time.v1";
const KEEP_DAYS = 45;

let state: TimeState = EMPTY_TIME;
const subs = new Set<() => void>();
const changeHooks = new Set<(s: TimeState) => void>();
let persistT: ReturnType<typeof setTimeout> | null = null;
let hydrated = false;
const inflight = new Map<string, Promise<void>>();
const refetchT = new Map<string, ReturnType<typeof setTimeout>>();
/** The range on screen (refetched on calendar.changed). */
let view: { from: number; to: number } | null = null;

export const getTime = () => state;
export function dispatch(a: TimeAction) {
  state = reduce(state, a);
  subs.forEach((f) => f());
  changeHooks.forEach((f) => f(state));
  if (persistT) clearTimeout(persistT);
  persistT = setTimeout(() => void cacheStore.set(KEY, snapshot(state)), 800);
}
/** Called after every change (local reminders re-plan from here). */
export function onTimeChange(fn: (s: TimeState) => void) { changeHooks.add(fn); return () => { changeHooks.delete(fn); }; }

/** Selector hook. Selectors may derive arrays: the result is cached per state object, so it stays referentially stable. */
export function useTime<T>(sel: (s: TimeState) => T): T {
  const memo = useRef<{ s: TimeState | null; v: T | undefined }>({ s: null, v: undefined });
  const get = () => {
    if (memo.current.s !== state) memo.current = { s: state, v: sel(state) };
    return memo.current.v as T;
  };
  return useSyncExternalStore((l) => { subs.add(l); return () => { subs.delete(l); }; }, get, get);
}

export async function hydrateTime() {
  if (hydrated) return;
  hydrated = true;
  const raw = await cacheStore.get<unknown>(KEY);
  if (raw && state === EMPTY_TIME) { state = hydrate(raw); subs.forEach((f) => f()); changeHooks.forEach((f) => f(state)); }
}
export function resetTime() {
  state = EMPTY_TIME; hydrated = false; view = null;
  inflight.clear(); refetchT.forEach(clearTimeout); refetchT.clear();
  subs.forEach((f) => f());
}

function once(key: string, fn: () => Promise<void>): Promise<void> {
  const cur = inflight.get(key);
  if (cur) return cur;
  const p = fn().catch(() => undefined).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export const errorText = (e: unknown) => (e instanceof HermesApiError ? e.message : e instanceof Error ? e.message : "Something went wrong");

// ---------- loads ----------

export const loadStatus = () => once("status", async () => {
  const s = await hermes.time.calendarStatus();
  dispatch({ t: "status", accounts: s.accounts ?? [], calendars: s.calendars ?? [], settings: s.settings });
});
export function loadRange(from: number, to: number, force = false) {
  if (!force && covered(state.loaded, from, to)) return Promise.resolve();
  return once(`ev:${from}:${to}`, async () => {
    const r = await hermes.time.events({ from: new Date(from).toISOString(), to: new Date(to).toISOString(), includeAi: state.settings.showAiLayer });
    dispatch({ t: "events", from, to, events: r.events, occurrences: r.occurrences });
  });
}
/** The screen shows [from, to): load it plus a week either side; evict far-away events when the cache grows. */
export function setView(from: number, to: number) {
  view = { from, to };
  void loadRange(+addDays(from, -7), +addDays(to, 7));
  if (Object.keys(state.events).length > 1500) dispatch({ t: "evict", keepFrom: +addDays(from, -KEEP_DAYS), keepTo: +addDays(to, KEEP_DAYS) });
}
export const loadTodos = () => once("todos", async () => {
  // "all" is every open todo; "today" adds the ones finished today, so "Done today" survives a restart.
  const [open, today, lists] = await Promise.all([hermes.time.todos({ view: "all" }), hermes.time.todos({ view: "today" }).catch(() => [] as TodoDto[]), hermes.time.todoLists().catch(() => state.lists)]);
  const byId = new Map(open.map((t) => [t.id, t]));
  for (const t of today) if (t.doneAt && !byId.has(t.id)) byId.set(t.id, t);
  dispatch({ t: "lists", lists });
  dispatch({ t: "todos", todos: [...byId.values()], replace: true });
});
export const loadAutomations = () => once("autos", async () => { dispatch({ t: "automations", automations: await hermes.time.automations() }); });
/** Next 48 h of events (reminders, the Mac/phone "Up next"): always fetched fresh. */
/** One event by id into the cache (chat cards for events outside the loaded range). */
export const loadEvent = (id: string) => once(`ev:${id}`, async () => { const ev = await hermes.time.event(id); if (ev) dispatch({ t: "event.confirm", id: ev.id, event: ev }); });
export const loadSoon = () => loadRange(Date.now() - 3600_000, Date.now() + 49 * 3600_000, true);
export async function refreshTime() {
  await Promise.all([loadStatus(), loadTodos(), loadAutomations(), loadSoon(), view ? loadRange(+addDays(view.from, -7), +addDays(view.to, 7), true) : null]);
}

// ---------- realtime (store.ts startRealtime forwards these kinds) ----------

export const TIME_KINDS = new Set(["calendar.changed", "todo.changed", "automation.changed", "automation.run"]);
export function onTimeFrame(kind: string, body: unknown) {
  const later = (k: string, fn: () => Promise<unknown>, ms = 350) => {
    const t = refetchT.get(k);
    if (t) clearTimeout(t);
    refetchT.set(k, setTimeout(() => { refetchT.delete(k); void fn().catch(() => undefined); }, ms));
  };
  if (kind === "calendar.changed") {
    later("status", loadStatus, 900);
    later("soon", loadSoon);
    if (view) { const v = view; later("events", () => loadRange(+addDays(v.from, -7), +addDays(v.to, 7), true)); }
  } else if (kind === "todo.changed") later("todos", loadTodos);
  else if (kind === "automation.changed" || kind === "automation.run") {
    const b = body as { id?: string; deleted?: boolean } | null;
    if (b?.deleted && b.id) dispatch({ t: "automation.remove", id: b.id });
    else if (b?.id) { const id = b.id; later(`auto:${id}`, async () => dispatch({ t: "automation.upsert", automation: await hermes.time.automation(id) }), 250); }
    if (kind === "automation.changed" && view && state.settings.showAiLayer) { const v = view; later("events", () => loadRange(+addDays(v.from, -7), +addDays(v.to, 7), true)); }
  }
}

// ---------- mutations (optimistic, toast on failure) ----------

let seq = 0;
export const tmpId = (p = "tmp") => `${p}_${Date.now().toString(36)}${(seq++).toString(36)}`;
function failed(e: unknown, rollback: TimeAction) {
  dispatch(rollback);
  const needs = e instanceof HermesApiError && e.code === "needs_access";
  toast(needs ? "Allow Vixi to edit this calendar in Connections" : errorText(e), "alert-circle");
}

/** A draft EventDto for an optimistic create. */
export function draftEvent(input: EventInput & { start: string; end: string }): EventDto {
  const cal = state.calendars.find((c) => c.id === input.calendarId) ?? state.calendars.find((c) => c.isDefault);
  return {
    id: tmpId("ev"), calendarId: cal?.id ?? "", provider: cal?.provider ?? "vixi", providerEventId: null, htmlLink: null, title: input.title, notes: input.notes ?? null,
    location: input.location ?? null, conferenceUrl: null, start: input.start, end: input.end, allDay: !!input.allDay, tz: null, recurrence: input.recurrence ?? null,
    recurringEventId: null, originalStart: null, status: "confirmed", attendees: [], organizer: null, myResponse: null, reminders: input.reminders ?? null,
    color: input.color ?? null, source: "user", syncState: "pending", editable: true, updatedAt: new Date().toISOString(),
  };
}

export async function createEvent(input: EventInput & { start: string; end: string }): Promise<EventDto | null> {
  const draft = draftEvent(input);
  dispatch({ t: "event.optimistic", id: draft.id, after: draft });
  try {
    const saved = await hermes.time.createEvent(input);
    dispatch({ t: "event.confirm", id: draft.id, event: saved });
    return saved;
  } catch (e) { failed(e, { t: "event.rollback", id: draft.id }); return null; }
}
export async function updateEvent(ev: EventDto, patch: Partial<EventInput>, scope: RecurScope = "this") {
  const before = state.events[ev.id] ?? ev;
  const after: EventDto = { ...before, ...(patch as Partial<EventDto>), updatedAt: new Date().toISOString() };
  dispatch({ t: "event.optimistic", id: ev.id, after });
  try {
    const saved = await hermes.time.updateEvent(ev.id, patch, scope);
    dispatch({ t: "event.confirm", id: ev.id, event: saved ?? after });
    if (scope !== "this" && view) void loadRange(+addDays(view.from, -7), +addDays(view.to, 7), true);
  } catch (e) { failed(e, { t: "event.rollback", id: ev.id }); }
}
export async function deleteEvent(ev: EventDto, scope: RecurScope = "this") {
  dispatch({ t: "event.optimistic", id: ev.id, after: null });
  try {
    await hermes.time.deleteEvent(ev.id, scope);
    dispatch({ t: "event.confirm", id: ev.id, event: null });
    if (scope !== "this" && view) void loadRange(+addDays(view.from, -7), +addDays(view.to, 7), true);
  } catch (e) { failed(e, { t: "event.rollback", id: ev.id }); }
}
export async function rsvp(ev: EventDto, response: "accepted" | "declined" | "tentative") {
  dispatch({ t: "event.optimistic", id: ev.id, after: { ...ev, myResponse: response } });
  try { dispatch({ t: "event.confirm", id: ev.id, event: await hermes.time.rsvp(ev.id, response) }); }
  catch (e) { failed(e, { t: "event.rollback", id: ev.id }); }
}

export async function addTodo(input: TodoInput): Promise<TodoDto | null> {
  const id = tmpId("todo");
  const first = Object.values(state.todos).filter((t) => !t.doneAt).sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1))[0];
  const list = state.lists.find((l) => l.id === input.listId) ?? state.lists.find((l) => l.isDefault);
  const draft: TodoDto = {
    id, listId: list?.id ?? input.listId ?? "", title: input.title, notes: input.notes ?? null, dueDate: input.dueDate ?? null, dueAt: input.dueAt ?? null,
    plannedFor: input.plannedFor ?? null, scheduledEventId: null, priority: input.priority ?? 0, doneAt: null,
    sortKey: first ? keyBetween(null, first.sortKey) : keyBetween(null, null), parentId: null, recurrence: null, assignee: input.assignee ?? "me",
    sessionId: null, automationId: null, agentId: input.agentId ?? null, createdBy: "user", carriedOver: false, syncState: "pending", provider: list?.provider ?? "vixi", updatedAt: new Date().toISOString(),
  };
  dispatch({ t: "todo.optimistic", id, after: draft });
  try {
    const saved = await hermes.time.createTodo({ ...input, ...(list && !input.listId ? { listId: list.id } : {}) });
    dispatch({ t: "todo.confirm", id, todo: saved });
    return saved;
  } catch (e) { failed(e, { t: "todo.rollback", id }); return null; }
}
export async function updateTodo(t: TodoDto, patch: TodoPatchInput) {
  const before = state.todos[t.id] ?? t;
  const after: TodoDto = { ...before, ...(patch as Partial<TodoDto>), ...("done" in patch ? { doneAt: patch.done ? new Date().toISOString() : null } : {}) };
  delete (after as unknown as Record<string, unknown>).done;
  dispatch({ t: "todo.optimistic", id: t.id, after });
  try { dispatch({ t: "todo.confirm", id: t.id, todo: (await hermes.time.updateTodo(t.id, patch)) ?? after }); }
  catch (e) { failed(e, { t: "todo.rollback", id: t.id }); }
}
/** Check-off from a notification or the widget: works without the todo in the cache. */
export async function completeTodoById(id: string) {
  const t = state.todos[id];
  if (t) return updateTodo(t, { done: true });
  try { dispatch({ t: "todo.confirm", id, todo: await hermes.time.updateTodo(id, { done: true }) }); } catch { /* realtime/refresh will catch up */ }
}
/** Drag reorder: `prev` is the todo that ends up above, `next` the one below (fractional sort keys, as on the web). */
export async function reorderTodo(t: TodoDto, prev: TodoDto | null, next: TodoDto | null) {
  let key = t.sortKey;
  try { key = keyBetween(prev?.sortKey ?? null, next?.sortKey ?? null); } catch { /* keep */ }
  const after: TodoDto = { ...t, sortKey: key };
  dispatch({ t: "todo.optimistic", id: t.id, after });
  try {
    const saved = await hermes.time.reorderTodo(t.id, { after: prev?.id ?? null, before: next?.id ?? null });
    dispatch({ t: "todo.confirm", id: t.id, todo: saved && saved.sortKey ? { ...saved, sortKey: key } : after });
  } catch (e) { failed(e, { t: "todo.rollback", id: t.id }); }
}
export async function deleteTodo(t: TodoDto) {
  dispatch({ t: "todo.optimistic", id: t.id, after: null });
  try { await hermes.time.deleteTodo(t.id); dispatch({ t: "todo.confirm", id: t.id, todo: null }); }
  catch (e) { failed(e, { t: "todo.rollback", id: t.id }); }
}
/** Schedule a todo for later today / tomorrow (swipe left). */
export const planTodo = (t: TodoDto, day: "today" | "tomorrow") => updateTodo(t, { plannedFor: localDay(day === "today" ? Date.now() : +addDays(Date.now(), 1)) });

export async function patchAutomation(a: AutomationDto, patch: AutomationPatchInput & { state?: "active" | "paused" }): Promise<AutomationDto | null> {
  const { state: want, ...rest } = patch;
  dispatch({ t: "automation.upsert", automation: { ...a, ...(rest as Partial<AutomationDto>), ...(want ? { state: want } : {}) } as AutomationDto });
  try {
    let saved = a;
    if (Object.keys(rest).length) saved = await hermes.time.updateAutomation(a.id, rest);
    if (want && want !== a.state) saved = want === "paused" ? await hermes.time.pauseAutomation(a.id) : await hermes.time.resumeAutomation(a.id);
    dispatch({ t: "automation.upsert", automation: saved });
    return saved;
  } catch (e) { failed(e, { t: "automation.upsert", automation: a }); return null; }
}
export async function deleteAutomation(a: AutomationDto) {
  dispatch({ t: "automation.remove", id: a.id });
  try { await hermes.time.deleteAutomation(a.id); } catch (e) { failed(e, { t: "automation.upsert", automation: a }); }
}
export async function setCalendarSettings(patch: Partial<CalendarSettings>) {
  const prev = state.settings;
  dispatch({ t: "settings", settings: { ...prev, ...patch } });
  try { dispatch({ t: "settings", settings: await hermes.time.updateSettings(patch) }); }
  catch (e) { failed(e, { t: "settings", settings: prev }); }
}

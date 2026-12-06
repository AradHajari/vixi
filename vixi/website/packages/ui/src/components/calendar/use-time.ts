"use client";
// The live calendar/todos/automations store: one per signed-in account (module singleton), rendered from cache first
// (localStorage, written debounced), then revalidated. Optimistic writes go through the pure reducer (lib/time-store.ts):
// the change shows at once with a sync dot, the server's answer replaces it, a failure keeps it marked with a Retry toast
// (or rolls back on Discard). Realtime frames (calendar.changed, todo.changed, automation.*) refetch what is on screen,
// debounced. Todo checks made offline wait in a small outbox and go out when the device is back online.
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type {
  AutomationDto, AutomationPatchInput, CalendarDto, CalendarSettings, EventDto, EventInput, HermesClient, RecurScope, TodoDto, TodoInput, TodoListDto, TodoPatchInput,
  TodoSuggestionDto,
} from "@hermes/client";
import { HermesApiError } from "@hermes/client";
import { EMPTY_TIME, applyTodoPatch, covered, hydrate, reduce, snapshot, type Ghost, type TimeAction, type TimeState } from "../../lib/time-store";
import { errorMessage } from "../../lib/hermes";
import { useApp } from "../app/app-root";
import { useRouter } from "../../platform/router";
import { useT } from "../i18n/provider";
import { addDays, dayKey, startOfDay } from "./dates";
import { keyBetween } from "./layout";

const KEY = (uid: string) => `tavix:time:${uid}`;
const OUTBOX = (uid: string) => `tavix:time-outbox:${uid}`;
/** Cache window: ±45 days around what is on screen. */
const KEEP_DAYS = 45;
const kv = (): Storage | null => { try { return localStorage; } catch { return null; } };

const TIME_KEYS = new Set(["start", "end", "durationMin", "allDay", "startDate", "endDate", "timeZone", "calendarId"]);

export interface TimeNotice {
  text: string; kind: "error" | "success" | "info"; retry?: () => void; discard?: () => void; allow?: { connection: string; access: string }; undo?: () => void; verb?: "deleted" | "moved";
  /** With `undo`: `text` is the whole line as it should read ("Added “Call Sam”"), not a title to wrap in a verb. */
  plain?: boolean;
}

/** A queued offline todo change. */
interface Parked { id: string; patch: TodoPatchInput; at: number }

let seq = 0;
export const tmpId = (p = "tmp") => `${p}_${Date.now().toString(36)}${(seq++).toString(36)}`;
const isOffline = (e: unknown) => (typeof navigator !== "undefined" && navigator.onLine === false) || e instanceof TypeError;

export class TimeStore {
  state: TimeState;
  private subs = new Set<() => void>();
  private inflight = new Map<string, Promise<void>>();
  private persistT: ReturnType<typeof setTimeout> | null = null;
  private refetchT = new Map<string, ReturnType<typeof setTimeout>>();
  /** What is on screen now: refetched on realtime frames. */
  view: { from: number; to: number } | null = null;
  /** Set by the mounted hook: toasts with Retry / Discard / Allow. */
  notify: (n: TimeNotice) => void = () => undefined;
  /** Local undo stack (⌘Z) of the user's own calendar edits. */
  private undoStack: Array<{ label: string; run: () => Promise<void> }> = [];

  constructor(public client: HermesClient, public uid: string) {
    let raw: unknown = null;
    try { raw = JSON.parse(kv()?.getItem(KEY(uid)) ?? "null"); } catch { /* junk */ }
    this.state = hydrate(raw);
  }

  subscribe = (fn: () => void) => { this.subs.add(fn); return () => { this.subs.delete(fn); }; };
  get = () => this.state;
  dispatch(a: TimeAction) {
    this.state = reduce(this.state, a);
    for (const f of this.subs) f();
    if (this.persistT) clearTimeout(this.persistT);
    this.persistT = setTimeout(() => { try { kv()?.setItem(KEY(this.uid), JSON.stringify(snapshot(this.state))); } catch { /* quota */ } }, 600);
  }
  private once(key: string, fn: () => Promise<void>): Promise<void> {
    const cur = this.inflight.get(key);
    if (cur) return cur;
    const p = fn().finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  // ---------- reads ----------
  loadStatus(force = false) {
    if (this.state.statusLoaded && !force && this.inflight.has("status")) return Promise.resolve();
    return this.once("status", async () => {
      const s = await this.client.time.calendarStatus();
      this.dispatch({ t: "status", accounts: s.accounts ?? [], calendars: s.calendars ?? [], settings: s.settings });
    });
  }
  /** Events for [from, to): skipped when cached, unless `force`. Adjacent ranges are prefetched by callers. */
  loadRange(from: number, to: number, force = false) {
    if (!force && covered(this.state.loaded, from, to)) return Promise.resolve();
    return this.once(`ev:${from}:${to}`, async () => {
      const r = await this.client.time.events({ from: new Date(from).toISOString(), to: new Date(to).toISOString(), includeAi: this.state.settings.showAiLayer });
      this.dispatch({ t: "events", from, to, events: r.events, occurrences: r.occurrences });
    });
  }
  setView(from: number, to: number) {
    this.view = { from, to };
    const keepFrom = +addDays(from, -KEEP_DAYS), keepTo = +addDays(to, KEEP_DAYS);
    if (Object.keys(this.state.events).length > 1500) this.dispatch({ t: "evict", keepFrom, keepTo });
  }
  loadTodos(force = false) {
    if (this.state.todosLoaded && !force) { void this.once("todos-bg", () => this.fetchTodos()); return Promise.resolve(); }
    return this.once("todos", () => this.fetchTodos());
  }
  /** Set once the Done view was opened: from then on every refetch brings the finished todos too. */
  private wantDone = false;
  private async fetchTodos() {
    // "all" is every open todo; "today" adds the ones finished today, so "Done today" survives a reload.
    const [open, today, lists, done] = await Promise.all([
      this.client.time.todos({ view: "all" }),
      this.client.time.todos({ view: "today" }).catch(() => []),
      this.client.time.todoLists().catch(() => this.state.lists),
      this.wantDone ? this.client.time.todos({ view: "done" }).catch(() => Object.values(this.state.todos).filter((t) => t.doneAt)) : Promise.resolve([]),
    ]);
    const byId = new Map(open.map((t) => [t.id, t]));
    for (const t of [...today, ...done]) if (t.doneAt && !byId.has(t.id)) byId.set(t.id, t);
    this.dispatch({ t: "lists", lists });
    this.dispatch({ t: "todos", todos: [...byId.values()], replace: true });
  }
  /** The finished todos (the Tasks page's Done view). Loaded on first use, then kept with every refetch. */
  doneLoaded = false;
  loadDone(): Promise<void> {
    this.wantDone = true;
    return this.once("todos-done", async () => {
      const done = await this.client.time.todos({ view: "done" });
      this.doneLoaded = true;
      this.dispatch({ t: "todos", todos: done });
    });
  }
  /** Open suggestions (docs/AGENTS.md §2). Cached ones show at once and are revalidated. */
  loadSuggestions(): Promise<void> {
    return this.once("suggestions", async () => this.dispatch({ t: "suggestions", suggestions: await this.client.time.todoSuggestions() }));
  }
  /**
   * After the account socket came back (or the client saw a gap in the account event seq): frames sent meanwhile are lost,
   * so whatever was already loaded is read again (todos, the visible calendar range, automations).
   */
  resync() {
    if (this.state.todosLoaded) void this.once("todos-resync", () => this.fetchTodos()).catch(() => undefined);
    void this.refreshView();
    if (this.inflight.has("autos") || this.autosLoaded) void this.loadAutomations().catch(() => undefined);
  }
  private autosLoaded = false;
  loadAutomations() {
    this.autosLoaded = true;
    return this.once("autos", async () => this.dispatch({ t: "automations", automations: await this.client.time.automations() }));
  }

  /** Realtime: refetch what changed, debounced (a burst of frames is one request). */
  onFrame(kind: string, body: unknown) {
    const later = (k: string, fn: () => Promise<unknown>, ms = 350) => {
      const t = this.refetchT.get(k);
      if (t) clearTimeout(t);
      this.refetchT.set(k, setTimeout(() => { this.refetchT.delete(k); void fn().catch(() => undefined); }, ms));
    };
    if (kind === "calendar.changed") {
      later("status", () => this.loadStatus(true), 900);
      if (this.view) { const v = this.view; later("events", () => this.loadRange(+addDays(v.from, -7), +addDays(v.to, 7), true)); }
      // Other windows are stale now: they refetch when shown again.
      this.state = { ...this.state, loaded: this.view ? this.state.loaded.filter(([a, b]) => a >= +addDays(this.view!.from, -7) && b <= +addDays(this.view!.to, 7)) : [] };
    } else if (kind === "todo.changed") {
      const b = body as { ids?: string[]; suggestions?: boolean; lists?: string[] } | null;
      if (b?.suggestions) later("suggestions", () => this.loadSuggestions(), 200);
      // A frame that only says "the suggestions changed" (ids: []) leaves the todos alone.
      if (!b?.suggestions || b.ids?.length || b.lists?.length) later("todos", () => this.fetchTodos());
    }
    else if (kind === "automation.changed") {
      const b = body as { id?: string; deleted?: boolean } | null;
      if (b?.deleted && b.id) this.dispatch({ t: "automation.remove", id: b.id });
      else if (b?.id) later(`auto:${b.id}`, async () => this.dispatch({ t: "automation.upsert", automation: await this.client.time.automation(b.id!) }), 200);
      if (this.view && this.state.settings.showAiLayer) { const v = this.view; later("events", () => this.loadRange(+addDays(v.from, -7), +addDays(v.to, 7), true)); }
    } else if (kind === "automation.run") {
      const b = body as { id?: string } | null;
      if (b?.id) later(`auto:${b.id}`, async () => this.dispatch({ t: "automation.upsert", automation: await this.client.time.automation(b.id!) }), 400);
    }
  }

  // ---------- event writes (optimistic) ----------
  private fail(id: string, e: unknown, label: string, retry: () => void, entity: "event" | "todo" = "event") {
    const msg = errorMessage(e);
    this.dispatch(entity === "event" ? { t: "event.fail", id, error: msg } : { t: "todo.fail", id, error: msg });
    const discard = () => this.dispatch(entity === "event" ? { t: "event.rollback", id } : { t: "todo.rollback", id });
    if (e instanceof HermesApiError && e.code === "needs_access") {
      discard();
      const d = e.details ?? {};
      this.notify({ text: msg, kind: "error", allow: { connection: String(d.connection ?? "google"), access: String(d.access ?? "calendar_edit") } });
      return;
    }
    if (e instanceof HermesApiError && (e.status === 403 || e.status === 404 || e.status === 400 || e.status === 409)) {
      discard();
      this.notify({ text: msg, kind: "error" });
      return;
    }
    this.notify({ text: label, kind: "error", retry, discard });
  }

  createEvent(input: EventInput, draft: EventDto, opts: { undoable?: boolean; label?: string } = {}): Promise<EventDto | null> {
    const tid = draft.id;
    this.dispatch({ t: "event.optimistic", id: tid, after: draft });
    const run = async (): Promise<EventDto | null> => {
      try {
        const ev = await this.client.time.createEvent(input);
        this.dispatch({ t: "event.confirm", id: tid, event: ev });
        if (opts.undoable !== false) this.pushUndo(opts.label ?? input.title, async () => { await this.deleteEvent(ev, "this", { undoable: false }); });
        return ev;
      } catch (e) {
        this.fail(tid, e, opts.label ?? input.title, () => { this.dispatch({ t: "event.optimistic", id: tid, after: draft }); void run(); });
        return null;
      }
    };
    return run();
  }

  updateEvent(ev: EventDto, patch: Partial<EventInput>, scope: RecurScope = "this", opts: { undoable?: boolean } = {}): Promise<void> {
    const before = this.state.events[ev.id] ?? ev;
    const after: EventDto = { ...before, ...(patch as Partial<EventDto>), updatedAt: new Date().toISOString() };
    if (patch.durationMin && patch.start && !patch.end) after.end = new Date(Date.parse(patch.start) + patch.durationMin * 60_000).toISOString();
    this.dispatch({ t: "event.optimistic", id: ev.id, after });
    const run = async () => {
      try {
        const saved = await this.client.time.updateEvent(ev.id, patch, scope);
        this.dispatch({ t: "event.confirm", id: ev.id, event: saved ?? after });
        if (scope !== "this") void this.refreshView();
        if (opts.undoable !== false) {
          const back: Partial<EventInput> = {};
          for (const k of Object.keys(patch) as Array<keyof EventInput>) (back as Record<string, unknown>)[k] = (before as unknown as Record<string, unknown>)[k];
          // The server's change log restores series splits and exceptions exactly; the local inverse patch is the fallback.
          const undo = this.serverUndo(saved?.changeId) ?? (() => this.updateEvent({ ...after, id: saved?.id ?? ev.id }, back, scope, { undoable: false }));
          this.pushUndo(before.title, undo);
          // Drag-move / resize / reschedule: a short "Moved · Undo" toast (title edits etc. stay quiet, ⌘Z still works).
          if (Object.keys(patch).every((k) => TIME_KEYS.has(k))) this.notify({ text: before.title, kind: "info", verb: "moved", undo: () => { this.undoStack.pop(); void undo(); } });
        }
      } catch (e) {
        this.fail(ev.id, e, before.title, () => { this.dispatch({ t: "event.optimistic", id: ev.id, after }); void run(); });
      }
    };
    return run();
  }

  deleteEvent(ev: EventDto, scope: RecurScope = "this", opts: { undoable?: boolean; notifyGuests?: boolean } = {}): Promise<void> {
    this.dispatch({ t: "event.optimistic", id: ev.id, after: null });
    const run = async () => {
      try {
        const res = await this.client.time.deleteEvent(ev.id, scope, opts.notifyGuests);
        this.dispatch({ t: "event.confirm", id: ev.id, event: null });
        if (scope !== "this") void this.refreshView();
        // Server undo brings back the same event (same id, guests, series instance); re-creating is the fallback.
        const undo = this.serverUndo(res?.changeId) ?? (scope === "this" ? async () => { await this.createEvent(inputOf(ev), { ...ev, id: tmpId() }, { undoable: false }); } : null);
        if (opts.undoable !== false && undo) {
          this.pushUndo(ev.title, undo);
          this.notify({ text: ev.title, kind: "info", verb: "deleted", undo: () => { this.undoStack.pop(); void undo(); } });
        }
      } catch (e) {
        this.fail(ev.id, e, ev.title, () => { this.dispatch({ t: "event.optimistic", id: ev.id, after: null }); void run(); });
      }
    };
    return run();
  }

  rsvp(ev: EventDto, response: "accepted" | "declined" | "tentative") {
    const after = { ...ev, myResponse: response, attendees: ev.attendees.map((a) => (a.self ? { ...a, response } : a)) };
    this.dispatch({ t: "event.optimistic", id: ev.id, after });
    return this.client.time.rsvp(ev.id, response).then(
      (saved) => this.dispatch({ t: "event.confirm", id: ev.id, event: saved ?? after }),
      (e) => this.fail(ev.id, e, ev.title, () => void this.rsvp(ev, response)),
    );
  }

  private eventLoads = new Map<string, Promise<void>>();
  /** Loads one event into the cache (chat cards for events outside the loaded range); once per id per session. */
  loadEvent(id: string): Promise<void> {
    let p = this.eventLoads.get(id);
    if (!p) {
      p = this.client.time.event(id).then((ev) => { if (ev) this.dispatch({ t: "event.confirm", id: ev.id, event: ev }); }, () => undefined);
      this.eventLoads.set(id, p);
    }
    return p;
  }

  async refreshView() { if (this.view) await this.loadRange(+addDays(this.view.from, -7), +addDays(this.view.to, 7), true).catch(() => undefined); }

  private serverUndo(changeId: string | null | undefined): (() => Promise<void>) | null {
    if (!changeId) return null;
    return async () => {
      try { await this.client.time.undo(changeId); }
      catch (e) { this.notify({ text: errorMessage(e), kind: "error" }); }
      await this.refreshView();
    };
  }

  private pushUndo(label: string, run: () => Promise<void>) {
    this.undoStack.push({ label, run });
    if (this.undoStack.length > 30) this.undoStack.shift();
  }
  /** ⌘Z: reverts the last calendar edit made here. Returns its label, or null when there is nothing to undo. */
  undo(): string | null {
    const u = this.undoStack.pop();
    if (!u) return null;
    void u.run();
    return u.label;
  }

  // ---------- calendars & settings ----------
  async setCalendar(c: CalendarDto, patch: { visible?: boolean; color?: string; isDefault?: true }) {
    const prev = c;
    this.dispatch({ t: "calendar", calendar: { ...c, ...patch } as CalendarDto });
    try { this.dispatch({ t: "calendar", calendar: await this.client.time.updateCalendar(c.id, patch) }); }
    catch (e) { this.dispatch({ t: "calendar", calendar: prev }); this.notify({ text: errorMessage(e), kind: "error" }); }
  }
  async setSettings(patch: Partial<CalendarSettings>) {
    const prev = this.state.settings;
    this.dispatch({ t: "settings", settings: { ...prev, ...patch } });
    try { this.dispatch({ t: "settings", settings: await this.client.time.updateSettings(patch) }); }
    catch (e) { this.dispatch({ t: "settings", settings: prev }); this.notify({ text: errorMessage(e), kind: "error" }); throw e; }
  }

  // ---------- todos ----------
  addTodo(input: TodoInput, extra: Partial<TodoDto> = {}): Promise<TodoDto | null> {
    const tid = tmpId("todo");
    const all = Object.values(this.state.todos);
    const first = all.filter((t) => !t.doneAt).sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1))[0];
    // A task appears on top; a step goes under the steps its parent already has.
    const lastStep = input.parentId ? all.filter((t) => t.parentId === input.parentId).sort((a, b) => (a.sortKey < b.sortKey ? 1 : -1))[0] : undefined;
    let sortKey: string;
    try { sortKey = input.parentId ? keyBetween(lastStep?.sortKey ?? null, null) : keyBetween(null, first?.sortKey ?? null); } catch { sortKey = keyBetween(null, null); }
    const list = this.state.lists.find((l) => l.id === input.listId) ?? this.state.lists.find((l) => l.isDefault);
    const draft: TodoDto = {
      id: tid, listId: list?.id ?? input.listId ?? "", title: input.title, notes: input.notes ?? null, dueDate: input.dueDate ?? null, dueAt: input.dueAt ?? null,
      plannedFor: input.plannedFor ?? null, scheduledEventId: null, priority: input.priority ?? 0, doneAt: null,
      sortKey, parentId: input.parentId ?? null, recurrence: input.recurrence ?? null,
      assignee: input.agentId ? "vixi" : input.assignee ?? "me", sessionId: null, automationId: null, agentId: input.agentId ?? null, createdBy: "user", carriedOver: false, syncState: "pending",
      // Handed to the AI at birth: its work is about to start (docs/AGENTS.md §2).
      ...(input.agentId || input.assignee === "vixi" ? { runStatus: "queued" as const, runSummary: null } : {}),
      provider: list?.provider ?? "vixi", updatedAt: new Date().toISOString(), ...extra,
    };
    this.dispatch({ t: "todo.optimistic", id: tid, after: draft });
    const run = async (): Promise<TodoDto | null> => {
      try {
        const saved = await this.client.time.createTodo({ ...input, ...(input.listId ? {} : list ? { listId: list.id } : {}) });
        // The server files a new todo at the end of its list. A step belongs there; a task stays on top, where it
        // appeared, so the row does not jump once it is saved.
        const top = !input.parentId && saved.sortKey !== draft.sortKey;
        this.dispatch({ t: "todo.confirm", id: tid, todo: top ? { ...saved, sortKey: draft.sortKey } : saved });
        if (top) this.pinNew(saved, draft.sortKey);
        return saved;
      } catch (e) {
        this.fail(tid, e, input.title, () => { this.dispatch({ t: "todo.optimistic", id: tid, after: draft }); void run(); }, "todo");
        return null;
      }
    };
    return run();
  }
  /** Saves the place a new task appeared at. Held as a pending change, so a refresh in between cannot move the row. */
  private pinNew(saved: TodoDto, sortKey: string) {
    this.dispatch({ t: "todo.optimistic", id: saved.id, after: { ...saved, sortKey } });
    const mine = this.state.pendingTodos[saved.id];
    const settle = (x?: TodoDto) => {
      // Something else changed the row meanwhile: that save settles it.
      if (this.state.pendingTodos[saved.id] !== mine) return;
      this.dispatch({ t: "todo.confirm", id: saved.id, todo: { ...(x ?? saved), sortKey } });
    };
    void this.client.time.updateTodo(saved.id, { sortKey }).then((x) => settle(x), () => settle());
  }
  updateTodo(t: TodoDto, patch: TodoPatchInput): Promise<void> {
    const before = this.state.todos[t.id] ?? t;
    const after = applyTodoPatch(before, patch as Partial<TodoDto> & { done?: boolean });
    this.dispatch({ t: "todo.optimistic", id: t.id, after });
    const run = async () => {
      try { this.dispatch({ t: "todo.confirm", id: t.id, todo: (await this.client.time.updateTodo(t.id, patch)) ?? after }); }
      catch (e) {
        // Offline: a check (or uncheck) waits in the outbox and stays checked on screen.
        if (isOffline(e) && Object.keys(patch).every((k) => k === "done")) { this.park({ id: t.id, patch, at: Date.now() }); return; }
        this.fail(t.id, e, before.title, () => { this.dispatch({ t: "todo.optimistic", id: t.id, after }); void run(); }, "todo");
      }
    };
    return run();
  }
  /** Deletes a todo (its subtasks go with it). `quiet`: no undo toast (a subtask removed inside the editor). */
  deleteTodo(t: TodoDto, opts: { quiet?: boolean } = {}): Promise<void> {
    this.dispatch({ t: "todo.optimistic", id: t.id, after: null });
    return this.client.time.deleteTodo(t.id).then(
      (res) => {
        this.dispatch({ t: "todo.confirm", id: t.id, todo: null });
        if (opts.quiet) return;
        // Control answers {ok, changeId}: undoing that change brings back the same todo with its subtasks, owner and place.
        // Without it (an older server) the todo is added again.
        const changeId = (res as unknown as { changeId?: string | null } | undefined)?.changeId;
        this.notify({ text: t.title, kind: "info", undo: changeId ? () => { void this.undoTodoChange(changeId); } : () => { void this.addTodo(inputOfTodo(t)); } });
      },
      (e) => this.fail(t.id, e, t.title, () => void this.deleteTodo(t, opts), "todo"),
    );
  }
  /** Undoes a todo change from the server's log, then shows what the server has. */
  async undoTodoChange(changeId: string): Promise<void> {
    try { await this.client.time.undo(changeId); }
    catch (e) { this.notify({ text: errorMessage(e), kind: "error" }); }
    await this.fetchTodos().catch(() => undefined);
  }
  /** Starts (or retries) the AI's work on a todo it owns. */
  runTodo(t: TodoDto): Promise<void> {
    const before = this.state.todos[t.id] ?? t;
    this.dispatch({ t: "todo.optimistic", id: t.id, after: { ...before, runStatus: "queued", runSummary: null } });
    return this.client.time.runTodo(t.id).then(
      (saved) => this.dispatch({ t: "todo.confirm", id: t.id, todo: saved ?? { ...before, runStatus: "queued", runSummary: null } }),
      (e) => { this.dispatch({ t: "todo.rollback", id: t.id }); this.notify({ text: errorMessage(e), kind: "error" }); },
    );
  }

  // ---------- todo lists ----------
  async createList(name: string): Promise<TodoListDto | null> {
    try {
      const l = await this.client.time.createTodoList({ name });
      this.dispatch({ t: "lists", lists: [...this.state.lists.filter((x) => x.id !== l.id), l] });
      return l;
    } catch (e) { this.notify({ text: errorMessage(e), kind: "error" }); return null; }
  }
  /** Rename a list, or make it the default (new todos land there). Optimistic; put back when the server refuses. */
  async updateList(l: TodoListDto, patch: { name?: string; isDefault?: true }): Promise<void> {
    const prev = this.state.lists;
    this.dispatch({ t: "lists", lists: prev.map((x) => (x.id === l.id ? { ...x, ...patch } : patch.isDefault ? { ...x, isDefault: false } : x)) });
    try {
      const saved = await this.client.time.updateTodoList(l.id, patch);
      this.dispatch({ t: "lists", lists: this.state.lists.map((x) => (x.id === saved.id ? saved : saved.isDefault ? { ...x, isDefault: false } : x)) });
    } catch (e) { this.dispatch({ t: "lists", lists: prev }); this.notify({ text: errorMessage(e), kind: "error" }); }
  }

  // ---------- suggestions ----------
  /**
   * Applies a suggestion: its card goes at once, the todo it made or changed is put in place, and an Undo toast (`label`
   * is its whole line) is offered when the server logged a change. Answers false when the server refused (the card is back).
   */
  async acceptSuggestion(s: TodoSuggestionDto, label?: string): Promise<{ ok: boolean; changeId: string | null }> {
    this.dispatch({ t: "suggestion.remove", id: s.id });
    try {
      const r = await this.client.time.acceptTodoSuggestion(s.id);
      if (r.todo) this.dispatch({ t: "todo.confirm", id: r.todo.id, todo: r.todo });
      else if (s.kind === "delete" && s.todoId) this.dispatch({ t: "todo.confirm", id: s.todoId, todo: null });
      const changeId = r.changeId ?? r.todo?.changeId ?? null;
      if (label && changeId) this.notify({ text: label, kind: "info", plain: true, undo: () => { void this.undoTodoChange(changeId); } });
      return { ok: true, changeId };
    } catch (e) {
      this.dispatch({ t: "suggestion.restore", suggestion: s });
      this.notify({ text: errorMessage(e), kind: "error" });
      return { ok: false, changeId: null };
    }
  }
  /** Accepts several, oldest first, with one Undo toast for all of them. Answers how many were applied. */
  async acceptSuggestions(list: TodoSuggestionDto[], label: (n: number) => string): Promise<number> {
    const changes: string[] = [];
    let n = 0;
    for (const s of list) {
      const r = await this.acceptSuggestion(s);
      if (!r.ok) break;
      n++;
      if (r.changeId) changes.push(r.changeId);
    }
    if (n && changes.length) {
      this.notify({ text: label(n), kind: "info", plain: true, undo: () => { void (async () => {
        // Newest first, so a later change to the same todo is undone before the one it built on.
        for (const id of [...changes].reverse()) { try { await this.client.time.undo(id); } catch { /* already undone */ } }
        await this.fetchTodos().catch(() => undefined);
      })(); } });
    } else if (n) this.notify({ text: label(n), kind: "success" });
    return n;
  }
  async dismissSuggestion(s: TodoSuggestionDto): Promise<boolean> {
    this.dispatch({ t: "suggestion.remove", id: s.id });
    try { await this.client.time.dismissTodoSuggestion(s.id); return true; }
    catch (e) { this.dispatch({ t: "suggestion.restore", suggestion: s }); this.notify({ text: errorMessage(e), kind: "error" }); return false; }
  }
  /** Moves `t` between `before` and `after` (ids in the visible order) with a fractional key, then tells the server. */
  reorderTodo(t: TodoDto, prev: TodoDto | null, next: TodoDto | null): Promise<void> {
    let key: string;
    try { key = keyBetween(prev?.sortKey ?? null, next?.sortKey ?? null); } catch { key = t.sortKey; }
    const after = { ...t, sortKey: key };
    this.dispatch({ t: "todo.optimistic", id: t.id, after });
    return this.client.time.reorderTodo(t.id, { after: prev?.id ?? null, before: next?.id ?? null }).then(
      (saved) => this.dispatch({ t: "todo.confirm", id: t.id, todo: saved && saved.sortKey ? { ...saved, sortKey: key } : after }),
      (e) => this.fail(t.id, e, t.title, () => void this.reorderTodo(t, prev, next), "todo"),
    );
  }
  private park(p: Parked) {
    const box = this.readBox().filter((x) => x.id !== p.id);
    box.push(p);
    try { kv()?.setItem(OUTBOX(this.uid), JSON.stringify(box.slice(-100))); } catch { /* quota */ }
  }
  private readBox(): Parked[] {
    try { const v = JSON.parse(kv()?.getItem(OUTBOX(this.uid)) ?? "[]"); return Array.isArray(v) ? v.filter((x): x is Parked => !!x && typeof x.id === "string") : []; } catch { return []; }
  }
  /** Sends what waited offline, oldest first; stops at the first network failure. */
  async flushOutbox() {
    const box = this.readBox();
    if (!box.length) return;
    const left: Parked[] = [];
    for (let i = 0; i < box.length; i++) {
      const p = box[i]!;
      try { this.dispatch({ t: "todo.confirm", id: p.id, todo: await this.client.time.updateTodo(p.id, p.patch) }); }
      catch (e) { if (isOffline(e)) { left.push(...box.slice(i)); break; } this.dispatch({ t: "todo.rollback", id: p.id }); }
    }
    try { if (left.length) kv()?.setItem(OUTBOX(this.uid), JSON.stringify(left)); else kv()?.removeItem(OUTBOX(this.uid)); } catch { /* ignore */ }
  }

  // ---------- automations ----------
  async patchAutomation(a: AutomationDto, patch: AutomationPatchInput & { state?: "active" | "paused" }) {
    const { state, ...rest } = patch;
    const opt = { ...a, ...(rest as Partial<AutomationDto>), ...(state ? { state } : {}) } as AutomationDto;
    this.dispatch({ t: "automation.upsert", automation: opt });
    try {
      let saved = a;
      if (Object.keys(rest).length) saved = await this.client.time.updateAutomation(a.id, rest);
      if (state && state !== a.state) saved = state === "paused" ? await this.client.time.pauseAutomation(a.id) : await this.client.time.resumeAutomation(a.id);
      this.dispatch({ t: "automation.upsert", automation: saved });
      if ("showOnCalendar" in rest || state) void this.refreshView();
      return saved;
    } catch (e) {
      this.dispatch({ t: "automation.upsert", automation: a });
      this.notify({ text: errorMessage(e), kind: "error" });
      throw e;
    }
  }

  // ---------- ghosts ----------
  setGhosts(g: Ghost[]) { this.dispatch({ t: "ghosts", ghosts: g }); }
  removeGhost(id: string) { this.dispatch({ t: "ghost.remove", id }); }
}

/** EventInput that recreates `e` (undo of a delete). */
export function inputOf(e: EventDto): EventInput {
  return {
    title: e.title, calendarId: e.calendarId, ...(e.allDay ? { allDay: true, startDate: e.startDate, endDate: e.endDate } : { start: e.start, end: e.end }),
    notes: e.notes, location: e.location, recurrence: e.recurrence, reminders: e.reminders, color: e.color,
    attendees: e.attendees.filter((a) => !a.self).map((a) => ({ email: a.email, ...(a.name ? { name: a.name } : {}) })),
  };
}
export function inputOfTodo(t: TodoDto): TodoInput {
  return {
    title: t.title, notes: t.notes, listId: t.listId, dueDate: t.dueDate, dueAt: t.dueAt, plannedFor: t.plannedFor, priority: t.priority, parentId: t.parentId, assignee: t.assignee,
    ...(t.recurrence ? { recurrence: t.recurrence } : {}), ...(t.agentId ? { agentId: t.agentId } : {}),
  };
}

let current: TimeStore | null = null;
export function timeStoreFor(client: HermesClient, uid: string): TimeStore {
  if (!current || current.uid !== uid || current.client !== client) current = new TimeStore(client, uid);
  return current;
}
/** Sign-out: the next account starts clean (its localStorage keys are wiped by clearAccountStorage). */
export function resetTimeStore() { current = null; }

/**
 * The store for the signed-in account, its state (re-rendering on change), realtime wired, and its notices shown as toasts.
 * Mount it in any component that shows or edits time data (Calendar, Today, Automations, chat cards).
 */
export function useTime(): { store: TimeStore; state: TimeState } {
  const { client, user, onEvent, onReconnect, toast } = useApp();
  const store = useMemo(() => timeStoreFor(client, user.id), [client, user.id]);
  const state = useSyncExternalStore(store.subscribe, store.get, () => EMPTY_TIME);
  const t = useT("app.time.common");
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;
  const notify = useCallback((n: TimeNotice) => {
    if (n.allow) {
      toast(t("needsAccess"), "error", { ms: 8000, key: "time-access", action: { label: t("allow"), onClick: () => routerRef.current.push(`/app/connections?connect=${encodeURIComponent(n.allow!.connection)}&access=${encodeURIComponent(n.allow!.access)}`) } });
    } else if (n.undo) {
      toast(n.plain ? n.text : t(n.verb === "moved" ? "moved" : "deleted", { title: n.text }), "info", { ms: 6000, key: "time-undo", action: { label: t("undo"), onClick: n.undo } });
    } else if (n.retry) {
      const id = toast(t("couldNotSave", { title: n.text }), "error", { ms: 10_000, key: "time-retry", action: { label: t("retry"), onClick: n.retry } });
      void id;
    } else toast(n.text, n.kind);
  }, [toast, t]);
  useEffect(() => { store.notify = notify; }, [store, notify]);
  useEffect(() => {
    const kinds = ["calendar.changed", "todo.changed", "automation.changed", "automation.run"];
    // The desktop tray's "next event" line re-reads on this (apps/desktop/src/tray-next.ts TRAY_NEXT_EVENT).
    const offs = kinds.map((k) => onEvent(k, (b) => { store.onFrame(k, b); if (k === "calendar.changed" || k === "todo.changed") window.dispatchEvent(new Event("vixi:calendar-changed")); }));
    const online = () => void store.flushOutbox();
    window.addEventListener("online", online);
    void store.flushOutbox();
    const offRe = onReconnect(() => { void store.flushOutbox(); store.resync(); });
    return () => { offs.forEach((o) => o()); offRe(); window.removeEventListener("online", online); };
  }, [store, onEvent, onReconnect]);
  return { store, state };
}

/** Today's local date key, refreshed at midnight and on focus. */
export function todayKey(): string { return dayKey(startOfDay(Date.now())); }

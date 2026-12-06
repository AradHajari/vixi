import { describe, expect, it } from "vitest";
import type { EventDto, TodoDto, TodoSuggestionDto } from "@hermes/protocol";
import {
  applyTodoPatch, covered, dayPatch, EMPTY_TIME, hydrate, isAiActive, mergeWindow, reduce, snapshot, subtasksByParent, taskDay, taskGroups, todaySections, visibleEvents,
  type TimeState,
} from "./time-store";

const ev = (id: string, start: string, end: string, extra: Partial<EventDto> = {}): EventDto => ({
  id, calendarId: "c1", provider: "vixi", providerEventId: null, htmlLink: null, title: id, notes: null, location: null, conferenceUrl: null,
  start, end, allDay: false, tz: null, recurrence: null, recurringEventId: null, originalStart: null, status: "confirmed", attendees: [],
  organizer: null, myResponse: null, reminders: null, color: null, source: "user", syncState: "synced", editable: true, updatedAt: start, ...extra,
});
const todo = (id: string, extra: Partial<TodoDto> = {}): TodoDto => ({
  id, listId: "l1", title: id, notes: null, dueDate: null, dueAt: null, plannedFor: null, scheduledEventId: null, priority: 0, doneAt: null,
  sortKey: id, parentId: null, recurrence: null, assignee: "me", sessionId: null, automationId: null, agentId: null, createdBy: "user", carriedOver: false,
  syncState: "synced", provider: "vixi", updatedAt: "2026-11-04T00:00:00Z", ...extra,
});
const T = (iso: string) => Date.parse(iso);

describe("windows", () => {
  it("merges and covers", () => {
    const w = mergeWindow(mergeWindow([], 0, 10), 20, 30);
    expect(w).toEqual([[0, 10], [20, 30]]);
    expect(mergeWindow(w, 5, 25)).toEqual([[0, 30]]);
    expect(covered([[0, 30]], 5, 25)).toBe(true);
    expect(covered(w, 5, 25)).toBe(false);
  });
});

describe("events", () => {
  const from = T("2026-11-02T00:00:00Z"), to = T("2026-11-09T00:00:00Z");
  it("replaces the window with the server's events and keeps ones outside", () => {
    let s = reduce(EMPTY_TIME, { t: "events", from, to, events: [ev("a", "2026-11-03T09:00:00Z", "2026-11-03T10:00:00Z"), ev("old", "2026-11-04T09:00:00Z", "2026-11-04T10:00:00Z")] });
    s = reduce(s, { t: "events", from: T("2026-11-20T00:00:00Z"), to: T("2026-11-21T00:00:00Z"), events: [ev("far", "2026-11-20T09:00:00Z", "2026-11-20T10:00:00Z")] });
    s = reduce(s, { t: "events", from, to, events: [ev("a", "2026-11-03T09:00:00Z", "2026-11-03T10:00:00Z")] });
    expect(Object.keys(s.events).sort()).toEqual(["a", "far"]);
    expect(s.loaded).toEqual([[from, to], [T("2026-11-20T00:00:00Z"), T("2026-11-21T00:00:00Z")]]);
  });
  it("optimistic create → confirm swaps the temporary id", () => {
    let s = reduce(EMPTY_TIME, { t: "event.optimistic", id: "tmp_1", after: ev("tmp_1", "2026-11-03T09:00:00Z", "2026-11-03T10:00:00Z") });
    expect(s.events.tmp_1!.syncState).toBe("pending");
    expect(s.pendingEvents.tmp_1!.kind).toBe("create");
    // A refresh while the create is in flight keeps it on screen.
    s = reduce(s, { t: "events", from, to, events: [] });
    expect(s.events.tmp_1).toBeDefined();
    s = reduce(s, { t: "event.confirm", id: "tmp_1", event: ev("e1", "2026-11-03T09:00:00Z", "2026-11-03T10:00:00Z") });
    expect(Object.keys(s.events)).toEqual(["e1"]);
    expect(s.pendingEvents).toEqual({});
  });
  it("failed move keeps the moved event marked, rollback restores the original", () => {
    const orig = ev("a", "2026-11-03T09:00:00Z", "2026-11-03T10:00:00Z");
    let s = reduce(EMPTY_TIME, { t: "events", from, to, events: [orig] });
    s = reduce(s, { t: "event.optimistic", id: "a", after: { ...orig, start: "2026-11-03T11:00:00Z", end: "2026-11-03T12:00:00Z" } });
    // A second edit before the first settles still remembers the very first state.
    s = reduce(s, { t: "event.optimistic", id: "a", after: { ...orig, start: "2026-11-03T12:00:00Z", end: "2026-11-03T13:00:00Z" } });
    s = reduce(s, { t: "event.fail", id: "a", error: "offline" });
    expect(s.events.a!.syncState).toBe("error");
    expect(s.pendingEvents.a!.error).toBe("offline");
    s = reduce(s, { t: "event.rollback", id: "a" });
    expect(s.events.a).toEqual(orig);
    expect(s.pendingEvents).toEqual({});
  });
  it("optimistic delete removes it; rollback brings it back", () => {
    const orig = ev("a", "2026-11-03T09:00:00Z", "2026-11-03T10:00:00Z");
    let s = reduce(EMPTY_TIME, { t: "events", from, to, events: [orig] });
    s = reduce(s, { t: "event.optimistic", id: "a", after: null });
    expect(s.events.a).toBeUndefined();
    expect(s.pendingEvents.a!.kind).toBe("delete");
    expect(reduce(s, { t: "event.rollback", id: "a" }).events.a).toEqual(orig);
  });
  it("hides cancelled, declined and hidden calendars", () => {
    let s: TimeState = { ...EMPTY_TIME, calendars: [{ id: "off", accountId: "x", provider: "vixi", name: "Off", color: "#000000", tz: null, access: "owner", kind: "regular", isPrimary: false, visible: false, isDefault: false }] };
    s = reduce(s, { t: "events", from, to, events: [
      ev("ok", "2026-11-03T09:00:00Z", "2026-11-03T10:00:00Z"), ev("x", "2026-11-03T09:00:00Z", "2026-11-03T10:00:00Z", { status: "cancelled" }),
      ev("d", "2026-11-03T09:00:00Z", "2026-11-03T10:00:00Z", { myResponse: "declined" }), ev("h", "2026-11-03T09:00:00Z", "2026-11-03T10:00:00Z", { calendarId: "off" }),
    ] });
    expect(visibleEvents(s, from, to).map((e) => e.id)).toEqual(["ok"]);
    s = reduce(s, { t: "settings", settings: { ...s.settings, showDeclined: true } });
    expect(visibleEvents(s, from, to).map((e) => e.id).sort()).toEqual(["d", "ok"]);
  });
  it("evicts outside the kept window", () => {
    let s = reduce(EMPTY_TIME, { t: "events", from, to, events: [ev("a", "2026-11-03T09:00:00Z", "2026-11-03T10:00:00Z"), ev("b", "2026-12-30T09:00:00Z", "2026-12-30T10:00:00Z")] });
    s = reduce(s, { t: "evict", keepFrom: from, keepTo: T("2026-11-10T00:00:00Z") });
    expect(Object.keys(s.events)).toEqual(["a"]);
  });
});

describe("todos", () => {
  it("check off optimistically and roll back", () => {
    let s = reduce(EMPTY_TIME, { t: "todos", todos: [todo("a")] });
    s = reduce(s, { t: "todo.optimistic", id: "a", after: { ...todo("a"), doneAt: "2026-11-04T12:00:00Z" } });
    expect(s.todos.a!.doneAt).toBeTruthy();
    s = reduce(s, { t: "todos", todos: [todo("a")], replace: true }); // stale refresh must not undo the check
    expect(s.todos.a!.doneAt).toBeTruthy();
    s = reduce(s, { t: "todo.rollback", id: "a" });
    expect(s.todos.a!.doneAt).toBeNull();
  });
  it("sorts into Today sections", () => {
    const today = "2026-11-04";
    const sec = todaySections([
      todo("over", { dueDate: "2026-11-01" }), todo("tod", { dueDate: today }), todo("plan", { plannedFor: today }),
      todo("vixi", { assignee: "vixi", runStatus: "running" }), todo("any"), todo("later", { dueDate: "2026-11-20" }),
      todo("done", { doneAt: new Date(2026, 10, 4, 10).toISOString() }), todo("doneOld", { doneAt: new Date(2026, 10, 1, 10).toISOString() }),
      todo("sub", { parentId: "any" }),
    ], today);
    expect(sec.overdue.map((t) => t.id)).toEqual(["over"]);
    expect(sec.today.map((t) => t.id)).toEqual(["plan", "tod"]);
    expect(sec.vixi.map((t) => t.id)).toEqual(["vixi"]);
    expect(sec.anytime.map((t) => t.id)).toEqual(["any"]);
    expect(sec.done.map((t) => t.id)).toEqual(["done"]);
  });
});

describe("tasks page", () => {
  const today = "2026-11-04";
  const at = (d: number, h = 10) => new Date(2026, 10, d, h).toISOString();
  const all = [
    todo("over", { dueDate: "2026-11-01" }), todo("tod", { dueDate: today }), todo("plan", { plannedFor: today, listId: "l2" }),
    todo("ai", { assignee: "vixi", agentId: "ag1", runStatus: "queued" }), todo("any"),
    todo("fri", { dueDate: "2026-11-06" }), todo("thu", { plannedFor: "2026-11-05" }), todo("thu2", { plannedFor: "2026-11-05", dueDate: "2026-11-20" }),
    todo("doneNow", { doneAt: at(4, 9) }), todo("doneNow2", { doneAt: at(4, 11) }), todo("doneYest", { doneAt: at(3) }), todo("doneOld", { doneAt: at(1) }),
    todo("sub1", { parentId: "plan", sortKey: "b" }), todo("sub0", { parentId: "plan", sortKey: "a", doneAt: at(4) }),
  ];
  const keys = (view: Parameters<typeof taskGroups>[1], listId?: string) => taskGroups(all, view, today, listId).map((g) => `${g.key}:${g.items.map((t) => t.id).join(",")}`);

  it("groups each view, without subtasks and without empty groups", () => {
    expect(keys("today")).toEqual(["overdue:over", "today:plan,tod", "vixi:ai"]);
    expect(keys("upcoming")).toEqual(["day:2026-11-05:thu,thu2", "day:2026-11-06:fri"]);
    expect(keys("all")).toEqual(["overdue:over", "today:plan,tod", "vixi:ai", "upcoming:thu,thu2,fri", "anytime:any"]);
    expect(keys("done")).toEqual(["doneToday:doneNow2,doneNow", "doneYesterday:doneYest", "doneEarlier:doneOld"]);
  });
  it("filters by list", () => {
    expect(keys("all", "l2")).toEqual(["today:plan"]);
    expect(keys("done", "l2")).toEqual([]);
  });
  it("nests subtasks under their parent in order", () => {
    const m = subtasksByParent(all);
    expect([...m.keys()]).toEqual(["plan"]);
    expect(m.get("plan")!.map((t) => t.id)).toEqual(["sub0", "sub1"]);
  });
  it("sets the day without turning a due date into a plan", () => {
    expect(dayPatch(todo("a"), "2026-11-07")).toEqual({ plannedFor: "2026-11-07" });
    expect(dayPatch(todo("a", { dueDate: "2026-11-05", plannedFor: "2026-11-04" }), "2026-11-07")).toEqual({ dueDate: "2026-11-07", plannedFor: null });
    const timed = dayPatch(todo("a", { dueDate: "2026-11-05", dueAt: new Date(2026, 10, 5, 16, 30).toISOString() }), "2026-11-07");
    expect(new Date(timed.dueAt!).getHours()).toBe(16);
    expect(new Date(timed.dueAt!).getDate()).toBe(7);
    expect(dayPatch(todo("a", { dueDate: "2026-11-05" }), null)).toEqual({ plannedFor: null, dueDate: null, dueAt: null });
    expect(taskDay(todo("a", { plannedFor: "2026-11-04", dueDate: "2026-11-06" }))).toBe("2026-11-06");
    expect(taskDay(todo("a", { plannedFor: "2026-11-04" }))).toBe("2026-11-04");
  });
});

describe("owner patches", () => {
  const now = "2026-11-04T12:00:00.000Z";
  it("hands a task over: queued at once, old run forgotten", () => {
    const mine = todo("a");
    const toVixi = applyTodoPatch(mine, { assignee: "vixi", agentId: null }, now);
    expect(toVixi).toMatchObject({ assignee: "vixi", agentId: null, runStatus: "queued", runSummary: null, sessionId: null });
    expect(isAiActive(toVixi)).toBe(true);
    // Naming an agent is enough: it becomes AI-owned.
    expect(applyTodoPatch(mine, { agentId: "ag1" }, now)).toMatchObject({ assignee: "vixi", agentId: "ag1", runStatus: "queued" });
    // Moving it from one agent to another starts over.
    const failed = todo("b", { assignee: "vixi", agentId: "ag1", runStatus: "failed", runSummary: "no", sessionId: "s1" });
    expect(applyTodoPatch(failed, { assignee: "vixi", agentId: "ag2" }, now)).toMatchObject({ agentId: "ag2", runStatus: "queued", runSummary: null, sessionId: null });
  });
  it("takes a task back: no owner, no run", () => {
    const working = todo("a", { assignee: "vixi", agentId: "ag1", runStatus: "running", runSummary: "half way", sessionId: "s1" });
    expect(applyTodoPatch(working, { assignee: "me" }, now)).toMatchObject({ assignee: "me", agentId: null, runStatus: null, runSummary: null, sessionId: null });
  });
  it("leaves the run alone on other edits and stamps done", () => {
    const working = todo("a", { assignee: "vixi", agentId: "ag1", runStatus: "running", runSummary: "half way", sessionId: "s1" });
    expect(applyTodoPatch(working, { title: "new", priority: 3 }, now)).toMatchObject({ title: "new", priority: 3, runStatus: "running", runSummary: "half way", sessionId: "s1" });
    expect(applyTodoPatch(working, { done: true }, now).doneAt).toBe(now);
    expect(applyTodoPatch({ ...working, doneAt: now }, { done: false }, now).doneAt).toBeNull();
  });
});

describe("suggestions", () => {
  const sug = (id: string, createdAt: string): TodoSuggestionDto => ({ id, kind: "add", todoId: null, title: id, fields: { title: id }, reason: "", agentId: null, sessionId: null, createdAt });
  it("loads, removes on accept and restores in order when that fails", () => {
    const a = sug("a", "2026-11-04T08:00:00Z"), b = sug("b", "2026-11-04T09:00:00Z"), c = sug("c", "2026-11-04T10:00:00Z");
    let s = reduce(EMPTY_TIME, { t: "suggestions", suggestions: [a, b, c] });
    expect(s.suggestionsLoaded).toBe(true);
    s = reduce(s, { t: "suggestion.remove", id: "b" });
    expect(s.suggestions.map((x) => x.id)).toEqual(["a", "c"]);
    expect(reduce(s, { t: "suggestion.remove", id: "gone" })).toBe(s);
    s = reduce(s, { t: "suggestion.restore", suggestion: b });
    expect(s.suggestions.map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect(reduce(s, { t: "suggestion.restore", suggestion: b })).toBe(s);
    expect(hydrate(JSON.parse(JSON.stringify(snapshot(s)))).suggestions.map((x) => x.id)).toEqual(["a", "b", "c"]);
  });
});

describe("persistence", () => {
  it("snapshots without pending items and hydrates junk safely", () => {
    let s = reduce(EMPTY_TIME, { t: "event.optimistic", id: "tmp", after: ev("tmp", "2026-11-03T09:00:00Z", "2026-11-03T10:00:00Z") });
    s = reduce(s, { t: "todos", todos: [todo("a")] });
    const snap = snapshot(s);
    expect(snap.events).toEqual({});
    const back = hydrate(JSON.parse(JSON.stringify(snap)));
    expect(back.todos.a).toBeDefined();
    expect(back.loaded).toEqual([]);
    expect(hydrate("junk")).toBe(EMPTY_TIME);
  });
});

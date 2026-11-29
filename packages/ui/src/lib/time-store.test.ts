import { describe, expect, it } from "vitest";
import type { EventDto, TodoDto } from "@hermes/protocol";
import { covered, EMPTY_TIME, hydrate, mergeWindow, reduce, snapshot, todaySections, visibleEvents, type TimeState } from "./time-store";

const ev = (id: string, start: string, end: string, extra: Partial<EventDto> = {}): EventDto => ({
  id, calendarId: "c1", provider: "vixi", providerEventId: null, htmlLink: null, title: id, notes: null, location: null, conferenceUrl: null,
  start, end, allDay: false, tz: null, recurrence: null, recurringEventId: null, originalStart: null, status: "confirmed", attendees: [],
  organizer: null, myResponse: null, reminders: null, color: null, source: "user", syncState: "synced", editable: true, updatedAt: start, ...extra,
});
const todo = (id: string, extra: Partial<TodoDto> = {}): TodoDto => ({
  id, listId: "l1", title: id, notes: null, dueDate: null, dueAt: null, plannedFor: null, scheduledEventId: null, priority: 0, doneAt: null,
  sortKey: id, parentId: null, recurrence: null, assignee: "me", sessionId: null, automationId: null, createdBy: "user", carriedOver: false,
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

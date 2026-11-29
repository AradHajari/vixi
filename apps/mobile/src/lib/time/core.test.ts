import { describe, expect, it } from "vitest";
import type { AutomationDto, EventDto } from "@hermes/client";
import {
  categoryFor, diffReminders, lastOneDone, locationTransitions, nextEvent, parseTodoText, planReminders, routeForTimeNotice, timeCardOf, timeNotice,
} from "./core";
import { layoutColumns } from "@time-ui/components/calendar/layout";

const NOW = Date.parse("2026-11-04T12:00:00Z");
const ev = (id: string, startMin: number, durMin = 30, extra: Partial<EventDto> = {}): EventDto => ({
  id, calendarId: "c", provider: "vixi", providerEventId: null, htmlLink: null, title: id, notes: null, location: null, conferenceUrl: null,
  start: new Date(NOW + startMin * 60_000).toISOString(), end: new Date(NOW + (startMin + durMin) * 60_000).toISOString(), allDay: false, tz: null,
  recurrence: null, recurringEventId: null, originalStart: null, status: "confirmed", attendees: [], organizer: null, myResponse: null,
  reminders: null, color: null, source: "user", syncState: "synced", editable: true, updatedAt: "", ...extra,
});

describe("nextEvent", () => {
  it("picks the running or soonest timed event, skipping cancelled, declined and all-day", () => {
    const list = [ev("later", 120), ev("gone", -90), ev("x", 30, 30, { status: "cancelled" }), ev("d", 20, 30, { myResponse: "declined" }), ev("now", -10), ev("ad", 5, 30, { allDay: true })];
    expect(nextEvent(list, NOW)).toEqual({ event: list[4], inProgress: true });
    expect(nextEvent([ev("later", 120)], NOW)?.inProgress).toBe(false);
    expect(nextEvent([], NOW)).toBeNull();
  });
});

describe("planReminders", () => {
  it("plans default and explicit offsets inside the horizon only", () => {
    const p = planReminders([ev("a", 30), ev("b", 5, 30, { reminders: [10] }), ev("c", 60 * 47, 30, { reminders: [0, 60] }), ev("none", 30, 30, { reminders: [] }), ev("far", 60 * 49)], NOW);
    expect(p.map((r) => r.data.eventId)).toEqual(["a", "c", "c"]);
    expect(p[0]!.at).toBe(NOW + 20 * 60_000);
    expect(p[0]!.body.startsWith("In 10 min")).toBe(true);
    expect(p[0]!.id).toBe(`evrem:a:10:${NOW + 20 * 60_000}`);
  });
  it("diff cancels moved/removed ones and adds new ones, ignoring foreign ids", () => {
    const plan = planReminders([ev("a", 30)], NOW);
    expect(diffReminders(["evrem:a:10:1", "place-1", plan[0]!.id], plan)).toEqual({ cancel: ["evrem:a:10:1"], add: [] });
    expect(diffReminders([], plan).add).toHaveLength(1);
  });
});

describe("timeNotice", () => {
  it("parses reminders, automation runs and routes them", () => {
    const r = timeNotice({ kind: "event_reminder", url: "/app/calendar?event=ev_1", joinUrl: "https://meet.google.com/x", todoId: "t1" })!;
    expect(r.eventId).toBe("ev_1");
    expect(routeForTimeNotice(r)).toBe("/calendar?event=ev_1");
    expect(categoryFor(r)).toBe("vixi_snooze_join_done");
    const a = timeNotice({ kind: "automation_run", url: "/app/automations/au_1", status: "ok" })!;
    expect(routeForTimeNotice(a)).toBe("/automations/au_1");
    expect(routeForTimeNotice(timeNotice({ kind: "automation_run", automationId: "au_1", sessionId: "s1" })!)).toBe("/session/s1");
    expect(categoryFor(a)).toBeNull();
    expect(timeNotice({ kind: "session_done", sessionId: "s" })).toBeNull();
    expect(timeNotice({ kind: "event_reminder" })).toBeNull();
    expect(timeNotice({ kind: "event_reminder", eventId: "e", joinUrl: "javascript:alert(1)" })!.joinUrl).toBeNull();
  });
});

describe("todos", () => {
  it("parses priority and list tags", () => {
    expect(parseTodoText("Call bank !high #Personal")).toEqual({ title: "Call bank", priority: 3, listName: "Personal" });
    expect(parseTodoText("Plain")).toEqual({ title: "Plain", priority: 0, listName: null });
  });
  it("detects the last open todo", () => {
    const t = [{ id: "a" }, { id: "b" }] as never[];
    expect(lastOneDone(t, "a")).toBe(false);
    expect(lastOneDone([{ id: "a" }] as never[], "a")).toBe(true);
  });
});

describe("locationTransitions", () => {
  const auto = (id: string, on: "arrive" | "leave"): AutomationDto => ({ id, state: "active", trigger: { type: "location", on, place: { name: "Home", lat: 43.65, lng: -79.38, radiusM: 150 } } } as unknown as AutomationDto);
  it("records the first fix, then signals transitions", () => {
    const autos = [auto("arr", "arrive"), auto("lv", "leave")];
    const home = { lat: 43.65, lng: -79.38, accuracyM: 20 };
    const away = { lat: 43.70, lng: -79.38, accuracyM: 20 };
    const first = locationTransitions(autos, home, {});
    expect(first.signals).toEqual([]);
    const left = locationTransitions(autos, away, first.inside);
    expect(left.signals).toEqual([{ automationId: "lv", on: "leave" }]);
    expect(locationTransitions(autos, home, left.inside).signals).toEqual([{ automationId: "arr", on: "arrive" }]);
    expect(locationTransitions(autos, { ...away, accuracyM: 900 }, first.inside).signals).toEqual([]);
  });
});

describe("timeCardOf + shared layout alias", () => {
  it("reads a card only from time tools", () => {
    expect(timeCardOf("calendar_create_event", { card: { kind: "event", id: "e" } })).toEqual({ kind: "event", id: "e" });
    expect(timeCardOf("web_search", { card: { kind: "event" } })).toBeNull();
    expect(timeCardOf("todo_add", { card: { kind: "nope" } })).toBeNull();
  });
  it("resolves the shared UI layout", () => {
    expect(layoutColumns([{ id: "a", start: 0, end: 10 }, { id: "b", start: 5, end: 15 }]).get("b")?.cols).toBe(2);
  });
});

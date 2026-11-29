import { describe, expect, it } from "vitest";
import { automationsOf, eventOf, eventsOf, todoOf, todosOf } from "./parse";

// What lane D's agent tools return (python hermes_plugin/time_common.py event_brief / todo_brief): compact, no attendees,
// conferenceUrl, syncState, doneAt... The chat cards must draw from it without crashing (the 2026-11-09 QA crash was
// `live.attendees.filter` on exactly this shape).
const brief = { id: "ev1", title: "Standup", start: "2026-11-09T15:00:00Z", end: "2026-11-09T15:30:00Z", calendarId: "cal1", video: "https://meet.example/x", guests: ["a@x.io", "b@x.io"], myResponse: "accepted" };

describe("time tool results are normalised to full DTOs", () => {
  it("event brief gets attendees, conferenceUrl and defaults", () => {
    const ev = eventOf({ event: brief })!;
    expect(ev.attendees.filter((a) => !a.self).map((a) => a.email)).toEqual(["a@x.io", "b@x.io"]);
    expect(ev.conferenceUrl).toBe("https://meet.example/x");
    expect(ev.allDay).toBe(false);
    expect(ev.syncState).toBe("synced");
    expect(ev.status).toBe("confirmed");
  });
  it("event without guests or attendees has an empty array", () => {
    expect(eventOf({ id: "e", title: "t", start: "a", end: "b" })!.attendees).toEqual([]);
    expect(eventsOf({ events: [brief, { id: "e2", title: "t", start: "a", end: "b" }] }).every((e) => Array.isArray(e.attendees))).toBe(true);
  });
  it("a non-array attendees value is ignored", () => {
    expect(eventOf({ ...brief, attendees: null, guests: undefined })!.attendees).toEqual([]);
  });
  it("a full event passes through unchanged", () => {
    const full = { ...brief, attendees: [{ email: "z@x.io", self: true }], conferenceUrl: "u", allDay: true, syncState: "pending" };
    const ev = eventOf(full)!;
    expect(ev.attendees).toEqual([{ email: "z@x.io", self: true }]);
    expect(ev.allDay).toBe(true);
    expect(ev.syncState).toBe("pending");
  });
  it("todo brief gets doneAt from done and a numeric priority", () => {
    const t = todoOf({ todo: { id: "t1", title: "x", listId: "l", done: true } })!;
    expect(t.doneAt).toBeTruthy();
    expect(t.priority).toBe(0);
    const open = todosOf({ todos: [{ id: "t2", title: "y", listId: "l" }] })[0]!;
    expect(open.doneAt).toBeNull();
    expect(open.priority).toBe(0);
  });
  it("automation brief (no trigger) is not drawn as a full automation", () => {
    expect(automationsOf({ automations: [{ id: "a", name: "n" }] })).toEqual([]);
  });
});

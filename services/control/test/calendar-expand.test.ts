// Lane A: recurrence expansion (tz/DST), EXDATE, exceptions, split helpers, quick-add parse. Pure, no DB.
import { describe, expect, it } from "vitest";
import { continueRecurrence, expand, isOccurrence, trimRecurrence } from "../src/services/calendar/expand";
import { quickParse } from "../src/services/calendar/parse";
import { wallToUtc } from "../src/services/calendar/tz";

const master = (o: Partial<Parameters<typeof expand>[0]>) => ({
  id: "m1", startAt: new Date("2026-10-26T13:00:00Z"), endAt: new Date("2026-10-26T14:00:00Z"), allDay: false, startDate: null, endDate: null,
  tz: "America/New_York", rrule: ["RRULE:FREQ=WEEKLY;BYDAY=MO"], ...o,
});

describe("calendar expand", () => {
  it("keeps 9:00 local across the DST change (New York, Nov 1 2026)", () => {
    const occ = expand(master({}), new Date("2026-10-20T00:00:00Z"), new Date("2026-11-20T00:00:00Z"));
    expect(occ.map((o) => o.start.toISOString())).toEqual([
      "2026-10-26T13:00:00.000Z", "2026-11-02T14:00:00.000Z", "2026-11-09T14:00:00.000Z", "2026-11-16T14:00:00.000Z",
    ]);
    expect(occ[1]!.id).toBe("m1~2026-11-02T14:00:00.000Z");
    expect(occ[1]!.end.getTime() - occ[1]!.start.getTime()).toBe(3_600_000);
  });

  it("spring forward in Europe (Mar 29 2026) and daily COUNT", () => {
    const m = master({ startAt: new Date("2026-03-27T08:30:00Z"), endAt: new Date("2026-03-27T09:00:00Z"), tz: "Europe/Paris", rrule: ["RRULE:FREQ=DAILY;COUNT=4"] });
    const occ = expand(m, new Date("2026-03-01T00:00:00Z"), new Date("2026-04-30T00:00:00Z"));
    expect(occ.map((o) => o.start.toISOString())).toEqual(["2026-03-27T08:30:00.000Z", "2026-03-28T08:30:00.000Z", "2026-03-29T07:30:00.000Z", "2026-03-30T07:30:00.000Z"]);
  });

  it("applies EXDATE (TZID and UTC forms) and skips exception keys", () => {
    const m = master({ rrule: ["RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=4", "EXDATE;TZID=America/New_York:20261102T090000", "EXDATE:20261116T140000Z"] });
    const occ = expand(m, new Date("2026-10-20T00:00:00Z"), new Date("2026-12-20T00:00:00Z"), new Set(["2026-11-09T14:00:00.000Z"]));
    expect(occ.map((o) => o.originalStart)).toEqual(["2026-10-26T13:00:00.000Z"]);
  });

  it("expands all-day series by date", () => {
    const m = master({ allDay: true, startDate: "2026-11-02", endDate: "2026-11-03", startAt: new Date("2026-11-02T05:00:00Z"), endAt: new Date("2026-11-03T05:00:00Z"), rrule: ["RRULE:FREQ=WEEKLY"] });
    const occ = expand(m, new Date("2026-11-01T00:00:00Z"), new Date("2026-11-20T00:00:00Z"));
    expect(occ.map((o) => o.originalStart)).toEqual(["2026-11-02", "2026-11-09", "2026-11-16"]);
    expect(occ[0]!.endDate).toBe("2026-11-03");
    expect(occ[0]!.start.toISOString()).toBe("2026-11-02T05:00:00.000Z");
  });

  it("trim + continue for 'this and following'", () => {
    const m = master({ rrule: ["RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=10"] });
    const split = new Date("2026-11-09T14:00:00Z");
    expect(trimRecurrence(m.rrule!, split, false)).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261109T135959Z"]);
    expect(continueRecurrence(m, split)).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=8"]);
    const trimmed = { ...m, rrule: trimRecurrence(m.rrule!, split, false) };
    expect(expand(trimmed, new Date("2026-10-01T00:00:00Z"), new Date("2027-01-01T00:00:00Z")).length).toBe(2);
    expect(isOccurrence(m, "2026-11-09T14:00:00.000Z")).toBe(true);
    expect(isOccurrence(m, "2026-11-09T15:00:00.000Z")).toBe(false);
  });

  it("wallToUtc resolves both DST edges", () => {
    expect(new Date(wallToUtc({ y: 2026, mo: 11, d: 1, h: 1, mi: 30, s: 0 }, "America/New_York")).toISOString()).toBe("2026-11-01T05:30:00.000Z");
    expect(new Date(wallToUtc({ y: 2026, mo: 3, d: 8, h: 2, mi: 30, s: 0 }, "America/New_York")).toISOString()).toBe("2026-03-08T07:30:00.000Z");
  });
});

describe("quick add parse", () => {
  const now = Date.parse("2026-11-04T15:00:00Z"); // Wed 10:00 New York
  it("event with time and place", () => {
    const r = quickParse("Dinner with Sam Fri 7pm at Nora", now, "America/New_York", 30);
    expect(r.kind).toBe("event");
    expect(r.event).toMatchObject({ title: "Dinner with Sam", location: "Nora", start: "2026-11-07T00:00:00.000Z", end: "2026-11-07T00:30:00.000Z" });
  });
  it("todo with priority and date", () => {
    const r = quickParse("Call bank tomorrow !high", now, "America/New_York", 30);
    expect(r.kind).toBe("todo");
    expect(r.todo).toMatchObject({ title: "Call bank", dueDate: "2026-11-05", priority: 3 });
  });
  it("recurring with duration", () => {
    const r = quickParse("Team sync every Monday 10am for 45 min", now, "America/New_York", 30);
    expect(r.kind).toBe("event");
    expect(r.event).toMatchObject({ title: "Team sync", recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"], start: "2026-11-09T15:00:00.000Z", end: "2026-11-09T15:45:00.000Z" });
  });
  it("date-only event is all-day", () => {
    const r = quickParse("Dentist appointment Friday", now, "America/New_York", 30);
    expect(r.event).toMatchObject({ allDay: true, startDate: "2026-11-06" });
  });
});

describe("calendar expand: bad stored rules (QA-068/069)", () => {
  const from = new Date("2026-10-20T00:00:00Z"), to = new Date("2026-12-20T00:00:00Z");
  it("an invalid RRULE does not throw; the event is drawn once", () => {
    const occ = expand(master({ rrule: ["RRULE:FREQ=SOMETIMES"], startAt: new Date("2026-11-02T14:00:00Z"), endAt: new Date("2026-11-02T14:30:00Z") }), from, to);
    expect(occ.map((o) => o.start.toISOString())).toEqual(["2026-11-02T14:00:00.000Z"]);
  });
  it("a recurrence list without RRULE shows the event once", () => {
    const occ = expand(master({ rrule: ["FOO:BAR"], startAt: new Date("2026-11-02T14:00:00Z"), endAt: new Date("2026-11-02T14:30:00Z") }), from, to);
    expect(occ).toHaveLength(1);
    expect(expand(master({ rrule: ["FOO:BAR"], startAt: new Date("2027-01-02T14:00:00Z"), endAt: new Date("2027-01-02T14:30:00Z") }), from, to)).toEqual([]);
  });
  it("a bad line next to a good one is skipped, the good one still expands", () => {
    const occ = expand(master({ rrule: ["RRULE:FREQ=NOPE", "RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=2"] }), from, to);
    expect(occ).toHaveLength(2);
  });
  it("all-day masters with a bad rule are drawn once", () => {
    const occ = expand(master({ allDay: true, startDate: "2026-11-05", endDate: "2026-11-06", rrule: ["RRULE:FREQ=SOMETIMES"] }), from, to);
    expect(occ.map((o) => o.originalStart)).toEqual(["2026-11-05"]);
  });
});

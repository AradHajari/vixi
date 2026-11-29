// QA-068/069/070/075/077: calendar-day, clock-time and recurrence validation shared by control, agents and clients.
import { describe, expect, it } from "vitest";
import { CalendarSettingsPatch, EventInput, isRealDate, isValidRrule, PlanDayBody, TodoInput, Trigger } from "./time.ts";

describe("time validation", () => {
  it("rejects impossible calendar days, accepts real ones", () => {
    for (const d of ["2026-02-30", "2026-13-01", "2026-00-10", "2026-04-31", "2027-02-29", "2026-01-00"]) expect(isRealDate(d), d).toBe(false);
    for (const d of ["2026-02-28", "2028-02-29", "2000-02-29", "2026-12-31"]) expect(isRealDate(d), d).toBe(true);
    expect(PlanDayBody.safeParse({ date: "2026-02-30" }).success).toBe(false);
    expect(TodoInput.safeParse({ title: "x", dueDate: "2026-02-30" }).success).toBe(false);
    expect(TodoInput.safeParse({ title: "x", plannedFor: "2026-13-01" }).success).toBe(false);
    expect(EventInput.safeParse({ title: "x", allDay: true, startDate: "2026-02-30" }).success).toBe(false);
  });
  it("rejects impossible clock times in settings", () => {
    expect(CalendarSettingsPatch.safeParse({ quietHours: { start: "25:00", end: "99:99" } }).success).toBe(false);
    expect(CalendarSettingsPatch.safeParse({ workStart: "09:60" }).success).toBe(false);
    expect(CalendarSettingsPatch.safeParse({ morningBriefAt: "24:00" }).success).toBe(false);
    expect(CalendarSettingsPatch.safeParse({ quietHours: { start: "22:00", end: "07:30" }, workStart: "00:00", workEnd: "23:59" }).success).toBe(true);
  });
  it("validates RRULE syntax", () => {
    for (const r of ["FREQ=WEEKLY;BYDAY=MO", "RRULE:FREQ=DAILY;COUNT=5", "RRULE:FREQ=MONTHLY;BYDAY=-1FR", "FREQ=YEARLY;BYMONTH=3;UNTIL=20271231T000000Z", "FREQ=HOURLY;INTERVAL=2"]) expect(isValidRrule(r), r).toBe(true);
    for (const r of ["FREQ=SOMETIMES", "", "FOO:BAR", "FREQ=WEEKLY;BYDAY=XX", "FREQ=DAILY;COUNT=0", "FREQ=DAILY;COUNT=3;UNTIL=20271231", "FREQ=DAILY;BYHOUR=25", "INTERVAL=2", "FREQ=DAILY;NOPE=1"]) expect(isValidRrule(r), r).toBe(false);
  });
  it("event recurrence: valid RRULE required, no sub-hourly, no garbage lines", () => {
    const ok = (recurrence: string[]) => EventInput.safeParse({ title: "x", start: "2026-11-02T12:00:00Z", recurrence }).success;
    expect(ok(["RRULE:FREQ=WEEKLY;BYDAY=MO", "EXDATE:20261109T120000Z"])).toBe(true);
    expect(ok(["RRULE:FREQ=HOURLY;COUNT=5"])).toBe(true);
    expect(ok(["RRULE:FREQ=SOMETIMES"])).toBe(false);
    expect(ok(["FOO:BAR"])).toBe(false);
    expect(ok(["EXDATE:20261109T120000Z"])).toBe(false);
    expect(ok(["RRULE:FREQ=MINUTELY"])).toBe(false);
    expect(ok(["RRULE:FREQ=SECONDLY"])).toBe(false);
  });
  it("todo and trigger rrules are checked too", () => {
    expect(TodoInput.safeParse({ title: "x", recurrence: "FREQ=SOMETIMES" }).success).toBe(false);
    expect(TodoInput.safeParse({ title: "x", recurrence: "FREQ=WEEKLY" }).success).toBe(true);
    const tr = (rrule: string) => Trigger.safeParse({ type: "rrule", rrule, dtstart: "2026-11-02T12:00:00Z" }).success;
    expect(tr("FREQ=SOMETIMES")).toBe(false);
    expect(tr("RRULE:FREQ=MONTHLY;BYDAY=-1FR")).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { addDays, atMinutes, dayKey, MIN, viewRange } from "./dates";
import {
  conflictIds, createRange, daySegments, eventSpan, inAllDayLane, instanceId, isRecurring, keyBetween, laneRows, layoutColumns,
  moveBy, parseInstanceId, resizeTo, seriesOf, snap, yToMinutes,
} from "./layout";

const day = new Date(2026, 10, 4); // Wed Nov 4 2026, local
const at = (h: number, m = 0) => +atMinutes(day, h * 60 + m);

describe("layoutColumns", () => {
  it("gives a lone event the full width", () => {
    const r = layoutColumns([{ id: "a", start: at(9), end: at(10) }]);
    expect(r.get("a")).toEqual({ id: "a", col: 0, cols: 1, span: 1 });
  });
  it("splits two overlapping events into two columns", () => {
    const r = layoutColumns([{ id: "a", start: at(9), end: at(10) }, { id: "b", start: at(9, 30), end: at(11) }]);
    expect(r.get("a")).toMatchObject({ col: 0, cols: 2 });
    expect(r.get("b")).toMatchObject({ col: 1, cols: 2 });
  });
  it("reuses a freed column and widens events over free columns", () => {
    // a 9-12 ; b 9-10 ; c 10-11 (reuses b's column) ; d 13-14 is its own cluster.
    const r = layoutColumns([
      { id: "a", start: at(9), end: at(12) }, { id: "b", start: at(9), end: at(10) },
      { id: "c", start: at(10), end: at(11) }, { id: "d", start: at(13), end: at(14) },
    ]);
    expect(r.get("a")).toMatchObject({ col: 0, cols: 2, span: 1 });
    expect(r.get("b")).toMatchObject({ col: 1, cols: 2 });
    expect(r.get("c")).toMatchObject({ col: 1, cols: 2 });
    expect(r.get("d")).toEqual({ id: "d", col: 0, cols: 1, span: 1 });
  });
  it("widens a short event when the column to its right is free during it", () => {
    // a 9-11 col0, b 9-10 col1, c 9-9:30 col2, e 10-11 col1 -> c can't widen (none right), b... a cannot widen.
    // x 9:30-10 sits in col2 after c, and col... check spans stay within cols.
    const r = layoutColumns([
      { id: "a", start: at(9), end: at(11) }, { id: "b", start: at(9), end: at(9, 30) }, { id: "c", start: at(9), end: at(10) },
      { id: "e", start: at(9, 30), end: at(10, 30) },
    ]);
    for (const p of r.values()) expect(p.col + p.span).toBeLessThanOrEqual(p.cols);
    expect(r.get("a")!.cols).toBe(3);
  });
  it("treats zero-length events as 15 minutes", () => {
    const r = layoutColumns([{ id: "a", start: at(9), end: at(9) }, { id: "b", start: at(9, 10), end: at(9, 40) }]);
    expect(r.get("b")).toMatchObject({ col: 1, cols: 2 });
  });
  it("does not overlap events that only touch", () => {
    const r = layoutColumns([{ id: "a", start: at(9), end: at(10) }, { id: "b", start: at(10), end: at(11) }]);
    expect(r.get("a")!.cols).toBe(1);
    expect(r.get("b")!.cols).toBe(1);
  });
});

describe("conflictIds", () => {
  it("flags overlapping, not touching, events", () => {
    const c = conflictIds([{ id: "a", start: at(9), end: at(10) }, { id: "b", start: at(9, 30), end: at(10, 30) }, { id: "c", start: at(10, 30), end: at(11) }]);
    expect([...c].sort()).toEqual(["a", "b"]);
  });
});

describe("daySegments", () => {
  it("cuts an overnight event into two days", () => {
    const days = [day, addDays(day, 1)];
    const segs = daySegments({ start: at(22), end: +atMinutes(addDays(day, 1), 120) }, days);
    expect(segs.map((s) => [s.day, s.startMin, s.endMin, s.startsBefore, s.endsAfter])).toEqual([
      [dayKey(day), 22 * 60, 1440, false, true],
      [dayKey(addDays(day, 1)), 0, 120, true, false],
    ]);
  });
  it("skips days the event does not touch", () => {
    expect(daySegments({ start: at(9), end: at(10) }, [addDays(day, 1)])).toEqual([]);
  });
});

describe("all-day lane", () => {
  it("spans all-day events by date, end exclusive", () => {
    const s = eventSpan({ start: "", end: "", allDay: true, startDate: "2026-11-04", endDate: "2026-11-06" });
    expect(s.end - s.start).toBeGreaterThanOrEqual(47 * 60 * MIN); // two local days (DST-safe bound)
    expect(inAllDayLane({ start: "2026-11-04T09:00:00Z", end: "2026-11-05T09:00:00Z", allDay: false })).toBe(true);
    expect(inAllDayLane({ start: "2026-11-04T09:00:00Z", end: "2026-11-04T10:00:00Z", allDay: false })).toBe(false);
  });
  it("packs lane items into rows", () => {
    const { days } = viewRange("week", day, 0);
    const d = (i: number) => +addDays(days[0]!, i);
    const rows = laneRows([
      { id: "a", start: d(0), end: d(3) }, { id: "b", start: d(1), end: d(2) }, { id: "c", start: d(3), end: d(4) }, { id: "z", start: d(9), end: d(10) },
    ], days);
    const by = Object.fromEntries(rows.map((r) => [r.item.id, [r.startCol, r.endCol, r.row]]));
    expect(by).toEqual({ a: [0, 2, 0], b: [1, 1, 1], c: [3, 3, 0] });
  });
});

describe("drag math", () => {
  it("snaps to 15 minutes", () => {
    expect(snap(7)).toBe(0);
    expect(snap(8)).toBe(15);
    expect(yToMinutes(48 * 9.5, 48)).toBe(570);
    expect(yToMinutes(-30, 48)).toBe(0);
    expect(yToMinutes(48 * 30, 48)).toBe(1440);
  });
  it("moves and keeps the duration, snapping the wall clock", () => {
    const r = moveBy(at(9, 7), at(10, 7), 30, 1);
    expect(new Date(r.start).getHours()).toBe(9);
    expect(new Date(r.start).getMinutes()).toBe(30);
    expect(dayKey(r.start)).toBe(dayKey(addDays(day, 1)));
    expect(r.end - r.start).toBe(60 * MIN);
  });
  it("resizes with a 15-minute minimum", () => {
    expect(resizeTo(at(9), 9 * 60 + 50, at(0))).toBe(at(9, 45));
    expect(resizeTo(at(9), 8 * 60, at(0))).toBe(at(9, 15));
  });
  it("turns a click into a default-length event and a drag into its range", () => {
    expect(createRange(9 * 60 + 5, 9 * 60 + 8, 30)).toEqual({ startMin: 540, endMin: 570 });
    expect(createRange(11 * 60, 9 * 60, 30)).toEqual({ startMin: 540, endMin: 660 });
    expect(createRange(1435, 1436, 60)).toEqual({ startMin: 1425, endMin: 1440 });
  });
});

describe("recurring ids", () => {
  it("round-trips instance ids", () => {
    const id = instanceId("evt_1", "2026-11-04T09:00:00-05:00");
    expect(parseInstanceId(id)).toEqual({ masterId: "evt_1", originalStart: "2026-11-04T09:00:00-05:00" });
    expect(parseInstanceId("evt_1")).toBeNull();
    expect(parseInstanceId("~x")).toBeNull();
  });
  it("knows what is part of a series", () => {
    expect(isRecurring({ id: "a~2026", recurrence: null, recurringEventId: null })).toBe(true);
    expect(isRecurring({ id: "a", recurrence: ["RRULE:FREQ=DAILY"], recurringEventId: null })).toBe(true);
    expect(isRecurring({ id: "a", recurrence: null, recurringEventId: null })).toBe(false);
    expect(seriesOf({ id: "m~2026", recurringEventId: null })).toBe("m");
    expect(seriesOf({ id: "x", recurringEventId: "m2" })).toBe("m2");
  });
});

describe("keyBetween", () => {
  it("orders keys", () => {
    const a = keyBetween(null, null);
    const b = keyBetween(a, null);
    const c = keyBetween(a, b);
    const z = keyBetween(null, a);
    expect(z < a && a < c && c < b).toBe(true);
    let lo = "a", hi = "b";
    for (let i = 0; i < 30; i++) { const m = keyBetween(lo, hi); expect(lo < m && m < hi).toBe(true); hi = m; }
    expect(keyBetween("a0i", "a1")).toBeTypeOf("string");
  });
});

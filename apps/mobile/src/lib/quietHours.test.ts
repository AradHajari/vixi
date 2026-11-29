import { describe, expect, it } from "vitest";
import { decide, DEFAULT_QUIET, fmtMinutes, hold, inQuietHours, MAX_HELD, parseQuiet, quietEnd, release, stepMinutes, type Nudge } from "./quietHours";

const P = { ...DEFAULT_QUIET, enabled: true }; // 22:00 - 07:00
const at = (h: number, m = 0, day = 15) => new Date(2026, 9, day, h, m, 0, 0);
const n = (id: string, kind: Nudge["kind"], createdAt = at(23).getTime()): Nudge => ({ id, kind, title: id, createdAt });

describe("quiet window", () => {
  it("wraps midnight, start inclusive, end exclusive", () => {
    expect(inQuietHours(at(22), P)).toBe(true);
    expect(inQuietHours(at(23, 59), P)).toBe(true);
    expect(inQuietHours(at(0), P)).toBe(true);
    expect(inQuietHours(at(6, 59), P)).toBe(true);
    expect(inQuietHours(at(7), P)).toBe(false);
    expect(inQuietHours(at(12), P)).toBe(false);
    expect(inQuietHours(at(21, 59), P)).toBe(false);
  });
  it("same-day window", () => {
    const w = { enabled: true, startMin: 13 * 60, endMin: 14 * 60 };
    expect(inQuietHours(at(13, 30), w)).toBe(true);
    expect(inQuietHours(at(14), w)).toBe(false);
  });
  it("off or empty window is never quiet", () => {
    expect(inQuietHours(at(23), { ...P, enabled: false })).toBe(false);
    expect(inQuietHours(at(23), { enabled: true, startMin: 600, endMin: 600 })).toBe(false);
  });
  it("quietEnd is next 07:00", () => {
    expect(quietEnd(at(23), P).getTime()).toBe(at(7, 0, 16).getTime());
    expect(quietEnd(at(3), P).getTime()).toBe(at(7, 0, 15).getTime());
    expect(quietEnd(at(12), P).getTime()).toBe(at(12).getTime());
  });
});

describe("decide / hold / release", () => {
  it("holds non-urgent, delivers urgent", () => {
    expect(decide("reminder", at(23), P)).toEqual({ deliver: false, releaseAt: at(7, 0, 16).getTime() });
    expect(decide("digest", at(12), P)).toEqual({ deliver: true });
    for (const k of ["approval", "payment", "security"] as const) expect(decide(k, at(23), P)).toEqual({ deliver: true });
  });
  it("hold dedupes by id and caps", () => {
    let q: Nudge[] = [];
    q = hold(q, n("a", "reminder")); q = hold(q, { ...n("a", "reminder"), title: "new" });
    expect(q).toHaveLength(1); expect(q[0]!.title).toBe("new");
    for (let i = 0; i < 30; i++) q = hold(q, n(`x${i}`, "digest"));
    expect(q).toHaveLength(MAX_HELD);
    expect(q[q.length - 1]!.id).toBe("x29");
  });
  it("release after quiet hours, still held during, stale dropped", () => {
    const q = [n("a", "reminder"), n("b", "approval"), n("old", "digest", at(1, 0, 13).getTime())];
    expect(release(q, at(23, 30), P)).toMatchObject({ due: [{ id: "b" }], held: [{ id: "a" }] });
    const after = release(q, at(7, 5, 16), P);
    expect(after.due.map((x) => x.id)).toEqual(["a", "b"]);
    expect(after.held).toEqual([]);
  });
});

describe("prefs + format", () => {
  it("parse clamps and defaults", () => {
    expect(parseQuiet(null)).toEqual(DEFAULT_QUIET);
    expect(parseQuiet({ enabled: true, startMin: 99999, endMin: -5 })).toEqual({ enabled: true, startMin: 1439, endMin: 0 });
  });
  it("formats and steps", () => {
    expect(fmtMinutes(0)).toBe("12:00 AM"); expect(fmtMinutes(13 * 60 + 5)).toBe("1:05 PM"); expect(fmtMinutes(12 * 60)).toBe("12:00 PM");
    expect(stepMinutes(23 * 60 + 45, 30)).toBe(15); expect(stepMinutes(10, -30)).toBe(1420);
  });
});

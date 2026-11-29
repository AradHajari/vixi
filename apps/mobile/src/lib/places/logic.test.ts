import { describe, expect, it } from "vitest";
import {
  dueReminders, distanceM, estimateTravel, markFired, nudgeCopy, planLeaveNudges, REPEAT_COOLDOWN_MS, sanitizePrefs, sanitizeReminders,
  MAX_NUDGES, type NudgeEvent, type PlaceReminder,
} from "./logic";

const home = { lat: 43.6532, lng: -79.3832 };
const NOW = Date.UTC(2026, 9, 19, 15, 0, 0);
const rem = (o: Partial<PlaceReminder> = {}): PlaceReminder => ({
  id: "r1", text: "Buy milk", placeName: "Costco", lat: home.lat, lng: home.lng, radiusM: 250, repeat: false, lastFiredAt: null, doneAt: null, ...o,
});
// ~0.01 deg latitude = 1.11 km
const north = (km: number) => ({ lat: home.lat + km / 111.2, lng: home.lng });

describe("distanceM", () => {
  it("is zero for the same point and ~1.11 km per 0.01 degree latitude", () => {
    expect(distanceM(home, home)).toBe(0);
    expect(distanceM(home, { lat: home.lat + 0.01, lng: home.lng })).toBeGreaterThan(1100);
    expect(distanceM(home, { lat: home.lat + 0.01, lng: home.lng })).toBeLessThan(1120);
  });
});

describe("dueReminders", () => {
  it("fires inside the radius and not outside", () => {
    expect(dueReminders([rem()], north(0.1), 20, NOW)).toHaveLength(1);
    expect(dueReminders([rem()], north(0.6), 20, NOW)).toHaveLength(0);
  });
  it("ignores poor or invalid fixes", () => {
    expect(dueReminders([rem()], home, 500, NOW)).toHaveLength(0);
    expect(dueReminders([rem()], { lat: 0, lng: 0 }, 10, NOW)).toHaveLength(0);
    expect(dueReminders([rem()], { lat: NaN, lng: 1 }, 10, NOW)).toHaveLength(0);
  });
  it("accepts a missing accuracy", () => { expect(dueReminders([rem()], home, null, NOW)).toHaveLength(1); });
  it("a once-reminder fires one time then is done", () => {
    const after = markFired([rem()], ["r1"], NOW);
    expect(after[0]!.doneAt).toBe(NOW);
    expect(dueReminders(after, home, 10, NOW + 10 * REPEAT_COOLDOWN_MS)).toHaveLength(0);
  });
  it("a repeating reminder waits out the cooldown", () => {
    const after = markFired([rem({ repeat: true })], ["r1"], NOW);
    expect(after[0]!.doneAt).toBeNull();
    expect(dueReminders(after, home, 10, NOW + 1000)).toHaveLength(0);
    expect(dueReminders(after, home, 10, NOW + REPEAT_COOLDOWN_MS)).toHaveLength(1);
  });
  it("leaves other reminders untouched when marking", () => {
    const out = markFired([rem(), rem({ id: "r2" })], ["r2"], NOW);
    expect(out[0]!.lastFiredAt).toBeNull();
    expect(out[1]!.lastFiredAt).toBe(NOW);
  });
});

describe("estimateTravel", () => {
  it("walks short trips and drives longer ones", () => {
    const walk = estimateTravel(home, north(0.5));
    expect(walk.mode).toBe("walk");
    expect(walk.minutes).toBeGreaterThanOrEqual(8);
    expect(walk.minutes).toBeLessThanOrEqual(10);
    const drive = estimateTravel(home, north(10));
    expect(drive.mode).toBe("drive");
    expect(drive.minutes).toBeGreaterThan(15);
    expect(drive.minutes).toBeLessThan(40);
  });
  it("is monotonic in distance", () => {
    let prev = 0;
    for (const km of [2, 5, 10, 20, 40, 80]) {
      const m = estimateTravel(home, north(km)).minutes;
      expect(m).toBeGreaterThanOrEqual(prev);
      prev = m;
    }
  });
});

const ev = (id: string, minsFromNow: number, o: Partial<NudgeEvent> = {}): NudgeEvent => ({
  id, title: `Event ${id}`, startMs: NOW + minsFromNow * 60_000, allDay: false, coords: north(10), ...o,
});

describe("planLeaveNudges", () => {
  it("schedules leave time = start - travel - buffer", () => {
    const [n] = planLeaveNudges([ev("a", 120)], home, 10, NOW);
    expect(n!.late).toBe(false);
    expect(n!.leaveBy).toBe(NOW + 120 * 60_000 - (n!.estimate.minutes + 10) * 60_000);
    expect(n!.fireAt).toBe(n!.leaveBy);
  });
  it("fires almost immediately when already late, but not for events that started", () => {
    const [late] = planLeaveNudges([ev("a", 15)], home, 10, NOW);
    expect(late!.late).toBe(true);
    expect(late!.fireAt).toBe(NOW + 5000);
    expect(planLeaveNudges([ev("p", -5)], home, 10, NOW)).toEqual([]);
  });
  it("skips all-day, location-less, far-future and already-there events", () => {
    const list = [ev("d", 120, { allDay: true }), ev("n", 120, { coords: null }), ev("f", 60 * 30), ev("h", 60, { coords: north(0.05) })];
    expect(planLeaveNudges(list, home, 10, NOW)).toEqual([]);
  });
  it("sorts earliest first and caps the count", () => {
    const many = Array.from({ length: 20 }, (_, i) => ev(`e${20 - i}`, 90 + (20 - i) * 10));
    const out = planLeaveNudges(many, home, 5, NOW);
    expect(out).toHaveLength(MAX_NUDGES);
    expect(out.map((n) => n.fireAt)).toEqual([...out.map((n) => n.fireAt)].sort((a, b) => a - b));
  });
  it("returns nothing without a valid position", () => {
    expect(planLeaveNudges([ev("a", 120)], { lat: NaN, lng: NaN }, 10, NOW)).toEqual([]);
  });
  it("copy labels the figure as an estimate without traffic", () => {
    const [n] = planLeaveNudges([ev("a", 120)], home, 10, NOW);
    expect(nudgeCopy(n!).body).toMatch(/estimated, no live traffic/);
  });
});

describe("sanitize", () => {
  it("defaults everything off and clamps buffer", () => {
    expect(sanitizePrefs(null)).toEqual({ placeReminders: false, leaveNudges: false, bufferMin: 10 });
    expect(sanitizePrefs({ placeReminders: true, bufferMin: 999 }).bufferMin).toBe(60);
    expect(sanitizePrefs({ placeReminders: "yes" }).placeReminders).toBe(false);
  });
  it("drops malformed reminders and clamps radius", () => {
    const out = sanitizeReminders([{ id: "a", text: "x", lat: 1, lng: 2, radiusM: 99999 }, { id: 3 }, null, "z"]);
    expect(out).toHaveLength(1);
    expect(out[0]!.radiusM).toBe(2000);
    expect(sanitizeReminders("nope")).toEqual([]);
  });
});

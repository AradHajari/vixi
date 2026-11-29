import { describe, expect, it } from "vitest";
import { READ_IDLE_MS, countdownSeconds, floorReason, helperRemaining, isReading, shownRemaining } from "./answer-timer";

describe("answer timer: countdown between server reads", () => {
  it("runs down from what the server said", () => {
    expect(shownRemaining({ remainingMs: 20_000, paused: false }, 1000, 5000, 4000)).toBe(17_000);
    expect(shownRemaining({ remainingMs: 2_000, paused: false }, 0, 5000, 9000)).toBe(0);
  });
  it("stays still while the server said it was held, then runs again", () => {
    const c = { remainingMs: 12_000, paused: true };
    expect(shownRemaining(c, 1000, 5000, 3000)).toBe(12_000);
    expect(shownRemaining(c, 1000, 5000, 6000)).toBe(12_000);
    expect(shownRemaining(c, 1000, 5000, 8000)).toBe(10_000);
  });
  it("stays still while this device holds it", () => {
    expect(shownRemaining({ remainingMs: 10_000, paused: false }, 0, 5000, 4000, 7000)).toBe(10_000);
    expect(shownRemaining({ remainingMs: 10_000, paused: false }, 0, 5000, 9000, 7000)).toBe(8_000);
  });
  it("shows whole seconds, never below zero", () => {
    expect(countdownSeconds(20_000)).toBe(20);
    expect(countdownSeconds(19_001)).toBe(20);
    expect(countdownSeconds(400)).toBe(1);
    expect(countdownSeconds(-5)).toBe(0);
  });
});

describe("answer timer: is the person reading?", () => {
  const base = { visible: true, onScreen: true, focusInside: false, lastActivity: 10_000, now: 11_000 };
  it("reads while the card is on screen and they were active a moment ago", () => {
    expect(isReading(base)).toBe(true);
    expect(isReading({ ...base, now: 10_000 + READ_IDLE_MS + 1 })).toBe(false);   // idle: the clock runs again
  });
  it("focus in the card counts as reading even without moving", () => {
    expect(isReading({ ...base, focusInside: true, now: 99_000 })).toBe(true);
  });
  it("never reads with the tab hidden or the card scrolled away (Vixi goes on while you are away)", () => {
    expect(isReading({ ...base, visible: false, focusInside: true })).toBe(false);
    expect(isReading({ ...base, onScreen: false })).toBe(false);
  });
});

describe("answer timer: the team choice card restores with the remaining time (QA-023)", () => {
  it("a refreshed device shows what the server says is left, held or not", () => {
    const card = { remainingMs: 13_000, paused: false, forced: true };
    expect(shownRemaining(card, 5000, 5000, 5000)).toBe(13_000);
    expect(shownRemaining(card, 5000, 5000, 9000)).toBe(9_000);
    expect(shownRemaining({ ...card, paused: true }, 5000, 5000, 8000)).toBe(13_000);   // held while the person reads
  });
});

describe("helperRemaining (a helper approval's seen clock, SWARM §14.1)", () => {
  const card = { remainingMs: 12_000, paused: false };
  it("counts down from the read while `counting`", () => {
    expect(helperRemaining({ ...card, counting: true, endsAt: 1_000_000 }, 5_000, 7_500)).toBe(9_500);
  });
  it("waits (null) whenever it does not count, whatever paused says", () => {
    expect(helperRemaining({ ...card, counting: false, paused: true }, 5_000, 7_500)).toBeNull();
    expect(helperRemaining({ ...card, counting: false }, 5_000, 7_500)).toBeNull();
  });
  it("an older instance (no counting): !paused counts, paused waits", () => {
    expect(helperRemaining(card, 0, 2_000)).toBe(10_000);
    expect(helperRemaining({ ...card, paused: true }, 0, 2_000)).toBeNull();
  });
  it("no remainingMs: endsAt against the server's time at the read", () => {
    expect(helperRemaining({ remainingMs: Number.NaN, paused: false, counting: true, endsAt: 30_000 }, 1_000, 3_000, 20_000)).toBe(8_000);
    expect(helperRemaining({ remainingMs: Number.NaN, paused: false, counting: true, endsAt: 30_000 }, 1_000, 3_000)).toBeNull();
  });
  it("never below 0", () => {
    expect(helperRemaining({ ...card, counting: true }, 0, 60_000)).toBe(0);
  });
});

describe("floorReason", () => {
  it("names a known floor's own sentence and any other reason the instance sends the generic one (review #22)", () => {
    for (const f of ["money", "org", "guardian", "password", "delete", "instructions"]) expect(floorReason(f)).toBe(f);
    for (const f of ["auto", "unattended", "unknown", "refused", ""]) expect(floorReason(f)).toBe("other");
  });
});

import type { InstanceState } from "@hermes/client";
import { describe, expect, it } from "vitest";
import { etaLabel, gateAction, gateMode } from "./instance-gate";

const st = (o: Partial<InstanceState>): InstanceState => ({ status: "asleep", lastActiveAt: null, wokeAt: null, image: null, node: null, ...o });

describe("gateMode", () => {
  it("BUG-ACC-3: a never-started instance is creating, even after a foreground ping set lastActiveAt", () => {
    expect(gateMode(st({ status: "asleep", wokeAt: null, lastActiveAt: "2026-10-29T15:51:02Z" }), false)).toBe("creating");
    expect(gateMode(st({ status: "provisioning" }), false)).toBe("creating");
  });
  it("in line at capacity is queued, whatever the status says", () => {
    expect(gateMode(st({ queue: { position: 2, etaSec: null, since: "2026-10-29T15:51:00Z" } }), false)).toBe("queued");
    expect(gateMode(st({ wokeAt: "2026-10-28T10:00:00Z", queue: { position: 1, etaSec: 90, since: "2026-10-29T15:51:00Z" } }), false)).toBe("queued");
  });
  it("a started-before instance wakes; error and ready win", () => {
    expect(gateMode(st({ wokeAt: "2026-10-28T10:00:00Z" }), false)).toBe("waking");
    expect(gateMode(st({ status: "waking", wokeAt: "2026-10-28T10:00:00Z", queue: null }), false)).toBe("waking");
    expect(gateMode(st({ status: "error", queue: { position: 1, etaSec: null, since: "x" } }), false)).toBe("error");
    expect(gateMode(st({ queue: { position: 1, etaSec: null, since: "x" } }), true)).toBe("ready");
  });
});

describe("etaLabel", () => {
  it("buckets", () => {
    expect(etaLabel(null)).toEqual({ key: "etaUnknown" });
    expect(etaLabel(undefined)).toEqual({ key: "etaUnknown" });
    expect(etaLabel(0)).toEqual({ key: "etaSoon" });
    expect(etaLabel(59)).toEqual({ key: "etaSoon" });
    expect(etaLabel(60)).toEqual({ key: "etaMinutes", minutes: 1 });
    expect(etaLabel(61)).toEqual({ key: "etaMinutes", minutes: 2 });
    expect(etaLabel(345)).toEqual({ key: "etaMinutes", minutes: 6 });
  });
});

import { keepIfSame } from "./instance-gate";
import { hasHiddenChars } from "./activity-log";
describe("QA-087/088 helpers", () => {
  it("keepIfSame returns the previous object for an identical poll", () => {
    const a = { status: "asleep", wokeAt: 1, queue: { position: 3, etaSec: null } } as never;
    expect(keepIfSame(a, JSON.parse(JSON.stringify(a)))).toBe(a);
    const b = { status: "asleep", wokeAt: 1, queue: { position: 2, etaSec: null } } as never;
    expect(keepIfSame(a, b)).toBe(b);
    expect(keepIfSame(null, b)).toBe(b);
  });
  it("hasHiddenChars spots bidi and control characters", () => {
    expect(hasHiddenChars("Office‮Mac")).toBe(true);
    expect(hasHiddenChars("a\u0007b")).toBe(true);
    expect(hasHiddenChars("Office Mac")).toBe(false);
  });
});

describe("gateAction (the app shell's wake loop)", () => {
  const base = { status: "asleep" as const, queued: false, visible: true, socketOpen: true, now: 100_000, lastWake: 0, lastPoll: 0 };
  it("wakes an asleep instance while the app is on screen", () => {
    expect(gateAction(base)).toBe("wake");
  });
  it("never wakes from a hidden tab, a minimized window or a backgrounded phone app", () => {
    expect(gateAction({ ...base, visible: false })).toBe("idle");
    expect(gateAction({ ...base, status: "draining", visible: false })).toBe("idle");
    expect(gateAction({ ...base, visible: false, now: 10_000_000 })).toBe("idle");
  });
  it("keeps the wake spacing: 10 s, 30 s while in line", () => {
    expect(gateAction({ ...base, lastWake: 95_000, lastPoll: 98_000 })).toBe("idle");
    expect(gateAction({ ...base, lastWake: 95_000, lastPoll: 95_000 })).toBe("poll");
    expect(gateAction({ ...base, queued: true, lastWake: 80_000, lastPoll: 99_000 })).toBe("idle");
    expect(gateAction({ ...base, queued: true, lastWake: 60_000 })).toBe("wake");
  });
  it("reads a waking instance often while visible, rarely while hidden", () => {
    const waking = { ...base, status: "waking" as const };
    expect(gateAction({ ...waking, lastPoll: 95_000 })).toBe("poll");
    expect(gateAction({ ...waking, lastPoll: 97_000 })).toBe("idle");
    expect(gateAction({ ...waking, socketOpen: false, lastPoll: 98_000 })).toBe("poll");
    expect(gateAction({ ...waking, visible: false, lastPoll: 95_000 })).toBe("idle");
    expect(gateAction({ ...waking, visible: false, lastPoll: 60_000 })).toBe("poll");
  });
});

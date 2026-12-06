import { describe, expect, it } from "vitest";
import { emptySwarm, type SwarmState, type UiSwarmRun } from "@hermes/client";
import { askOpen, noticeAsk } from "./ask-notice";

const NOW = 1_800_000_000_000;
const withRun = (approvals: Array<{ id: string; seenAt?: number; at?: number }>): SwarmState => {
  const s = emptySwarm();
  const run = { id: "R", approvals: approvals.map((a) => ({ request_id: a.id, seenAt: a.seenAt, at: a.at })) } as unknown as UiSwarmRun;
  return { ...s, runs: { R: run } };
};
const notice = (runId: string | null) => ({ level: "warn" as const, text: "Helper \"x\" is waiting for your approval.", at: NOW, runId });

describe("noticeAsk", () => {
  it("ties a fresh notice to the newest open ask of its run seen just before it", () => {
    const s = withRun([{ id: "old", seenAt: NOW - 60_000 }, { id: "a", seenAt: NOW - 2000 }, { id: "b", seenAt: NOW - 500 }]);
    expect(noticeAsk(s, notice("R"), NOW)).toBe("b");
  });
  it("is null for notices about something else: no run, no open ask, or only old asks", () => {
    expect(noticeAsk(withRun([{ id: "a", seenAt: NOW - 1000 }]), notice(null), NOW)).toBeNull();
    expect(noticeAsk(withRun([]), notice("R"), NOW)).toBeNull();
    expect(noticeAsk(withRun([{ id: "a", seenAt: NOW - 60_000 }]), notice("R"), NOW)).toBeNull();
    expect(noticeAsk(withRun([{ id: "a", seenAt: NOW - 1000 }]), notice("other"), NOW)).toBeNull();
  });
  it("askOpen: true while the run still holds it", () => {
    const s = withRun([{ id: "a", seenAt: NOW }]);
    expect(askOpen(s, "R", "a")).toBe(true);
    expect(askOpen(s, "R", "b")).toBe(false);
    expect(askOpen(s, "X", "a")).toBe(false);
  });
});

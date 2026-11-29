import { afterEach, describe, expect, it, vi } from "vitest";
import { applySwarmAsk, emptySwarm, mergeSnapshot, withHold, type SwarmAsk, type SwarmRunSnapshot } from "./index";

const ask = (over: Partial<SwarmAsk> = {}): SwarmAsk => ({
  session_id: "s1", request_id: "r1", kind: "approval", swarm_run_id: "run_abc123", member_id: "m1",
  path: [{ member_id: "m1", goal: "Clean up", node: null }] as never, command: "rm -rf /Users/me/Projects", description: "recursive delete",
  sensitive: false, at: 1000, ...over,
});
const snap = (): SwarmRunSnapshot => ({ run: { id: "run_abc123", status: "running" } as never, members: [], board: [], messages: [], approvals: [] });

describe("helper asks keep the hold + device check however they arrive (review #1, #8)", () => {
  afterEach(() => { vi.useRealTimers(); });
  it("a swarm.ask / GET asks copy of a destructive delete outside the workspace needs the hold", () => {
    const s = applySwarmAsk(emptySwarm(), ask(), 5_000_000);
    expect(s.runs.run_abc123!.approvals[0]!.hold).toBe(true);
    expect(withHold({ command: "ls -la", description: "list" }).hold).toBeUndefined();
    expect(withHold({ hold: false, command: "rm -rf /", description: "recursive delete" }).hold).toBe(false);   // the server's word wins
  });
  it("the live grace runs from when this device saw it, not the server's (skewed) time", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000_000);
    let s = applySwarmAsk(emptySwarm(), ask({ at: 1 }), Date.now());   // server time far in the past
    vi.setSystemTime(10_000_500);
    s = mergeSnapshot(s, snap());
    expect(s.runs.run_abc123!.approvals.map((a) => a.request_id)).toEqual(["r1"]);
  });
  it("an ask guessed as answered elsewhere comes back when an authoritative copy says it is open", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000_000);
    let s = applySwarmAsk(emptySwarm(), ask(), Date.now());
    vi.setSystemTime(10_010_000);
    s = mergeSnapshot(s, snap());
    expect(s.runs.run_abc123!.resolved.r1?.state).toBe("elsewhere");
    s = applySwarmAsk(s, ask(), Date.now());
    expect(s.runs.run_abc123!.approvals.map((a) => a.request_id)).toEqual(["r1"]);
    expect(s.runs.run_abc123!.resolved.r1).toBeUndefined();
  });
});

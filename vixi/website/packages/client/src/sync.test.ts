import { afterEach, describe, expect, it, vi } from "vitest";
import { EventSeqTracker, OpenAsks, applySessionActivity, needsYou, userSessions, type Session } from "./index";

afterEach(() => { vi.useRealTimers(); });

describe("EventSeqTracker (C1)", () => {
  it("in order, duplicates, frames without seq: no gap", () => {
    vi.useFakeTimers();
    const gaps: number[] = [];
    const t = new EventSeqTracker((g) => gaps.push(g.missing));
    for (const s of [5, 6, 7, 7, undefined, "x", 8]) t.note(s);
    vi.advanceTimersByTime(5_000);
    expect(gaps).toEqual([]);
  });
  it("crossed frames filled within the grace: no gap", () => {
    vi.useFakeTimers();
    const gaps: number[] = [];
    const t = new EventSeqTracker((g) => gaps.push(g.missing));
    t.note(1); t.note(3); t.note(4);
    expect(t.pending).toBe(1);
    vi.advanceTimersByTime(1_000);
    t.note(2);
    expect(t.pending).toBe(0);
    vi.advanceTimersByTime(5_000);
    expect(gaps).toEqual([]);
  });
  it("a lost frame fires once after the grace; a huge jump fires at once; reset starts over", () => {
    vi.useFakeTimers();
    const gaps: number[] = [];
    const t = new EventSeqTracker((g) => gaps.push(g.missing), 1500, 64);
    t.note(1); t.note(4);
    vi.advanceTimersByTime(1_499);
    expect(gaps).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(gaps).toEqual([2]);
    t.note(500);
    expect(gaps).toEqual([2, 495]);
    t.reset();
    t.note(900); t.note(901);
    vi.advanceTimersByTime(5_000);
    expect(gaps).toEqual([2, 495]);
  });
  it("a counter that went far back (Redis reset) is a new baseline, not a gap", () => {
    vi.useFakeTimers();
    const gaps: number[] = [];
    const t = new EventSeqTracker((g) => gaps.push(g.missing));
    t.note(50_000); t.note(1); t.note(2);
    vi.advanceTimersByTime(5_000);
    expect(gaps).toEqual([]);
  });
});

describe("applySessionActivity ordering guard (M14/M15)", () => {
  const row: Session = { id: "s1", title: "A", run_state: "idle", run_id: "r1", last_seq: 40 };
  it("drops an older frame of the same run (a late 'running' never overwrites 'idle')", () => {
    const list = [row];
    const out = applySessionActivity(list, { sessionId: "s1", runId: "r1", runState: "running", lastSeq: 30 }, 1_000_000);
    expect(out).toBe(list);
  });
  it("applies a newer frame and patches last_seq", () => {
    const out = applySessionActivity([row], { sessionId: "s1", runId: "r2", runState: "running", lastSeq: 41 }, 1_000_000);
    expect(out[0]).toMatchObject({ run_state: "running", run_id: "r2", last_seq: 41 });
  });
  it("a rename at the same seq applies; a frame of another run with a lower seq applies but never lowers last_seq", () => {
    const a = applySessionActivity([row], { sessionId: "s1", runId: "r1", runState: "idle", lastSeq: 40, title: "B" }, 1_000_000);
    expect(a[0]).toMatchObject({ title: "B", last_seq: 40 });
    const b = applySessionActivity([row], { sessionId: "s1", runId: "r0", runState: "idle", lastSeq: 10 }, 1_000_000);
    expect(b[0]!.last_seq).toBe(40);
  });
  it("frames without a usable lastSeq (0) are never dropped", () => {
    const out = applySessionActivity([row], { sessionId: "s1", runId: "r1", runState: "running", lastSeq: 0 }, 1_000_000);
    expect(out[0]!.run_state).toBe("running");
  });
});

describe("userSessions (H10)", () => {
  it("drops background (agent run) and internal chats; same list when nothing is dropped", () => {
    const keep = [{ id: "a", title: "Hello" }, { id: "b", title: null }];
    expect(userSessions(keep)).toBe(keep);
    const mixed = [...keep, { id: "c", title: "x", background: true }];
    expect(userSessions(mixed).map((s) => s.id)).toEqual(["a", "b"]);
  });
});

describe("OpenAsks (H8)", () => {
  it("add / settle elsewhere / a stale seed never brings a settled ask back", () => {
    const o = new OpenAsks();
    expect(o.add("s1", "q1", { request_id: "q1", session_id: "s1" })).toBe(true);
    expect(o.add("s1", "q1")).toBe(false);
    expect(o.size).toBe(1);
    expect(o.settle("s1", "q1")).toBe(true);
    expect(o.map.size).toBe(0);
    o.seed([{ request_id: "q1", session_id: "s1" }, { request_id: "q2", session_id: "s2" }]);
    expect([...o.map.keys()]).toEqual(["s2"]);
    expect(o.add("s1", "q1")).toBe(false);
  });
});

describe("needsYou (H9)", () => {
  it("one count: waiting chats + chats with asks (once each), runs without a counted chat, payments, approvals", () => {
    const asks = new Map([["s2", new Set(["q"])], ["s1", new Set(["q0"])]]);
    const r = needsYou({
      sessions: [{ id: "s1", run_state: "waiting_for_approval" }, { id: "s3", run_state: "running" }],
      asks,
      needsYouRuns: [{ runId: "run1", sessionId: "s2" }, { runId: "run2", sessionId: "s9" }],
      payments: [{ id: "p1" }],
      nodeApprovals: [{ id: "n1" }],
      phoneApprovals: [{ callId: "c1" }],
      credentialRequests: [{ id: "cr1", status: "pending" }, { id: "cr2", status: "done" }],
      connections: [{ id: "x", state: "needs_attention" }, { id: "y", state: "ok" }],
    });
    expect([...r.chats].sort()).toEqual(["s1", "s2"]);
    expect(r.count).toBe(2 + 1 + 1 + 1 + 1 + 1 + 1);
    expect(needsYou({}).count).toBe(0);
  });
});

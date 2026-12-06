import { describe, expect, it } from "vitest";
import { HermesApiError, type Session, type SessionActivity, type SessionState } from "./index";
import { mergeSessionList, resyncAction, sessionStateWithRetry } from "./resync";

const state = (over: Partial<SessionState> = {}): SessionState => ({ sessionId: "s1", activeRunId: null, runState: "idle", pendingApprovals: [], lastSeq: 10, origin: null, ...over });

describe("resync after the socket reopens", () => {
  it("follows a run that is active, reloads when one finished meanwhile, else leaves the chat alone", () => {
    expect(resyncAction(state({ activeRunId: "r1", runState: "running" }), { following: false, lastSeq: 10 })).toBe("follow");
    expect(resyncAction(state({ lastSeq: 14 }), { following: false, lastSeq: 10 })).toBe("reload");
    expect(resyncAction(state({ lastSeq: 10 }), { following: false, lastSeq: 10 })).toBe("none");
    expect(resyncAction(state({ lastSeq: 10 }), { following: false, lastSeq: 10, rowActive: true })).toBe("reload"); // the row still said running
    expect(resyncAction(state(), { following: false })).toBe("reload");                    // cursor unknown
    expect(resyncAction(state({ activeRunId: "r1" }), { following: true })).toBe("none"); // the followed journal resumes itself
    expect(resyncAction(null, { following: false, rowActive: true })).toBe("reload");
    expect(resyncAction(null, { following: false })).toBe("none");
  });

  it("a fetched list never overwrites activity frames that arrived while it was being fetched", () => {
    const fetched: Session[] = [{ id: "a", title: "A", run_state: "running", run_id: "r1", last_active: 100 }, { id: "b", title: "B", run_state: "idle" }];
    const frames: SessionActivity[] = [
      { sessionId: "a", runId: null, runState: "completed", lastSeq: 9 },
      { sessionId: "c", runId: "r9", runState: "running", lastSeq: 1, title: "New" },
    ];
    const out = mergeSessionList(fetched, frames, 5_000_000);
    expect(out.map((s) => [s.id, s.run_state])).toEqual([["c", "running"], ["a", "completed"], ["b", "idle"]]);
    expect(mergeSessionList(fetched, [])).toBe(fetched);
  });

  it("/state is tried again with backoff while the row says active, and gives up when it no longer does", async () => {
    let calls = 0;
    const waits: number[] = [];
    const client = { sessionState: async () => { calls++; if (calls < 4) throw new Error("502"); return state({ activeRunId: "r1" }); } };
    const st = await sessionStateWithRetry(client, "s1", { keepTrying: () => true, sleep: async (ms) => { waits.push(ms); } });
    expect(st?.activeRunId).toBe("r1");
    expect(waits).toEqual([500, 1000, 2000]);

    let tries = 0;
    const down = { sessionState: async (): Promise<SessionState> => { tries++; throw new Error("502"); } };
    expect(await sessionStateWithRetry(down, "s1", { keepTrying: () => tries < 3, sleep: async () => undefined })).toBeNull();
    expect(tries).toBe(3);

    // "Vixi is not up yet" (a computer runner reconnecting) is asked again even when the row no longer says a run is going.
    let w = 0;
    const up = { sessionState: async () => { if (++w < 3) throw new HermesApiError(503, "instance_unavailable", "your Vixi did not come up in time"); return state({ activeRunId: "r2" }); } };
    expect((await sessionStateWithRetry(up, "s1", { keepTrying: () => false, sleep: async () => undefined }))?.activeRunId).toBe("r2");

    // An instance without the route is not retried.
    let old = 0;
    const none = { sessionState: async (): Promise<SessionState> => { old++; throw new HermesApiError(404, "not_found", "no"); } };
    expect(await sessionStateWithRetry(none, "s1", { keepTrying: () => true, sleep: async () => undefined })).toBeNull();
    expect(old).toBe(1);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rn = vi.hoisted(() => ({ state: "active", subs: [] as Array<(s: string) => void> }));
const api = vi.hoisted(() => ({ run: vi.fn(), snapshots: vi.fn() }));
vi.mock("react-native", () => ({
  AppState: {
    get currentState() { return rn.state; },
    addEventListener: (_: string, cb: (s: string) => void) => { rn.subs.push(cb); return { remove: () => undefined }; },
  },
}));
vi.mock("./hermes", () => ({ hermes: { swarm: api } }));

import { swarmClose, swarmOpen, swarmRefresh, useSwarmState } from "./swarm";
void useSwarmState;

const RUN = "run_abcdef12";
const snap = { run: { id: RUN, root_session_id: "s1", title: "T", status: "running", created_at: 900, updated_at: 1000, budget_usd: 0.5, spent_usd: 0 }, members: [], board: [], messages: [] };

describe("swarm run poll", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    rn.state = "active";
    api.run.mockReset().mockResolvedValue(snap);
    api.snapshots.mockReset().mockResolvedValue([snap]);
  });
  afterEach(() => { swarmOpen(null, false); vi.useRealTimers(); });

  async function openWithLiveRun(id: string) {
    swarmOpen(id, true);
    await vi.advanceTimersByTimeAsync(0); // the snapshot lands, the poll starts
  }

  it("polls a live run while the chat is open and stops once the chat closes", async () => {
    await openWithLiveRun("s1");
    await vi.advanceTimersByTimeAsync(5100);
    expect(api.run).toHaveBeenCalledWith(RUN);
    swarmClose("s1");
    api.run.mockClear();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(api.run).not.toHaveBeenCalled();
  });

  it("closing another chat leaves the open one alone", async () => {
    await openWithLiveRun("s1");
    swarmClose("s2");
    await vi.advanceTimersByTimeAsync(5100);
    expect(api.run).toHaveBeenCalled();
  });

  it("skips ticks in the background and catches up when the app comes back", async () => {
    await openWithLiveRun("s1");
    rn.state = "background";
    await vi.advanceTimersByTimeAsync(30_000);
    expect(api.run).not.toHaveBeenCalled();
    rn.state = "active";
    rn.subs.forEach((cb) => cb("active"));
    await vi.advanceTimersByTimeAsync(500);
    expect(api.run).toHaveBeenCalledWith(RUN);
  });

  it("S11: a helper that finishes right after the turn ends is read again, so the tray never keeps it 'Working'", async () => {
    // At the turn's end the run (already over) still lists the helper as working; 2 s later it is done.
    const member = (status: string) => ({ id: "m1", run_id: RUN, name: "notes", status, depth: 1, created_at: 900, updated_at: 1000 });
    const over = { ...snap, run: { ...snap.run, status: "done", updated_at: 1100 } };
    api.snapshots.mockResolvedValue([{ ...over, members: [member("running")] }]);
    swarmOpen("s9", true);
    await vi.advanceTimersByTimeAsync(0);
    let calls = 0;
    api.run.mockImplementation(async () => (++calls === 1 ? { ...over, members: [member("running")] } : { ...over, run: { ...over.run, updated_at: 1200 }, members: [member("done")] }));
    swarmRefresh();
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls).toBeGreaterThanOrEqual(2);   // the 3 s re-read
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(3);                      // and the 10 s one; nothing after (the run is over, no poll)
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(3);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountEvents, applySwarmEvent, emptySwarm } from "@hermes/client";
import { goalTitle, helperLoadState, resultText, deviceOs, orphanRuns, swarmIndex, SwarmStore, withRuns } from "./swarm-ui";
import type { UiMessage } from "./chat";

const call = (id: string, name: string, startedAt: number) => ({ id, name, args: null, preview: null, status: "done" as const, startedAt, endedAt: startedAt, textOffset: 0 });
const turn = (id: string, tools: ReturnType<typeof call>[]): UiMessage => ({ id, role: "assistant", content: "", tools, status: "done", startedAt: tools[0]?.startedAt });

describe("swarm ui", () => {
  it("puts the run card in place of the turn's first delegate_task call and hides the others", () => {
    let s = emptySwarm();
    s = applySwarmEvent(s, "swarm.run", { run_id: "run_abcdefabcdef", title: "T", status: "running", budget_usd: 1, spent_usd: 0, members_count: 2, created_at: 101 });
    s = applySwarmEvent(s, "subagent.start", { run_id: "run_abcdefabcdef", member_id: "a", goal: "A" });
    const m = turn("m1", [call("t0", "web_search", 99_000), call("t1", "delegate_task", 100_000), call("t2", "delegate_task", 100_100)]);
    const idx = swarmIndex([m], Object.values(s.runs));
    expect(idx.byCall.get("t1")).toBe("run_abcdefabcdef");
    expect([...idx.hidden]).toEqual(["t2"]);
    const parts = withRuns([{ kind: "tools", calls: m.tools, key: "g" }], idx, (p) => p.calls, (p, calls, key) => ({ ...p, calls, key }));
    expect(parts.map((p) => p.kind)).toEqual(["tools", "run"]);
    expect(orphanRuns(idx, Object.values(s.runs))).toEqual([]);
  });

  it("knows the device OS from the paired node, else from its name", () => {
    const nodes = [{ id: "n1", name: "Studio", os: "darwin", online: true, last_seen: null, caps: [] }];
    expect(deviceOs("Studio", nodes)).toBe("macos");
    expect(deviceOs("Alex's Mac", null)).toBe("macos");
    expect(deviceOs("Windows PC", null)).toBe("windows");
    expect(deviceOs(null, null)).toBe("cloud");
  });

  it("store: ignores other chats, toasts fresh notices only, fetches a new run's snapshot", async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => ({ run: { id: "run_abcdefabcdef", root_session_id: "s1", title: "Loaded", status: "running", created_at: 1, updated_at: 1, budget_usd: 1, spent_usd: 0 }, members: [], board: [], messages: [] }));
    const store = new SwarmStore({ swarm: { run, snapshots: async () => [] } } as never);
    const notices: string[] = [];
    store.onNotice = (n) => notices.push(n.text);
    store.open("s1", false);
    store.apply("s2", "swarm.run", { run_id: "run_abcdefabcdef", status: "running" });
    expect(Object.keys(store.getState().runs)).toEqual([]);
    store.apply("s1", "subagent.start", { run_id: "run_abcdefabcdef", member_id: "a", goal: "A" });
    store.apply("s1", "swarm.notice", { run_id: "run_abcdefabcdef", level: "warn", text: "old", at: 1 });
    store.apply("s1", "swarm.notice", { run_id: "run_abcdefabcdef", level: "warn", text: "new" });
    expect(notices).toEqual(["new"]);
    await vi.advanceTimersByTimeAsync(1500);
    expect(run).toHaveBeenCalledTimes(1);
    expect(store.getState().runs.run_abcdefabcdef!.title).toBe("Loaded");
    vi.useRealTimers();
  });

  it("store: dispose stops the quiet-run poll and pending snapshot timers; a slow fetch is not stacked", async () => {
    vi.useFakeTimers();
    const snap = { run: { id: "run_abcdefabcdef", root_session_id: "s1", title: "T", status: "running", created_at: 1, updated_at: 1, budget_usd: 1, spent_usd: 0 }, members: [], board: [], messages: [] };
    let release: (() => void) | null = null;
    const run = vi.fn(() => new Promise((res) => { release = () => res(snap); }));
    const store = new SwarmStore({ swarm: { run, snapshots: async () => [] } } as never);
    store.open("s1", false);
    store.apply("s1", "swarm.run", { run_id: "run_abcdefabcdef", status: "running" });
    // The new-run snapshot fires at 1.2 s and never resolves: later poll ticks skip the run instead of stacking GETs.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(run).toHaveBeenCalledTimes(1);
    release!();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(run).toHaveBeenCalledTimes(2);
    store.dispose();
    run.mockClear();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(run).toHaveBeenCalledTimes(0);
    vi.useRealTimers();
  });
});

describe("helper asks and the account feed (§14)", () => {
  const RUN = "run_abcdefabcdef";
  const snap = (approvals: unknown[] = []) => ({ run: { id: RUN, root_session_id: "s1", title: "T", status: "running", created_at: 1, updated_at: 1, budget_usd: 1, spent_usd: 0 }, members: [], board: [], messages: [], approvals });
  const ask = { request_id: "req1", command: "rm -rf x", swarm: { run_id: RUN, member_id: "a", goal: "A", path: [{ member_id: "a", goal: "A" }] } };

  it("folds a helper approval.request into the run and confirms it with a snapshot after the race window", async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => snap([]));
    const store = new SwarmStore({ swarm: { run, snapshots: async () => [] } } as never);
    store.open("s1", false);
    store.apply("s1", "subagent.start", { run_id: RUN, member_id: "a", goal: "A" });
    store.apply("s1", "approval.request", ask);
    expect(store.getState().runs[RUN]!.approvals.map((a) => a.request_id)).toEqual(["req1"]);
    // The root turn's own ask (no swarm{}) is not the store's.
    const before = store.getState();
    store.apply("s1", "approval.request", { request_id: "own", command: "ls" });
    expect(store.getState()).toBe(before);
    await vi.advanceTimersByTimeAsync(4000);
    // The snapshot no longer lists it (answered elsewhere): resolved, gone from the list.
    expect(store.getState().runs[RUN]!.approvals).toEqual([]);
    expect(store.getState().runs[RUN]!.resolved.req1!.state).toBe("elsewhere");
    store.dispose();
    vi.useRealTimers();
  });

  it("account swarm.ask / swarm.ask.done for this chat only", () => {
    const store = new SwarmStore({ swarm: { run: async () => snap([]), snapshots: async () => [] } } as never);
    store.open("s1", false);
    store.applyAsk("s2", { session_id: "s2", request_id: "x", kind: "approval", swarm_run_id: RUN, member_id: "a", path: [], at: 1 });
    expect(store.getState().runs[RUN]).toBeUndefined();
    store.applyAsk("s1", { session_id: "s1", request_id: "x", kind: "approval", swarm_run_id: RUN, member_id: "a", path: [{ member_id: "a", goal: "A" }], at: 1 });
    expect(store.getState().runs[RUN]!.approvals).toHaveLength(1);
    store.applyAskDone("s1", { requestId: "x", outcome: "denied", choice: "deny", via: "phone" });
    expect(store.getState().runs[RUN]!.resolved.x).toMatchObject({ state: "denied", via: "phone" });
    store.dispose();
  });

  it("no quiet-run poll once the account feed delivered (one safety read a minute); every 30 s while the socket is down", async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => snap([]));
    const store = new SwarmStore({ swarm: { run, snapshots: async () => [] } } as never);
    store.open("s1", false);
    store.apply("s1", "swarm.run", { run_id: RUN, status: "running" }, Date.now(), "account");
    expect(store.feedLive).toBe(true);
    await vi.advanceTimersByTimeAsync(50_000);
    expect(run).toHaveBeenCalledTimes(1);   // only the new-run snapshot
    await vi.advanceTimersByTimeAsync(15_000);
    expect(run).toHaveBeenCalledTimes(2);   // the safety read (a dropped edge frame is never lost for long)
    run.mockClear();
    store.setSocket(false);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(run.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(run.mock.calls.length).toBeLessThanOrEqual(3);
    run.mockClear();
    store.setSocket(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(1);   // one re-read when it comes back
    await vi.advanceTimersByTimeAsync(50_000);
    expect(run).toHaveBeenCalledTimes(1);
    store.dispose();
    vi.useRealTimers();
  });
});

describe("plain-language helper text (QA-046)", () => {
  it("shortens a raw instruction to a title", () => {
    expect(goalTitle("Run the terminal command `sleep 75` (foreground, timeout 120). Then report.")).toBe("Run the terminal command sleep 75 (foreground, timeout 120)");
    expect(goalTitle("Call ask_user with the question A very long question that keeps going on and on and on forever and ever")).toMatch(/…$/);
    expect(goalTitle("Research X\nlong details")).toBe("Research X");
    expect(goalTitle("")).toBe("");
    // Plain text, not inline markdown (QA #38): a literal asterisk stays; real emphasis and headings lose their marks.
    expect(goalTitle("Compute 17*23 and check it")).toBe("Compute 17*23 and check it");
    expect(goalTitle("## Find **the best** flight for snake_case_id")).toBe("Find the best flight for snake_case_id");
  });
  it("shows the summary of a JSON result envelope", () => {
    expect(resultText('{"status":"done","summary":"RED","findings":[]}')).toBe("RED");
    expect(resultText("plain text")).toBe("plain text");
    expect(resultText('{"status":"done"}')).toBe("");
  });
});

describe("store review fixes", () => {
  const RUN = "run_abcdefabcdef";
  const snap = (approvals: unknown[] = []) => ({ run: { id: RUN, root_session_id: "s1", title: "T", status: "running", created_at: 1, updated_at: 1, budget_usd: 1, spent_usd: 0 }, members: [], board: [], messages: [], approvals });
  it("a new chat (no session yet) never adopts another chat's account frames; its own first stream event does", () => {
    const store = new SwarmStore({ swarm: { run: async () => snap([]), snapshots: async () => [] } } as never);
    store.open(null, false);
    store.apply("other", "swarm.run", { run_id: RUN, status: "running" }, Date.now(), "account");
    expect(store.session).toBeNull();
    expect(Object.keys(store.getState().runs)).toEqual([]);
    store.apply("mine", "swarm.run", { run_id: RUN, status: "running" }, Date.now(), "stream");
    expect(store.session).toBe("mine");
    store.dispose();
  });
  it("an ask settled here is not re-opened by an older GET asks reply; a GET asks seed does not prove the feed", () => {
    const store = new SwarmStore({ swarm: { run: async () => snap([]), snapshots: async () => [] } } as never);
    store.open("s1", false);
    const ask = { session_id: "s1", request_id: "rq1", kind: "approval", swarm_run_id: RUN, member_id: "m1", path: [], command: "ls", description: "list", at: 1 } as never;
    store.applyAsk("s1", ask);
    expect(store.feedLive).toBe(false);
    store.applyAskDone("s1", { requestId: "rq1", outcome: "allowed" });
    store.applyAsk("s1", ask);
    expect(store.getState().runs[RUN]!.approvals).toEqual([]);
    store.dispose();
  });
  it("a socket closed for good starts no fallback reads; one that opens again resumes them", async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => snap([]));
    const store = new SwarmStore({ swarm: { run, snapshots: async () => [] } } as never);
    store.open("s1", false);
    store.apply("s1", "swarm.run", { run_id: RUN, status: "running" }, Date.now(), "stream");
    await vi.advanceTimersByTimeAsync(2000);
    run.mockClear();
    store.setSocket(false, true);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(run).not.toHaveBeenCalled();
    store.setSocket(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(1);   // the re-read on reopen
    store.dispose();
    vi.useRealTimers();
  });
});

describe("contractReply", () => {
  it("shows a contract envelope's summary with its line breaks; leaves other text alone", async () => {
    const { contractReply } = await import("./swarm-ui");
    expect(contractReply('{"status":"done","summary":"All 15 pass.\\n\\nNo flakes."}')).toBe("All 15 pass.\n\nNo flakes.");
    expect(contractReply('```json\n{"status":"failed","error":"No access"}\n```')).toBe("No access");
    expect(contractReply('{"a":1}')).toBe('{"a":1}');
    expect(contractReply("Plain words")).toBe("Plain words");
  });
});

describe("liveReply", () => {
  it("shows only the summary so far while a contract reply streams", async () => {
    const { liveReply } = await import("./swarm-ui");
    expect(liveReply('{"status":"done","summ')).toBe("");
    expect(liveReply('{"status":"done","summary":"Following your note, I re')).toBe("Following your note, I re");
    expect(liveReply('{"status":"done","summary":"Line one\\nLine \\"two\\')).toBe('Line one\nLine "two');
    expect(liveReply('{"status":"done","summary":"All done."}')).toBe("All done.");
    expect(liveReply("Plain words as they come")).toBe("Plain words as they come");
    expect(liveReply('{"files": 3} is what I found')).toBe('{"files": 3} is what I found');
  });
});

describe("idle and hibernate: passive snapshot reads (§14.2, review findings 13, 16, 30)", () => {
  const RUN = "run_abcdefabcdef";
  const RUN2 = "run_bbbbbbbbbbbb";
  const snapOf = (id: string, status = "running", session = "s1") => ({ run: { id, root_session_id: session, title: "T", status, created_at: 1, updated_at: 1, budget_usd: 1, spent_usd: 0 }, members: [], board: [], messages: [], approvals: [] });
  const asleepErr = () => Object.assign(new Error("asleep"), { status: 503, code: "asleep" });
  /** A recording client: every `run` call with its options; `asleep` makes no-wake reads fail like the edge does. */
  const recording = (opts: { events?: AccountEvents; status?: (id: string) => string; session?: string } = {}) => {
    const st = { asleep: false };
    const calls: Array<{ id: string; noWake: boolean }> = [];
    const run = vi.fn(async (id: string, o?: { noWake?: boolean }) => {
      calls.push({ id, noWake: !!o?.noWake });
      if (st.asleep && o?.noWake) throw asleepErr();
      return snapOf(id, opts.status?.(id) ?? "running", opts.session ?? "s1");
    });
    const client = { swarm: { run, snapshots: async () => [] }, events: opts.events ?? null };
    return { client: client as never, run, calls, st };
  };
  const setVisibility = (v: "visible" | "hidden") => { (globalThis as { document?: unknown }).document = { visibilityState: v }; };
  afterEach(() => { delete (globalThis as { document?: unknown }).document; vi.useRealTimers(); });

  it("a parked quiet run on an open socket is never polled every 5 s; every passive read carries no-wake", async () => {
    vi.useFakeTimers();
    const events = new AccountEvents();
    const { client, calls } = recording({ events });
    const store = new SwarmStore(client);
    store.open("s1", false);
    // The run arrived on the chat stream (no account frame yet): before, this alone started GETs every 5 s.
    store.apply("s1", "swarm.run", { run_id: RUN, status: "running" });
    expect(store.feedLive).toBe(true);
    await vi.advanceTimersByTimeAsync(55_000);
    expect(calls).toEqual([{ id: RUN, noWake: true }]);   // only the new-run snapshot
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toHaveLength(2);                         // the 60 s safety read
    expect(calls.every((c) => c.noWake)).toBe(true);
    store.dispose();
  });

  it("an asleep answer is swallowed, nothing is read while the instance sleeps, and reads resume when it runs", async () => {
    vi.useFakeTimers();
    const events = new AccountEvents();
    const { client, calls, st } = recording({ events });
    const store = new SwarmStore(client);
    store.open("s1", false);
    store.apply("s1", "swarm.run", { run_id: RUN, status: "running" });
    st.asleep = true;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(calls).toEqual([{ id: RUN, noWake: true }]);   // answered asleep: no throw, nothing woken
    events.instanceUpdated({ status: "asleep" });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(calls).toHaveLength(1);                         // no safety reads while it sleeps
    st.asleep = false;
    events.instanceUpdated({ status: "running" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toEqual([{ id: RUN, noWake: true }, { id: RUN, noWake: true }]);   // read again, still no-wake
    expect(store.getState().runs[RUN]!.loaded).toBe(true);
    store.dispose();
    expect(events.listenerCount()).toBe(0);
  });

  it("the socket down: a 30 s re-read, no-wake; a person's action (reload) may wake", async () => {
    vi.useFakeTimers();
    const { client, calls } = recording({ events: new AccountEvents() });
    const store = new SwarmStore(client);
    store.open("s1", false);
    store.apply("s1", "swarm.run", { run_id: RUN, status: "running" });
    await vi.advanceTimersByTimeAsync(2_000);
    store.setSocket(false);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls.every((c) => c.noWake)).toBe(true);
    calls.length = 0;
    store.reload(RUN);
    await vi.advanceTimersByTimeAsync(400);
    expect(calls).toEqual([{ id: RUN, noWake: false }]);
    store.dispose();
  });

  it("refresh re-reads only runs that may have changed, never a run already read as ended, never on a hidden page", async () => {
    vi.useFakeTimers();
    const status: Record<string, string> = { [RUN]: "running", [RUN2]: "done" };
    const { client, calls } = recording({ events: new AccountEvents(), status: (id) => status[id]! });
    const store = new SwarmStore(client);
    store.open("s1", false);
    store.apply("s1", "swarm.run", { run_id: RUN, status: "running" });
    store.apply("s1", "swarm.run", { run_id: RUN2, status: "done" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(calls.map((c) => c.id).sort()).toEqual([RUN, RUN2].sort());   // first snapshots (RUN2's says it ended)
    calls.length = 0;
    // A socket reopen: only the run still going, no-wake.
    store.setSocket(false);
    store.setSocket(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toEqual([{ id: RUN, noWake: true }]);
    calls.length = 0;
    // A hidden page reads nothing.
    setVisibility("hidden");
    store.refresh();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toEqual([]);
    setVisibility("visible");
    // waiting_for_approval: only runs with an open ask (the root turn's own approvals read nothing).
    store.refresh("asks");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toEqual([]);
    store.applyAsk("s1", { session_id: "s1", request_id: "rq", kind: "approval", swarm_run_id: RUN, member_id: "a", path: [{ member_id: "a", goal: "A" }], at: 1 } as never);
    store.refresh("asks");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toEqual([{ id: RUN, noWake: true }]);
    store.dispose();
  });

  it("a turn end still reads a run that ended unseen once (its final costs), then never again", async () => {
    vi.useFakeTimers();
    let status = "running";
    const { client, calls } = recording({ events: new AccountEvents(), status: () => status });
    const store = new SwarmStore(client);
    store.open("s1", false);
    store.apply("s1", "swarm.run", { run_id: RUN, status: "running" });
    await vi.advanceTimersByTimeAsync(2_000);
    status = "done";
    store.apply("s1", "swarm.run", { run_id: RUN, status: "done" });
    calls.length = 0;
    store.refresh();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toEqual([{ id: RUN, noWake: true }]);
    store.refresh();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(1);
    store.dispose();
  });

  it("a focused helper whose run is not loaded is read now (waking: the person opened it); another chat's run is dropped", async () => {
    const { client, calls } = recording();
    const store = new SwarmStore(client);
    store.open("s1", false);
    const a = store.ensure(RUN);
    expect(store.ensure(RUN)).toBe(a);   // one read, however many renders ask
    await a;
    expect(calls).toEqual([{ id: RUN, noWake: false }]);
    expect(store.getState().runs[RUN]!.loaded).toBe(true);
    await store.ensure(RUN);             // loaded: no second read
    expect(calls).toHaveLength(1);

    const other = recording({ session: "s2" });
    const s2 = new SwarmStore(other.client);
    s2.open("s1", false);
    await s2.ensure(RUN);
    expect(s2.getState().runs[RUN]).toBeUndefined();
    store.dispose(); s2.dispose();
  });

  it("helper chat composer: loading until the run is read, gone for a bad key or a read run without it", () => {
    const k = { runId: RUN, memberId: "m1" };
    let s = emptySwarm();
    expect(helperLoadState(k, s.runs[RUN])).toBe("loading");
    s = applySwarmEvent(s, "swarm.run", { run_id: RUN, status: "running" });
    expect(helperLoadState(k, s.runs[RUN])).toBe("loading");    // known from an event, not read yet
    expect(helperLoadState(null, undefined)).toBe("gone");
    expect(helperLoadState(k, { ...s.runs[RUN]!, loaded: true })).toBe("gone");
  });
});

describe("reopen: helpers tray comes from saved history", () => {
  const snap = { run: { id: "run_abcdefabcdef", root_session_id: "s1", title: "Code", status: "done", created_at: 1, updated_at: 2, budget_usd: 1, spent_usd: 0 }, members: [{ id: "coder:claude-code-1", run_id: "run_abcdefabcdef", kind: "subagent", parent_id: null, goal: "fix", status: "done" }], board: [], messages: [] };
  it("code_delegate starts helpers; a plain chat reads passively (no wake)", async () => {
    const { startsHelpers } = await import("./swarm-ui");
    expect(startsHelpers("code_delegate")).toBe(true);
    expect(startsHelpers("delegate_task")).toBe(true);
    expect(startsHelpers("web_search")).toBe(false);
    const snapshots = vi.fn(async () => [snap]);
    const store = new SwarmStore({ swarm: { run: vi.fn(), snapshots } } as never);
    store.open("s1", false, true);
    await Promise.resolve(); await Promise.resolve();
    expect(snapshots).toHaveBeenCalledWith("s1", { noWake: true });
    expect(Object.keys(store.getState().runs)).toEqual(["run_abcdefabcdef"]);
    store.open("s1", true);   // a later wake read still happens
    expect(snapshots).toHaveBeenLastCalledWith("s1", undefined);
  });
});

import { describe, expect, it } from "vitest";
import type { SwarmRunSnapshot } from "@hermes/protocol";
import {
  applySwarmAsk, applySwarmAskDone, applySwarmEvent, emptySwarm, findApproval, isSwarmApprovalEvent, joinRuns, LIVE_ASK_GRACE_MS, LIVE_LATE_MS, mergeSnapshot, placeLive, resolvedAsk,
  type SwarmState,
} from "./swarm";
import { allNeeds, buildTree, EARLIER_KEY, flattenTree, memberKey, needsPathKeys, parseMemberKey, ROOT_KEY, treeKey, treePath } from "./swarm-tree";

const R = "run_aaaaaaaaaaaa";
const R2 = "run_bbbbbbbbbbbb";
type Ev = [string, Record<string, unknown>];
const fold = (events: Ev[], s: SwarmState = emptySwarm(), t0 = 1_000_000) =>
  events.reduce((acc, [type, raw], i) => applySwarmEvent(acc, type, raw, t0 + i * 1000), s);
const start = (id: string, goal: string, extra: Record<string, unknown> = {}, run = R): Ev =>
  ["subagent.start", { swarm_run_id: run, member_id: id, goal, depth: 1, ...extra }];
const idle = { status: "idle" as const, activity: null };

/** A 3-level tree: A (B (C)), D; plus a helper approval asked by C. */
function deep(): SwarmState {
  return fold([
    ["swarm.run", { swarm_run_id: R, status: "running", title: "Plan the trip" }],
    start("A", "Research flights. Then more."), start("D", "Book a hotel"),
    start("B", "Check prices", { parent_id: "A", depth: 2 }),
    start("C", "Open the airline site", { parent_id: "B", depth: 3, node: "Alex's Mac" }),
    ["subagent.tool", { swarm_run_id: R, member_id: "C", tool_name: "web_search", args: { query: "cheap flights" }, tool_call_id: "c1" }],
    ["approval.request", {
      run_id: "r_chatturn", request_id: "req1", command: "rm -rf /tmp/x", description: "Helper “Open the airline site” on Alex's Mac: recursive delete",
      execution_generation: 3, sensitive: true,
      swarm: { run_id: R, member_id: "C", goal: "Open the airline site", node: "Alex's Mac", depth: 3, parent_id: "B",
        path: [{ member_id: "A", goal: "Research flights" }, { member_id: "B", goal: "Check prices" }, { member_id: "C", goal: "Open the airline site", node: "Alex's Mac" }] },
    }],
  ]);
}

describe("member keys", () => {
  it("round-trips and splits on the first colon", () => {
    expect(parseMemberKey(memberKey(R, "session:abc"))).toEqual({ runId: R, memberId: "session:abc" });
    expect(parseMemberKey(ROOT_KEY)).toBeNull();
    expect(parseMemberKey(":x")).toBeNull();
    expect(parseMemberKey("run_x:")).toBeNull();
  });
});

describe("helper asks in the store (§14.1)", () => {
  it("folds a helper approval.request into its run with path, chat run and generation", () => {
    const s = deep();
    const f = findApproval(s, "req1")!;
    expect(f.runId).toBe(R);
    expect(f.approval).toMatchObject({ member_id: "C", chat_run_id: "r_chatturn", generation: 3, sensitive: true, description: "recursive delete", live: true });
    expect(f.approval.path!.map((p) => p.member_id)).toEqual(["A", "B", "C"]);
    expect(isSwarmApprovalEvent("approval.request")).toBe(true);
    expect(isSwarmApprovalEvent("subagent.start")).toBe(false);
  });

  it("ignores the root turn's own approvals (no swarm{})", () => {
    const s = fold([["approval.request", { run_id: "r1", request_id: "own", command: "ls" }]]);
    expect(Object.keys(s.runs)).toEqual([]);
  });

  it("approval.responded settles it everywhere and a late replay never brings it back", () => {
    let s = deep();
    s = applySwarmEvent(s, "approval.responded", { request_id: "req1", choice: "deny", via: "web", swarm: { run_id: R, member_id: "C" } });
    expect(s.runs[R]!.approvals).toEqual([]);
    expect(resolvedAsk(s, "req1")).toMatchObject({ state: "denied", choice: "deny", via: "web" });
    // The journal replays the request after the answer: still closed.
    s = applySwarmEvent(s, "approval.request", { request_id: "req1", swarm: { run_id: R, member_id: "C" } });
    expect(s.runs[R]!.approvals).toEqual([]);
  });

  it("approval.expired settles it as expired", () => {
    const s = applySwarmEvent(deep(), "approval.expired", { request_id: "req1" });
    expect(resolvedAsk(s, "req1")!.state).toBe("expired");
  });

  it("a snapshot without the ask: kept while younger than the grace, then 'elsewhere'", () => {
    const s = deep();
    const snap = (approvals: unknown[]): SwarmRunSnapshot => ({ run: { id: R, status: "running" } as never, members: [], board: [], messages: [], approvals: approvals as never });
    const t = findApproval(s, "req1")!.approval.at!;
    const realNow = Date.now;
    try {
      Date.now = () => t + 1000;
      expect(findApproval(mergeSnapshot(s, snap([])), "req1")).not.toBeNull();
      Date.now = () => t + LIVE_ASK_GRACE_MS + 1;
      const gone = mergeSnapshot(s, snap([]));
      expect(findApproval(gone, "req1")).toBeNull();
      expect(resolvedAsk(gone, "req1")!.state).toBe("elsewhere");
      // A stale list (slow gateway) never drops what is known.
      const stale = mergeSnapshot(s, snap([{ request_id: "other", member_id: "D", stale: true }]));
      expect(stale.runs[R]!.approvals.map((a) => a.request_id).sort()).toEqual(["other", "req1"]);
      // It comes back in a later snapshot (it was still open after all): reopened.
      const back = mergeSnapshot(gone, snap([{ request_id: "req1", member_id: "C" }]));
      expect(findApproval(back, "req1")).not.toBeNull();
    } finally { Date.now = realNow; }
  });

  it("an explicit timer_ends_at null clears the stored end (no clock counts now); a row without the field keeps it", () => {
    const snap = (row: Record<string, unknown>): SwarmRunSnapshot => ({ run: { id: R, status: "running" } as never, members: [], board: [], messages: [], approvals: [{ request_id: "req1", member_id: "C", ...row }] as never });
    let s = mergeSnapshot(deep(), snap({ timer_ends_at: 1_700_000_020 }));
    expect(findApproval(s, "req1")!.approval.timer_ends_at).toBe(1_700_000_020);
    s = mergeSnapshot(s, snap({}));
    expect(findApproval(s, "req1")!.approval.timer_ends_at).toBe(1_700_000_020);
    s = mergeSnapshot(s, snap({ timer_ends_at: null }));
    expect(findApproval(s, "req1")!.approval.timer_ends_at).toBeNull();
    s = applySwarmAsk(mergeSnapshot(s, snap({ timer_ends_at: 1_700_000_040 })), { session_id: "s", request_id: "req1", kind: "approval", swarm_run_id: R, member_id: "C", path: [], at: 1, timer_ends_at: null });
    expect(findApproval(s, "req1")!.approval.timer_ends_at).toBeNull();
  });

  it("a swarm.ask copy keeps what the gateway offers (choices), so a once/deny ask never offers “Allow for this chat”", () => {
    const s = applySwarmAsk(emptySwarm(), {
      session_id: "s1", request_id: "q7", kind: "approval", swarm_run_id: R2, member_id: "X2", command: "mcp call", choices: ["once", "deny"], generation: 4, pattern_key: "mcp:x",
      path: [{ member_id: "X2", goal: "Use the tool" }], at: 1_700_000_000,
    });
    expect(findApproval(s, "q7")!.approval).toMatchObject({ choices: ["once", "deny"], generation: 4, pattern_key: "mcp:x" });
  });

  it("a snapshot keeps the live payload fields its rows lack", () => {
    const s = mergeSnapshot(deep(), { run: { id: R, status: "running" } as never, members: [], board: [], messages: [], approvals: [{ request_id: "req1", member_id: "C" }] });
    expect(findApproval(s, "req1")!.approval).toMatchObject({ chat_run_id: "r_chatturn", generation: 3 });
  });

  it("account swarm.ask seeds an unknown asker from its path; swarm.ask.done settles it", () => {
    let s = applySwarmAsk(emptySwarm(), {
      session_id: "s1", request_id: "q9", kind: "approval", swarm_run_id: R2, member_id: "X2", command: "deploy",
      path: [{ member_id: "X1", goal: "Ship it" }, { member_id: "X2", goal: "Run the deploy" }], at: 1_700_000_000, timer_ends_at: 1_700_000_030,
    });
    expect(s.runs[R2]!.members.X2).toMatchObject({ goal: "Run the deploy", parentId: "X1", status: "waiting" });
    expect(findApproval(s, "q9")!.approval.timer_ends_at).toBe(1_700_000_030);
    s = applySwarmAskDone(s, { requestId: "q9", outcome: "allowed", choice: "once", via: "phone" });
    expect(findApproval(s, "q9")).toBeNull();
    expect(resolvedAsk(s, "q9")).toMatchObject({ state: "allowed", via: "phone" });
  });

  it("account swarm.ask for a question adds the question; done marks it read", () => {
    let s = fold([start("A", "Research")]);
    s = applySwarmAsk(s, { session_id: "s", request_id: "msg:41", kind: "question", swarm_run_id: R, member_id: "A", message_id: 41, description: "Which dates?", options: ["May", "June"], path: [{ member_id: "A", goal: "Research" }], at: 10 });
    expect(allNeeds(s)).toMatchObject([{ kind: "question", messageId: 41, key: memberKey(R, "A") }]);
    s = applySwarmAskDone(s, { requestId: "msg:41", outcome: "answered" });
    expect(allNeeds(s)).toEqual([]);
  });
});

describe("live helper feed (§14.3)", () => {
  it("pairs tool_done with its start by tool_call_id, tolerates a missed start and replays", () => {
    let s = fold([start("A", "Research"), ["subagent.tool", { swarm_run_id: R, member_id: "A", tool_name: "web_search", args: { query: "x" }, tool_call_id: "t1" }]]);
    s = applySwarmEvent(s, "subagent.tool_done", { swarm_run_id: R, member_id: "A", tool_name: "web_search", tool_call_id: "t1", preview: "3 results", duration_ms: 420 });
    const again = applySwarmEvent(s, "subagent.tool_done", { swarm_run_id: R, member_id: "A", tool_name: "web_search", tool_call_id: "t1", preview: "3 results" });
    expect(again).toBe(s);
    expect(s.runs[R]!.members.A!.steps[0]).toMatchObject({ callId: "t1", done: true, isError: false, result: "3 results", durationMs: 420 });
    s = applySwarmEvent(s, "subagent.tool_done", { swarm_run_id: R, member_id: "A", tool_name: "read_file", tool_call_id: "t2", is_error: true, preview: "ENOENT" });
    expect(s.runs[R]!.members.A!.steps[1]).toMatchObject({ callId: "t2", done: true, isError: true });
    // The same call id again as a start is not a second step.
    s = applySwarmEvent(s, "subagent.tool", { swarm_run_id: R, member_id: "A", tool_name: "web_search", args: { query: "x" }, tool_call_id: "t1" });
    expect(s.runs[R]!.members.A!.steps).toHaveLength(2);
  });

  it("subagent.text streams into liveText; a tool or the end clears it", () => {
    let s = fold([start("A", "Write")]);
    s = applySwarmEvent(s, "subagent.text", { swarm_run_id: R, member_id: "A", delta: "Hello " });
    s = applySwarmEvent(s, "subagent.text", { swarm_run_id: R, member_id: "A", delta: "world" });
    expect(s.runs[R]!.members.A!.liveText).toBe("Hello world");
    s = applySwarmEvent(s, "subagent.tool", { swarm_run_id: R, member_id: "A", tool_name: "web_search", args: {}, tool_call_id: "z" });
    expect(s.runs[R]!.members.A!.liveText).toBe("");
    s = applySwarmEvent(s, "subagent.text", { swarm_run_id: R, member_id: "A", delta: "more" });
    s = applySwarmEvent(s, "subagent.complete", { swarm_run_id: R, member_id: "A", status: "completed" });
    expect(s.runs[R]!.members.A!.liveText).toBe("");
    expect(applySwarmEvent(s, "subagent.text", { swarm_run_id: R, member_id: "A", delta: "late" })).toBe(s);
  });

  describe("subagent.text by position (gen / at, §14.3)", () => {
    const G = 1_763_500_000_000;
    const text = (delta: string, gen: number, at: number, extra: Record<string, unknown> = {}): Ev => ["subagent.text", { swarm_run_id: R, member_id: "A", delta, seq: 1, gen, at, ...extra }];
    const tool = (id: string): Ev => ["subagent.tool", { swarm_run_id: R, member_id: "A", tool_name: "web_search", args: { q: id }, tool_call_id: id }];
    const a = (s: SwarmState) => s.runs[R]!.members.A!;

    it("same generation: appends only the chars it does not have (a repeat or an overlap is never doubled)", () => {
      const s = fold([start("A", "Write"), text("Hello ", G, 0), text("world", G, 6), text("Hello world", G, 0), text("ld, how", G, 9), text(" are", G, 16)]);
      expect(a(s).liveText).toBe("Hello world, how are");
      expect(a(s).livePos).toEqual({ gen: G, start: 0, tail: null, closed: null, closedAt: 0, gaps: 0 });
      // A delta it already has changes nothing (the same state object).
      expect(applySwarmEvent(s, "subagent.text", text("world", G, 6)[1])).toBe(s);
    });

    it("an older generation is dropped (that text is persisted, in the transcript)", () => {
      const s = fold([start("A", "Write"), text("Second turn", G + 5, 0)]);
      expect(applySwarmEvent(s, "subagent.text", text("first turn, late", G, 0)[1])).toBe(s);
      expect(a(s).liveText).toBe("Second turn");
    });

    it("a newer generation starts over from its first chars; the old one is closed (its late deltas drop)", () => {
      let s = fold([start("A", "Write"), text("Let me check", G, 0), text("Found it", G + 9, 0)]);
      expect(a(s).liveText).toBe("Found it");
      expect(a(s).livePos).toMatchObject({ gen: G + 9, start: 0, closed: G, gaps: 0 });
      s = fold([text(" the docs", G, 12)], s);
      expect(a(s).liveText).toBe("Found it");
    });

    it("a newer generation whose start never came starts at its position and asks for a re-read", () => {
      const s = fold([start("A", "Write"), text("Hello", G, 0), text("rest of it", G + 1, 40)]);
      expect(a(s).liveText).toBe("rest of it");
      expect(a(s).livePos).toMatchObject({ gen: G + 1, start: 40, tail: null, gaps: 1 });
    });

    it("a gap (at past the end): what is contiguous stays, the rest goes to the tail, and a re-read is asked once", () => {
      let s = fold([start("A", "Write"), text("Hello ", G, 0), text("how are", G, 13), text(" you", G, 20)]);
      expect(a(s).liveText).toBe("Hello ");
      expect(a(s).livePos).toEqual({ gen: G, start: 0, tail: { at: 13, text: "how are you" }, closed: null, closedAt: 0, gaps: 1 });
      // The missing chars arrive (the watch's ring): the runs join, nothing doubled.
      s = fold([text("world, how", G, 6)], s);
      expect(a(s).liveText).toBe("Hello world, how are you");
      expect(a(s).livePos).toMatchObject({ tail: null, gaps: 1 });
    });

    it("dropped asks for a re-read even when the delta itself fits", () => {
      const s = fold([start("A", "Write"), text("Hello ", G, 0), text("world", G, 6, { dropped: true })]);
      expect(a(s).liveText).toBe("Hello world");
      expect(a(s).livePos!.gaps).toBe(1);
    });

    it("a tool call ends the text (as today) and closes its generation: a late delta of it is dropped", () => {
      const T = 5_000_000;
      let s = fold([start("A", "Write"), text("Let me ", G, 0)]);
      s = applySwarmEvent(s, "subagent.tool", tool("t1")[1], T);
      expect(a(s).liveText).toBe("");
      expect(a(s).livePos).toEqual({ gen: null, start: 0, tail: null, closed: G, closedAt: T, gaps: 0 });
      // Flushed before the tool event, delivered after it.
      expect(applySwarmEvent(s, "subagent.text", text("look it up.", G, 7)[1], T + 80)).toBe(s);
      expect(applySwarmEvent(s, "subagent.text", text("look it up.", G, 7)[1], T + LIVE_LATE_MS)).toBe(s);
      expect(applySwarmEvent(s, "subagent.text", text("Let", G - 3, 0)[1], T + 60_000)).toBe(s);   // an older one, ever
      // The next generation (after the tool) streams as usual.
      s = applySwarmEvent(s, "subagent.text", text("Found 3 flights", G + 2, 0)[1], T + 900);
      expect(a(s).liveText).toBe("Found 3 flights");
      // A replayed tool event (same call id) does not end the new text.
      s = applySwarmEvent(s, "subagent.tool", tool("t1")[1], T + 1000);
      expect(a(s).liveText).toBe("Found 3 flights");
    });

    it("a tool event that came late (after the next reply began) ends that reply's text, which streams again after LIVE_LATE_MS", () => {
      const T = 5_000_000;
      let s = fold([start("A", "Write"), text("Let me look", G, 0)]);
      s = applySwarmEvent(s, "subagent.text", text("Found it: ", G + 4, 0)[1], T);   // the next reply, before the tool event of the last
      s = applySwarmEvent(s, "subagent.tool", tool("t1")[1], T + 50);                // the late tool event ends it (as today)
      expect(a(s).liveText).toBe("");
      expect(applySwarmEvent(s, "subagent.text", text("TAP", G + 4, 10)[1], T + 300)).toBe(s);
      // It keeps coming long after the tool event: that tool did not end it. It streams from there (a re-read fills the start).
      s = applySwarmEvent(s, "subagent.text", text("TAP, 182", G + 4, 10)[1], T + 50 + LIVE_LATE_MS + 1);
      expect(a(s).liveText).toBe("TAP, 182");
      expect(a(s).livePos).toMatchObject({ gen: G + 4, start: 10, closed: null, gaps: 1 });
      s = applySwarmEvent(s, "subagent.text", text(" EUR", G + 4, 18)[1], T + 2000);
      expect(a(s).liveText).toBe("TAP, 182 EUR");
    });

    it("the end clears it; a snapshot saying it finished clears it too", () => {
      let s = fold([start("A", "Write"), text("Almost done", G, 0)]);
      const done = fold([["subagent.complete", { swarm_run_id: R, member_id: "A", status: "completed" }]], s);
      expect(a(done).liveText).toBe("");
      expect(a(done).livePos).toMatchObject({ gen: null, closed: G });
      s = mergeSnapshot(s, { run: { id: R, root_session_id: "s1", title: "T", status: "running", created_at: 1, updated_at: 2, budget_usd: null, spent_usd: 0 }, members: [{ run_id: R, id: "A", kind: "child", parent_id: null, session_id: null, goal: "Write", node: null, status: "done", model: null, depth: 1, started_at: 1, finished_at: 2, tool_count: 0, cost_usd: 0, input_tokens: 0, output_tokens: 0, summary: null }], board: [], messages: [] } as SwarmRunSnapshot);
      expect(a(s).liveText).toBe("");
      expect(a(s).livePos).toMatchObject({ gen: null, closed: G });
    });

    it("an older instance (no gen/at) keeps today's append, unchanged", () => {
      const s = fold([start("A", "Write"), ["subagent.text", { swarm_run_id: R, member_id: "A", delta: "Hello " }], ["subagent.text", { swarm_run_id: R, member_id: "A", delta: "Hello world", seq: 2 }]]);
      expect(a(s).liveText).toBe("Hello Hello world");
      expect(a(s).livePos).toBeUndefined();
    });

    it("keeps the newest 8000 chars of a long reply and moves its start along", () => {
      const s = fold([start("A", "Write"), text("x".repeat(7000), G, 0), text("y".repeat(2000), G, 7000)]);
      expect(a(s).liveText).toHaveLength(8000);
      expect(a(s).livePos!.start).toBe(1000);
      expect(a(s).liveText.endsWith("y".repeat(2000))).toBe(true);
      // A delta entirely before what it keeps is old news.
      expect(placeLive(a(s).liveText, a(s).livePos, { gen: G, at: 0, delta: "x".repeat(500) })).toBeNull();
    });

    it("joinRuns joins touching or overlapping runs by position, nothing doubled", () => {
      expect(joinRuns([{ at: 0, text: "Hello " }, { at: 6, text: "world" }])).toEqual([{ at: 0, text: "Hello world" }]);
      expect(joinRuns([{ at: 4, text: "o world" }, { at: 0, text: "Hello" }])).toEqual([{ at: 0, text: "Hello world" }]);
      expect(joinRuns([{ at: 0, text: "Hello world" }, { at: 2, text: "llo" }])).toEqual([{ at: 0, text: "Hello world" }]);
      expect(joinRuns([{ at: 0, text: "Hi" }, null, { at: 5, text: "there" }, { at: 9, text: "" }])).toEqual([{ at: 0, text: "Hi" }, { at: 5, text: "there" }]);
    });
  });

  it("swarm.run member.waiting_on sets and clears what a helper waits for", () => {
    let s = fold([start("A", "Wait")]);
    s = applySwarmEvent(s, "swarm.run", { swarm_run_id: R, status: "running", member: { id: "A", status: "waiting", waiting_on: { kind: "children", detail: "2 helpers" } } });
    expect(s.runs[R]!.members.A!.waitingOn).toEqual({ kind: "children", detail: "2 helpers", until: null });
    s = applySwarmEvent(s, "swarm.run", { swarm_run_id: R, status: "running", member: { id: "A", status: "running", waiting_on: null } });
    expect(s.runs[R]!.members.A!.waitingOn).toBeNull();
  });
});

describe("buildTree", () => {
  it("nests any depth under one Vixi root, with paths, needs bubbling and activity", () => {
    const t = buildTree(deep(), idle, null, { rootName: "Vixi", title: (g) => g.split(".")[0]! });
    const A = memberKey(R, "A"), B = memberKey(R, "B"), C = memberKey(R, "C"), D = memberKey(R, "D");
    expect(t.root.children).toEqual([A, D]);
    expect(t.nodes[A]!.children).toEqual([B]);
    expect(t.nodes[C]).toMatchObject({ depth: 3, parentKey: B, status: "waiting", node: "Alex's Mac", activity: "Searching the web · “cheap flights”" });
    expect(t.nodes[A]!.name).toBe("Research flights");
    expect(t.nodes[C]!.needs).toHaveLength(1);
    expect(t.nodes[B]!.needsBelow).toBe(1);
    expect(t.root.needsBelow).toBe(1);
    expect(t.size).toBe(4);
    expect(t.active).toBe(4);
    expect(treePath(t, C).map((n) => n.key)).toEqual([ROOT_KEY, A, B, C]);
    expect([...needsPathKeys(t)].sort()).toEqual([A, B, ROOT_KEY].sort());
  });

  it("reuses unchanged node objects (structural sharing) and the whole tree when nothing changed", () => {
    const s = deep();
    const t1 = buildTree(s, idle);
    expect(buildTree(s, idle, t1)).toBe(t1);
    const s2 = applySwarmEvent(s, "subagent.tool", { swarm_run_id: R, member_id: "D", tool_name: "web_search", args: { query: "hotels" }, tool_call_id: "d1" });
    const t2 = buildTree(s2, idle, t1);
    expect(t2).not.toBe(t1);
    expect(t2.nodes[memberKey(R, "C")]).toBe(t1.nodes[memberKey(R, "C")]);
    expect(t2.nodes[memberKey(R, "A")]).toBe(t1.nodes[memberKey(R, "A")]);
    expect(t2.nodes[memberKey(R, "D")]).not.toBe(t1.nodes[memberKey(R, "D")]);
  });

  it("attaches unknown parents and loops to the root; finished helpers show their result", () => {
    const s = fold([
      start("L1", "Loop one", { parent_id: "L2" }), start("L2", "Loop two", { parent_id: "L1" }),
      start("O", "Orphan", { parent_id: "ghost" }),
      ["subagent.complete", { swarm_run_id: R, member_id: "O", status: "completed", summary: "{\"summary\":\"Found 3 flights\\nmore\"}" }],
    ]);
    const t = buildTree(s, idle);
    expect(t.root.children).toContain(memberKey(R, "O"));
    expect(Object.keys(t.nodes)).toHaveLength(4);
    expect(t.nodes[memberKey(R, "O")]).toMatchObject({ status: "done", activity: "Found 3 flights" });
  });

  it("folds runs that ended before foldBefore into one row, never the newest", () => {
    let s = fold([start("A", "Old work"), ["subagent.complete", { swarm_run_id: R, member_id: "A", status: "completed" }], ["swarm.run", { swarm_run_id: R, status: "done" }]], emptySwarm(), 1000);
    s = fold([start("N", "New work", {}, R2)], s, 50_000);
    const t = buildTree(s, idle, null, { foldBefore: 40_000 });
    expect(t.root.children).toEqual([EARLIER_KEY, memberKey(R2, "N")]);
    expect(t.nodes[EARLIER_KEY]!.children).toEqual([memberKey(R, "A")]);
    expect(t.size).toBe(2);
    const only = buildTree(fold([start("A", "Old"), ["swarm.run", { swarm_run_id: R, status: "done" }]], emptySwarm(), 1000), idle, null, { foldBefore: 1e12 });
    expect(only.root.children).toEqual([memberKey(R, "A")]);
  });
});

describe("flattenTree + treeKey", () => {
  const t = buildTree(deep(), idle);
  const A = memberKey(R, "A"), B = memberKey(R, "B"), C = memberKey(R, "C"), D = memberKey(R, "D");
  it("hides collapsed subtrees; rootKey renders one subtree", () => {
    expect(flattenTree(t, new Set([ROOT_KEY])).map((r) => r.key)).toEqual([ROOT_KEY, A, D]);
    expect(flattenTree(t, new Set([ROOT_KEY, A, B])).map((r) => [r.key, r.depth])).toEqual([[ROOT_KEY, 0], [A, 1], [B, 2], [C, 3], [D, 1]]);
    expect(flattenTree(t, new Set([A, B]), A).map((r) => r.key)).toEqual([A, B, C]);
  });
  it("moves, expands, collapses, opens and exits up (mirrored in RTL)", () => {
    const ex = new Set([ROOT_KEY]);
    const rows = flattenTree(t, ex);
    expect(treeKey(rows, t, ROOT_KEY, "ArrowUp", ex)).toEqual({ exitUp: true });
    expect(treeKey(rows, t, ROOT_KEY, "ArrowDown", ex)).toEqual({ focus: A });
    expect(treeKey(rows, t, A, "ArrowRight", ex)).toEqual({ toggle: A });
    expect(treeKey(rows, t, A, "ArrowLeft", ex, true)).toEqual({ toggle: A });
    expect(treeKey(rows, t, A, "ArrowLeft", ex)).toEqual({ focus: ROOT_KEY });
    expect(treeKey(rows, t, D, "End", ex)).toEqual({ focus: D });
    expect(treeKey(rows, t, D, "Home", ex)).toEqual({ focus: ROOT_KEY });
    expect(treeKey(rows, t, D, "Enter", ex)).toEqual({ open: D });
    expect(treeKey(rows, t, D, "x", ex)).toBeNull();
    const ex2 = new Set([ROOT_KEY, A]);
    const rows2 = flattenTree(t, ex2);
    expect(treeKey(rows2, t, A, "ArrowRight", ex2)).toEqual({ focus: B });
    expect(treeKey(rows2, t, A, "ArrowLeft", ex2)).toEqual({ toggle: A });
  });
});

describe("tree activity from the instance's step label", () => {
  const withStep = (step: string) => fold([
    ["swarm.run", { swarm_run_id: R, status: "running", title: "Clean the build" }],
    start("A", "Clear the dist folders"),
    ["swarm.run", { swarm_run_id: R, status: "running", member: { id: "A", status: "running", step } }],
  ]);
  it("a tool label reads like a tool row, once, with the path intact", () => {
    const n = buildTree(withStep("terminal: rm -rf ./dist-old"), idle).nodes[memberKey(R, "A")]!;
    expect(n.activity).toBe("Running a command · rm -rf ./dist-old");
    expect(n.step).toEqual({ label: "Running a command", target: "rm -rf ./dist-old" });
  });
  it("plain words stay as the instance wrote them", () => {
    const n = buildTree(withStep("Waiting for a free slot (Vixi is busy right now, 1 ahead)"), idle).nodes[memberKey(R, "A")]!;
    expect(n.activity).toBe("Waiting for a free slot (Vixi is busy right now, 1 ahead)");
    expect(n.step).toEqual({ label: "Waiting for a free slot (Vixi is busy right now, 1 ahead)" });
  });
  it("a one-word label shows once", () => {
    expect(buildTree(withStep("Starting"), idle).nodes[memberKey(R, "A")]!.activity).toBe("Starting");
  });
  it("a helper that ended keeps no asks (no amber row, no count)", () => {
    const s = deep();
    const live = buildTree(s, idle);
    expect(live.nodes[memberKey(R, "C")]!.needs).toHaveLength(1);
    const stopped = fold([["subagent.complete", { swarm_run_id: R, member_id: "C", status: "cancelled" }]], s, 2_000_000);
    const t = buildTree(stopped, idle);
    expect(t.nodes[memberKey(R, "C")]!.status).toBe("stopped");
    expect(t.nodes[memberKey(R, "C")]!.needs).toHaveLength(0);
    expect(t.root.needsBelow).toBe(0);
  });
});

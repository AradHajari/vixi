import { describe, expect, it } from "vitest";
import {
  applySwarmEvent, assignRuns, boardGroups, currentStep, effectiveRunStatus, emptySwarm, mailFeed, memberRows, memberStatusOf, mergeSnapshot,
  openQuestions, runElapsed, runSpend, stepLabel, SwarmApi, type SwarmState,
} from "./swarm";
import type { SwarmRunSnapshot } from "@hermes/protocol";

const R = "run_aaaaaaaaaaaa";
const fold = (events: Array<[string, Record<string, unknown>]>, s: SwarmState = emptySwarm(), t0 = 1_000_000) =>
  events.reduce((acc, [type, raw], i) => applySwarmEvent(acc, type, raw, t0 + i * 1000), s);

const start = (id: string, goal: string, extra: Record<string, unknown> = {}) =>
  ["subagent.start", { run_id: R, member_id: id, subagent_id: id, goal, depth: 1, ...extra }] as [string, Record<string, unknown>];
const tool = (id: string, tool_name: string, args: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ["subagent.tool", { run_id: R, member_id: id, tool_name, args, ...extra }] as [string, Record<string, unknown>];
const done = (id: string, extra: Record<string, unknown> = {}) =>
  ["subagent.complete", { run_id: R, member_id: id, status: "completed", summary: "ok", cost_usd: 0.02, input_tokens: 1200, output_tokens: 300, ...extra }] as [string, Record<string, unknown>];

describe("swarm reducer", () => {
  it("builds a run from subagent events with live steps", () => {
    const s = fold([
      ["swarm.run", { run_id: R, title: "Test the app", status: "running", budget_usd: 5, spent_usd: 0, members_count: 2 }],
      start("sa1", "Test on Mac", { node: "Alex's Mac", task_index: 0 }),
      start("sa2", "Test on PC", { node: "Windows PC", task_index: 1 }),
      tool("sa1", "computer_use", { action: "click", args: { app: "TextEdit" } }),
      tool("sa2", "node_run", { command: "npm test" }),
    ]);
    const run = s.runs[R]!;
    expect(run.title).toBe("Test the app");
    expect(memberRows(run).map((r) => r.member.id)).toEqual(["sa1", "sa2"]);
    expect(run.members.sa1!.node).toBe("Alex's Mac");
    expect(run.members.sa1!.depth).toBe(0);
    const step = currentStep(run.members.sa1!)!;
    expect(stepLabel(step)).toEqual({ label: "Clicking on your computer", target: "TextEdit" });
    expect(run.members.sa2!.toolCount).toBe(1);
  });

  it("tolerates out-of-order events: tool/complete before start never regresses status", () => {
    const s = fold([tool("sa1", "web_search", { query: "x" }), done("sa1"), start("sa1", "Research")]);
    const m = s.runs[R]!.members.sa1!;
    expect(m.status).toBe("done");
    expect(m.goal).toBe("Research");
    expect(m.costUsd).toBe(0.02);
    expect(currentStep(m)).toBeNull();
  });

  it("does not double-count a replayed step or message", () => {
    const msg = { run_id: R, message: { id: 7, from_id: "sa1", to_id: "sa2", kind: "text", body: "build ready", created_at: 10 } };
    const s = fold([start("sa1", "A"), tool("sa1", "web_search", { query: "x" }), tool("sa1", "web_search", { query: "x" }), ["swarm.message", msg], ["swarm.message", msg]]);
    expect(s.runs[R]!.members.sa1!.steps).toHaveLength(1);
    expect(s.runs[R]!.members.sa1!.toolCount).toBe(1);
    expect(s.runs[R]!.messages).toHaveLength(1);
  });

  it("nests children (depth 2) under their parent, capped indent", () => {
    const s = fold([
      start("sa1", "Lead"), start("sa2", "Other"),
      start("sa1.1", "Sub of lead", { parent_id: "sa1", depth: 2 }),
      start("sa1.1.1", "Too deep", { parent_id: "sa1.1", depth: 3 }),
    ]);
    const rows = memberRows(s.runs[R]!);
    expect(rows.map((r) => [r.member.id, r.indent])).toEqual([["sa1", 0], ["sa1.1", 1], ["sa1.1.1", 1], ["sa2", 0]]);
  });

  it("merges a snapshot with live events without duplicates; finished stays finished", () => {
    const live = fold([start("sa1", "A"), tool("sa1", "web_search", { query: "q" }), done("sa1")]);
    const snap: SwarmRunSnapshot = {
      run: { id: R, root_session_id: "s1", title: "T", status: "running", created_at: 900, updated_at: 1000, budget_usd: 0.5, spent_usd: 0.01 },
      members: [
        { run_id: R, id: "sa1", kind: "child", parent_id: null, session_id: "c1", goal: "A", node: null, status: "running", depth: 1, started_at: 900, finished_at: null, tool_count: 1, cost_usd: 0.01, input_tokens: 10, output_tokens: 5, summary: null },
        { run_id: R, id: "sa2", kind: "child", parent_id: null, session_id: "c2", goal: "B", node: "Windows PC", status: "queued", depth: 1, started_at: null, finished_at: null, tool_count: 0, cost_usd: 0, input_tokens: 0, output_tokens: 0, summary: null },
      ],
      board: [{ id: "b1", title: "Build", status: "doing", owner: "sa1", deps: [], version: 2 }],
      messages: [{ id: 1, from_id: "sa1", to_id: "user", kind: "question", body: "Which account?", created_at: 950, options: ["Work", "Personal"] }],
    };
    let s = mergeSnapshot(live, snap);
    s = mergeSnapshot(s, snap);
    const run = s.runs[R]!;
    expect(run.members.sa1!.status).toBe("done");
    expect(run.members.sa1!.steps).toHaveLength(1);
    expect(Object.keys(run.members)).toHaveLength(2);
    expect(run.messages).toHaveLength(1);
    expect(run.loaded).toBe(true);
    expect(run.createdAt).toBe(900_000);
    expect(openQuestions(run).map((q) => q.id)).toEqual([1]);
    expect(mailFeed(run)).toHaveLength(0);
    // a stale board copy (older version) is ignored
    s = applySwarmEvent(s, "swarm.board", { run_id: R, item: { id: "b1", title: "Build", status: "todo", owner: null, deps: [], version: 1 } });
    expect(s.runs[R]!.board.b1!.status).toBe("doing");
    s = applySwarmEvent(s, "swarm.board", { run_id: R, item: { id: "b1", title: "Build", status: "done", owner: "sa1", deps: [], version: 3, output_ref: "swarm/run/b1.md" } });
    expect(boardGroups(s.runs[R]!)).toEqual([{ status: "done", items: [expect.objectContaining({ id: "b1", output_ref: "swarm/run/b1.md" })] }]);
  });

  it("answers close questions; screen leases come and go; notices dedupe", () => {
    let s = fold([
      ["swarm.message", { run_id: R, message: { id: 3, from_id: "sa1", to_id: "user", kind: "question", body: "Ok?", created_at: 1 } }],
      ["swarm.screen", { node: "Alex's Mac", holder: "sa1", holder_goal: "Testing login flow" }],
      ["swarm.notice", { run_id: R, level: "warn", text: "80% of the budget used" }],
    ]);
    expect(openQuestions(s.runs[R]!)).toHaveLength(1);
    expect(s.screens["Alex's Mac"]!.holder_goal).toBe("Testing login flow");
    s = applySwarmEvent(s, "swarm.message", { run_id: R, message: { id: 4, from_id: "user", to_id: "sa1", kind: "answer", body: "Yes", created_at: 2, reply_to: 3 } });
    expect(openQuestions(s.runs[R]!)).toHaveLength(0);
    s = applySwarmEvent(s, "swarm.screen", { node: "Alex's Mac", holder: null, holder_goal: null });
    expect(s.screens["Alex's Mac"]).toBeUndefined();
    s = applySwarmEvent(s, "swarm.notice", { run_id: R, level: "warn", text: "80% of the budget used" }, 1_002_500);
    expect(s.runs[R]!.notices).toHaveLength(1);
  });

  it("never takes the chat run id (run_<32 hex>) for a swarm run; swarm_run_id wins", () => {
    const chat = "run_" + "a".repeat(32);
    const s = fold([
      ["subagent.start", { run_id: chat, delegation_id: "d1", subagent_id: "x", goal: "G" }],
      ["subagent.start", { run_id: chat, swarm_run_id: R, subagent_id: "y", goal: "H" }],
    ]);
    expect(Object.keys(s.runs).sort()).toEqual(["d_d1", R].sort());
  });

  it("returns the same state for unrelated events", () => {
    const s = emptySwarm();
    expect(applySwarmEvent(s, "assistant.delta", { delta: "hi" })).toBe(s);
    expect(applySwarmEvent(s, "subagent.tool", { run_id: R, member_id: "x", tool_name: "_thinking" })).toBe(s);
  });

  it("older instances (no run_id) group by delegation; status follows members; spend sums", () => {
    const s = fold([
      ["subagent.start", { delegation_id: "d9", subagent_id: "a", goal: "One", task_index: 0 }],
      ["subagent.start", { delegation_id: "d9", subagent_id: "b", goal: "Two", task_index: 1 }],
      ["subagent.complete", { delegation_id: "d9", subagent_id: "a", status: "completed", cost_usd: 0.1 }],
    ]);
    const run = s.runs.d_d9!;
    expect(effectiveRunStatus(run)).toBe("running");
    const s2 = applySwarmEvent(s, "subagent.complete", { delegation_id: "d9", subagent_id: "b", status: "error", cost_usd: 0.05 }, 1_003_000);
    expect(effectiveRunStatus(s2.runs.d_d9!)).toBe("done");
    expect(runSpend(s2.runs.d_d9!)).toBeCloseTo(0.15);
    expect(runElapsed(s2.runs.d_d9!, 9e9)).toBe(3000);
    expect(memberStatusOf("timeout", "running")).toBe("failed");
  });

  it("assigns runs to delegate_task calls: by call id, else by time, one per turn", () => {
    const s = fold([
      ["swarm.run", { swarm_run_id: "r1", title: "a", status: "done", budget_usd: 1, spent_usd: 0, members_count: 1, created_at: 100 }],
      ["swarm.run", { swarm_run_id: "r2", title: "b", status: "running", budget_usd: 1, spent_usd: 0, members_count: 1, created_at: 500, call_id: "call_z" }],
    ]);
    const calls = [
      { id: "t1", startedAt: 99_000, turn: "m1" }, { id: "t2", startedAt: 99_500, turn: "m1" },
      { id: "t3", callId: "call_z", startedAt: 499_000, turn: "m2" },
    ];
    const m = assignRuns(calls, Object.values(s.runs));
    expect(m.get("t1")).toBe("r1");
    expect(m.has("t2")).toBe(false);
    expect(m.get("t3")).toBe("r2");
  });
});

describe("SwarmApi", () => {
  it("calls the §7 routes", async () => {
    const seen: Array<[string, string | undefined, unknown]> = [];
    const api = new SwarmApi(async (path, init) => { seen.push([path, init?.method, init?.json]); return (path.startsWith("/u/hermes-cloud/swarm/runs?") ? { runs: [] } : { ok: true }) as never; });
    expect(await api.runs("s 1")).toEqual([]);
    await api.steer(R, "sa1", "focus on login");
    await api.answer(R, 3, "Work");
    await api.unwatchSession("s1");
    expect(seen).toEqual([
      ["/u/hermes-cloud/swarm/runs?session=s%201", undefined, undefined],
      [`/u/hermes-cloud/swarm/runs/${R}/members/sa1/steer`, "POST", { text: "focus on login" }],
      [`/u/hermes-cloud/swarm/runs/${R}/answer`, "POST", { message_id: 3, text: "Work" }],
      ["/u/hermes-cloud/swarm/sessions/s1/watch", "DELETE", undefined],
    ]);
  });
  it("an instance without swarms gives no runs", async () => {
    const api = new SwarmApi(async () => { throw Object.assign(new Error("nf"), { status: 404 }); });
    expect(await api.runs("s")).toEqual([]);
  });
});

describe("helper approvals", () => {
  it("an approval.request from a helper carries who asks, and the description loses the label prefix", async () => {
    const { toChatEvent, approvalOf } = await import("./index");
    const e = toChatEvent({ event: "approval.request", data: JSON.stringify({
      run_id: "run_" + "b".repeat(32), request_id: "q1", command: "rm -rf build", description: "Helper “Test on Mac” on Alex's Mac: recursive delete",
      swarm: { run_id: R, member_id: "sa1", goal: "Test on Mac", node: "Alex's Mac", child_session_id: "c1" },
    }) });
    const a = approvalOf(e)!;
    expect(a.description).toBe("recursive delete");
    expect(a.helper).toEqual({ runId: R, memberId: "sa1", goal: "Test on Mac", node: "Alex's Mac", childSessionId: "c1" });
  });
});

/* ---------------- the producer's own wire (python/hermes_cloud/tests/test_swarm_http.py writes the fixture) ---------------- */
import wire from "./fixtures/swarm-wire.json";

describe("wire fixture from the instance (store + emitter + sidecar)", () => {
  const rid = wire.run_id;
  const live = wire.stream.reduce((s, e, i) => applySwarmEvent(s, e.event, e.data, 2_000_000 + i * 1000), emptySwarm());
  it("stream events land in the swarm run, never in a synthetic one", () => {
    expect(Object.keys(live.runs)).toEqual([rid]);
    const run = live.runs[rid]!;
    expect(run.callId).toBe("call_dt1");
    expect(run.rootSessionId).toBe("chat");
    expect(run.members.sa_mac?.goal).toBe("Test on the Mac");
    expect(run.members.sa_mac?.node).toBe("qa-mac");
    expect(run.members.sa_mac?.depth).toBe(0);   // a child of the root chat
    expect(run.members.sa_mac?.status).toBe("done");
    expect(run.members.sa_mac?.tier).toBe("fast");   // the helper's named model option (model_tiers.py)
  });
  it("a helper's helper (depth 2) folds under its parent; its card says where it sits in the tree (§14.1/§14.3)", () => {
    const run = live.runs[rid]!;
    expect(run.members.sa_leaf?.parentId).toBe("sa_lead");
    expect(run.members.sa_leaf?.depth).toBe(1);   // nesting from 0: the root's helper is 0
    expect(run.members.sa_leaf?.steps.map((s) => s.name)).toEqual(["terminal"]);
    const names = wire.stream.map((e) => e.event);
    expect(names).toEqual(expect.arrayContaining(["subagent.tool_done", "subagent.text", "approval.request", "approval.responded"]));
    const card = wire.stream.find((e) => e.event === "approval.request")!.data as { swarm: { path: { member_id: string }[]; depth: number } };
    expect(card.swarm.path.map((p) => p.member_id)).toEqual(["sa_lead", "sa_leaf"]);
    expect(card.swarm.depth).toBe(2);
  });
  it("messages are normalised (from/to, meta.options) and the answered question is closed", () => {
    const run = live.runs[rid]!;
    const q = run.messages.find((m) => m.kind === "question")!;
    expect(q.from_id).toBe("sa_mac");
    expect(q.to_id).toBe("user");
    expect(q.options).toEqual(["red", "blue"]);
    expect(openQuestions(run)).toEqual([]);
    const a = run.messages.find((m) => m.kind === "answer")!;
    expect(a.reply_to).toBe(q.id);
    expect(a.to_id).toBe("sa_mac");
  });
  it("notices and screen leases", () => {
    const run = live.runs[rid]!;
    expect(run.notices.some((n) => n.level === "warn" && /80%/.test(n.text))).toBe(true);
    expect(live.screens.dev_mac).toBeUndefined();   // held, then released
    const held = wire.stream.slice(0, wire.stream.findIndex((e) => e.event === "swarm.screen") + 1)
      .reduce((s, e) => applySwarmEvent(s, e.event, e.data), emptySwarm());
    expect(held.screens.dev_mac?.holder).toBe("k_mac");
  });
  it("a reload from the snapshot alone shows the same run (notices included)", () => {
    const snap = mergeSnapshot(emptySwarm(), wire.snapshot as unknown as SwarmRunSnapshot);
    const run = snap.runs[rid]!;
    expect(run.callId).toBe("call_dt1");
    expect(run.members.sa_mac?.status).toBe("done");
    expect(run.messages.find((m) => m.kind === "question")?.options).toEqual(["red", "blue"]);
    expect(openQuestions(run)).toEqual([]);
    expect(run.notices.length).toBeGreaterThan(0);
    expect(run.approvals).toEqual([]);
    // run.choice is on the producer's wire (null until a Smart/Full team choice is made) and parses through
    expect(wire.snapshot.run).toHaveProperty("choice", null);
    expect(run.choice).toBeNull();
    const chosen = { ...wire.snapshot, run: { ...wire.snapshot.run, choice: { mode: "smart", cap: 3, used: 1, plan: "pro", via: "ask" } } };
    expect(mergeSnapshot(emptySwarm(), chosen as unknown as SwarmRunSnapshot).runs[rid]!.choice)
      .toEqual({ mode: "smart", cap: 3, used: 1, plan: "pro", via: "ask" });
    // snapshot over live: nothing doubles
    const both = mergeSnapshot(live, wire.snapshot as unknown as SwarmRunSnapshot).runs[rid]!;
    expect(both.messages.length).toBe(live.runs[rid]!.messages.length);
    expect(both.notices.length).toBe(live.runs[rid]!.notices.length);
  });
});

describe("Smart team / Full team (QA-023)", () => {
  const choice = { mode: "smart", cap: 3, used: 2, plan: "free", via: "timer" };
  const meta = { options: ["smart", "full"], recommended: "smart", timer_s: 20, choice: { kind: "swarm_mode", plan: "free", cap: 3, requested: 5, fullX: 6, smartX: 4, nearLimit: null } };
  it("the run keeps the choice from swarm.run events and from a snapshot's spec, and the card question restores as open", () => {
    const live = fold([["swarm.run", { run_id: R, title: "", status: "running", budget_usd: null, spent_usd: 0, members_count: 0, choice }]]);
    expect(live.runs[R]!.choice).toEqual(choice);
    const snap = {
      run: { id: R, root_session_id: "chat", title: "", status: "running", created_at: 1, updated_at: 2, budget_usd: null, spent_usd: 0, spec: { choice: { ...choice, mode: "full", cap: null } } },
      members: [], board: [], notices: [],
      messages: [{ id: 7, run_id: R, from: "root", to: "user", kind: "question", body: "This will use a lot of your allowance.", created_at: 3, read_at: null, meta }],
    } as unknown as SwarmRunSnapshot;
    const restored = mergeSnapshot(emptySwarm(), snap);   // a device that refreshed while the card was open
    expect(restored.runs[R]!.choice?.mode).toBe("full");
    const open = openQuestions(restored.runs[R]!);
    expect(open).toHaveLength(1);
    expect(open[0]!.options).toEqual(["smart", "full"]);
    expect(open[0]!.meta?.timer_s).toBe(20);
  });
  it("answering from another device closes the card (answer message, same as any question)", () => {
    const s0 = fold([["swarm.message", { swarm_run_id: R, run_id: "api", message: { id: 7, swarm_run_id: R, from: "root", to: "user", kind: "question", body: "q", created_at: 3, meta } }]]);
    expect(openQuestions(s0.runs[R]!)).toHaveLength(1);
    const s1 = applySwarmEvent(s0, "swarm.message", { swarm_run_id: R, run_id: "api", message: { id: 8, swarm_run_id: R, from: "user", to: "root", kind: "answer", body: "full", created_at: 4, reply_to: 7, meta: { via: "timer" } } }, 5_000_000);
    expect(openQuestions(s1.runs[R]!)).toEqual([]);
  });
});

describe("a helper the person stopped", () => {
  it("stays Stopped when upstream's late subagent.complete says interrupted", () => {
    const s = fold([
      start("m1", "Clean the old build output"),
      ["swarm.run", { run_id: R, status: "running", member: { id: "m1", status: "stopped", kind: "child", goal: "Clean the old build output" } }],
      done("m1", { status: "interrupted" }),
    ]);
    expect(s.runs[R]!.members.m1!.status).toBe("stopped");
    // A restart (no stop) still reads interrupted.
    const r = fold([start("m2", "Test"), done("m2", { status: "interrupted" })]);
    expect(r.runs[R]!.members.m2!.status).toBe("interrupted");
  });
});

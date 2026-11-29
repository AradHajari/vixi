import { describe, expect, it } from "vitest";
import { alignRunStart, answeredCard, applyChatEvent, deviceMarks, fromHistory, isFollowedEvent, planOf, replayGate, seedFollowedRun, setApprovalState, settlePlan, type PlanItem, type UiMessage } from "./chat";
import type { ChatEvent } from "@hermes/client";

const e = (type: string, raw: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type, raw, ...extra }) as unknown as ChatEvent;
const todos = { todos: [{ id: "1", content: "Read", status: "completed" }, { id: "2", content: "Fix", status: "in_progress" }] };
const start: UiMessage = { id: "a", role: "assistant", content: "", tools: [], status: "streaming" };
const tc = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });

describe("live stream equals history", () => {
  it("pairs parallel calls of one tool by id, counts them, streams reasoning, builds the plan", () => {
    let m = start;
    const run = (ev: ChatEvent) => { m = applyChatEvent(m, ev); };
    run(e("reasoning.delta", { delta: "hmm" }));
    run(e("tool.started", { tool_name: "terminal", tool_call_id: "c1", args: { command: "ls" } }, { name: "terminal" }));
    run(e("tool.started", { tool_name: "terminal", tool_call_id: "c2", args: { command: "pwd" } }, { name: "terminal" }));
    run(e("tool.completed", { tool_name: "terminal", tool_call_id: "c2" }, { name: "terminal" }));
    expect(m.tools.map((t) => t.status)).toEqual(["running", "done"]);
    run(e("tool.completed", { tool_name: "terminal", tool_call_id: "c1" }, { name: "terminal" }));
    run(e("plan.updated", todos));
    expect(m.tools).toHaveLength(2);
    expect(m.tools.map((t) => t.status)).toEqual(["done", "done"]);
    expect(m.thinking).toBe("hmm");
    expect(planOf(m)).toHaveLength(2);
    const h = fromHistory([
      { id: 1, role: "user", content: "go" },
      { id: 2, role: "assistant", content: "", reasoning: "hmm", tool_calls: [tc("c1", "terminal", { command: "ls" }), tc("c2", "terminal", { command: "pwd" })] },
      { id: 3, role: "tool", tool_call_id: "c2", content: "/" }, { id: 4, role: "tool", tool_call_id: "c1", content: "a" },
      { id: 5, role: "assistant", content: "done" },
    ] as never)[1]!;
    expect(h.tools.map((t) => t.name)).toEqual(m.tools.map((t) => t.name));
    expect(h.tools.map((t) => t.result?.text)).toEqual(["a", "/"]);   // results land on the right call
  });
  it("a completed call whose result is a refusal shows failed, not a green check", () => {
    let m = start;
    m = applyChatEvent(m, e("tool.started", { tool_name: "write_file", tool_call_id: "w" }, { name: "write_file" }));
    m = applyChatEvent(m, e("tool.completed", { tool_name: "write_file", tool_call_id: "w", result: JSON.stringify({ ok: true, node: "n", result: { error: { code: "forbidden", message: "outside allowed folders" } } }) }, { name: "write_file" }));
    expect(m.tools[0]!.status).toBe("failed");
  });
  it("falls back to name pairing without ids and never duplicates a replayed start", () => {
    let m = start;
    m = applyChatEvent(m, e("tool.started", { tool_name: "web_search" }, { name: "web_search" }));
    m = applyChatEvent(m, e("tool.completed", { tool_name: "web_search" }, { name: "web_search" }));
    expect(m.tools).toHaveLength(1);
    m = applyChatEvent(m, e("tool.started", { tool_name: "x", tool_call_id: "k" }, { name: "x" }));
    m = applyChatEvent(m, e("tool.started", { tool_name: "x", tool_call_id: "k" }, { name: "x" }));
    expect(m.tools).toHaveLength(2);
  });
});

describe("approval answered on another device", () => {
  it("approval.responded resolves that card (or the oldest open one) and leaves the others pending", async () => {
    const { toChatEvent } = await import("@hermes/client");
    const ev = (event: string, data: Record<string, unknown>) => toChatEvent({ event, data: JSON.stringify(data) });
    let m = start;
    m = applyChatEvent(m, ev("approval.request", { run_id: "r1", request_id: "a1", command: "rm -rf build" }));
    m = applyChatEvent(m, ev("approval.request", { run_id: "r1", request_id: "a2", command: "git push" }));
    m = applyChatEvent(m, ev("approval.request", { run_id: "r1", request_id: "a3", command: "ls" }));
    const resp = ev("approval.responded", { run_id: "r1", request_id: "a2", choice: "deny" });
    expect(resp).toMatchObject({ type: "approval.responded", runId: "r1", requestId: "a2", choice: "deny" });
    m = applyChatEvent(m, resp);
    expect(m.approvals!.map((a) => a.state)).toEqual(["pending", "denied", "pending"]);
    m = applyChatEvent(m, ev("approval.responded", { run_id: "r1", request_id: null, choice: "once" }));
    m = applyChatEvent(m, ev("approval.responded", { run_id: "other", request_id: "a3", choice: "always" }));
    expect(m.approvals!.map((a) => a.state)).toEqual(["approved", "denied", "pending"]);
  });
  it("a card the chat's switch to Auto settled (via: auto) reads Allowed by Auto", async () => {
    const { toChatEvent } = await import("@hermes/client");
    const ev = (event: string, data: Record<string, unknown>) => toChatEvent({ event, data: JSON.stringify(data) });
    let m = start;
    m = applyChatEvent(m, ev("approval.request", { run_id: "r1", request_id: "a1", command: "git reset --hard" }));
    m = applyChatEvent(m, ev("approval.request", { run_id: "r1", request_id: "a2", command: "chmod 777 f" }));
    m = applyChatEvent(m, ev("approval.responded", { run_id: "r1", request_id: "a1", choice: "once", via: "auto" }));
    m = applyChatEvent(m, ev("approval.responded", { run_id: "r1", request_id: "a2", choice: "once" }));
    expect(m.approvals!.map((a) => a.state)).toEqual(["auto", "approved"]);
  });
  it("QA-012: a tap on a card that was already answered shows that answer, never 'expired'", async () => {
    const { toChatEvent } = await import("@hermes/client");
    const ev = (event: string, data: Record<string, unknown>) => toChatEvent({ event, data: JSON.stringify(data) });
    const m = applyChatEvent(start, ev("approval.request", { run_id: "r1", request_id: "a1", command: "pip install x" }));
    const a = m.approvals![0]!;
    const after = (r: Parameters<typeof answeredCard>[2]) => setApprovalState(m, a, ...answeredCard("once", undefined, r)).approvals![0];
    expect(after({ ok: true })).toMatchObject({ state: "approved" });
    expect(after({ ok: false, answered: { choice: "once", via: "timer", afterS: 20 } })).toMatchObject({ state: "timer", timerAfter: 20 });
    expect(after({ ok: false, answered: { choice: "deny" } })).toMatchObject({ state: "denied" });
    expect(after({ ok: false, answered: { choice: "session" } })).toMatchObject({ state: "approved", scope: "session" });
    expect(after({ ok: false })).toMatchObject({ state: "expired" });
    expect(setApprovalState(m, a, ...answeredCard("session", undefined, { ok: true })).approvals![0]).toMatchObject({ state: "approved", scope: "session" });
    expect(setApprovalState(m, a, ...answeredCard("once", "auto", { ok: true })).approvals![0]).toMatchObject({ state: "approved", scope: "auto" });
  });
  it("a helper's card: answered or ended on the helper's side, and it leaves the bubble when the turn ends unanswered", async () => {
    const { toChatEvent } = await import("@hermes/client");
    const ev = (event: string, data: Record<string, unknown>) => toChatEvent({ event, data: JSON.stringify(data) });
    const helper = (rid: string) => ev("approval.request", { run_id: "r1", request_id: rid, command: "curl", description: "Helper “A”: upload",
      swarm: { run_id: "sw1", member_id: "sa_1", goal: "A" } });
    let m = applyChatEvent(start, helper("h1"));
    m = applyChatEvent(m, helper("h2"));
    m = applyChatEvent(m, helper("h3"));
    m = applyChatEvent(m, ev("approval.request", { run_id: "r1", request_id: "own", command: "ls" }));
    m = applyChatEvent(m, ev("approval.expired", { run_id: "r1", request_id: "h1", reason: "timeout" }));
    m = applyChatEvent(m, ev("approval.responded", { run_id: "r1", request_id: "h2", choice: "once", via: "timer", after_s: 20 }));
    expect(m.approvals!.map((a) => a.state)).toEqual(["expired", "timer", "pending", "pending"]);
    m = applyChatEvent(m, ev("run.completed", { run_id: "r1" }));
    // h3 still waits on the helper (the Run card shows it, live); the turn's own card can no longer be answered
    expect(m.approvals!.map((a) => [a.requestId, a.state])).toEqual([["h1", "expired"], ["h2", "timer"], ["own", "expired"]]);
  });
  it("a card nobody answered, allowed by the answer timer (via: timer), says after how long", async () => {
    const { toChatEvent } = await import("@hermes/client");
    const ev = (event: string, data: Record<string, unknown>) => toChatEvent({ event, data: JSON.stringify(data) });
    let m = applyChatEvent(start, ev("approval.request", { run_id: "r1", request_id: "a1", command: "ls" }));
    m = applyChatEvent(m, ev("approval.responded", { run_id: "r1", request_id: "a1", choice: "once", via: "timer", after_s: 20 }));
    expect(m.approvals![0]).toMatchObject({ state: "timer", timerAfter: 20 });
  });
});

describe("following a run started elsewhere", () => {
  it("shows each tool call of the in-progress turn once, with its live status", () => {
    // History already holds the running turn's call (no result yet): fromHistory renders it as finished.
    const hist = fromHistory([
      { id: 1, role: "user", content: "earlier" }, { id: 2, role: "assistant", content: "ok" },
      { id: 3, role: "user", content: "run rm" },
      { id: 4, role: "assistant", content: "", tool_calls: [tc("c1", "terminal", { command: "rm -rf /tmp/x" })] },
    ] as never, [], { running: true });   // the run is still going: its unanswered call is not a stop
    expect(hist[3]!.tools[0]!.status).toBe("done");
    let ms: UiMessage[] = [...hist, { ...start, id: "live" }];
    const journal = [
      { type: "run.completed", raw: { run_id: "run_old" }, seq: 3 },
      { type: "run.started", raw: { run_id: "run_1", user_message: { role: "user", content: "run rm" } }, seq: 4 },
      { type: "tool.started", name: "terminal", raw: { run_id: "run_1", tool_name: "terminal", tool_call_id: "c1", args: { command: "rm -rf /tmp/x" } }, seq: 5 },
      { type: "approval.request", raw: { run_id: "run_1" }, seq: 6 },
    ] as unknown as (ChatEvent & { seq: number })[];
    for (const ev of journal) {
      if (!isFollowedEvent(ev, "run_1", 6)) continue;
      if (ev.type === "run.started") ms = alignRunStart(ms, "live", ev.raw);
      ms = ms.map((m) => (m.id === "live" ? applyChatEvent(m, ev) : m));
    }
    expect(ms.map((m) => m.content || m.id)).toEqual(["earlier", "ok", "run rm", "live"]);
    expect(ms.flatMap((m) => m.tools).map((t) => [t.callId, t.status])).toEqual([["c1", "running"]]);
    expect(ms[3]!.status).toBe("streaming");
    // History without the run's user message yet: it is added, the previous turn stays.
    const fresh = alignRunStart([...hist.slice(0, 2), { ...start, id: "live" }], "live", { user_message: { content: "run rm" } });
    expect(fresh.map((m) => m.content || m.id)).toEqual(["earlier", "ok", "run rm", "live"]);
  });
});

describe("seeding a followed run from /state", () => {
  const RUN_TS = 1_700_000_100;   // run.started ts (epoch seconds)
  const live: UiMessage = { ...start, id: "live" };
  const hist = () => fromHistory([
    { id: 1, role: "user", content: "count to 40 slowly", timestamp: RUN_TS - 600 },
    { id: 2, role: "assistant", content: "1 2 3 … 40", timestamp: RUN_TS - 590 },
  ] as never);
  const show = (ms: UiMessage[]) => ms.map((m) => (m.id === "live" ? "live" : `${m.role}:${m.content}`));

  it("puts the user bubble before the live turn at once, and the replayed run.started changes nothing", () => {
    const um = { role: "user" as const, content: "QA from another device", timestamp: RUN_TS };
    const seeded = seedFollowedRun(hist(), live, { userMessage: um });
    expect(show(seeded)).toEqual(["user:count to 40 slowly", "assistant:1 2 3 … 40", "user:QA from another device", "live"]);
    const replayed = alignRunStart(seeded, "live", { run_id: "run_1", ts: RUN_TS, user_message: um });
    expect(replayed).toEqual(seeded);
  });

  it("dates the followed turn and its user bubble by the server's run.started ts, not this device's clock", () => {
    const um = { role: "user" as const, content: "QA from another device", timestamp: RUN_TS };
    const seeded = seedFollowedRun(hist(), { ...live, startedAt: Date.now() }, { userMessage: um });
    expect(seeded.find((m) => m.id === "live")?.startedAt).toBe(RUN_TS * 1000);
    expect(seeded.find((m) => m.content === "QA from another device")?.sentAt).toBe(RUN_TS * 1000);
  });

  it("keeps the earlier answer when the new message is contained in an older one", () => {
    const um = { role: "user" as const, content: "count to 40", timestamp: RUN_TS };
    const seeded = seedFollowedRun(hist(), live, { userMessage: um });
    expect(show(seeded)).toEqual(["user:count to 40 slowly", "assistant:1 2 3 … 40", "user:count to 40", "live"]);
    // Once history stores the run's own message (with injected notes), it is matched and its stored answer dropped.
    const stored = fromHistory([
      ...[{ id: 1, role: "user", content: "count to 40 slowly", timestamp: RUN_TS - 600 }, { id: 2, role: "assistant", content: "1 2 3 … 40", timestamp: RUN_TS - 590 }],
      { id: 3, role: "user", content: "count to 40\n\n[note: injected]", timestamp: RUN_TS + 0.2 },
      { id: 4, role: "assistant", content: "1 2", timestamp: RUN_TS + 1 },
    ] as never);
    expect(show(seedFollowedRun(stored, live, { userMessage: um }))).toEqual([
      "user:count to 40 slowly", "assistant:1 2 3 … 40", "user:count to 40\n\n[note: injected]", "live",
    ]);
  });

  it("never turns an internal prompt into a bubble", () => {
    const um = { role: "user" as const, content: "[IMPORTANT: You are running as a scheduled cron job. Do X]", timestamp: RUN_TS };
    expect(show(seedFollowedRun(hist(), live, { userMessage: um }))).toEqual(["user:count to 40 slowly", "assistant:1 2 3 … 40", "live"]);
  });

  it("adds only the live turn without a userMessage (older instance or run not journaled yet)", () => {
    expect(show(seedFollowedRun(hist(), live, null))).toEqual(["user:count to 40 slowly", "assistant:1 2 3 … 40", "live"]);
    expect(show(seedFollowedRun(hist(), live, {}))).toEqual(["user:count to 40 slowly", "assistant:1 2 3 … 40", "live"]);
  });
});

describe("tool_call wrappers (deferred-tools-eager)", () => {
  it("a live tool_call becomes one row per inner call, settled together by its id, and a wrapped todo_list is the plan", () => {
    let m = start;
    const calls = { calls: [{ name: "todo_list", arguments: todos }, { name: "terminal", arguments: { command: "echo" } }] };
    m = applyChatEvent(m, e("tool.started", { tool_name: "tool_call", tool_call_id: "w1", args: calls, preview: "tool_call(…)" }, { name: "tool_call" }));
    expect(m.tools.map((t) => [t.name, t.callId, t.preview])).toEqual([["todo_list", "w1", null], ["terminal", "w1", null]]);
    expect(new Set(m.tools.map((t) => t.id)).size).toBe(2);
    expect(planOf(m)).toHaveLength(2);
    m = applyChatEvent(m, e("tool.completed", { tool_name: "tool_call", tool_call_id: "w1" }, { name: "tool_call" }));
    expect(m.tools.map((t) => t.status)).toEqual(["done", "done"]);
    m = applyChatEvent(m, e("tool.completed", { tool_name: "tool_call", tool_call_id: "w1" }, { name: "tool_call" }));   // replayed
    expect(m.tools).toHaveLength(2);
  });
  it("a tool_call without an id closes the earliest running group", () => {
    let m = start;
    m = applyChatEvent(m, e("tool.started", { tool_name: "tool_call", args: { calls: [{ name: "a", arguments: {} }, { name: "b", arguments: {} }] } }, { name: "tool_call" }), 1);
    m = applyChatEvent(m, e("tool.started", { tool_name: "terminal" }, { name: "terminal" }), 2);
    m = applyChatEvent(m, e("tool.failed", { tool_name: "tool_call" }, { name: "tool_call" }), 3);
    expect(m.tools.map((t) => t.status)).toEqual(["failed", "failed", "running"]);
  });
});

describe("device marks (which device sent each message)", () => {
  const LAPTOP = "11111111-1111-4111-8111-111111111111", PHONE = "22222222-2222-4222-8222-222222222222";
  it("fromHistory reads vixi_origin; rows without it stay unmarked", () => {
    const ms = fromHistory([
      { id: 1, role: "user", content: "a", vixi_origin: { deviceId: LAPTOP } },
      { id: 2, role: "assistant", content: "ok" },
      { id: 3, role: "user", content: "b" },
    ]);
    expect(ms.map((m) => m.fromDevice)).toEqual([LAPTOP, undefined, undefined]);
  });
  it("alignRunStart takes origin_device for the bubble it adds, and for a matched bubble without one", () => {
    const live: UiMessage = { ...start, id: "live" };
    const added = alignRunStart([live], "live", { user_message: { content: "hi" }, origin_device: PHONE });
    expect(added[0]).toMatchObject({ role: "user", content: "hi", fromDevice: PHONE });
    const matched = alignRunStart([{ id: "u", role: "user", content: "hi", tools: [], status: "done" }, live], "live", { user_message: { content: "hi" }, origin_device: PHONE });
    expect(matched[0]!.fromDevice).toBe(PHONE);
    const kept = alignRunStart([{ id: "u", role: "user", content: "hi", tools: [], status: "done", fromDevice: LAPTOP }, live], "live", { user_message: { content: "hi" }, origin_device: PHONE });
    expect(kept[0]!.fromDevice).toBe(LAPTOP);
  });
  it("marks only chats that more than one device wrote in", () => {
    const u = (id: string, fromDevice?: string) => ({ id, role: "user" as const, fromDevice });
    expect([...deviceMarks([u("1", LAPTOP), u("2", LAPTOP), u("3")], LAPTOP)]).toEqual([]);
    expect([...deviceMarks([u("1", LAPTOP), u("2", PHONE)], LAPTOP)]).toEqual(["1", "2"]);
    expect([...deviceMarks([u("1", LAPTOP), u("2", LAPTOP)], null)]).toEqual([]);   // one device, this one unknown
    expect([...deviceMarks([u("1", PHONE)], LAPTOP)]).toEqual([]);   // one writer, even another device: clean
    expect([...deviceMarks([u("1", LAPTOP)], null)]).toEqual([]);   // a plain browser tab (no device id), one writer: nothing to tell apart
  });
});

describe("fromHistory without a run record (BUG-DEV-15)", () => {
  const call = tc("toolu_1", "terminal", { command: "sleep 45" });
  const asst = (c = call, content = "") => ({ role: "assistant", content, tool_calls: [c] });
  const toolMsg = (content: string, id = "toolu_1") => ({ role: "tool", tool_call_id: id, content });
  it("failed results followed by a final answer: steps read failed, turn stays done", () => {
    const t = fromHistory([{ role: "user", content: "go" }, asst(), toolMsg("Error: boom"), { role: "assistant", content: "That failed, here is why." }] as never)[1]!;
    expect(t.status).toBe("done");
    expect(t.tools[0]).toMatchObject({ status: "failed" });
    expect(t.tools[0]!.stopped).toBeUndefined();
  });
  it("cancel marker with no answer reads Stopped", () => {
    const t = fromHistory([{ role: "user", content: "go" }, asst(), toolMsg("[Tool execution cancelled by user]")] as never)[1]!;
    expect(t.status).toBe("stopped");
    expect(t.tools[0]).toMatchObject({ status: "failed", stopped: true });
  });
  const ends = [{ role: "user", content: "go" }, asst(tc("a", "terminal", {})), toolMsg("ok", "a"), asst(tc("b", "terminal", {}))] as never;
  it("transcript ending on a tool call with no run record reads Stopped; earlier steps stay done", () => {
    const t = fromHistory(ends)[1]!;
    expect(t.status).toBe("stopped");
    expect(t.tools.map((s) => s.status)).toEqual(["done", "failed"]);
  });
  it("running: true is not Stopped", () => {
    const t = fromHistory(ends, [], { running: true })[1]!;
    expect(t.status).toBe("done");
    expect(t.tools.map((s) => s.status)).toEqual(["done", "done"]);
  });
  it("a run record still wins", () => {
    const t = fromHistory(ends, [{ runId: "r", state: "failed", userText: "go", startedAt: 0, endedAt: 1, stoppedCalls: [], error: "x" }] as never)[1]!;
    expect(t.status).toBe("error");
  });
});

describe("settlePlan", () => {
  const items: PlanItem[] = [{ id: "1", content: "a", status: "completed" }, { id: "2", content: "b", status: "in_progress" }];
  it("streaming leaves the plan alone", () => expect(settlePlan(items, "streaming")).toBe(items));
  it("done completes the in-progress item", () => expect(settlePlan(items, "done").map((i) => i.status)).toEqual(["completed", "completed"]));
  it("stopped and error leave nothing live", () => {
    expect(settlePlan(items, "stopped").map((i) => i.status)).toEqual(["completed", "pending"]);
    expect(settlePlan(items, "error").map((i) => i.status)).toEqual(["completed", "pending"]);
  });
});

describe("replayGate (a tab opened mid-run)", () => {
  it("holds the journal replay and releases it in one batch, then passes live events straight through", () => {
    const seen: number[] = [];
    let settled = 0;
    const g = replayGate<{ seq?: number }>(3, (e) => seen.push(e.seq!), () => { settled++; });
    g.push({ seq: 1 });
    g.push({ seq: 2 });
    expect(seen).toEqual([]);
    g.push({ seq: 3 });
    expect(seen).toEqual([1, 2, 3]);
    expect(settled).toBe(1);
    g.push({ seq: 4 });
    expect(seen).toEqual([1, 2, 3, 4]);
    g.release();
    expect(settled).toBe(1);
  });
  it("releases on demand when the replay never reaches its last row", () => {
    const seen: number[] = [];
    const g = replayGate<{ seq?: number }>(9, (e) => seen.push(e.seq!), () => {});
    g.push({ seq: 1 });
    g.release();
    expect(seen).toEqual([1]);
  });
});

describe("narration (assistant.commentary)", () => {
  it("held-back narration lands between tool groups and survives the final text; streamed narration is not doubled", () => {
    let m = start;
    const run = (ev: ChatEvent) => { m = applyChatEvent(m, ev); };
    run(e("assistant.commentary", { text: "I'll look at the repo first.", already_streamed: false }, { text: "I'll look at the repo first." }));
    run(e("tool.started", { tool_name: "terminal", tool_call_id: "c1", args: { command: "ls" } }, { name: "terminal" }));
    run(e("tool.completed", { tool_name: "terminal", tool_call_id: "c1" }, { name: "terminal" }));
    run(e("assistant.commentary", { text: "Found it; running the tests.", already_streamed: false }, { text: "Found it; running the tests." }));
    run(e("tool.started", { tool_name: "terminal", tool_call_id: "c2", args: { command: "pytest" } }, { name: "terminal" }));
    run(e("tool.completed", { tool_name: "terminal", tool_call_id: "c2" }, { name: "terminal" }));
    run(e("assistant.delta", { delta: "All green." }, { delta: "All green." }));
    run(e("assistant.completed", { content: "All green." }));
    expect(m.content).toBe("I'll look at the repo first.\n\nFound it; running the tests.\n\nAll green.");
    expect(m.tools[0]!.textOffset).toBe("I'll look at the repo first.\n\n".length);
    expect(m.tools[1]!.textOffset).toBe("I'll look at the repo first.\n\nFound it; running the tests.\n\n".length);
    const before = m.content;
    run(e("assistant.commentary", { text: "All green.", already_streamed: true }, { text: "All green." }));
    expect(m.content).toBe(before);
  });
});

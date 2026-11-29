// History with the instance's run outcomes (BUG-CHAT-3): a stopped / failed turn reads the same after a reload as live.
import type { ChatEvent, RunOutcome } from "@hermes/client";
import { describe, expect, it } from "vitest";
import type { PlanItem } from "../components/chat/PlanCard";
import { applyEvent, assistantTurn, keepOutcome, messagesToTurns, settlePlan } from "./turns";

const T = 1_793_287_308_000;
const prompt = "Use the terminal tool to run exactly: `sleep 45`";
const call = { id: "toolu_1", call_id: "toolu_1", type: "function", function: { name: "terminal", arguments: JSON.stringify({ command: "sleep 45" }) } };
const stopped: RunOutcome = { runId: "r1", state: "cancelled", userText: prompt, startedAt: T, endedAt: T + 9700, stoppedCalls: ["toolu_1"] };

describe("messagesToTurns with run outcomes", () => {
  it("a stopped turn stays Stopped and its killed call reads stopped, not a success", () => {
    const msgs = [
      { role: "user", content: prompt, timestamp: T / 1000 },
      { role: "assistant", content: "", tool_calls: [call], timestamp: T / 1000 + 2 },
      { role: "user", content: "ls", timestamp: T / 1000 + 60 },
      { role: "assistant", content: "done", timestamp: T / 1000 + 62 },
    ];
    // Without a recorded outcome the transcript alone still shows the Stop: an unanswered call and no text after it.
    expect(messagesToTurns(msgs)[1]).toMatchObject({ status: "stopped" });
    expect(messagesToTurns(msgs)[1]!.steps[0]).toMatchObject({ status: "failed", stopped: true });
    const turns = messagesToTurns(msgs, [stopped]);
    expect(turns.map((t) => [t.role, t.status])).toEqual([["user", "done"], ["assistant", "stopped"], ["user", "done"], ["assistant", "done"]]);
    expect(turns[1]!.steps[0]).toMatchObject({ callId: "toolu_1", status: "failed", stopped: true });
    expect(turns[1]!.endedAt).toBe(T + 9700);
  });

  it("a stopped step the transcript never stored is drawn from the recorded outcome", () => {
    const o: RunOutcome = { ...stopped, stoppedCalls: ["toolu_9"], stoppedSteps: [{ callId: "toolu_9", name: "terminal", args: { command: "sleep 600" }, preview: "sleep 600", startedAt: T + 2000 }] };
    const turns = messagesToTurns([{ role: "user", content: prompt, timestamp: T / 1000 }], [o]);
    expect(turns.map((t) => [t.role, t.status])).toEqual([["user", "done"], ["assistant", "stopped"]]);
    expect(turns[1]!.steps).toHaveLength(1);
    expect(turns[1]!.steps[0]).toMatchObject({ name: "terminal", callId: "toolu_9", status: "failed", stopped: true, preview: "sleep 600", endedAt: T + 9700 });
    // Stored later: matched by call id, so no second row.
    const both = messagesToTurns([
      { role: "user", content: prompt, timestamp: T / 1000 },
      { role: "assistant", content: "", tool_calls: [{ ...call, id: "toolu_9", call_id: "toolu_9" }], timestamp: T / 1000 + 2 },
    ], [o]);
    expect(both[1]!.steps).toHaveLength(1);
  });

  it("a terminal call that exited non-zero reads failed after a reload", () => {
    const turns = messagesToTurns([
      { role: "user", content: "list it", timestamp: T / 1000 },
      { role: "assistant", content: "", tool_calls: [call], timestamp: T / 1000 + 1 },
      { role: "tool", tool_call_id: "toolu_1", content: JSON.stringify({ output: "ls: /nope: No such file", exit_code: 2, error: null }) },
      { role: "assistant", content: "It does not exist.", timestamp: T / 1000 + 3 },
    ]);
    expect(turns[1]!.steps[0]).toMatchObject({ status: "failed" });
    expect(turns[1]!.steps[0]!.stopped).toBeFalsy();
    expect(turns[1]!.status).toBe("done");
  });

  it("keepOutcome carries over a live stopped step that the stored refresh dropped", () => {
    const stored = messagesToTurns([{ role: "user", content: prompt, timestamp: T / 1000 }, { role: "assistant", content: "partial", timestamp: T / 1000 + 1 }]);
    const live = { id: "live", role: "assistant" as const, text: "partial", status: "stopped" as const, endedAt: T + 5000,
      steps: [{ id: "s1", name: "terminal", args: null, preview: "sleep 600", status: "failed" as const, stopped: true, startedAt: T + 1, endedAt: T + 5000, textOffset: 0, callId: "c1" }] };
    const merged = keepOutcome(stored, live);
    expect(merged[merged.length - 1]!.steps.map((s) => s.callId)).toEqual(["c1"]);
    expect(merged[merged.length - 1]!.status).toBe("stopped");
    expect(keepOutcome(merged, live)[merged.length - 1]!.steps).toHaveLength(1);   // not duplicated
  });

  it("a failed outcome renders as an error with its reason", () => {
    const turns = messagesToTurns([
      { role: "user", content: "go", timestamp: T / 1000 },
      { role: "assistant", content: "Working on it", tool_calls: [call], timestamp: T / 1000 + 1 },
    ], [{ ...stopped, userText: "go", state: "failed", stoppedCalls: [], error: "Model unavailable" }]);
    expect(turns[1]).toMatchObject({ status: "error", error: "Model unavailable" });
    expect(turns[1]!.steps[0]).toMatchObject({ status: "failed" });
    expect(turns[1]!.steps[0]!.stopped).toBeUndefined();
  });

  it("a turn stopped before anything was stored still says Stopped under the prompt", () => {
    const turns = messagesToTurns([{ role: "user", content: prompt, timestamp: T / 1000 }], [stopped]);
    expect(turns.map((t) => [t.role, t.status, t.text])).toEqual([["user", "done", prompt], ["assistant", "stopped", ""]]);
  });

  it("live: the call killed by Stop (tool.failed just before run.cancelled) reads stopped", () => {
    let t = applyEvent(assistantTurn(), { type: "tool.started", name: "terminal", raw: { tool_call_id: "c1", tool_name: "terminal" } } as unknown as ChatEvent);
    t = applyEvent(t, { type: "tool.failed", name: "terminal", raw: { tool_call_id: "c1" } } as unknown as ChatEvent);
    t = applyEvent(t, { type: "run.cancelled", raw: {} } as unknown as ChatEvent);
    expect(t.status).toBe("stopped");
    expect(t.steps[0]).toMatchObject({ status: "failed", stopped: true });
  });
});

describe("messagesToTurns without a run record (BUG-DEV-15)", () => {
  const u = (t: string, ts = 0) => ({ role: "user", content: t, timestamp: T / 1000 + ts });
  const toolMsg = (content: string, ts = 3) => ({ role: "tool", tool_call_id: "toolu_1", content, timestamp: T / 1000 + ts });
  it("failed results followed by a final answer: steps read failed, turn stays done", () => {
    const t = messagesToTurns([u("go"), { role: "assistant", content: "", tool_calls: [call], timestamp: T / 1000 + 1 }, toolMsg("Error: boom"),
      { role: "assistant", content: "That failed, here is why.", timestamp: T / 1000 + 4 }])[1]!;
    expect(t.status).toBe("done");
    expect(t.steps[0]).toMatchObject({ status: "failed" });
    expect(t.steps[0]!.stopped).toBeUndefined();
  });
  it("cancel marker with no answer reads Stopped", () => {
    const t = messagesToTurns([u("go"), { role: "assistant", content: "", tool_calls: [call], timestamp: T / 1000 + 1 }, toolMsg("[Tool execution cancelled by user]")])[1]!;
    expect(t.status).toBe("stopped");
    expect(t.steps[0]).toMatchObject({ status: "failed", stopped: true });
  });
  const ends = [u("go"), { role: "assistant", content: "", tool_calls: [{ ...call, id: "a", call_id: "a" }], timestamp: T / 1000 + 1 }, { role: "tool", tool_call_id: "a", content: "ok", timestamp: T / 1000 + 2 },
    { role: "assistant", content: "", tool_calls: [{ ...call, id: "b", call_id: "b" }], timestamp: T / 1000 + 3 }];
  it("transcript ending on a tool call with no run record reads Stopped; earlier steps stay done", () => {
    const t = messagesToTurns(ends)[1]!;
    expect(t.status).toBe("stopped");
    expect(t.steps.map((s) => s.status)).toEqual(["done", "failed"]);
  });
  it("running: true is not Stopped", () => {
    const t = messagesToTurns(ends, [], { running: true })[1]!;
    expect(t.status).toBe("done");
    expect(t.steps.map((s) => s.status)).toEqual(["done", "done"]);
  });
  it("a run record still wins", () => {
    const t = messagesToTurns(ends, [{ ...stopped, userText: "go", state: "failed", stoppedCalls: [], error: "x" }])[1]!;
    expect(t.status).toBe("error");
  });
});

describe("settlePlan", () => {
  const items: PlanItem[] = [{ id: "1", text: "a", status: "completed" }, { id: "2", text: "b", status: "in_progress" }];
  it("streaming leaves the plan alone", () => expect(settlePlan(items, "streaming")).toBe(items));
  it("done completes the in-progress item", () => expect(settlePlan(items, "done").map((i) => i.status)).toEqual(["completed", "completed"]));
  it("stopped and error leave nothing live", () => {
    expect(settlePlan(items, "stopped").map((i) => i.status)).toEqual(["completed", "pending"]);
    expect(settlePlan(items, "error").map((i) => i.status)).toEqual(["completed", "pending"]);
  });
});

describe("tool.progress on a running step", () => {
  const ev = (type: string, raw: Record<string, unknown>, name = "mcp_files_convert") => ({ type, name, raw } as unknown as ChatEvent);
  it("lands on the running row, keeps the last percent, and leaves thinking deltas on the thinking path", () => {
    let t = applyEvent(assistantTurn(), ev("tool.started", { tool_call_id: "c1", tool_name: "mcp_files_convert" }));
    t = applyEvent(t, ev("tool.progress", { tool_call_id: "c1", tool_name: "mcp_files_convert", percent: 42, message: "Pages 1-10" }));
    expect(t.steps[0]!.progress).toEqual({ percent: 42, message: "Pages 1-10" });
    t = applyEvent(t, ev("tool.progress", { tool_call_id: "c1", tool_name: "mcp_files_convert", percent: null, message: "Pages 11-20" }));
    expect(t.steps[0]!.progress).toEqual({ percent: 42, message: "Pages 11-20" });
    const same = applyEvent(t, ev("tool.progress", { tool_call_id: "nope", percent: 10 }));
    expect(same).toBe(t);
    t = applyEvent(t, ev("tool.progress", { tool_name: "_reasoning", delta: "hmm" }, "_reasoning"));
    expect(t.thinking).toBe("hmm");
    expect(t.steps[0]!.progress?.percent).toBe(42);
    t = applyEvent(t, ev("tool.completed", { tool_call_id: "c1", tool_name: "mcp_files_convert" }));
    expect(applyEvent(t, ev("tool.progress", { tool_call_id: "c1", percent: 90 }))).toBe(t);
  });
});

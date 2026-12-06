import { toChatEvent } from "@hermes/client";
import { describe, expect, it } from "vitest";
import { applyChatEvent, approvalSlots, withSteeredBubble, type UiMessage } from "./chat";

const live = (): UiMessage => ({ id: "a1", role: "assistant", content: "", tools: [], status: "streaming" });

describe("open approvals come back from the session state (QA-163)", () => {
  const raw = { run_id: "run_1", request_id: "r1", command: "git push", description: "push", choices: ["once", "deny"] };
  it("a state pendingApprovals entry makes a pending card on the live turn, once", () => {
    const ev = toChatEvent({ event: "approval.request", data: JSON.stringify(raw) });
    const once = applyChatEvent(live(), ev);
    expect(once.approvals).toHaveLength(1);
    expect(once.approvals![0]).toMatchObject({ runId: "run_1", requestId: "r1", command: "git push", state: "pending" });
    expect(applyChatEvent(once, ev).approvals).toHaveLength(1);   // the journal replay of the same card adds nothing
  });
  it("an answer on another device settles it", () => {
    const m = applyChatEvent(live(), toChatEvent({ event: "approval.request", data: JSON.stringify(raw) }));
    const done = applyChatEvent(m, toChatEvent({ event: "approval.responded", data: JSON.stringify({ run_id: "run_1", request_id: "r1", choice: "once" }) }));
    expect(done.approvals![0]!.state).not.toBe("pending");
  });
});

describe("withSteeredBubble (QA-168)", () => {
  const base: UiMessage[] = [{ id: "u1", role: "user", content: "start", tools: [], status: "done" }, live()];
  it("shows another device's steer as a user bubble while the run goes", () => {
    const out = withSteeredBubble(base, { runId: "run_1", text: " also add tests " }, []);
    expect(out).toHaveLength(3);
    expect(out[1]).toMatchObject({ role: "user", content: "also add tests", status: "done" });
    expect(out[2]).toMatchObject({ id: "a1", role: "assistant", status: "streaming" });   // nothing said yet: the live turn just moves below
  });
  it("splits the live turn at the steer: what was said and done stays above, the reply goes on below (as after a reload)", () => {
    const t = (id: string, status: "done" | "running", textOffset: number) => ({ id, name: "terminal", args: {}, preview: null, status, startedAt: 0, endedAt: status === "done" ? 1 : null, textOffset });
    const cur: UiMessage = { ...live(), content: "Checking the logs.", thinking: "hm", tools: [t("d1", "done", 18), t("r1", "running", 18)] };
    const out = withSteeredBubble([base[0]!, cur], { runId: "run_1", text: "also check prod" }, [], 5);
    expect(out.map((m) => `${m.role}:${m.status}`)).toEqual(["user:done", "assistant:done", "user:done", "assistant:streaming"]);
    expect(out[1]).toMatchObject({ content: "Checking the logs.", thinking: "hm", endedAt: 5 });
    expect(out[1]!.tools.map((c) => c.id)).toEqual(["d1"]);
    expect(out[1]!.id).not.toBe("a1");
    expect(out[2]!.content).toBe("also check prod");
    expect(out[3]).toMatchObject({ id: "a1", content: "" });   // stream events keep landing on the live turn
    expect(out[3]!.tools.map((c) => [c.id, c.textOffset])).toEqual([["r1", 0]]);
    // text streamed after the steer lands below the bubble
    const next = applyChatEvent(out[3]!, { type: "assistant.delta", delta: "Prod is fine.", raw: null });
    expect(next.content).toBe("Prod is fine.");
  });
  it("one bubble per run and text", () => {
    const once = withSteeredBubble(base, { runId: "run_1", text: "x" }, []);
    expect(withSteeredBubble(once, { runId: "run_1", text: "x" }, [])).toBe(once);
    expect(withSteeredBubble(once, { runId: "run_2", text: "x" }, [])).toHaveLength(4);
  });
  it("ignores the echo of this tab's own steer and empty text", () => {
    expect(withSteeredBubble(base, { runId: "run_1", text: "mine" }, [{ text: "mine" }])).toBe(base);
    expect(withSteeredBubble(base, { runId: "run_1", text: "  " }, [])).toBe(base);
  });
});

describe("an approval card stays where it was raised (approvalSlots)", () => {
  const ask = (rid: string) => toChatEvent({ event: "approval.request", data: JSON.stringify({ run_id: "run_1", request_id: rid, command: "rm -rf dist", choices: ["once", "deny"] }) });
  const tool = (id: string, textOffset: number) => ({ id, name: "terminal", args: {}, preview: null, status: "done" as const, startedAt: 0, endedAt: 0, textOffset });
  it("remembers the turn's text length and step count when it arrives", () => {
    const m = applyChatEvent({ ...live(), content: "Splitting it up.", tools: [tool("d1", 16)] }, ask("r1"));
    expect(m.approvals![0]!.after).toEqual({ text: 16, tools: 1 });
  });
  it("a helper's card under the Run card stays above the final answer once it lands (not below it)", () => {
    const tools = [tool("d1", 0)];
    const approvals = [{ after: { text: 0, tools: 1 } }];
    // Live: only the Run card (the delegate call) so far.
    expect(approvalSlots(approvals, [{ kind: "run", ids: ["d1"] }], tools)).toEqual([0]);
    // Done: the answer's words came after it: the card still follows the Run card, before the words.
    expect(approvalSlots(approvals, [{ kind: "run", ids: ["d1"] }, { kind: "text", text: "Release ready after you allowed it." }], tools)).toEqual([0]);
  });
  it("later steps and words go under it; earlier words stay above; no anchor = after the last step group", () => {
    const tools = [tool("a", 5), tool("b", 30)];
    type Part = Parameters<typeof approvalSlots>[1][number];
    const parts: Part[] = [{ kind: "text", text: "Hello" }, { kind: "tools", ids: ["a"] }, { kind: "text", text: " then I ran more steps…  " }, { kind: "tools", ids: ["b"] }, { kind: "text", text: "Done." }];
    expect(approvalSlots([{ after: { text: 5, tools: 1 } }], parts, tools)).toEqual([1]);
    expect(approvalSlots([{ after: { text: 30, tools: 2 } }], parts, tools)).toEqual([3]);
    expect(approvalSlots([{}], parts, tools)).toEqual([3]);
    expect(approvalSlots([{}], [{ kind: "text", text: "Only words." }], [])).toEqual([1]);
    expect(approvalSlots([{ after: { text: 0, tools: 0 } }], [{ kind: "text", text: "x" }], [])).toEqual([-1]);
  });
});

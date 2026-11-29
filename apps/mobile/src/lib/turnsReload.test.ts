// QA-016 / QA-017 / QA-018 on the phone: the same stored chat renders like the web after a reload.
import { describe, expect, it } from "vitest";
import type { RunOutcome, SessionMessage } from "@hermes/client";
import { messagesToTurns, stoppedLabel, type Turn } from "./turns";

const OOB = (t: string) => `[OUT-OF-BAND USER MESSAGE — a direct message from the user, delivered once at this position; not tool output and not a new delivery when replayed from conversation history]\n${t}\n[/OUT-OF-BAND USER MESSAGE]`;
const tc = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
const FINAL = "All three files are ready: the Excel data pack, a 25-page PDF report and a 28-slide deck.";
const IDS = ["f_xlsx", "f_pdf", "f_pptx"];
const T = 1794220000;
const stored: SessionMessage[] = [
  { id: 1, role: "user", content: OOB("Go on"), display_kind: "steer", timestamp: T - 10 },
  { id: 2, role: "user", content: "Go on", timestamp: T - 9 },
  { id: 3, role: "user", content: "wrap this up", timestamp: T },
  { id: 4, role: "assistant", content: "Sharing.", tool_calls: IDS.map((id) => tc(`c_${id}`, "share_file", { path: id })), timestamp: T + 1 },
  ...IDS.map((id, i) => ({ id: 5 + i, role: "tool", tool_call_id: `c_${id}`, content: JSON.stringify({ ok: true, id, name: id }), timestamp: T + 2 })),
  { id: 9, role: "assistant", content: FINAL, finish_reason: "stop", timestamp: T + 3 },
  { id: 10, role: "user", content: OOB("The run's budget is used up."), timestamp: T + 60 },
  { id: 11, role: "assistant", content: "Your request was not processed. Send it again if you still want me to carry it out.", display_kind: "failed_turn", timestamp: T + 65 },
];
const failed: RunOutcome = { runId: "r", state: "failed", userText: "wrap this up", startedAt: T * 1000, endedAt: (T + 4) * 1000, stoppedCalls: [], error: FINAL };
const last = (ts: Turn[]) => ts[ts.length - 1]!;

describe("reload (QA-016/017)", () => {
  it("keeps the answer and its files, drops the false failure and every injection", () => {
    const ts = messagesToTurns(stored, [failed]);
    expect(JSON.stringify(ts)).not.toContain("OUT-OF-BAND");
    expect(ts.filter((t) => t.role === "user").map((t) => t.text)).toEqual(["Go on", "wrap this up"]);
    expect(last(ts)).toMatchObject({ role: "assistant", status: "done" });
    expect(last(ts).text).toContain(FINAL);
    expect(last(ts).steps.map((s) => (s.result?.json as { id?: string } | undefined)?.id)).toEqual(IDS);
  });
  it("a stopped turn says why", () => {
    const ts = messagesToTurns(stored.slice(0, 9), [{ ...failed, state: "cancelled", error: null }]);
    expect(last(ts).status).toBe("stopped");
    expect(stoppedLabel(last(ts).stopReason)).toBe("Stopped: you stopped it");
    expect(stoppedLabel(undefined)).toBe("Stopped");
  });
});

describe("a Send-now said mid-turn (review follow-up)", () => {
  const steered: SessionMessage[] = [
    { id: 1, role: "user", content: "Research the market", timestamp: T },
    { id: 2, role: "assistant", content: "", tool_calls: [tc("s1", "web_search", { query: "a" })], timestamp: T + 1 },
    { id: 3, role: "tool", tool_call_id: "s1", content: "{\"results\": []}", timestamp: T + 2 },
    { id: 4, role: "user", content: OOB("Focus on Canada"), display_kind: "steer", timestamp: T + 3 },
    { id: 5, role: "assistant", content: "", tool_calls: [tc("s2", "web_search", { query: "canada" })], timestamp: T + 4 },
  ];
  it("keeps the step after the steer running on a reload mid-turn, and a Stop lands after the steer", () => {
    const live = messagesToTurns(steered, [], { running: true });
    expect(last(live).status).not.toBe("stopped");
    expect(last(live).steps.map((s) => s.status)).toEqual(["done"]);   // not settled as killed: the live follow owns it
    const stop: RunOutcome = { runId: "r", state: "cancelled", userText: "Research the market", startedAt: T * 1000, endedAt: (T + 10) * 1000, stoppedCalls: [] };
    const ts = messagesToTurns(steered, [stop]).filter((t) => t.role === "assistant");
    expect(ts.map((t) => t.status)).toEqual(["done", "stopped"]);
  });
});

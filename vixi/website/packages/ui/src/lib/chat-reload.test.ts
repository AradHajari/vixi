// QA-016 / QA-017 / QA-018: what a turn showed live is what a reload shows; injections never read as the person's words.
import { describe, expect, it } from "vitest";
import { applyChatEvent, fromHistory, type UiMessage } from "./chat";
import type { ChatEvent, RunOutcome, SessionMessage } from "@hermes/client";

const e = (type: string, raw: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type, raw, ...extra }) as unknown as ChatEvent;
const tc = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
const OOB = (text: string) => `[OUT-OF-BAND USER MESSAGE — a direct message from the user, delivered once at this position; not tool output and not a new delivery when replayed from conversation history]\n${text}\n[/OUT-OF-BAND USER MESSAGE]`;
const FINAL = "All three files are ready: the Excel data pack, a 25-page PDF report and a 28-slide deck.";
const FILES = [["f_xlsx", "Canada_Economy_Data_Pack.xlsx", "spreadsheet"], ["f_pdf", "Canada_Growth_Compact_Report.pdf", "pdf"], ["f_pptx", "Canada_Growth_Compact_Slides.pptx", "presentation"]] as const;
const shared = (id: string, name: string, kind: string) => JSON.stringify({ ok: true, id, name, kind, markdown: `[${name}](hermes-file:${id})` });
const T = 1794220000;

/** The owner's final turn as the instance stored it (state.db rows 3006..3021, trimmed). */
const stored: SessionMessage[] = [
  { id: 2654, role: "user", content: "Give me an excel sheet, a pdf research report and slides", timestamp: T - 900 },
  { id: 2660, role: "user", content: OOB("Go on"), display_kind: "steer", timestamp: T - 800 },
  { id: 2661, role: "assistant", content: "Working on it.", timestamp: T - 799 },
  { id: 2663, role: "user", content: "Go on", timestamp: T - 798 },
  { id: 2664, role: "assistant", content: "Continuing.", timestamp: T - 797 },
  { id: 2729, role: "user", content: OOB("Keep the team small"), display_kind: "steer", timestamp: T - 700 },
  { id: 2730, role: "assistant", content: "Noted.", timestamp: T - 699 },
  { id: 3006, role: "user", content: "Go on, wrap this up", timestamp: T },
  { id: 3015, role: "assistant", content: "Sharing all three files.", tool_calls: FILES.map(([id]) => tc(`call_${id}`, "share_file", { path: id })), timestamp: T + 120 },
  ...FILES.map(([id, name, kind], i) => ({ id: 3016 + i, role: "tool", tool_call_id: `call_${id}`, tool_name: "share_file", content: shared(id, name, kind), timestamp: T + 121 })),
  { id: 3021, role: "assistant", content: FINAL, finish_reason: "stop", timestamp: T + 143 },
];
/** QA-016's false failure: the turn finished, the gateway's lock check failed it afterwards and stored the answer as the error. */
const falseFailure: RunOutcome = { runId: "run_bb95", state: "failed", userText: "Go on, wrap this up", startedAt: T * 1000, endedAt: (T + 144) * 1000, stoppedCalls: [], error: `${FINAL}\n` };

const last = (ms: UiMessage[]) => ms[ms.length - 1]!;
const files = (m: UiMessage) => m.tools.filter((t) => t.name === "share_file").map((t) => (t.result?.json as { id?: string } | undefined)?.id);

describe("stream, then reload (QA-016)", () => {
  it("the reloaded turn has the same text and file cards the live turn showed", () => {
    let live: UiMessage = { id: "a", role: "assistant", content: "", tools: [], status: "streaming" };
    const run = (ev: ChatEvent) => { live = applyChatEvent(live, ev); };
    run(e("message.delta", { delta: "Sharing all three files." }));
    for (const [id, name, kind] of FILES) run(e("tool.started", { tool_name: "share_file", tool_call_id: `call_${id}`, args: { path: id } }, { name: "share_file" }));
    for (const [id, name, kind] of FILES) run(e("tool.completed", { tool_name: "share_file", tool_call_id: `call_${id}`, result: shared(id, name, kind) }, { name: "share_file" }));
    run(e("message.delta", { delta: FINAL }));
    run(e("run.completed", { output: FINAL }));

    const reloaded = last(fromHistory(stored, [falseFailure]));

    expect(reloaded.status).toBe("done");
    expect(reloaded.error).toBeUndefined();
    expect(reloaded.content).toContain(FINAL);
    expect(files(reloaded)).toEqual(["f_xlsx", "f_pdf", "f_pptx"]);
    expect(files(reloaded)).toEqual(files(live));
    expect(reloaded.tools.every((t) => t.status === "done")).toBe(true);
  });

  it("a failure whose error matches the text of a turn the model never finished stays a failure", () => {
    const cut = stored.map((m) => (m.id === 3021 ? { ...m, finish_reason: "length" } : m));
    const t = last(fromHistory(cut, [falseFailure]));
    expect(t.status).toBe("error");
    expect(files(t)).toEqual(["f_xlsx", "f_pdf", "f_pptx"]);
  });

  it("a real failure still reads as one, with everything the turn produced kept", () => {
    const real: RunOutcome = { ...falseFailure, error: "The model provider is unavailable." };
    const t = last(fromHistory(stored, [real]));
    expect(t.status).toBe("error");
    expect(t.error).toBe("The model provider is unavailable.");
    expect(files(t)).toEqual(["f_xlsx", "f_pdf", "f_pptx"]);
    expect(t.content).toContain(FINAL);
  });
});

describe("out-of-band injections (QA-017)", () => {
  it("never renders the protocol marker; the person's Send-now text shows once", () => {
    const users = fromHistory(stored).filter((m) => m.role === "user").map((m) => m.content);
    expect(users.join("\n")).not.toContain("OUT-OF-BAND");
    expect(users.filter((u) => u === "Go on")).toHaveLength(1);              // steer + the stored prompt: one bubble
    expect(users).toContain("Keep the team small");                           // a steer with no repeat: their words, unwrapped
  });

  it("a wrap-up re-sent into the chat as a turn is hidden with the turn it opened", () => {
    const resent: SessionMessage[] = [
      ...stored,
      { id: 3022, role: "user", content: OOB("The run's budget is used up. Stop starting new work."), timestamp: T + 600 },
      { id: 3023, role: "assistant", content: "Your request was not processed. Send it again if you still want me to carry it out.", display_kind: "failed_turn", timestamp: T + 605 },
    ];
    const cancelled: RunOutcome = { runId: "run_d9a3", state: "cancelled", userText: OOB("The run's budget is used up. Stop starting new work."), startedAt: (T + 600) * 1000, endedAt: (T + 605) * 1000, stoppedCalls: [] };
    const ms = fromHistory(resent, [falseFailure, cancelled]);
    expect(JSON.stringify(ms)).not.toContain("OUT-OF-BAND");
    expect(JSON.stringify(ms)).not.toContain("budget is used up");
    expect(last(ms).content).toContain(FINAL);
    expect(last(ms).status).toBe("done");
    expect(files(last(ms))).toEqual(["f_xlsx", "f_pdf", "f_pptx"]);
  });

  it("in a helper's transcript, lead and budget messages are muted team notes", () => {
    const helper: SessionMessage[] = [
      { id: 1, role: "user", content: "RUN CONTEXT (run run_x; you are member sa-2)" },
      { id: 2, role: "assistant", content: "", tool_calls: [tc("w1", "web_search", { query: "a" })] },
      { id: 3, role: "tool", tool_call_id: "w1", content: "{\"results\": []}" },
      { id: 4, role: "user", content: OOB("Lead update: go for depth."), display_kind: "steer" },
      { id: 5, role: "assistant", content: "", tool_calls: [tc("w2", "web_search", { query: "b" }), tc("w3", "web_search", { query: "c" })] },
      { id: 6, role: "tool", tool_call_id: "w2", content: "<untrusted_tool_result source=\"web_search\">\nDATA\n{\"success\": false, \"error\": \"Interrupted\"}" },
      { id: 7, role: "tool", tool_call_id: "w3", content: "<untrusted_tool_result source=\"web_search\">\nDATA\n{\"error\": \"Stopped: the budget is used up and this helper was asked to wrap up. Return your result now.\"}" },
      { id: 8, role: "user", content: OOB("The run's budget is used up."), display_kind: "steer" },
    ];
    const ms = fromHistory(helper, [], { transcript: "helper" });
    const notes = ms.filter((m) => m.teamNote).map((m) => m.content);
    expect(notes).toEqual(["Lead update: go for depth.", "The run's budget is used up."]);
    expect(ms.filter((m) => m.role === "user" && !m.teamNote).map((m) => m.content)).toEqual(["RUN CONTEXT (run run_x; you are member sa-2)"]);
    const stopped = ms.find((m) => m.status === "stopped")!;
    expect(stopped.stopReason).toEqual({ kind: "text", text: "the budget is used up and this helper was asked to wrap up" });
    expect(stopped.tools).toHaveLength(2);                                   // what ran before the stop stays
  });
});

describe("stopped turns say why (QA-018)", () => {
  it("a Stop the person pressed keeps the turn's text and files", () => {
    const stop: RunOutcome = { runId: "r", state: "cancelled", userText: "Go on, wrap this up", startedAt: T * 1000, endedAt: (T + 150) * 1000, stoppedCalls: [] };
    const t = last(fromHistory(stored, [stop]));
    expect(t.status).toBe("stopped");
    expect(t.stopReason).toEqual({ kind: "user" });
    expect(files(t)).toEqual(["f_xlsx", "f_pdf", "f_pptx"]);
    expect(t.content).toContain(FINAL);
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
  it("a reload while the turn still runs keeps the step after the steer running", () => {
    const ms = fromHistory(steered, [], { running: true });
    expect(ms.filter((m) => m.role === "user").map((m) => m.content)).toEqual(["Research the market", "Focus on Canada"]);
    const after = last(ms);
    expect(after.status).not.toBe("stopped");
    expect(after.tools.map((t) => [t.status, !!t.stopped])).toEqual([["done", false]]);   // not settled as killed: the live follow owns it
  });
  it("a Stop after the steer marks the part after it, not the part before", () => {
    const stop: RunOutcome = { runId: "r", state: "cancelled", userText: "Research the market", startedAt: T * 1000, endedAt: (T + 10) * 1000, stoppedCalls: [] };
    const ms = fromHistory(steered, [stop]);
    const assistants = ms.filter((m) => m.role === "assistant");
    expect(assistants.map((m) => m.status)).toEqual(["done", "stopped"]);
    expect(last(ms).stopReason).toEqual({ kind: "user" });
  });
  it("a turn Send now ended reads as done with its answer kept, never \"Stopped: you stopped it\" (owner 2026-11-23)", () => {
    const sent: RunOutcome = { runId: "r", state: "cancelled", by: "send_now", userText: "Research the market", startedAt: T * 1000, endedAt: (T + 10) * 1000, stoppedCalls: [] };
    const ms = fromHistory(steered, [sent]);
    const a = last(ms);
    expect(a.status).toBe("done");
    expect(a.stopReason).toBeUndefined();
    // the same record without `by` is the person's Stop
    expect(last(fromHistory(steered, [{ ...sent, by: undefined }])).stopReason).toEqual({ kind: "user" });
  });
});

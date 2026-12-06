// Owner 2026-11-25: after a compaction the summary and the "Continue from the compressed conversation context" marker showed as
// messages the person had sent. They are scaffolding: no bubble, and the divider opens to the summary instead.
import { describe, expect, it } from "vitest";
import { compactionSummaryOf, injectedUserRows, isCompactionRow, splitCompaction } from "@hermes/client";
import { fromHistory } from "./chat";

const PREFIX = "[CONTEXT COMPACTION — REFERENCE ONLY] Earlier turns were compacted into the summary below. This is a handoff. The current session state (files, config, etc.) may reflect work described here — avoid repeating it:";
const SUMMARY = `${PREFIX}\n\n## Goal\nRun the AP admin locally.\n\n[Live state at compaction — what is still running for this chat]\n- command nproc_1 on Mac: exec sam local start-api`;
const CONTINUE = "Continue from the compressed conversation context above. This is not a new message: carry on with the work in progress where you left off until it is done, without stopping to report progress or to ask whether to go on.";

describe("compaction scaffolding rows", () => {
  it("recognises the summary carrier and every wording of the continuation marker", () => {
    expect(isCompactionRow(SUMMARY)).toBe(true);
    expect(isCompactionRow(CONTINUE)).toBe(true);
    expect(isCompactionRow("Continue from the compressed conversation context above. This marker exists because no human user turn was available.")).toBe(true);
    expect(isCompactionRow("[CONTEXT SUMMARY]: old")).toBe(true);
    expect(isCompactionRow("go on")).toBe(false);
    expect(isCompactionRow("Continue from the compressed notes I wrote")).toBe(false);
  });
  it("takes the summary without upstream's preamble", () => {
    expect(compactionSummaryOf(SUMMARY)).toMatch(/^## Goal/);
    expect(compactionSummaryOf(SUMMARY)).not.toMatch(/REFERENCE ONLY/);
    expect(compactionSummaryOf(CONTINUE)).toBeNull();
  });
  it("never shows them as the person's bubbles, and the divider carries the summary", () => {
    const msgs = [
      { id: 1, role: "user", content: "run the AP admin locally" }, { id: 2, role: "assistant", content: "On it." },
      { id: 3, role: "user", content: SUMMARY }, { id: 4, role: "user", content: CONTINUE },
      { id: 5, role: "assistant", content: "Continuing." }, { id: 6, role: "user", content: "go on" },
    ];
    const hidden = injectedUserRows(msgs as never);
    expect(hidden.get(2)).toEqual({ show: "hidden" });
    expect(hidden.get(3)).toEqual({ show: "hidden" });
    const ui = fromHistory(msgs as never);
    expect(ui.filter((m) => m.role === "user").map((m) => m.content)).toEqual(["run the AP admin locally", "go on"]);
    const divider = ui.find((m) => m.contextBefore);
    expect(divider?.contextBefore?.summary).toMatch(/^## Goal/);
  });
  const END = "--- END OF CONTEXT SUMMARY — respond to the message below, not the summary above ---";
  it("a summary folded in front of the person's real request: the request stays their bubble, the summary goes to the block", () => {
    const msgs = [
      { id: 1, role: "user", content: "first ask" }, { id: 2, role: "assistant", content: "Done." },
      { id: 3, role: "user", content: `${SUMMARY}\n\n${END}\n\nnow fix the login test` }, { id: 4, role: "assistant", content: "Fixed." },
    ];
    expect(isCompactionRow(msgs[2]!.content)).toBe(false);
    const ui = fromHistory(msgs as never);
    expect(ui.filter((m) => m.role === "user").map((m) => m.content)).toEqual(["first ask", "now fix the login test"]);
    expect(ui.find((m) => m.contextBefore)?.contextBefore?.summary).toMatch(/^## Goal/);
    expect(ui.some((m) => /CONTEXT COMPACTION|END OF CONTEXT/.test(m.content))).toBe(false);
  });
  it("a standalone summary stored as an ASSISTANT row is not Vixi's words", () => {
    const msgs = [
      { id: 1, role: "user", content: "first ask" }, { id: 2, role: "assistant", content: `${SUMMARY}\n\n${END}` },
      { id: 3, role: "user", content: "go on" }, { id: 4, role: "assistant", content: "Going on." },
    ];
    const ui = fromHistory(msgs as never);
    expect(ui.some((m) => /CONTEXT COMPACTION|## Goal/.test(m.content))).toBe(false);
    expect(ui.find((m) => m.contextBefore)?.contextBefore?.summary).toMatch(/^## Goal/);
  });
  it("[PRIOR CONTEXT] carried row: its own words stay, the appended summary is taken out", () => {
    const row = `[PRIOR CONTEXT — for reference only; not a new message]\nI looked at the logs.\n\n[END OF PRIOR CONTEXT — COMPACTION SUMMARY BELOW]\n\n${SUMMARY}\n\n${END}`;
    expect(splitCompaction(row)).toEqual({ summary: expect.stringMatching(/^## Goal/), rest: "I looked at the logs." });
    const ui = fromHistory([{ id: 1, role: "user", content: "check logs" }, { id: 2, role: "assistant", content: row }] as never);
    expect(ui.find((m) => m.role === "assistant")?.content).toBe("I looked at the logs.");
  });
  it("a clean marker row (display_kind compaction, any role) is never a message; its content is the summary", () => {
    const msgs = [
      { id: 1, role: "user", content: "first ask" }, { id: 2, role: "assistant", content: "Done." },
      { id: 3, role: "system", display_kind: "compaction", content: "## Goal\nKeep going." }, { id: 4, role: "user", content: "next" },
    ];
    const ui = fromHistory(msgs as never);
    expect(ui.map((m) => m.content)).toEqual(["first ask", "Done.", "next"]);
    expect(ui[2]!.contextBefore?.summary).toBe("## Goal\nKeep going.");
  });
  it("plain text is never taken for a compaction", () => {
    expect(splitCompaction("please summarise [CONTEXT COMPACTION] docs")).toBeNull();
    expect(splitCompaction("hello")).toBeNull();
  });
});

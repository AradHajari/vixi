import { describe, expect, it } from "vitest";
import { TRANSCRIPT_POLL_LIMIT, browsingAfter, documentAppState, nextPollLimit, transcriptPollDue } from "./transcript-poll";

describe("transcript poll gate", () => {
  const base = { browsing: true, inFlight: false, aborted: false };
  it("ticks only while browsing, idle, alive and on screen", () => {
    expect(transcriptPollDue({ ...base, appState: documentAppState({ visibilityState: "visible", hidden: false }) })).toBe(true);
    expect(transcriptPollDue({ ...base, appState: documentAppState({ visibilityState: "hidden", hidden: true }) })).toBe(false);
    expect(transcriptPollDue({ ...base, inFlight: true, appState: "active" })).toBe(false);
    expect(transcriptPollDue({ ...base, aborted: true, appState: "active" })).toBe(false);
    expect(transcriptPollDue({ ...base, browsing: false, appState: "active" })).toBe(false);
  });
  it("keeps the 200-row page until a page loses the turn's user row", () => {
    expect(nextPollLimit(TRANSCRIPT_POLL_LIMIT, { rows: [{ role: "user" }, { role: "assistant" }], more: true })).toBe(200);
    expect(nextPollLimit(TRANSCRIPT_POLL_LIMIT, { rows: [{ role: "tool" }], more: true })).toBeUndefined();
    expect(nextPollLimit(TRANSCRIPT_POLL_LIMIT, { rows: [{ role: "tool" }], more: false })).toBe(200);
  });
  it("browsing follows the latest tool", () => {
    expect(browsingAfter(false, { type: "tool.started", name: "browser_navigate" })).toBe(true);
    expect(browsingAfter(true, { type: "tool.started", name: "terminal" })).toBe(false);
    expect(browsingAfter(true, { type: "message.delta" })).toBe(true);
  });
});

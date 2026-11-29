import { describe, expect, it } from "vitest";
// The rules live in @hermes/client (packages/client/src/transcript-poll.ts); useChat imports them from there, no local copy.
import { TRANSCRIPT_POLL_LIMIT, browsingAfter, nextPollLimit, transcriptPollDue } from "@hermes/client";

describe("browsing transcript poll", () => {
  it("stops browsing when the turn moves on to a non-browser tool", () => {
    let b = browsingAfter(false, { type: "tool.started", name: "browser_navigate" });
    expect(b).toBe(true);
    b = browsingAfter(b, { type: "message.delta" });
    expect(b).toBe(true);
    b = browsingAfter(b, { type: "tool.started", name: "terminal" });
    expect(b).toBe(false);
  });
  it("only ticks while browsing, idle, alive and on screen", () => {
    const base = { browsing: true, inFlight: false, aborted: false, appState: "active" };
    expect(transcriptPollDue(base)).toBe(true);
    expect(transcriptPollDue({ ...base, appState: "background" })).toBe(false);
    expect(transcriptPollDue({ ...base, browsing: false })).toBe(false);
    expect(transcriptPollDue({ ...base, inFlight: true })).toBe(false);
    expect(transcriptPollDue({ ...base, aborted: true })).toBe(false);
  });
  it("reads a bounded page, not the whole chat", () => {
    expect(TRANSCRIPT_POLL_LIMIT).toBe(200);
  });
  it("falls back to the default page once the turn outgrew the bounded one", () => {
    const tools = Array.from({ length: 200 }, () => ({ role: "tool" }));
    expect(nextPollLimit(200, { rows: tools, more: true })).toBeUndefined();
    expect(nextPollLimit(200, { rows: [{ role: "user" }, ...tools.slice(1)], more: true })).toBe(200);
    expect(nextPollLimit(200, { rows: tools.slice(0, 5), more: false })).toBe(200);
    expect(nextPollLimit(undefined, { rows: tools, more: true })).toBeUndefined();
  });
});

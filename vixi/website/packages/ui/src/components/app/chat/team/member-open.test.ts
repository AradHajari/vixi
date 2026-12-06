import { describe, expect, it } from "vitest";
import { memberChatBody, turnsPending } from "./member-open";

describe("a helper chat opens at once from the tree's data (S12 F4)", () => {
  it("shows the thread (task, sub-helpers, asks, wait line) while the transcript is still loading", () => {
    expect(memberChatBody({ gone: false, txState: "loading", task: "Tidy scratch folders", hasNode: true })).toBe("thread");
    expect(memberChatBody({ gone: false, txState: "loading", task: "", hasNode: true })).toBe("thread");
    expect(memberChatBody({ gone: false, txState: "loading", task: "From the stored goal", hasNode: false })).toBe("thread");
    expect(turnsPending({ txState: "loading" })).toBe(true);
  });
  it("shows the whole skeleton only on a cold link with nothing known", () => {
    expect(memberChatBody({ gone: false, txState: "loading", task: "", hasNode: false })).toBe("skeleton");
  });
  it("ready, error and gone win as before; turns are drawn once ready", () => {
    expect(memberChatBody({ gone: false, txState: "ready", task: "", hasNode: false })).toBe("thread");
    expect(turnsPending({ txState: "ready" })).toBe(false);
    expect(memberChatBody({ gone: false, txState: "error", task: "x", hasNode: true })).toBe("error");
    expect(memberChatBody({ gone: true, txState: "loading", task: "x", hasNode: true })).toBe("gone");
  });
});

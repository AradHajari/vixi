// Approve / Deny from a web push notice (sw.js -> ?approve=&choice=): which card it may answer. Never money.
import { describe, expect, it } from "vitest";
import type { UiApproval, UiMessage } from "./chat";
import { findNoticeCard, noticeApproval, noticeMayAnswer } from "./notice-actions";

const card = (o: Partial<UiApproval> = {}): UiApproval => ({ runId: "run_1", requestId: "req_1", command: "ls", description: "List files", choices: ["once", "deny"], state: "pending", ...o });
const msg = (id: string, approvals: UiApproval[]): UiMessage => ({ id, role: "assistant", content: "", tools: [], status: "streaming", approvals });

describe("notice approval params", () => {
  it("reads approve + choice, and nothing else", () => {
    expect(noticeApproval(new URLSearchParams("s=c1&approve=run_1&choice=once"))).toEqual({ id: "run_1", choice: "once" });
    expect(noticeApproval(new URLSearchParams("approve=req_1&choice=deny"))).toEqual({ id: "req_1", choice: "deny" });
    expect(noticeApproval(new URLSearchParams("approve=run_1&choice=always"))).toBeNull(); // never a wider grant
    expect(noticeApproval(new URLSearchParams("approve=run_1"))).toBeNull();
    expect(noticeApproval(new URLSearchParams("s=c1"))).toBeNull();
  });
});

describe("which card a notice may answer", () => {
  it("only a pending, ordinary card: never money, a paid tool or a device-checked one", () => {
    expect(noticeMayAnswer(card())).toBe(true);
    expect(noticeMayAnswer(card({ state: "approved" }))).toBe(false);
    expect(noticeMayAnswer(card({ kind: "payment", sensitive: true }))).toBe(false);
    expect(noticeMayAnswer(card({ kind: "money" }))).toBe(false);
    expect(noticeMayAnswer(card({ cost: { amount: 1 } as never }))).toBe(false);
    expect(noticeMayAnswer(card({ sensitive: true, kind: "merge" }))).toBe(false);
    expect(noticeMayAnswer(card({ hold: true }))).toBe(false);
    expect(noticeMayAnswer(card({ description: "Buy the flight", sensitive: undefined }))).toBe(false); // older server: words decide
  });

  it("finds the card by request id, else the one pending card of the run", () => {
    const ms = [msg("m1", [card({ state: "denied", requestId: "old" })]), msg("m2", [card({ requestId: "req_2" })])];
    expect(findNoticeCard(ms, "req_2")).toMatchObject({ msgId: "m2", blocked: false });
    expect(findNoticeCard(ms, "run_1")).toMatchObject({ msgId: "m2", card: { requestId: "req_2" } });
    expect(findNoticeCard(ms, "old")).toBeNull(); // answered already: nothing to do
    expect(findNoticeCard([msg("m", [card({ requestId: "a" }), card({ requestId: "b" })])], "run_1")).toBeNull(); // which one? none
    expect(findNoticeCard([msg("m", [card({ kind: "payment", sensitive: true })])], "req_1")).toMatchObject({ blocked: true });
  });
});

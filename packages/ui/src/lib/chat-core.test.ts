import { describe, expect, it } from "vitest";
import { HermesApiError } from "@hermes/client";
import { WINDOW, prependRows, renameFailure, wakeRetryMs, wakeState, windowStart } from "./chat-core";

describe("wakeState", () => {
  it("429 instance_unavailable is the line, 503 / asleep is waking, others are real errors", () => {
    expect(wakeState(new HermesApiError(429, "instance_unavailable", "x"))).toBe("queued");
    expect(wakeState(new HermesApiError(503, "instance_unavailable", "x"))).toBe("waking");
    expect(wakeState(new HermesApiError(503, "instance_asleep", "x"))).toBe("waking");
    expect(wakeState(new HermesApiError(429, "plan_limit", "x"))).toBeNull();
    expect(wakeState(new Error("boom"))).toBeNull();
  });
  it("backs off", () => { expect(wakeRetryMs(0)).toBeLessThan(wakeRetryMs(2)); });
});

describe("renameFailure", () => {
  it("hides server text", () => {
    expect(renameFailure(new Error("Title 'x' is already in use by session api_1_f26"))).toBe("taken");
    expect(renameFailure(new Error("Title too long (335 chars, max 100)"))).toBe("tooLong");
    expect(renameFailure(new Error("nope"))).toBe("failed");
  });
});

describe("history windows", () => {
  it("prepends older rows without duplicating", () => {
    expect(prependRows([{ id: 1 }, { id: 2 }, { id: 3 }], [{ id: 3 }, { id: 4 }]).map((r) => r.id)).toEqual([1, 2, 3, 4]);
  });
  it("draws the newest WINDOW first and grows", () => {
    expect(windowStart(50, 0)).toBe(0);
    expect(windowStart(500, 0)).toBe(500 - WINDOW);
    expect(windowStart(500, 300)).toBe(200);
  });
});

describe("runError hides raw provider text", () => {
  it("never shows CLI hints or provider words", async () => {
    const { runError } = await import("./chat");
    const raw = "custom rejected this request as malformed. Start a clean session with /new or switch models with /model; run `hermes doctor`. Provider said: HTTP 422: Budget";
    const out = runError({ code: "agent_error", error: raw });
    expect(out).not.toMatch(/hermes|doctor|\/new|\/model|HTTP|Provider/);
    expect(runError({ code: "provider_busy", error: "Vixi is busy right now. Give it a minute, then press Try again." })).toMatch(/busy/);
  });
});

// sf3-page: a chat opens on its newest page and draws its newest turns; older pages slot in front.
import { overLatest, storedAhead, turnStart } from "./chat-core";
describe("paged history", () => {
  const u = (id: string, teamNote = false) => ({ id, role: "user", teamNote });
  const a = (id: string) => ({ id, role: "assistant" });
  it("turnStart draws the newest N turns (team notes are not turns)", () => {
    const ms = [u("1"), a("2"), u("3"), a("4"), u("n", true), u("5"), a("6")];
    expect(turnStart(ms, 1)).toBe(5);
    expect(turnStart(ms, 2)).toBe(2);
    expect(turnStart(ms, 3)).toBe(0);
    expect(turnStart(ms, 30)).toBe(0);
    expect(turnStart([], 30)).toBe(0);
  });
  it("overLatest keeps older pages in front of a newer read, and starts over when they no longer meet", () => {
    const r = (...ids: number[]) => ids.map((id) => ({ id }));
    expect(overLatest(r(1, 2, 3, 4, 5), r(4, 5, 6), true)!.map((x) => x.id)).toEqual([1, 2, 3, 4, 5, 6]);
    // A rewind cut the tail: the stored page replaces it.
    expect(overLatest(r(1, 2, 3, 4, 5), r(3, 7), true)!.map((x) => x.id)).toEqual([1, 2, 3, 7]);
    expect(overLatest(r(1, 2, 3), r(9, 10), true)).toBeNull();
    // The whole chat fits in the page: the page alone.
    expect(overLatest(r(1, 2, 3), r(2, 3), false)!.map((x) => x.id)).toEqual([2, 3]);
  });
  it("storedAhead compares only the stretch the newest page covers", () => {
    const shown = [u("1"), a("2"), u("3"), a("4"), u("5"), a("6")];
    expect(storedAhead([u("3"), a("4"), u("5"), a("6")], shown)).toBe(false);
    expect(storedAhead([u("5"), a("6"), u("7"), a("8")], shown)).toBe(true);
    // A bubble sent in this tab has a local id: the counts still match.
    expect(storedAhead([u("5"), a("6"), u("7")], [...shown.slice(0, 5), u("u-x")])).toBe(false);
  });
});

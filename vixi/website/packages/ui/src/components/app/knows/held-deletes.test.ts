import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemNode } from "@hermes/client";
import { HeldDeletes, withoutHeld, type HeldDelete } from "./held-deletes";

const fact = (text: string) => ({ text, date: "2026-10-03", source: "import" });
const tree = (): MemNode[] => [{
  path: "preferences", name: "preferences", summary: "", count: 3, facts: [fact("likes hiking")] as MemNode["facts"],
  children: [{ path: "preferences/tea", name: "tea", summary: "", count: 2, facts: [fact("oolong"), fact("sencha")] as MemNode["facts"], children: [] }],
}];

describe("withoutHeld", () => {
  it("returns the same tree when nothing is held", () => { const t = tree(); expect(withoutHeld(t, [])).toBe(t); });
  it("hides a held fact and lowers every count above it", () => {
    const out = withoutHeld(tree(), [{ path: "preferences/tea", text: "oolong" }]);
    expect(out[0]!.count).toBe(2);
    expect(out[0]!.children[0]!.count).toBe(1);
    expect(out[0]!.children[0]!.facts.map((f) => f.text)).toEqual(["sencha"]);
    expect(out[0]!.facts.map((f) => f.text)).toEqual(["likes hiking"]);
  });
  it("matches by place and text: the same words elsewhere stay", () => {
    const out = withoutHeld(tree(), [{ path: "preferences", text: "oolong" }]);
    expect(out[0]!.children[0]!.facts).toHaveLength(2);
    expect(out[0]!.count).toBe(3);
  });
  it("keeps the facts it shows untouched (source and date)", () => {
    const out = withoutHeld(tree(), [{ path: "preferences/tea", text: "oolong" }]);
    expect(out[0]!.children[0]!.facts[0]).toEqual(fact("sencha"));
  });
});

describe("HeldDeletes", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const make = (opts: { fail?: boolean; waiting?: () => boolean } = {}) => {
    const sent: Array<HeldDelete & { leaving: boolean }> = [];
    const seen: Array<{ list: HeldDelete[]; settled?: { item: HeldDelete; error?: unknown } }> = [];
    const closed: string[] = [];
    const h = new HeldDeletes({
      send: async (d, o) => { sent.push({ ...d, leaving: o.leaving }); if (opts.fail) throw new Error("offline"); },
      changed: (list, settled) => seen.push({ list, settled }),
      closing: (key) => closed.push(key),
      waiting: opts.waiting,
    });
    return { h, sent, seen, closed };
  };

  it("sends nothing while Undo is on offer, and Undo sends nothing at all", async () => {
    const { h, sent } = make();
    const key = h.hold({ path: "a", text: "x" });
    await vi.advanceTimersByTimeAsync(7900);
    expect(sent).toHaveLength(0);
    expect(h.undo(key)).toBe(true);
    await vi.advanceTimersByTimeAsync(20000);
    expect(sent).toHaveLength(0);
    expect(h.list()).toEqual([]);
  });

  it("sends the delete once when the offer ends", async () => {
    const { h, sent, seen, closed } = make();
    const key = h.hold({ path: "a", text: "x" });
    await vi.advanceTimersByTimeAsync(8000);
    expect(closed).toEqual([key]);
    expect(sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(250);
    expect(sent).toEqual([{ path: "a", text: "x", leaving: false }]);
    expect(seen.at(-1)).toEqual({ list: [], settled: { item: { path: "a", text: "x" } } });
    expect(h.undo(key)).toBe(false);
    await vi.advanceTimersByTimeAsync(20000);
    expect(sent).toHaveLength(1);
  });

  it("waits while the Undo is under the pointer or the keyboard", async () => {
    let over = true;
    const { h, sent } = make({ waiting: () => over });
    const key = h.hold({ path: "a", text: "x" });
    await vi.advanceTimersByTimeAsync(12000);
    expect(sent).toHaveLength(0);
    expect(h.list()).toHaveLength(1);
    over = false;
    await vi.advanceTimersByTimeAsync(650);
    expect(sent).toHaveLength(1);
    expect(h.undo(key)).toBe(false);
  });

  it("a press on Undo while it is leaving the screen still counts", async () => {
    const { h, sent, closed } = make();
    const key = h.hold({ path: "a", text: "x" });
    await vi.advanceTimersByTimeAsync(8100);
    expect(closed).toEqual([key]);
    expect(h.undo(key)).toBe(true);
    await vi.advanceTimersByTimeAsync(20000);
    expect(sent).toHaveLength(0);
  });

  it("flush sends every held delete at once, marked as leaving, each only once", async () => {
    const { h, sent, closed } = make();
    h.hold({ path: "a", text: "x" });
    h.hold({ path: "b", text: "y" });
    h.flush(); h.flush();
    expect(closed).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(20000);
    expect(sent).toEqual([{ path: "a", text: "x", leaving: true }, { path: "b", text: "y", leaving: true }]);
  });

  it("a failed delete reports the error with the fact, so the page can show it again", async () => {
    const { h, seen } = make({ fail: true });
    h.hold({ path: "a", text: "x" });
    await vi.advanceTimersByTimeAsync(8250);
    const last = seen.at(-1)!;
    expect(last.list).toEqual([]);
    expect(last.settled?.item).toEqual({ path: "a", text: "x" });
    expect(last.settled?.error).toBeInstanceOf(Error);
  });

  it("deleting the same fact again restarts its offer instead of sending twice", async () => {
    const { h, sent } = make();
    h.hold({ path: "a", text: "x" });
    await vi.advanceTimersByTimeAsync(5000);
    h.hold({ path: "a", text: "x" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(3250);
    expect(sent).toHaveLength(1);
  });
});

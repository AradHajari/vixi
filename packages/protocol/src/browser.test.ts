import { describe, expect, it } from "vitest";
import { EMPTY_BROWSER_VIEW, mergeBrowserFrame, mergeBrowserView, parseBrowserFrame, parseBrowserView, type BrowserView } from "./browser.ts";

const tab = (id: string, o: object = {}) => ({ id, title: "T", url: "https://a.test", active: false, loading: false, busy: false, openedBy: "agent", handoff: null, lastActivityAt: 1, ...o });
const view = (o: Partial<Record<string, unknown>> = {}) => ({ version: 1, state: "ready", epoch: "e", seq: 1, tabs: [tab("a", { active: true })], pointer: null, pointerEvents: [], ...o });
const ptr = (o: object = {}) => ({ tab: "a", x: 10, y: 10, w: 100, h: 50, kind: "down", seq: 1, at: 1, source: "agent", ...o });

describe("parseBrowserView", () => {
  it("accepts a valid view and drops unknown fields", () => {
    const v = parseBrowserView(view({ extra: 1, tabs: [{ ...tab("a"), secret: "x" }] }));
    expect(v.tabs[0]).not.toHaveProperty("secret");
    expect(v).not.toHaveProperty("extra");
  });
  it.each([
    ["wrong version", view({ version: 2 })],
    ["duplicate tabs", view({ tabs: [tab("a"), tab("a")] })],
    ["two active tabs", view({ tabs: [tab("a", { active: true }), tab("b", { active: true })] })],
    ["too many tabs", view({ tabs: Array.from({ length: 33 }, (_, i) => tab(String(i))) })],
    ["pointer outside viewport", view({ pointer: ptr({ x: 101 }) })],
    ["bad pointer kind", view({ pointerEvents: [ptr({ kind: "drag" })] })],
    ["too many pointer events", view({ pointerEvents: Array.from({ length: 33 }, (_, i) => ptr({ seq: i + 1 })) })],
    ["busy with a handoff", view({ tabs: [tab("a", { busy: true, handoff: { message: "x", at: 1 } })] })],
    ["missing busy", view({ tabs: [(({ busy, ...r }) => r)(tab("a") as Record<string, unknown>)] })],
    ["bad handoff", view({ tabs: [tab("a", { handoff: { message: 1, at: 1 } })] })],
  ])("rejects %s", (_n, v) => { expect(() => parseBrowserView(v)).toThrow(); });
  it("accepts the empty view", () => { expect(parseBrowserView(EMPTY_BROWSER_VIEW)).toEqual(EMPTY_BROWSER_VIEW); });
});

describe("parseBrowserFrame", () => {
  it("accepts base64 and rejects junk or oversize", () => {
    expect(parseBrowserFrame({ tab: "a", id: 1, w: 10, h: 10, at: 1, data: "QUJD" }).data).toBe("QUJD");
    expect(() => parseBrowserFrame({ tab: "a", id: 1, w: 10, h: 10, at: 1, data: "not base64!" })).toThrow();
    expect(() => parseBrowserFrame({ tab: "a", id: 1, w: 0, h: 10, at: 1, data: "QUJD" })).toThrow();
    expect(() => parseBrowserFrame({ tab: "a", id: 1, w: 1, h: 1, at: 1, data: "A".repeat(2_000_004) })).toThrow();
  });
});

describe("merge", () => {
  it("ignores an older view of the same epoch but accepts a new epoch", () => {
    const a = parseBrowserView(view({ seq: 5 })) as BrowserView;
    expect(mergeBrowserView(a, parseBrowserView(view({ seq: 4 })))).toBe(a);
    const fresh = parseBrowserView(view({ seq: 1, epoch: "f" }));
    expect(mergeBrowserView(a, fresh)).toBe(fresh);
  });
  it("keeps the newer frame", () => {
    const f = (id: number, at: number) => ({ tab: "a", id, w: 1, h: 1, at, data: "" });
    expect(mergeBrowserFrame(f(5, 5), f(4, 4)).id).toBe(5);
    expect(mergeBrowserFrame(f(5, 5), f(6, 6)).id).toBe(6);
    expect(mergeBrowserFrame(undefined, f(1, 1)).id).toBe(1);
  });
});

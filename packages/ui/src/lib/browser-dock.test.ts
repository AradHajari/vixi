import { describe, expect, it } from "vitest";
import type { BrowserTab, BrowserView } from "@hermes/protocol";
import {
  browserTurnLive, cursorAction, cursorFor, dockOpen, easeStep, isBrowserTool, keyToInput, mergeClosed, needsAttention, pickActive, pointerFraction, scaleToFrame, shownTabs, tabStatus, userCanDrive, visibleTabs,
} from "./browser-dock";

const tab = (id: string, o: Partial<BrowserTab> = {}): BrowserTab =>
  ({ id, title: id, url: `https://${id}.test`, active: false, loading: false, busy: false, openedBy: "agent", handoff: null, lastActivityAt: 1000, ...o });
const handoff = (at = 1) => ({ message: "Sign in", at });

describe("isBrowserTool", () => {
  it("matches the cloud browser and handoff tools only", () => {
    for (const n of ["browser_exec", "browser_navigate", "mcp__x__browser_click", "user_browser_open", "browser_handoff"]) expect(isBrowserTool(n)).toBe(true);
    for (const n of ["terminal", "web_search", "request_payment", "my_browser"]) expect(isBrowserTool(n)).toBe(false);
  });
});

describe("tabs", () => {
  it("hides dismissed tabs and puts handoffs first", () => {
    const t = visibleTabs([tab("a", { lastActivityAt: 1 }), tab("b", { handoff: handoff(), lastActivityAt: 5 }), tab("c")], new Set(["c"]));
    expect(t.map((x) => x.id)).toEqual(["b", "a"]);
  });
  it("front tab: the user's pick, else a handoff, else the active one, else the newest", () => {
    const tabs = [tab("a", { active: true }), tab("b", { handoff: handoff() }), tab("c", { lastActivityAt: 9 })];
    expect(pickActive(tabs, "c")?.id).toBe("c");
    expect(pickActive(tabs, "gone")?.id).toBe("b");
    expect(pickActive([tab("a", { active: true }), tab("c", { lastActivityAt: 9 })], null)?.id).toBe("a");
    expect(pickActive([tab("a"), tab("c", { lastActivityAt: 9000 })], null)?.id).toBe("c");
    expect(pickActive([], null)).toBeNull();
  });
  it("shows one tab, or two side by side with the most recent other", () => {
    const tabs = [tab("a"), tab("b", { lastActivityAt: 3 }), tab("c", { lastActivityAt: 7 })];
    expect(shownTabs(tabs, tabs[0]!, false).map((t) => t.id)).toEqual(["a"]);
    expect(shownTabs(tabs, tabs[0]!, true).map((t) => t.id)).toEqual(["a", "c"]);
    expect(shownTabs([tabs[0]!], tabs[0]!, true)).toHaveLength(1);
    expect(shownTabs(tabs, null, true)).toEqual([]);
  });
  it("status: waiting for a handoff, working while the agent acts, finished once the turn ends, closed when gone", () => {
    expect(tabStatus(tab("a", { handoff: handoff() }), false)).toBe("waiting");
    expect(tabStatus(tab("a"), false)).toBe("finished");
    expect(tabStatus(tab("a", { busy: true }), true)).toBe("working");
    expect(tabStatus(tab("a", { loading: true }), true)).toBe("working");
    expect(tabStatus(tab("a"), true)).toBe("idle");
    expect(tabStatus({ ...tab("a"), closed: true }, true)).toBe("closed");
  });
  it("the user can drive every open tab except one the agent is acting in", () => {
    expect(userCanDrive(tab("a"))).toBe(true);
    expect(userCanDrive(tab("a", { handoff: handoff() }))).toBe(true);
    expect(userCanDrive(tab("a", { busy: true }))).toBe(false);
    expect(userCanDrive({ ...tab("a"), closed: true })).toBe(false);
  });
  it("keeps tabs that vanish as closed, and takes them back if they return", () => {
    const first = mergeClosed([], [tab("a", { busy: true }), tab("b", { handoff: handoff() })]);
    const next = mergeClosed(first, [tab("a")]);
    expect(next.map((t) => t.id)).toEqual(["a", "b"]);
    expect(next[1]).toMatchObject({ closed: true, busy: false, handoff: null });
    expect(mergeClosed(next, [tab("a")])[1]).toBe(next[1]);
    expect(mergeClosed(next, [tab("a"), tab("b")]).some((t) => t.closed)).toBe(false);
  });
});

describe("dock visibility", () => {
  it("auto follows the tabs; the user's choice wins", () => {
    expect(dockOpen("auto", 0)).toBe(false);
    expect(dockOpen("auto", 2)).toBe(true);
    expect(dockOpen("closed", 2)).toBe(false);
    expect(dockOpen("open", 0)).toBe(true);
  });
  it("a handoff is news once per handoff", () => {
    const tabs = [tab("a", { handoff: handoff(5) }), tab("b")];
    const seen = new Set<string>();
    expect(needsAttention(tabs, seen)).toEqual(["a"]);
    seen.add("a:5");
    expect(needsAttention(tabs, seen)).toEqual([]);
    expect(needsAttention([tab("a", { handoff: handoff(6) })], seen)).toEqual(["a"]);
  });
});

describe("cursor", () => {
  const ptr = (o: object = {}) => ({ tab: "a", x: 50, y: 25, w: 100, h: 50, kind: "move", seq: 1, at: 1000, source: "agent", ...o });
  const view = (pointer: unknown): BrowserView => ({ version: 1, state: "ready", epoch: "e", seq: 1, tabs: [], pointer: pointer as BrowserView["pointer"], pointerEvents: [] });
  it("only draws the agent's pointer on its own tab, while working or just after", () => {
    expect(cursorFor(view(ptr()), tab("a"), true, 99_999)?.seq).toBe(1);
    expect(cursorFor(view(ptr()), tab("b"), true, 1000)).toBeNull();
    expect(cursorFor(view(ptr({ source: "user" })), tab("a"), true, 1000)).toBeNull();
    expect(cursorFor(view(ptr()), tab("a"), false, 1000 + 5_000)).not.toBeNull();
    expect(cursorFor(view(ptr()), tab("a"), false, 1000 + 30_000)).toBeNull();
    expect(cursorFor(view(null), tab("a"), true, 1000)).toBeNull();
    expect(cursorFor(view(ptr()), { ...tab("a"), closed: true }, true, 1000)).toBeNull();
    expect(cursorFor(view(ptr()), tab("a", { handoff: handoff() }), true, 1000)).toBeNull();
  });
  it("labels use a fixed vocabulary", () => {
    expect(cursorAction(ptr() as never, tab("a"))).toBe("Moving");
    expect(cursorAction(ptr({ kind: "down" }) as never, tab("a"))).toBe("Clicking");
    expect(cursorAction(ptr() as never, tab("a", { loading: true }))).toBe("Loading");
    expect(cursorAction(null, tab("a"))).toBe("");
  });
  it("maps to fractions and eases without overshoot", () => {
    expect(pointerFraction({ x: 50, y: 25, w: 100, h: 50 })).toEqual({ x: 0.5, y: 0.5 });
    expect(pointerFraction({ x: 500, y: -5, w: 100, h: 50 })).toEqual({ x: 1, y: 0 });
    let x = 0;
    for (let i = 0; i < 200; i++) { const n = easeStep(x, 1, 16); expect(n).toBeGreaterThanOrEqual(x); expect(n).toBeLessThanOrEqual(1); x = n; }
    expect(x).toBe(1);
    expect(easeStep(0, 1, 16)).toBeGreaterThan(0);
    expect(easeStep(0, 1, 0)).toBe(0);
  });
});

describe("user input", () => {
  it("scales element coordinates to the frame", () => {
    expect(scaleToFrame({ offsetX: 160, offsetY: 100 }, { width: 320, height: 200 }, { w: 640, h: 400 })).toEqual({ x: 320, y: 200, w: 640, h: 400 });
    expect(scaleToFrame({ offsetX: -10, offsetY: 900 }, { width: 320, height: 200 }, { w: 640, h: 400 })).toMatchObject({ x: 0, y: 400 });
    expect(scaleToFrame({ offsetX: 1, offsetY: 1 }, { width: 0, height: 0 }, { w: 640, h: 400 })).toBeNull();
  });
  it("printable keys are text, chords and specials are keys, bare modifiers are dropped", () => {
    const k = (key: string, m: object = {}) => keyToInput("t", { key, ctrlKey: false, metaKey: false, altKey: false, ...m });
    expect(k("a")).toEqual({ tab: "t", type: "text", text: "a" });
    expect(k("A")).toEqual({ tab: "t", type: "text", text: "A" });
    expect(k("Enter")).toEqual({ tab: "t", type: "key", key: "Enter" });
    expect(k("a", { ctrlKey: true })).toEqual({ tab: "t", type: "key", key: "Control+a" });
    expect(k("Shift")).toBeNull();
  });
});

describe("browserTurnLive (QA-158: Send now backgrounds the turn, its browser must keep streaming)", () => {
  const asst = (o: object) => ({ role: "assistant", status: "streaming", ...o });
  it("follows the composer's stream", () => {
    expect(browserTurnLive(true, [])).toBe(true);
    expect(browserTurnLive(false, [asst({ status: "done" })])).toBe(false);
  });
  it("stays live while a backgrounded turn is still running, though the composer is free", () => {
    expect(browserTurnLive(false, [asst({ background: { id: "b1", runId: "r1" } })])).toBe(true);
  });
  it("a backgrounded turn that finished or a plain stale streaming bubble does not count", () => {
    expect(browserTurnLive(false, [asst({ background: { id: "b1", runId: "r1" }, status: "done" })])).toBe(false);
    expect(browserTurnLive(false, [asst({})])).toBe(false);
    expect(browserTurnLive(false, [{ role: "user", status: "streaming", background: { id: "b", runId: null } }])).toBe(false);
  });
});

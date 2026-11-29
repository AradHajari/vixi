import { describe, expect, it } from "vitest";
import { browserFrames } from "@hermes/client";
import { fixtureMessages, liveMessages } from "./fixtures";
import {
  CHIP_POINT, DEFAULT_STATE, chipPoint, WIDTH_MAX, WIDTH_MIN, abbreviate, browserTurns, categoriesOf, clampWidth, closePanel, cursorPoints, dropForeignBrowser,
  findCall, frameIndex, isBrowserRunning, normalizeUrl, parsePersisted, pickTurn, pinToolPanel, prunePanels, refusesEmbed,
  relTime, scalePoint, serializePersisted, slimSnapshot, upsertPanel, wordCount,
} from "./model";
import type { PanelSpec } from "./types";

const P = (id: string, pinned: boolean, kind: PanelSpec["kind"] = "notes"): PanelSpec => ({ id, kind, title: id, pinned });

describe("persistence", () => {
  it("falls back to defaults on garbage", () => {
    expect(parsePersisted(null)).toEqual(DEFAULT_STATE);
    expect(parsePersisted("{nope")).toEqual(DEFAULT_STATE);
    expect(parsePersisted("42")).toEqual(DEFAULT_STATE);
  });
  it("keeps only valid pinned panels, dedupes, clamps width", () => {
    const raw = JSON.stringify({
      panels: [P("notes", true), P("notes", true), P("browser", false, "browser"), { id: 1 }, { id: "x", kind: "bogus", title: "x", pinned: true }],
      activeId: "browser", open: true, width: 9999, follow: false,
    });
    const s = parsePersisted(raw);
    expect(s.panels.map((p) => p.id)).toEqual(["notes", "browser"]);   // the chat's browser view survives a refresh (QA-158)
    expect(s.activeId).toBe("browser");
    expect(s.open).toBe(true);
    expect(s.width).toBe(WIDTH_MAX);
    expect(s.follow).toBe(false);
  });
  it("round-trips pinned panels and the browser view, drops other unpinned panels", () => {
    const out = serializePersisted({ panels: [P("a", true), P("b", false), { ...P("browser", false, "browser"), sessionId: "s1" }], activeId: "browser", open: true, width: 500, follow: true });
    const back = parsePersisted(out);
    expect(back.panels.map((p) => p.id)).toEqual(["a", "browser"]);
    expect(back.activeId).toBe("browser");
    expect(back.width).toBe(500);
  });
  it("a restored browser view stays only on its own chat", () => {
    const b = { ...P("browser", false, "browser"), sessionId: "s1" };
    expect(dropForeignBrowser([b], "s1")).toEqual([b]);
    expect(dropForeignBrowser([b], "s2")).toEqual([]);
    expect(dropForeignBrowser([{ ...b, sessionId: null }], "s2")).toHaveLength(1);
  });
  it("slims huge tool snapshots", () => {
    const big = "data:image/png;base64," + "A".repeat(200_000);
    const c = { ...fixtureMessages()[1]!.tools[0]!, result: { images: [big], text: "x" } };
    const slim = slimSnapshot(c)!;
    expect(JSON.stringify(slim).length).toBeLessThan(130_000);
    expect(slim.id).toBe(c.id);
  });
  it("clamps width", () => {
    expect(clampWidth(10)).toBe(WIDTH_MIN);
    expect(clampWidth(NaN)).toBeGreaterThanOrEqual(WIDTH_MIN);
    expect(clampWidth(700, 600)).toBe(600);
  });
});

describe("panels", () => {
  it("singletons reuse their id, web panels reuse by URL", () => {
    let r = upsertPanel([], "browser");
    r = upsertPanel(r.panels, "browser");
    expect(r.panels).toHaveLength(1);
    expect(r.id).toBe("browser");
    const w1 = upsertPanel(r.panels, "web", { url: "https://example.com/" });
    const w2 = upsertPanel(w1.panels, "web", { url: "https://example.com/" });
    expect(w2.id).toBe(w1.id);
    expect(w2.panels).toHaveLength(2);
    expect(w1.panels[1]!.title).toBe("example.com");
  });
  it("pinning a tool call makes one pinned panel", () => {
    const c = fixtureMessages()[5]!.tools[1]!;
    const a = pinToolPanel([], c, "s1");
    const b = pinToolPanel(a.panels, c, "s1");
    expect(b.panels).toHaveLength(1);
    expect(b.panels[0]).toMatchObject({ kind: "tool", pinned: true, toolCallId: c.id, title: "Ran a command df -h / && du -sh ~/Downl…" });
  });
  it("prunes unpinned on chat switch", () => {
    const r = prunePanels([P("a", true), P("b", false)], "b");
    expect(r.panels.map((p) => p.id)).toEqual(["a"]);
    expect(r.activeId).toBe("a");
  });
  it("closing activates the left neighbour", () => {
    const ps = [P("a", false), P("b", false), P("c", false)];
    expect(closePanel(ps, "b", "b").activeId).toBe("a");
    expect(closePanel(ps, "a", "a").activeId).toBe("b");
    expect(closePanel(ps, "a", "c").activeId).toBe("a");
  });
  it("normalises web addresses", () => {
    expect(normalizeUrl("example.com")).toBe("https://example.com/");
    expect(normalizeUrl("http://a.b/c?d")).toBe("http://a.b/c?d");
    expect(normalizeUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeUrl("hello")).toBeNull();
    expect(normalizeUrl("  ")).toBeNull();
    expect(refusesEmbed("https://www.google.com/maps")).toBe(true);
    expect(refusesEmbed("https://developer.mozilla.org")).toBe(false);
  });
});

describe("browser turns + frames", () => {
  const msgs = fixtureMessages();
  it("finds the turns that used a browser", () => {
    const turns = browserTurns(msgs);
    expect(turns.map((t) => t.id)).toEqual(["a1", "a2"]);
    expect(turns[0]!.prompt).toMatch(/Lisbon/);
    expect(turns[1]!.frames[0]!.action.where).toBe("user");
  });
  it("picks the focused turn, else the chosen one, else the latest", () => {
    const turns = browserTurns(msgs);
    expect(pickTurn(turns, {})!.id).toBe("a2");
    expect(pickTurn(turns, { turnId: "a1" })!.id).toBe("a1");
    expect(pickTurn(turns, { turnId: "a2", focusedCallId: "f3" })!.id).toBe("a1");
    expect(pickTurn(turns, { focusedCallId: "nope", turnId: "zzz" })!.id).toBe("a2");
    expect(pickTurn([], {})).toBeUndefined();
  });
  it("frame index: live = newest, selection clamped", () => {
    const f = browserTurns(msgs)[0]!.frames;
    expect(frameIndex(f, null)).toBe(f.length - 1);
    expect(frameIndex(f, 2)).toBe(2);
    expect(frameIndex(f, 99)).toBe(f.length - 1);
    expect(frameIndex(f, -3)).toBe(0);
    expect(frameIndex([], null)).toBe(-1);
  });
  it("carries URL, title, screenshot and element labels", () => {
    const f = browserTurns(msgs)[0]!.frames;
    expect(f[2]!.target).toBe("combobox “Where to?”");
    expect(f[3]!.image).toContain("svg");
    expect(f[4]!.title).toBe("Montréal to Lisbon · Google Flights");
  });
  it("live: a running browser step is detected", () => {
    expect(isBrowserRunning(msgs)).toBe(false);
    expect(isBrowserRunning(liveMessages(3))).toBe(true);
    expect(isBrowserRunning(liveMessages(99))).toBe(false);
  });
  it("finds calls by id or provider id", () => {
    expect(findCall(msgs, "t1")?.name).toBe("node_run");
    expect(findCall(msgs, null)).toBeUndefined();
  });
});

describe("cursor", () => {
  it("scales page space into viewport fractions, clamped", () => {
    expect(scalePoint(640, 400)).toEqual({ x: 0.5, y: 0.5 });
    expect(scalePoint(1020, 358)).toEqual({ x: 1020 / 1280, y: 358 / 800 });
    expect(scalePoint(-10, 9000)).toEqual({ x: 0, y: 1 });
    expect(scalePoint(100, 100, 200, 400)).toEqual({ x: 0.5, y: 0.25 });
  });
  it("exact x/y for user Chrome, chip point for ref clicks, held otherwise", () => {
    const chrome = browserFrames(fixtureMessages()[3]!.tools);
    const pts = cursorPoints(chrome);
    expect(pts[0]).toBeNull(); // tabs
    expect(pts[3]).toEqual({ x: 1020 / 1280, y: 358 / 800, exact: true });
    expect(pts[5]).toEqual(pts[4]); // wait keeps the last position
    const flights = browserFrames(fixtureMessages()[1]!.tools);
    const fp = cursorPoints(flights);
    expect(fp[0]).toBeNull();
    expect(fp[2]).toEqual({ ...chipPoint("e5"), exact: false });
    expect(cursorPoints(flights)[4]).toEqual({ ...chipPoint("e7"), exact: false });
    expect(chipPoint("e5")).not.toEqual(chipPoint("e7"));
    expect(chipPoint()).toEqual(CHIP_POINT);
    expect(fp[3]).toBe(fp[2]); // typing into the same ref stays on it
  });
  it("navigation forgets ref positions", () => {
    const frames = browserFrames([
      { id: "1", name: "browser_click", args: { ref: "e1", x: 10, y: 10 }, preview: null, status: "done", startedAt: 0, endedAt: 1, textOffset: 0 },
      { id: "2", name: "browser_navigate", args: { url: "https://a.b" }, preview: null, status: "done", startedAt: 0, endedAt: 1, textOffset: 0 },
      { id: "3", name: "browser_click", args: { ref: "e1" }, preview: null, status: "done", startedAt: 0, endedAt: 1, textOffset: 0 },
    ]);
    const p = cursorPoints(frames);
    expect(p[1]!.exact).toBe(true);
    expect(p[2]).toEqual({ ...chipPoint("e1"), exact: false });
  });
});

describe("activity helpers", () => {
  it("lists categories in first-seen order without quiet tools", () => {
    const all = fixtureMessages().flatMap((m) => m.tools);
    expect(categoriesOf(all)).toEqual(["browser", "device", "terminal", "search", "memory"]);
  });
  it("formats", () => {
    expect(relTime(1000, 1000)).toBe("0s");
    expect(relTime(3400, 1000)).toBe("+2.4s");
    expect(relTime(null, 1)).toBe("");
    expect(abbreviate("data:image/png;base64," + "A".repeat(4000))).toMatch(/^image\/png · \d+ KB$/);
    expect(wordCount("  hello  world \n again ")).toBe(3);
    expect(wordCount("")).toBe(0);
  });
});

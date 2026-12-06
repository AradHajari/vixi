import { describe, expect, it } from "vitest";
import type { CaptureItem } from "@hermes/protocol";
import {
  applyCaptureEvent, defaultQuad, doneButtonLabel, fit, formatRemaining, hitCorner, mergeItems, move, moveCorner, phoneStateCopy,
  photoFileName, quadPoints, quadUsable, scaleQuad, shortLink, type SheetState,
} from "./logic";

const item = (id: string, ord: number): CaptureItem => ({ id, blob: `edu/${id}.jpg`, url: "", w: 10, h: 10, ord, createdAt: `2026-10-17T00:00:0${ord}Z` });
const base: SheetState = { items: [], status: "open", phoneDone: false };

describe("applyCaptureEvent", () => {
  it("adds items in order, once, for its own session only", () => {
    let s = applyCaptureEvent(base, "s1", { sessionId: "s1", type: "item", item: item("b", 1) });
    s = applyCaptureEvent(s, "s1", { sessionId: "s1", type: "item", item: item("a", 0) });
    s = applyCaptureEvent(s, "s1", { sessionId: "s1", type: "item", item: item("a", 0) });
    s = applyCaptureEvent(s, "s1", { sessionId: "other", type: "item", item: item("c", 2) });
    expect(s.items.map((i) => i.id)).toEqual(["a", "b"]);
  });
  it("handles deleted, done, closed and junk", () => {
    let s: SheetState = { ...base, items: [item("a", 0), item("b", 1)] };
    s = applyCaptureEvent(s, "s1", { sessionId: "s1", type: "deleted", itemId: "a" });
    expect(s.items.map((i) => i.id)).toEqual(["b"]);
    expect(applyCaptureEvent(s, "s1", { sessionId: "s1", type: "done" }).phoneDone).toBe(true);
    expect(applyCaptureEvent(s, "s1", { sessionId: "s1", type: "closed" }).status).toBe("closed");
    expect(applyCaptureEvent(s, "s1", null)).toBe(s);
    expect(applyCaptureEvent(s, "s1", { sessionId: "s1", type: "deleted" })).toBe(s);
  });
  it("mergeItems dedupes and sorts", () => {
    expect(mergeItems([item("b", 1)], [item("a", 0), item("b", 1)]).map((i) => i.id)).toEqual(["a", "b"]);
  });
});

describe("formatting", () => {
  it("formats remaining time", () => {
    expect(formatRemaining(581_000)).toBe("9:41");
    expect(formatRemaining(-5)).toBe("0:00");
    expect(formatRemaining(59_001)).toBe("1:00");
  });
  it("shortens capture links", () => {
    expect(shortLink("https://app.tavix.dev/c/AbCdEfGhIjKlMnOpQrSt")).toBe("app.tavix.dev/c/AbCdEfGh…QrSt");
    expect(shortLink("http://127.0.0.1:3550/c/short")).toBe("127.0.0.1:3550/c/short");
    expect(shortLink("not a url")).toBe("not a url");
  });
  it("labels the primary button and photo files", () => {
    expect(doneButtonLabel(undefined, 0)).toBe("Add");
    expect(doneButtonLabel(undefined, 1)).toBe("Add 1 photo");
    expect(doneButtonLabel("Attach", 3)).toBe("Attach 3 photos");
    expect(photoFileName(0, "image/jpeg")).toBe("Photo 1.jpg");
    expect(photoFileName(1, "image/png")).toBe("Photo 2.png");
    expect(photoFileName(2, "image/webp")).toBe("Photo 3.webp");
  });
  it("has copy for every phone state", () => {
    for (const k of ["expired", "closed", "invalid", "full"] as const) expect(phoneStateCopy(k).title).toBeTruthy();
    expect(JSON.stringify(["expired", "closed", "invalid", "full"].map((k) => phoneStateCopy(k as "expired")))).not.toMatch(/hermes/i);
  });
});

describe("page strip and corners", () => {
  it("moves pages", () => {
    expect(move(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"]);
    expect(move(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
    expect(move(["a", "b"], 0, -1)).toEqual(["a", "b"]);
    expect(move(["a"], 5, 1)).toEqual(["a"]);
  });
  it("builds, scales, hits and moves corners", () => {
    const q = defaultQuad(100, 200, 0.1);
    expect(q[0]).toEqual({ x: 10, y: 20 });
    expect(q[2]).toEqual({ x: 90, y: 180 });
    expect(scaleQuad(q, 2)[1]).toEqual({ x: 180, y: 40 });
    expect(hitCorner(q, { x: 12, y: 21 }, 8)).toBe(0);
    expect(hitCorner(q, { x: 50, y: 100 }, 8)).toBe(-1);
    const m = moveCorner(q, 2, { x: 500, y: -4 }, 100, 200);
    expect(m[2]).toEqual({ x: 100, y: 0 });
    expect(q[2]).toEqual({ x: 90, y: 180 });
    expect(quadPoints(q)).toBe("10,20 90,20 90,180 10,180");
  });
  it("rejects bow-tie and tiny quads", () => {
    expect(quadUsable(defaultQuad(100, 100), 100, 100)).toBe(true);
    const bow = defaultQuad(100, 100);
    expect(quadUsable([bow[0], bow[2], bow[1], bow[3]], 100, 100)).toBe(false);
    expect(quadUsable([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }, { x: 0, y: 5 }], 100, 100)).toBe(false);
  });
  it("fits sizes", () => {
    expect(fit(4000, 3000, 2000)).toEqual({ w: 2000, h: 1500, scale: 0.5 });
    expect(fit(100, 50, 2000)).toEqual({ w: 100, h: 50, scale: 1 });
  });
});

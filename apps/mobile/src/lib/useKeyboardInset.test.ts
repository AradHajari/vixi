import { describe, expect, it, vi } from "vitest";
vi.mock("react-native", () => ({ Dimensions: { get: () => ({ height: 800 }) }, Keyboard: { addListener: () => ({ remove() {} }) }, Platform: { OS: "ios" } }));
vi.mock("react-native-reanimated", () => ({ Easing: { bezier: () => 0 }, useSharedValue: (v: number) => ({ value: v }), withTiming: (v: number) => v, useReducedMotion: () => false }));
vi.mock("react", () => ({ useEffect() {} }));
import { overlapOf, sheetLayout } from "./useKeyboardInset";

describe("overlapOf", () => {
  it("is the part of the keyboard on screen, never negative or taller than the keyboard", () => {
    expect(overlapOf({ endCoordinates: { screenY: 500, height: 300 } }, 800)).toBe(300);
    expect(overlapOf({ endCoordinates: { screenY: 800, height: 300 } }, 800)).toBe(0);
    expect(overlapOf({ endCoordinates: { screenY: 650, height: 300 } }, 800)).toBe(150);
  });
});

describe("sheetLayout", () => {
  it("keeps safe-area padding with no keyboard", () => {
    expect(sheetLayout(0, 34, 800, 50, "88%")).toEqual({ rootPad: 0, panelPad: 46, maxH: 704 });
  });
  it("drops the home-area padding while the keyboard is up", () => {
    const l = sheetLayout(300, 34, 800, 50, "88%");
    expect(l.rootPad).toBe(300);
    expect(l.panelPad).toBe(12);
    expect(l.maxH).toBe(434);
  });
  it("clamps numeric heights and tiny windows", () => {
    expect(sheetLayout(0, 0, 800, 50, 300).maxH).toBe(300);
    expect(sheetLayout(300, 0, 400, 50, "92%").maxH).toBe(34);
    expect(sheetLayout(500, 0, 400, 50, 300).maxH).toBe(0);
  });
});

import { readFileSync } from "node:fs";
import { dismissOrClose } from "./useKeyboardInset";

describe("worklet guard", () => {
  it("sheetLayout is a worklet (it runs inside useAnimatedStyle on the UI thread)", () => {
    const src = readFileSync(new URL("./useKeyboardInset.ts", import.meta.url), "utf8");
    expect(src).toMatch(/export function sheetLayout\([^)]*\) \{\s*"worklet";/);
  });
  it("Sheet routes backdrop and handle through dismissOrClose, escape straight to onClose", () => {
    const src = readFileSync(new URL("../components/ui.tsx", import.meta.url), "utf8");
    expect(src).toContain("dismissOrClose(Keyboard, onClose, setTimeout, dirty ? ask : undefined)");
    expect(src).toContain("onAccessibilityEscape={onClose}");
  });
});

describe("dismissOrClose", () => {
  const mk = (visible: boolean, hides = true) => {
    const kb = { v: visible, isVisible: () => kb.v, dismiss: vi.fn(() => { if (hides) kb.v = false; }) };
    return kb;
  };
  it("closes at once when no keyboard is up", () => {
    const kb = mk(false), close = vi.fn();
    dismissOrClose(kb, close, () => {});
    expect(close).toHaveBeenCalledTimes(1);
    expect(kb.dismiss).not.toHaveBeenCalled();
  });
  it("first tap lowers the keyboard and keeps the sheet", () => {
    const kb = mk(true), close = vi.fn(); const later: (() => void)[] = [];
    dismissOrClose(kb, close, (f) => later.push(f));
    later.forEach((f) => f());
    expect(kb.dismiss).toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });
  it("dirty sheet: no keyboard asks instead of closing", () => {
    const kb = mk(false), close = vi.fn(), ask = vi.fn();
    dismissOrClose(kb, close, () => {}, ask);
    expect(close).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalledTimes(1);
  });
  it("dirty sheet: keyboard up only lowers it", () => {
    const kb = mk(true), close = vi.fn(), ask = vi.fn(); const later: (() => void)[] = [];
    dismissOrClose(kb, close, (f) => later.push(f), ask);
    later.forEach((f) => f());
    expect(close).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
  });
  it("closes if the keyboard still reports visible (stale hardware-keyboard state)", () => {
    const kb = mk(true, false), close = vi.fn(); const later: (() => void)[] = [];
    dismissOrClose(kb, close, (f) => later.push(f));
    later.forEach((f) => f());
    expect(close).toHaveBeenCalledTimes(1);
  });
});

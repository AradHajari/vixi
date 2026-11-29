import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { installVixiMotion, restartVixiLoops } from "./vixi";

const css = readFileSync(new URL("./vixi.css", import.meta.url), "utf8");

describe("Vixi motion budget (QA #45)", () => {
  it("has no infinite animation and pauses while the document is hidden; reduced motion still stops everything", () => {
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rules).not.toMatch(/\binfinite\b/);
    expect(rules).toMatch(/:root\[data-vixi-hidden\][^{]*\{\s*animation-play-state: paused/);
    expect(rules).toMatch(/prefers-reduced-motion: reduce/);
  });

  it("restarts only finished ambient loops, never one-shots, and nothing while hidden", () => {
    const anim = (animationName: string, playState: string) => ({ animationName, playState, currentTime: 5, play: vi.fn() });
    const list = [anim("vixi-float", "finished"), anim("vixi-in", "finished"), anim("vixi-blink", "running")];
    const el = { getAnimations: () => list };
    const doc = { hidden: false, querySelectorAll: () => [el] } as unknown as Document;
    expect(restartVixiLoops(doc)).toBe(1);
    expect(list[0]!.play).toHaveBeenCalled();
    expect(list[0]!.currentTime).toBe(0);
    expect(list[1]!.play).not.toHaveBeenCalled();
    expect(restartVixiLoops({ ...doc, hidden: true, querySelectorAll: doc.querySelectorAll } as unknown as Document)).toBe(0);
  });

  it("marks the document hidden on visibilitychange", () => {
    let handler: () => void = () => undefined;
    const attrs = new Set<string>();
    const doc = {
      hidden: false, querySelectorAll: () => [],
      documentElement: { setAttribute: (k: string) => attrs.add(k), removeAttribute: (k: string) => attrs.delete(k) },
      addEventListener: (_: string, h: () => void) => { handler = h; }, removeEventListener: () => undefined,
    };
    const off = installVixiMotion(doc as unknown as Document);
    expect(attrs.has("data-vixi-hidden")).toBe(false);
    doc.hidden = true; handler();
    expect(attrs.has("data-vixi-hidden")).toBe(true);
    doc.hidden = false; handler();
    expect(attrs.has("data-vixi-hidden")).toBe(false);
    off();
  });
});

import { describe, expect, it } from "vitest";
import { contrast, over, PALETTE, type Scheme } from "./palette";

const AA = 4.5;
describe.each(["light", "dark"] as Scheme[])("%s palette meets WCAG AA for text", (scheme) => {
  const c = PALETTE[scheme];
  const dark = scheme === "dark";
  const surfaces = { canvas: c.canvas, paper: c.paper, cloud: c.cloud, mist: c.mist };
  it.each(Object.entries(surfaces))("body, dim and faint text on %s", (_n, bg) => {
    expect(contrast(c.ink, bg)).toBeGreaterThanOrEqual(AA);
    expect(contrast(c.muted, bg)).toBeGreaterThanOrEqual(AA);
    expect(contrast(c.faint, bg)).toBeGreaterThanOrEqual(AA);
    expect(contrast(c.iris, bg)).toBeGreaterThanOrEqual(AA);
    expect(contrast(c.accentStrong, bg)).toBeGreaterThanOrEqual(AA);
  });
  it("status text on its tinted pill", () => {
    // The soft tints of globals.css: success 12/14 %, warn 14 %, danger 10/14 %, accent 10/15 %.
    expect(contrast(c.successText, over(c.success, c.paper, dark ? 0.14 : 0.12))).toBeGreaterThanOrEqual(AA);
    expect(contrast(c.warnText, over(c.warn, c.paper, 0.14))).toBeGreaterThanOrEqual(AA);
    expect(contrast(c.dangerText, over(c.danger, c.paper, dark ? 0.14 : 0.1))).toBeGreaterThanOrEqual(AA);
    expect(contrast(c.accentStrong, over(c.iris, c.paper, dark ? 0.15 : 0.1))).toBeGreaterThanOrEqual(AA);
  });
  it("filled controls", () => {
    expect(contrast(c.inkFg, c.ink)).toBeGreaterThanOrEqual(AA);
    expect(contrast(c.fillFg, c.fill)).toBeGreaterThanOrEqual(AA);
    expect(contrast(c.bubbleFg, c.bubble)).toBeGreaterThanOrEqual(AA);
    expect(contrast(c.accentText, c.iris)).toBeGreaterThanOrEqual(AA);
    expect(contrast("#FFFFFF", c.dangerStrong)).toBeGreaterThanOrEqual(AA);
    expect(contrast("#FFFFFF", c.go)).toBeGreaterThanOrEqual(AA);
  });
});

// QA-021: nothing large glares on the dark theme (the user bubble and filled controls); same ceiling as packages/ui tokens.test.ts.
describe("dark palette brightness ceiling", () => {
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const top = (hex: string) => Math.max(...rgb(hex));
  const lightness = (hex: string) => (Math.max(...rgb(hex)) + Math.min(...rgb(hex))) / 2;
  it("keeps fills under 90% and the bubble a deep iris with soft text", () => {
    expect(top(PALETTE.dark.fill)).toBeLessThanOrEqual(0.9);
    expect(lightness(PALETTE.dark.bubble)).toBeLessThanOrEqual(0.25);
    expect(top(PALETTE.dark.bubbleFg)).toBeLessThanOrEqual(0xea / 255 + 0.001);
  });
});

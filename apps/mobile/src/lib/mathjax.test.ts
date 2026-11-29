import { describe, expect, it } from "vitest";
import { texToSvg } from "./mathjax";

describe("mathjax", () => {
  it("typesets display and inline TeX into sized SVG", () => {
    const d = texToSvg("\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}", { display: true, fontSize: 16, color: "#111" });
    expect(d).not.toBeNull();
    expect(d!.xml.startsWith("<svg")).toBe(true);
    expect(d!.xml).not.toMatch(/ex"/);
    expect(d!.xml).toContain("#111");
    expect(d!.width).toBeGreaterThan(50);
    const i = texToSvg("\\frac{1}{\\sqrt{2\\pi}}", { display: false, fontSize: 16 });
    expect(i!.height).toBeGreaterThan(10);
    expect(i!.descent).toBeGreaterThan(0);
    // The fraction bar keeps its size.
    expect(i!.xml).toMatch(/<rect[^>]*width="\d/);
  });
  it("returns null for TeX it can't typeset", () => {
    expect(texToSvg("\\frac{1}{", { display: true, fontSize: 16 })).toBeNull();
  });
});

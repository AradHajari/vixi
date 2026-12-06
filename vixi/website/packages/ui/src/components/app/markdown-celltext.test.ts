// @vitest-environment happy-dom
// Table cell text (mobile card labels, sort, copy): a KaTeX formula is read once, not as MathML + HTML + TeX source.
import { describe, expect, it } from "vitest";
import { cellText } from "./markdown";

describe("cellText", () => {
  it("reads plain text with collapsed whitespace", () => {
    const td = document.createElement("td"); td.innerHTML = "  Positive \n root ";
    expect(cellText(td)).toBe("Positive root");
  });
  it("skips the MathML copy (and its TeX annotation) of a KaTeX formula", () => {
    const th = document.createElement("th");
    th.innerHTML = '<span class="katex"><span class="katex-mathml"><math><semantics><mi>x</mi><annotation encoding="application/x-tex">x</annotation></semantics></math></span><span class="katex-html" aria-hidden="true"><span class="mord">x</span></span></span>';
    expect(cellText(th)).toBe("x");
  });
});

// Math in chat: the markdown pre-pass, Unicode fallback (from app-redesign) and graph fences left alone.
import { describe, expect, it } from "vitest";
import { latexRuns, latexToUnicode } from "./math";
import { calloutOf, INLINE_TOKEN_RE, prepareMarkdown } from "./mdprep";

describe("markdown pre-pass", () => {
  it("pulls inline and display math out, leaves code alone", () => {
    const p = prepareMarkdown("Let $x = r\\cos\\theta$ and \\(y\\).\n\n$$\n\\int_0^1 x\\,dx\n$$\n\n`$not math$`\n\n```\n$also not$\n```\n\nIt costs $5 and $10.");
    expect(p.math).toEqual(["x = r\\cos\\theta", "y"]);
    expect(p.md).toContain("```math\n\\int_0^1 x\\,dx\n```");
    expect(p.md).toContain("`$not math$`");
    expect(p.md).toContain("$also not$");
    expect(p.md).toContain("$5 and $10");
    expect([...p.md.matchAll(INLINE_TOKEN_RE)]).toHaveLength(2);
  });
  it("keeps ```graph JSON (with $ and _ inside) byte for byte, even while the fence is still open", () => {
    const g = '```graph\n{"version":1,"items":[{"kind":"fn","expr":"a sin(b x)","label":"$y_1$"}]}\n```';
    expect(prepareMarkdown(`Here is $y = a\\sin(bx)$.\n\n${g}\n\nTry $b = 2$.`).md).toContain(g);
    const open = '```graph\n{"version":1,"items":[{"kind":"fn","expr":"x_1';
    expect(prepareMarkdown(`Wait $x$\n\n${open}`).md).toContain(open);
  });
  it("footnotes are numbered by first reference and their definitions removed", () => {
    const p = prepareMarkdown("A claim.[^src] Another.[^1]\n\n[^1]: First.\n[^src]: Poisson.");
    expect(p.footnotes).toEqual([{ id: "src", text: "Poisson." }, { id: "1", text: "First." }]);
    expect(p.md).not.toContain("Poisson");
  });
  it("callouts", () => {
    expect(calloutOf("[!NOTE]\nThe same trick")).toEqual({ kind: "NOTE", title: "Note", rest: "The same trick" });
    expect(calloutOf("plain quote")).toBeNull();
  });
});

describe("LaTeX to Unicode", () => {
  it("reads like math", () => {
    expect(latexToUnicode("\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}")).toBe("∫_(−∞)^∞ e^(−x²) dx = √π");
    expect(latexToUnicode("\\frac{1}{\\sqrt{2\\pi}}")).toBe("1⁄√(2π)");
    expect(latexToUnicode("\\mathbb{R}^n")).toBe("ℝⁿ");
    expect(latexRuns("e^{-x^2}")).toEqual([{ text: "e" }, { text: "−x²", script: "sup" }]);
    expect(latexToUnicode("6CO_2 + 6H_2O")).toBe("6CO₂ + 6H₂O");
  });
  it("reads mhchem \\ce{} upright", () => {
    expect(latexToUnicode("\\ce{H2SO4}")).toBe("H₂SO₄");
    expect(latexToUnicode("\\ce{A <=> B}")).toContain("⇌");
    expect(latexToUnicode("\\ce{6CO2 + 6H2O -> C6H12O6 + 6O2}")).toBe("6CO₂ + 6H₂O → C₆H₁₂O₆ + 6O₂");
    expect(latexToUnicode("\\ce{Fe^{3+}} + \\ce{SO4^2-} + \\ce{NO3-} + \\ce{Ca(OH)2}")).toBe("Fe³⁺ + SO₄²⁻ + NO₃⁻ + Ca(OH)₂");
    expect(latexToUnicode("\\pu{25 mL}")).toBe("25 mL");
  });
});

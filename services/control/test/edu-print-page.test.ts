import { describe, expect, it } from "vitest";
import { printPage } from "../src/services/edu/export";

describe("printPage (no DB)", () => {
  it("loads mhchem between KaTeX and auto-render, so \\ce{} prints upright in HTML/PDF exports", () => {
    const h = printPage({ title: "Quiz", bodyHtml: "<p>$\\ce{6CO2 + 6H2O}$</p>", hasKey: false, keyOn: false });
    const katex = h.indexOf("/katex.min.js");
    const mhchem = h.indexOf("/contrib/mhchem.min.js");
    const auto = h.indexOf("/contrib/auto-render.min.js");
    expect(katex).toBeGreaterThan(-1);
    expect(mhchem).toBeGreaterThan(katex);
    expect(auto).toBeGreaterThan(mhchem);
    expect(h).toContain('<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/mhchem.min.js"></script>');
  });
});

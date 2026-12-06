import { describe, expect, it } from "vitest";
import katex from "katex";
import "katex/contrib/mhchem";

describe("mhchem on the shared katex instance", () => {
  it("typesets \\ce upright with no error", () => {
    const html = katex.renderToString("\\ce{6CO2 + 6H2O -> C6H12O6 + 6O2}", { throwOnError: false });
    expect(html).not.toContain("katex-error");
    expect(html).toContain("mathrm");
    expect(html).not.toContain("mathnormal\">C");
  });
});

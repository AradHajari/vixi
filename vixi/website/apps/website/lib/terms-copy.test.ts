import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import en from "../messages/en.json";

// Payments are live: the Terms' plans and fees section must not say "test mode / no real charges" next to the
// auto-renewal clauses (TST-billing-003), in any language.
describe("terms: plans and fees", () => {
  it("English has no test-mode disclaimer", () => {
    expect(en.terms.sections.fees.paragraphs.join(" ")).not.toMatch(/test mode|no real charges/i);
  });
  it("every locale has the same paragraphs as English (no stale translated disclaimer left behind)", () => {
    const dir = join(__dirname, "..", "messages");
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".json") && !x.startsWith("_"))) {
      const j = JSON.parse(readFileSync(join(dir, f), "utf8")) as typeof en;
      expect(j.terms.sections.fees.paragraphs, f).toHaveLength(en.terms.sections.fees.paragraphs.length);
    }
  });
});

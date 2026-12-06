import { describe, expect, it } from "vitest";
import { PLANS } from "@hermes/protocol";
import en from "../messages/en.json";
import { brandCopy } from "@vixi/ui/lib/format";

// The site shows plan copy from messages (so it can be translated); the billing code (@hermes/protocol) stays the
// source of truth. English must say exactly what the billing code says, rebranded.
describe("plan copy", () => {
  it("en messages match the billing code's plans", () => {
    const items = en.plans.items as Record<string, { tagline: string; intelligence: string; features: string[] }>;
    expect(Object.keys(items)).toEqual(PLANS.map((p) => p.id));
    for (const p of PLANS) {
      const m = items[p.id]!;
      expect(m.tagline).toBe(brandCopy(p.tagline));
      expect(m.intelligence).toBe(p.intelligence);
      expect(m.features).toEqual(p.features.filter((f) => !/intelligence$/i.test(f)).map(brandCopy));
    }
  });

  it("brandCopy: plans and the team are Vixi AI, the assistant is Vixi", () => {
    expect(brandCopy("Part of Hermes Pro")).toBe("Part of Vixi AI Pro");
    expect(brandCopy("already used for a Hermes free trial, so Hermes Plus starts today")).toBe("already used for a Vixi AI free trial, so Vixi AI Plus starts today");
    expect(brandCopy("Keeping Hermes awake")).toBe("Keeping Vixi awake");
    expect(brandCopy("Hermes' own report")).toBe("Vixi’s own report");
  });
});

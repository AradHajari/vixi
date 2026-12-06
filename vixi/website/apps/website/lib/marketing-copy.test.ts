import { readFileSync } from "node:fs";
import { formatPlanPrice } from "@hermes/protocol";
import { describe, expect, it } from "vitest";

const read = (p: string) => JSON.parse(readFileSync(new URL(`../messages/${p}`, import.meta.url), "utf8"));
const LOCALES = ["en", "ar", "de", "es", "fa", "fr", "he", "hi", "id", "it", "ja", "ko", "nl", "pl", "pt-BR", "ru", "sv", "th", "tr", "uk", "vi", "zh-CN", "zh-TW"];
const MODEL = /Sonnet|Haiku|Opus/;

describe("marketing copy (QA-126, 127, 135)", () => {
  for (const l of LOCALES) {
    it(`${l}: pricing, Work FAQ and Work app strings never name a model`, () => {
      const site = read(`${l}.json`);
      const app = read(`app/${l}.json`);
      expect(JSON.stringify([site.pricing, site.teams, site.plans])).not.toMatch(MODEL);
      expect(JSON.stringify(app.app.work)).not.toMatch(MODEL);
    });
  }
  it("Free does not promise an iPhone app that is not installable yet", () => {
    expect(read("en.json").plans.items.free.features.join(" ")).toContain("iPhone coming soon");
  });
  it("Education says nothing about USD (no prices are shown); Personal prices name CAD once, in the price itself", () => {
    const en = read("en.json");
    expect(en.pricing.education.note).not.toMatch(/dollar/i);
    // The currency is in the formatted price ("CA$14"), so "/month" must not repeat it ("CA$14/month CAD"; 4079cdaa).
    expect(en.plans.perMonth).not.toContain("CAD");
    expect(en.plans.perYear).not.toContain("CAD");
    expect(formatPlanPrice(1400)).toBe("CA$14");
  });
});

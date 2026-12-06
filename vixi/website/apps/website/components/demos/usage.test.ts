import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import { SCENARIO_IDS, SCENARIO_META } from "./scenarios/meta";
import { DEMO_IDS } from "./types";
import { EVERYDAY_OWN, GALLERY_USAGE, HOME_USAGE, LIVE_GALLERY_SCENARIOS, USE_CASE_USAGE, duplicates, homeScenarios } from "./usage";

describe("demo scenario usage", () => {
  it("never repeats a scenario on the home page", () => {
    expect(duplicates(homeScenarios())).toEqual([]);
  });

  it("only uses scenarios that exist", () => {
    const all = new Set<string>(SCENARIO_IDS);
    for (const id of homeScenarios()) expect(all.has(id)).toBe(true);
    for (const u of Object.values(USE_CASE_USAGE)) for (const id of [u.main, ...u.more]) expect(all.has(id)).toBe(true);
  });

  it("never repeats a scenario on a use-case page", () => {
    for (const u of Object.values(USE_CASE_USAGE)) expect(duplicates([u.main, ...u.more])).toEqual([]);
  });

  it("galleries only list scenarios that exist, once each", () => {
    const all = new Set<string>([...SCENARIO_IDS, "edu.study", "edu.integrity", "edu.grading", "edu.exam"]);
    for (const [k, list] of Object.entries(GALLERY_USAGE)) {
      expect(duplicates(list), k).toEqual([]);
      for (const id of list) expect(all.has(id), `${k}: ${id}`).toBe(true);
    }
  });

  it("covers every scenario of a feature on its use-case page", () => {
    for (const d of DEMO_IDS) {
      const list = (GALLERY_USAGE as Record<string, readonly string[]>)[d === "ideas" ? "memory" : d === "code" ? "coding" : d] ?? [];
      for (const s of SCENARIO_META.filter((x) => x.demo === d)) expect(list, s.id).toContain(s.id);
    }
  });

  it("has scenarios a, b and c (plus an optional d) per demo category, with distinct prompts", () => {
    for (const d of DEMO_IDS) expect(SCENARIO_META.filter((s) => s.demo === d).map((s) => s.key).filter((k) => k !== "d")).toEqual(["a", "b", "c"]);
    const meta = en.demos.meta as Record<string, Record<string, { prompt: string }>>;
    expect(duplicates(SCENARIO_META.map((s) => meta[s.demo]?.[s.key]?.prompt ?? `missing ${s.id}`))).toEqual([]);
  });

  it("gives the everyday gallery's own cards requests that no scenario uses", () => {
    const meta = en.demos.meta as Record<string, Record<string, { prompt: string }>>;
    const prompts = new Set(SCENARIO_META.map((s) => meta[s.demo]?.[s.key]?.prompt.toLowerCase()));
    const items = en.landing.everyday.items as Record<string, { ask: string }>;
    for (const k of EVERYDAY_OWN) {
      expect(items[k]?.ask, k).toBeTruthy();
      expect(prompts.has(items[k]!.ask.toLowerCase()), k).toBe(false);
    }
  });

  it("shows only live features in the (unused) live gallery", () => {
    for (const id of LIVE_GALLERY_SCENARIOS) expect(SCENARIO_META.find((s) => s.id === id)?.status).toBe("live");
  });

  it("plays eight features in the hero reel", () => {
    expect(HOME_USAGE.hero.map((s) => s.split(".")[0])).toEqual(["code", "memory", "payments", "slack", "calendar", "travel", "devices", "email"]);
  });
});

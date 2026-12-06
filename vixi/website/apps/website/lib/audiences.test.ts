import { describe, expect, it } from "vitest";
import { homeScenarios } from "../components/demos/usage";
import { SCENARIO_IDS } from "../components/demos/scenarios/meta";
import { EDU_SCENARIOS } from "../components/demos/scenarios/edu-meta";
import en from "@/messages/en.json";
import { AUDIENCES, AUDIENCE_PAGES, audiencePages } from "./audiences";
import { createTranslator, type Messages } from "@vixi/ui/lib/i18n/format";
import { AUDIENCE_SLUGS, SITE_ROUTES, USE_CASES } from "@vixi/ui/lib/brand";
import { EDU_SLUGS, EDU_STRUCT, PLAY_IDS, SCHOOL_CONTACT } from "./edu";
import { EDU_RUNS } from "./edu-runs";

/** English copy (messages/en.json) on top of the structure. */
const t = createTranslator("en", en as unknown as Messages, "", { onMissing: () => {} });

describe("audience pages", () => {
  it("cover every slug in AUDIENCE_SLUGS, once each, and are in the sitemap", () => {
    expect(AUDIENCES.map((a) => a.slug).sort()).toEqual([...AUDIENCE_SLUGS].sort());
    for (const a of AUDIENCES) expect(SITE_ROUTES).toContain(`/for/${a.slug}`);
  });

  it("each generic page or the education pages own every slug, never both", () => {
    const generic = new Set(AUDIENCE_PAGES.map((a) => a.slug));
    for (const s of AUDIENCE_SLUGS) expect(generic.has(s) !== (EDU_SLUGS as readonly string[]).includes(s), s).toBe(true);
  });

  it("each plays a real scenario that the home page never plays, and no two share one", () => {
    const home = new Set(homeScenarios());
    for (const a of AUDIENCE_PAGES) {
      expect(SCENARIO_IDS).toContain(a.scenario);
      expect(home.has(a.scenario), `${a.slug} plays ${a.scenario}, which is on the home page`).toBe(false);
    }
    expect(new Set(AUDIENCE_PAGES.map((a) => a.scenario)).size).toBe(AUDIENCE_PAGES.length);
  });

  it("link only to real use cases and have 3-4 features and an FAQ", () => {
    const slugs = new Set(USE_CASES.map((u) => u.slug));
    for (const a of audiencePages(t)) {
      expect(a.features.length).toBeGreaterThanOrEqual(3);
      expect(a.features.length).toBeLessThanOrEqual(4);
      expect(a.faqs.length).toBeGreaterThan(0);
      for (const f of a.features) expect(slugs.has(f.useCase)).toBe(true);
      for (const r of a.related) expect(slugs.has(r)).toBe(true);
    }
  });
});

describe("education pages", () => {
  const PAGES = ["hub", ...EDU_SLUGS] as const;

  it("each has a real recorded-run slot whose fallback is a real film or playable demo (schools: a contact page, none)", () => {
    expect(EDU_STRUCT.schools.run).toBeUndefined();
    for (const p of PAGES.filter((x) => x !== "schools")) {
      const run = EDU_STRUCT[p].run!;
      const fb = run.fallback;
      if ("film" in fb) expect(EDU_SCENARIOS.map((m) => m.id)).toContain(fb.film);
      else expect(PLAY_IDS).toContain(fb.play);
      expect(EDU_RUNS[run.id]).toBeDefined();
    }
  });

  it("have tool tabs with unique ids and playable demos, and copy for each tab (schools: none)", () => {
    expect(EDU_STRUCT.schools.tabs).toHaveLength(0);
    for (const p of PAGES.filter((x) => x !== "schools")) {
      const tabs = EDU_STRUCT[p].tabs;
      expect(tabs.length).toBeGreaterThanOrEqual(4);
      expect(new Set(tabs.map((x) => x.id)).size).toBe(tabs.length);
      for (const x of tabs) {
        expect(PLAY_IDS).toContain(x.play);
        expect(t(`eduSite.common.tools.${x.id}.title`)).not.toMatch(/^eduSite\./);
      }
    }
  });

  it("have a features list matching the copy, FAQs that exist, and cross-links to the others", () => {
    for (const p of EDU_SLUGS) {
      const items = t.raw<unknown[]>(`eduSite.${p}.features.items`);
      expect(items).toHaveLength(EDU_STRUCT[p].features.length);
      expect(EDU_STRUCT[p].features.length).toBeGreaterThanOrEqual(4);
      expect(EDU_STRUCT[p].cross).not.toContain(p);
    }
    for (const p of PAGES) {
      expect(EDU_STRUCT[p].faqs.length).toBeGreaterThan(0);
      for (const ref of EDU_STRUCT[p].faqs) expect(t.raw<{ q: string }>(`eduSite.faqs.${ref}`).q).toBeTruthy();
    }
  });

  it("v1 is personal: schools go to sales, students and teachers to their own signup", () => {
    expect(EDU_STRUCT.schools.hero.primary).toBe(SCHOOL_CONTACT);
    expect(EDU_STRUCT.students.hero.primary).toBe("/signup?for=student");
    expect(EDU_STRUCT.teachers.hero.primary).toBe("/signup?for=teacher");
    const all = JSON.stringify(EDU_STRUCT);
    expect(all).not.toContain("for=school");
    expect(PLAY_IDS).not.toContain("insights");
    expect(PLAY_IDS).not.toContain("console");
    const copy = JSON.stringify(en.eduSite) + JSON.stringify(en.pricing.education);
    expect(copy).not.toMatch(/Learn tab|study set|join code|guardian|release (it|them|grades)|up to 3 classes|per student per month/i);
  });

  it("never claim a certification or an AI detector", () => {
    const all = JSON.stringify(en.eduSite) + JSON.stringify(en.pricing.education);
    expect(all).not.toMatch(/SOC ?2|HECVAT|ISO 27001|certified/i);
    expect(all).not.toMatch(/Hermes/);
  });
});

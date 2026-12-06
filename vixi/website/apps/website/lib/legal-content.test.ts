import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "..");
const json = (p: string) => JSON.parse(readFileSync(join(root, p), "utf8"));
const en = json("messages/en.json");
const flat = (v: unknown): string => (typeof v === "string" ? v : Array.isArray(v) ? v.map(flat).join(" ") : v && typeof v === "object" ? Object.values(v).map(flat).join(" ") : "");

describe("legal copy (English)", () => {
  const privacy = flat(en.privacy);
  const terms = flat(en.terms);
  it("is not marked draft and has a real contact address", () => {
    expect(privacy).not.toMatch(/\bdraft\b/i);
    expect(terms).not.toMatch(/\bdraft\b/i);
    expect(en.legal.draft).toBeUndefined();
    expect(privacy).toContain("support@tavix.dev");
    expect(privacy).not.toMatch(/email you receive our messages from/i);
  });
  it("privacy names every sensitive data practice of the apps", () => {
    for (const w of ["Location", "Contacts", "Calendar", "Camera", "Microphone", "speech", "Computer use", "screenshots", "Stripe", "Anthropic", "Delete account", "30 days", "16", "under 13", "no third-party advertising or analytics"]) {
      expect(privacy, w).toContain(w);
    }
  });
  it("terms agree on age 16+, AI disclaimer, reporting and acceptable use", () => {
    expect(terms).toContain("at least 16");
    expect(terms).toMatch(/AI-generated content|produced by AI models/);
    expect(terms).toMatch(/Report this answer/);
    expect(en.terms.sections.use.title).toMatch(/Acceptable use/);
    expect(privacy).not.toMatch(/under 13.*self/i);
  });
  it("support page has contact, deletion and reporting", () => {
    const s = flat(en.support);
    expect(s).toContain("support@tavix.dev");
    expect(en.support.delete.steps.join(" ")).toMatch(/Delete account/);
    expect(en.support.report.body).toMatch(/Report this answer/);
  });
  it("every locale's legal text is translated and has exactly the English structure (same sections, same number of paragraphs and items)", () => {
    const shape = (v: unknown): unknown => (Array.isArray(v) ? v.map(shape) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)])) : typeof v);
    for (const l of ["fr", "de", "ja", "zh-CN"]) {
      for (const k of ["privacy", "terms"] as const) expect(shape(json(`messages/${l}.json`)[k])).toEqual(shape(en[k]));
      expect(json(`messages/${l}.json`).privacy).not.toEqual(en.privacy);
    }
  });
});

describe("well-known files", () => {
  it("apple-app-site-association has a real app id, no placeholder", () => {
    const a = json("public/.well-known/apple-app-site-association");
    const ids: string[] = a.applinks.details.flatMap((d: { appIDs: string[] }) => d.appIDs);
    expect(ids).toEqual(["ABVCA2Y52F.dev.tavix.app"]);
    expect(JSON.stringify(a)).not.toMatch(/TEAMID_TODO|cloud\.hermes/);
  });
  it("assetlinks targets the shipped Android package", () => {
    expect(json("public/.well-known/assetlinks.json")[0].target.package_name).toBe("dev.tavix.app");
  });
});

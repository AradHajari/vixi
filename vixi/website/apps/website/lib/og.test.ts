import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { LOCALES } = await import("@vixi/ui/lib/i18n/config");
const { localizedOgImage, shapedBrandLine, uncovered } = await import("@/lib/og");
const { getTranslator } = await import("@/lib/i18n/translate");

/** every string a share image can show: OG keys, taglines, headlines (use-case titles fall back to them) */
function ogStrings(locale: string): string[] {
  const m = JSON.parse(readFileSync(join(process.cwd(), `messages/${locale}.json`), "utf8"));
  const out: string[] = [];
  (function walk(o: Record<string, unknown>, path: string) {
    for (const [k, v] of Object.entries(o)) {
      const p = path ? `${path}.${k}` : k;
      if (v && typeof v === "object") walk(v as Record<string, unknown>, p);
      else if (typeof v === "string" && /(^|\.)og(\.|$)|ogTitle|ogSubtitle|tagline|(useCases|audiences)\.[^.]+\.(headline|title)$/.test(p)) out.push(v);
    }
  })(m, "");
  return out;
}

describe("share images", () => {
  it("every localized OG string has a glyph in the bundled fonts (else run node scripts/og-fonts.mjs)", async () => {
    const gaps: string[] = [];
    for (const locale of LOCALES) {
      if (["ar", "fa", "he", "hi"].includes(locale)) continue; // these use the English text
      const missing = await uncovered(locale, ogStrings(locale).join(" "));
      if (missing.length) gaps.push(`${locale}: ${missing.join(" ")}`);
    }
    expect(gaps).toEqual([]);
  });

  it("the pre-shaped brand lines match the current translations", async () => {
    for (const locale of ["ar", "fa", "he", "hi"] as const) expect(await shapedBrandLine(locale), locale).not.toBeNull();
  });

  it("renders in every script, falling back to English instead of throwing", async () => {
    const dir = process.env.OG_SAMPLES; // OG_SAMPLES=/some/dir pnpm exec vitest run lib/og.test.ts → PNGs to look at
    if (dir) mkdirSync(dir, { recursive: true });
    for (const locale of ["en", "fr", "ru", "vi", "ja", "ko", "zh-CN", "hi", "th", "ar", "fa", "he"] as const) {
      const res = await localizedOgImage(locale, async (l) => {
        const t = await getTranslator(l);
        return { eyebrow: t("security.og.eyebrow"), title: t("brand.tagline").replace(/(?<=[.。!?।])\s*(?=\S)/, "\n"), subtitle: t("home.og.subtitle"), pose: "wave" };
      });
      const png = Buffer.from(await res.arrayBuffer());
      expect(png.subarray(1, 4).toString(), locale).toBe("PNG");
      if (dir) writeFileSync(join(dir, `og-${locale}.png`), png);
    }
  }, 120_000);
});

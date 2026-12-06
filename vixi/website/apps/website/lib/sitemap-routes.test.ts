import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AUDIENCE_PAGES } from "./audiences";
import { SITE_ROUTES } from "@vixi/ui/lib/brand";
import { LOCALES, localeSlugParams } from "@vixi/ui/lib/i18n/config";
import { USE_CASE_SLUGS } from "./use-cases";

const APP = join(__dirname, "..", "app", "[locale]");
const hasPage = (p: string) => ["(site)", "(auth)"].some((g) => existsSync(join(APP, g, p === "/" ? "" : p, "page.tsx")));
const src = (rel: string) => readFileSync(join(APP, "(site)", rel), "utf8");

/** TST-site-001: every sitemap URL (route x locale) must be a generated route, not a 404. */
describe("sitemap routes are all generated", () => {
  const dynamic = new Map<string, { key: string; slugs: readonly string[]; files: string[] }>([
    ["/use-cases/", { key: "slug", slugs: USE_CASE_SLUGS, files: ["use-cases/[slug]/page.tsx", "use-cases/[slug]/opengraph-image.tsx"] }],
    ["/for/", { key: "audience", slugs: AUDIENCE_PAGES.map((a) => a.slug), files: ["for/[audience]/page.tsx", "for/[audience]/opengraph-image.tsx"] }],
  ]);
  for (const path of SITE_ROUTES) {
    it(`${path} exists in every locale`, () => {
      if (hasPage(path)) return;
      const prefix = [...dynamic.keys()].find((k) => path.startsWith(k));
      expect(prefix, `no page file for ${path}`).toBeTruthy();
      const d = dynamic.get(prefix!)!;
      const slug = path.slice(prefix!.length);
      const params = localeSlugParams(d.key, d.slugs) as Array<Record<string, string>>;
      for (const locale of LOCALES) expect(params.some((p) => p.locale === locale && p[d.key] === slug), `${locale}${path}`).toBe(true);
      for (const f of d.files) expect(src(f), f).toContain(`localeSlugParams("${d.key}"`);
    });
  }
});

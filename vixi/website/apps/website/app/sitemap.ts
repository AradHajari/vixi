import type { MetadataRoute } from "next";
import { SITE_ROUTES, siteUrl } from "@vixi/ui/lib/brand";
import { LOCALES, localizePath } from "@vixi/ui/lib/i18n/config";
import { languageAlternates } from "@/lib/i18n/metadata";
import { DOCS, DOC_ORDER } from "@/components/docs/nav";

/** Every public page in every locale, each with its hreflang alternates (+ x-default). */
export default function sitemap(): MetadataRoute.Sitemap {
  const base = siteUrl();
  const now = new Date();
  const abs = (p: string) => `${base}${p === "/" ? "" : p}`;
  const routes = [...new Set([...SITE_ROUTES, ...DOC_ORDER.map((k) => DOCS[k].href)])];
  return routes.flatMap((path) => {
    const languages = Object.fromEntries(Object.entries(languageAlternates(path)).map(([l, p]) => [l, abs(p)]));
    const priority = path === "/" ? 1 : path.startsWith("/use-cases") || path.startsWith("/for/") ? 0.8 : path === "/signin" || path === "/signup" ? 0.4 : 0.6;
    return LOCALES.map((locale) => ({
      url: abs(localizePath(path, locale)),
      lastModified: now,
      changeFrequency: path === "/" || path === "/status" ? ("weekly" as const) : ("monthly" as const),
      priority: locale === "en" ? priority : Math.round(priority * 0.9 * 10) / 10,
      alternates: { languages },
    }));
  });
}

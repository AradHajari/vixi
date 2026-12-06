/**
 * Languages. The site ships in English today. To add one: copy messages/en/ to messages/<code>/, translate the
 * values (keys stay), add the code here, and follow "Adding a language" in README.md (it moves pages under an
 * app/[locale] segment, which this static export is laid out to take without changing any component).
 */
export const LOCALES = ["en"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";

export const LOCALE_INFO: Record<Locale, { name: string; dir: "ltr" | "rtl"; og: string }> = {
  en: { name: "English", dir: "ltr", og: "en_US" },
};

/** Message files, one per namespace (messages/<locale>/<namespace>.json). Each page section owns its own file. */
export const NAMESPACES = [
  "common",
  "home",
  "showcase",
  "pricing",
  "downloads",
  "pages",
  "useCases",
  "docs",
  "legal",
] as const;
export type Namespace = (typeof NAMESPACES)[number];

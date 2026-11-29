/**
 * The locale list and the path helpers. Universal (server, client and proxy): no React, no Node APIs.
 * How it all fits together: docs/brand/I18N.md.
 */

export const LOCALES = [
  "en", "fr", "es", "de", "it", "pt-BR", "nl", "sv", "pl", "tr", "ru", "uk",
  "ja", "ko", "zh-CN", "zh-TW", "hi", "id", "vi", "th", "ar", "fa", "he",
] as const;

export type Locale = (typeof LOCALES)[number];

/** English is served without a prefix (`/about`); every other locale has one (`/fr/about`). */
export const DEFAULT_LOCALE: Locale = "en";

/** The visitor's explicit choice (set by the language switcher). Wins over Accept-Language. */
export const LOCALE_COOKIE = "tavix-locale";
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export type Script = "latin" | "cyrillic" | "arabic" | "hebrew" | "devanagari" | "thai" | "cjk";

export interface LocaleInfo {
  /** the language's own name, as the switcher lists it */
  native: string;
  /** English name (docs, tooling) */
  english: string;
  dir: "ltr" | "rtl";
  /** Open Graph locale (`og:locale`) */
  og: string;
  script: Script;
}

export const LOCALE_INFO: Record<Locale, LocaleInfo> = {
  en: { native: "English", english: "English", dir: "ltr", og: "en_US", script: "latin" },
  fr: { native: "Français", english: "French", dir: "ltr", og: "fr_FR", script: "latin" },
  es: { native: "Español", english: "Spanish", dir: "ltr", og: "es_ES", script: "latin" },
  de: { native: "Deutsch", english: "German", dir: "ltr", og: "de_DE", script: "latin" },
  it: { native: "Italiano", english: "Italian", dir: "ltr", og: "it_IT", script: "latin" },
  "pt-BR": { native: "Português (Brasil)", english: "Portuguese (Brazil)", dir: "ltr", og: "pt_BR", script: "latin" },
  nl: { native: "Nederlands", english: "Dutch", dir: "ltr", og: "nl_NL", script: "latin" },
  sv: { native: "Svenska", english: "Swedish", dir: "ltr", og: "sv_SE", script: "latin" },
  pl: { native: "Polski", english: "Polish", dir: "ltr", og: "pl_PL", script: "latin" },
  tr: { native: "Türkçe", english: "Turkish", dir: "ltr", og: "tr_TR", script: "latin" },
  ru: { native: "Русский", english: "Russian", dir: "ltr", og: "ru_RU", script: "cyrillic" },
  uk: { native: "Українська", english: "Ukrainian", dir: "ltr", og: "uk_UA", script: "cyrillic" },
  ja: { native: "日本語", english: "Japanese", dir: "ltr", og: "ja_JP", script: "cjk" },
  ko: { native: "한국어", english: "Korean", dir: "ltr", og: "ko_KR", script: "cjk" },
  "zh-CN": { native: "简体中文", english: "Chinese (Simplified)", dir: "ltr", og: "zh_CN", script: "cjk" },
  "zh-TW": { native: "繁體中文", english: "Chinese (Traditional)", dir: "ltr", og: "zh_TW", script: "cjk" },
  hi: { native: "हिन्दी", english: "Hindi", dir: "ltr", og: "hi_IN", script: "devanagari" },
  id: { native: "Bahasa Indonesia", english: "Indonesian", dir: "ltr", og: "id_ID", script: "latin" },
  vi: { native: "Tiếng Việt", english: "Vietnamese", dir: "ltr", og: "vi_VN", script: "latin" },
  th: { native: "ไทย", english: "Thai", dir: "ltr", og: "th_TH", script: "thai" },
  ar: { native: "العربية", english: "Arabic", dir: "rtl", og: "ar_AR", script: "arabic" },
  fa: { native: "فارسی", english: "Persian", dir: "rtl", og: "fa_IR", script: "arabic" },
  he: { native: "עברית", english: "Hebrew", dir: "rtl", og: "he_IL", script: "hebrew" },
};

export const isLocale = (v: unknown): v is Locale => typeof v === "string" && (LOCALES as readonly string[]).includes(v);

export const dirOf = (l: Locale) => LOCALE_INFO[l].dir;

/** Case-insensitive lookup: "pt-br" → "pt-BR" (the proxy redirects mis-cased prefixes to the canonical one). */
export function canonicalLocale(v: string | undefined | null): Locale | null {
  if (!v) return null;
  const low = v.toLowerCase();
  return LOCALES.find((l) => l.toLowerCase() === low) ?? null;
}

/**
 * Paths that are never localized: the web app, route handlers, metadata files and static assets.
 * The proxy skips them and `localizePath` leaves them alone.
 */
export function isUnlocalizedPath(path: string): boolean {
  return (
    path === "/app" || path.startsWith("/app/") ||
    path.startsWith("/_next/") || path.startsWith("/api/") ||
    path.startsWith("/install/") || path.startsWith("/capture/") ||
    path.startsWith("/c/") || path.startsWith("/s/") || path.startsWith("/.well-known/") ||
    path === "/config.json" || path === "/sitemap.xml" || path === "/robots.txt" || path === "/manifest.webmanifest" ||
    /\.[a-z0-9]{2,5}$/i.test(path)
  );
}

/** Splits a leading locale off a pathname: "/fr/about" → { locale: "fr", path: "/about" }; "/about" → { locale: null, path: "/about" }. */
export function stripLocale(pathname: string): { locale: Locale | null; path: string } {
  const m = /^\/([^/?#]+)(.*)$/.exec(pathname);
  if (m && isLocale(m[1])) return { locale: m[1], path: m[2] === "" ? "/" : m[2] };
  return { locale: null, path: pathname || "/" };
}

/**
 * The URL of `href` in `locale`. Only site-internal absolute paths are prefixed; external URLs, `#hash`, `mailto:`
 * and the unlocalized paths above pass through. Keeps the query and hash: localizePath("/#features", "fr") → "/fr#features".
 */
export function localizePath(href: string, locale: Locale): string {
  if (!href.startsWith("/") || href.startsWith("//")) return href;
  const cut = href.search(/[?#]/);
  const pathname = cut < 0 ? href : href.slice(0, cut);
  const rest = cut < 0 ? "" : href.slice(cut);
  if (isUnlocalizedPath(pathname)) return href;
  const bare = stripLocale(pathname).path;
  if (locale === DEFAULT_LOCALE) return `${bare}${rest}`;
  return `${bare === "/" ? `/${locale}` : `/${locale}${bare}`}${rest}`;
}

/** Maps a BCP 47 tag from Accept-Language to one of our locales (or null). */
export function matchTag(tag: string): Locale | null {
  const t = tag.trim().toLowerCase().replace(/_/g, "-");
  if (!t || t === "*") return null;
  const exact = canonicalLocale(t);
  if (exact) return exact;
  const [lang, ...sub] = t.split("-");
  if (lang === "zh") {
    if (sub.includes("hant") || sub.some((s) => s === "tw" || s === "hk" || s === "mo")) return "zh-TW";
    return "zh-CN";
  }
  if (lang === "pt") return "pt-BR";
  if (lang === "iw") return "he";
  if (lang === "in") return "id";
  if (lang === "nb" || lang === "nn" || lang === "no") return null;
  return canonicalLocale(lang);
}

/** Best locale for an Accept-Language header, honouring q-values; null when nothing matches. */
export function matchAcceptLanguage(header: string | null | undefined): Locale | null {
  if (!header) return null;
  const tags = header
    .split(",")
    .map((part, i) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const qv = q ? Number(q.slice(2)) : 1;
      return { tag, q: Number.isFinite(qv) ? qv : 0, i };
    })
    .filter((x) => x.tag && x.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  for (const { tag } of tags) {
    const l = matchTag(tag);
    if (l) return l;
  }
  return null;
}

/** `generateStaticParams` for routes that sit directly under [locale] (image routes don't inherit the layout's). */
export const localeParams = () => LOCALES.map((locale) => ({ locale }));

/** `generateStaticParams` for `[locale]/.../[key]` routes: every slug in every locale (returning only the slug prerenders just the default locale, so the rest 404 under dynamicParams=false). */
export const localeSlugParams = <K extends string>(key: K, slugs: readonly string[]) =>
  LOCALES.flatMap((locale) => slugs.map((slug) => ({ locale, [key]: slug }) as { locale: string } & Record<K, string>));

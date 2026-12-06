import type { Metadata } from "next";
import { DEFAULT_LOCALE, LOCALES, LOCALE_INFO, localizePath, type Locale } from "@vixi/ui/lib/i18n/config";

/** hreflang alternates for `path` (unprefixed, e.g. "/about"): every locale plus x-default (English). */
export function languageAlternates(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of LOCALES) out[l] = localizePath(path, l);
  out["x-default"] = localizePath(path, DEFAULT_LOCALE);
  return out;
}

/** `alternates` for a page: the canonical URL in this locale and the hreflang set. */
export function alternatesFor(path: string, locale: Locale): NonNullable<Metadata["alternates"]> {
  return { canonical: localizePath(path, locale), languages: languageAlternates(path) };
}

export interface PageMetaInput {
  locale: Locale;
  /** the page's unprefixed path, e.g. "/use-cases/email" */
  path: string;
  /** the <title> (the layout's template adds " · Vixi AI") */
  title?: string;
  /** an absolute title (no template), e.g. the home page */
  absoluteTitle?: string;
  description?: string;
  /** share-card title; defaults to the title */
  ogTitle?: string;
  ogDescription?: string;
  robots?: Metadata["robots"];
  /** the share image, when the page's segment has no opengraph-image file of its own (the page's `openGraph`
   *  replaces the one inherited from a parent segment) */
  image?: { url: string; width: number; height: number; alt: string };
}

export const TITLE_MAX = 60;
export const DESCRIPTION_MAX = 155;
const SUFFIX = " · Vixi AI";

/**
 * Shortens `s` to at most `max` characters (code points) for search snippets: at the last sentence end that fits,
 * else at the last word break (or anywhere, for scripts without spaces) with an ellipsis. Translations can run long;
 * the page copy keeps the full text.
 */
export function clampText(s: string, max: number): string {
  const chars = [...s.trim()];
  if (chars.length <= max) return chars.join("");
  const head = chars.slice(0, max).join("");
  const sentence = head.match(/^[\s\S]*[.!?。！？।](?=\s|$)/)?.[0];
  if (sentence && [...sentence].length >= max * 0.6) return sentence.trim();
  const cut = chars.slice(0, max - 1).join("");
  const space = cut.lastIndexOf(" ");
  const base = space >= max * 0.6 ? cut.slice(0, space) : cut;
  return `${base.replace(/[\s,;:、，·–—-]+$/u, "")}…`;
}

/** The <title>: "Page · Vixi AI" when that fits in TITLE_MAX, else the page title alone (shortened if needed). */
function titleFor(m: PageMetaInput): Metadata["title"] | undefined {
  if (m.absoluteTitle) return { absolute: clampText(m.absoluteTitle, TITLE_MAX) };
  if (!m.title) return undefined;
  return [...`${m.title}${SUFFIX}`].length <= TITLE_MAX ? m.title : { absolute: clampText(m.title, TITLE_MAX) };
}

/** Localized metadata for a page: title, description, canonical + hreflang, og:locale + alternate locales, og:url. */
export function pageMetadata(m: PageMetaInput): Metadata {
  const url = localizePath(m.path, m.locale);
  const ogTitle = m.ogTitle ?? m.absoluteTitle ?? (m.title ? `${m.title}${SUFFIX}` : undefined);
  const title = titleFor(m);
  const description = m.description ? clampText(m.description, DESCRIPTION_MAX) : undefined;
  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    alternates: alternatesFor(m.path, m.locale),
    openGraph: {
      type: "website",
      siteName: "Vixi AI",
      url,
      locale: LOCALE_INFO[m.locale].og,
      alternateLocale: LOCALES.filter((l) => l !== m.locale).map((l) => LOCALE_INFO[l].og),
      ...(ogTitle ? { title: ogTitle } : {}),
      ...((m.ogDescription ?? description) ? { description: m.ogDescription ?? description } : {}),
      ...(m.image ? { images: [m.image] } : {}),
    },
    twitter: {
      ...(m.image ? { images: [m.image] } : {}),
      card: "summary_large_image",
      ...(ogTitle ? { title: ogTitle } : {}),
      ...((m.ogDescription ?? description) ? { description: m.ogDescription ?? description } : {}),
    },
    ...(m.robots ? { robots: m.robots } : {}),
  };
}

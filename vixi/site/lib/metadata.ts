import type { Metadata } from "next";
import { cardFor } from "./og-cards";
import { SITE_URL } from "./site";

/**
 * Per-page metadata: title (the layout template appends " · Vixi AI" unless absolute), description, canonical URL,
 * Open Graph and Twitter cards. Setting openGraph on a page replaces the inherited images, so every page names its
 * card here: /og/<id>.png for the section (lib/og-cards.ts) or the site card for the home page.
 */
export function pageMetadata({
  path, title, description, absoluteTitle = false, noindex = false,
}: { path: string; title: string; description: string; absoluteTitle?: boolean; noindex?: boolean }): Metadata {
  const url = new URL(path, SITE_URL).toString();
  const card = cardFor(path);
  const image = { url: card ? `/og/${card}.png` : "/opengraph-image", width: 1200, height: 630, alt: title, type: "image/png" };
  return {
    title: absoluteTitle ? { absolute: title } : title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "website", siteName: "Vixi AI", url, title, description, locale: "en_US", images: [image] },
    twitter: { card: "summary_large_image", title, description, images: [image.url] },
    robots: noindex ? { index: false, follow: true } : undefined,
  };
}

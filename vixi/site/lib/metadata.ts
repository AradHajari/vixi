import type { Metadata } from "next";
import { SITE_URL } from "./site";

/**
 * Per-page metadata: title (the layout template appends " · Vixi AI" unless absolute), description, canonical URL,
 * Open Graph and Twitter cards. Pages with their own opengraph-image file get it automatically; the rest inherit
 * the site card (app/opengraph-image.tsx).
 */
export function pageMetadata({
  path, title, description, absoluteTitle = false, noindex = false,
}: { path: string; title: string; description: string; absoluteTitle?: boolean; noindex?: boolean }): Metadata {
  const url = new URL(path, SITE_URL).toString();
  return {
    title: absoluteTitle ? { absolute: title } : title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "website", siteName: "Vixi AI", url, title, description, locale: "en_US" },
    twitter: { card: "summary_large_image", title, description },
    robots: noindex ? { index: false, follow: true } : undefined,
  };
}

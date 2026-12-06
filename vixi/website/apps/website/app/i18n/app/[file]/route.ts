import { LOCALES, type Locale } from "@vixi/ui/lib/i18n/config";
import { getAppMessagesAsset } from "@/lib/i18n/app-messages";

/**
 * The web app's dictionary for one locale, `/i18n/app/<locale>.<hash>.json` (sf3-bundle). The layout links the current
 * hash; that URL never changes content, so it is cached for a year. An old hash (a page from the previous deploy) still
 * gets the current dictionary, uncached.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ file: string }> }) {
  const m = /^(.+)\.([0-9a-f]{12})\.json$/.exec((await params).file);
  const locale = m?.[1] as Locale | undefined;
  if (!m || !locale || !(LOCALES as readonly string[]).includes(locale)) return new Response("Not found", { status: 404 });
  const a = await getAppMessagesAsset(locale);
  return new Response(a.body, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": a.hash === m[2] ? "public, max-age=31536000, immutable" : "no-cache",
    },
  });
}

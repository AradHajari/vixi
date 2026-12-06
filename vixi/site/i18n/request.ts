import { getRequestConfig } from "next-intl/server";
import { DEFAULT_LOCALE, NAMESPACES, type Locale } from "./config";

/** Loads every namespace file for a locale into one message tree: messages/en/home.json → { home: {...} }. */
export async function loadMessages(locale: Locale) {
  const entries = await Promise.all(
    NAMESPACES.map(async (ns) => [ns, (await import(`../messages/${locale}/${ns}.json`)).default] as const),
  );
  return Object.fromEntries(entries);
}

/**
 * English only for now, so the locale is fixed and every page stays static (reading the request locale would make
 * pages dynamic). With more languages, pages move under app/[locale] and this reads `requestLocale` instead
 * (README.md, "Adding a language").
 */
export default getRequestConfig(async () => {
  const locale: Locale = DEFAULT_LOCALE;
  return { locale, messages: await loadMessages(locale), timeZone: "UTC" };
});

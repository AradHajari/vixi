import { DEFAULT_LOCALE, isLocale, type Locale } from "@vixi/ui/lib/i18n/config";

/** The locale from `params` (pages, generateMetadata, image routes). No root params, safe everywhere. */
export async function paramLocale(params: Promise<{ locale?: string }> | { locale?: string }): Promise<Locale> {
  const { locale } = await params;
  return isLocale(locale) ? locale : DEFAULT_LOCALE;
}

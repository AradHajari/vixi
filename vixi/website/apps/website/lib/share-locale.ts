import "server-only";
import { headers } from "next/headers";
import { DEFAULT_LOCALE, matchAcceptLanguage, type Locale } from "@vixi/ui/lib/i18n/config";

/** The public /s/<token> page: the friend has no saved language, so the browser's (Accept-Language), else English. */
export async function shareLocale(): Promise<Locale> {
  return matchAcceptLanguage((await headers()).get("accept-language")) ?? DEFAULT_LOCALE;
}

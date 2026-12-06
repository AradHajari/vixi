/**
 * Server Component helpers. `getLocale()` reads the `[locale]` root param (next/root-params), so any Server
 * Component under app/[locale] can translate without prop drilling:
 *
 *   const t = await getT("about");   t("hero.title")
 *
 * Image routes (opengraph-image.tsx) and route handlers can't read root params: use
 * `getTranslator(await paramLocale(params), "ns")` from lib/i18n/translate.ts there.
 */
import { locale as rootLocale } from "next/root-params";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@vixi/ui/lib/i18n/config";
import type { Translator } from "@vixi/ui/lib/i18n/format";
import { getMessages } from "./messages";
import { getTranslator } from "./translate";

export async function getLocale(): Promise<Locale> {
  const l = await rootLocale();
  return isLocale(l) ? l : DEFAULT_LOCALE;
}

export async function getT(namespace = "", locale?: Locale): Promise<Translator> {
  return getTranslator(locale ?? (await getLocale()), namespace);
}

export { getMessages, getTranslator };
export { paramLocale } from "./params";

import "server-only";
import { DEFAULT_LOCALE, type Locale } from "@vixi/ui/lib/i18n/config";
import { withFallback, type Messages } from "@vixi/ui/lib/i18n/format";

/** One lazy import per locale, so a request only parses the dictionaries it needs. Server only. */
const LOADERS: Record<Locale, () => Promise<{ default: unknown }>> = {
  en: () => import("@/messages/en.json"),
  fr: () => import("@/messages/fr.json"),
  es: () => import("@/messages/es.json"),
  de: () => import("@/messages/de.json"),
  it: () => import("@/messages/it.json"),
  "pt-BR": () => import("@/messages/pt-BR.json"),
  nl: () => import("@/messages/nl.json"),
  sv: () => import("@/messages/sv.json"),
  pl: () => import("@/messages/pl.json"),
  tr: () => import("@/messages/tr.json"),
  ru: () => import("@/messages/ru.json"),
  uk: () => import("@/messages/uk.json"),
  ja: () => import("@/messages/ja.json"),
  ko: () => import("@/messages/ko.json"),
  "zh-CN": () => import("@/messages/zh-CN.json"),
  "zh-TW": () => import("@/messages/zh-TW.json"),
  hi: () => import("@/messages/hi.json"),
  id: () => import("@/messages/id.json"),
  vi: () => import("@/messages/vi.json"),
  th: () => import("@/messages/th.json"),
  ar: () => import("@/messages/ar.json"),
  fa: () => import("@/messages/fa.json"),
  he: () => import("@/messages/he.json"),
};

const merged = new Map<Locale, Promise<Messages>>();

/** The locale's dictionary, backed by English for any key a translation hasn't filled in yet. */
export function getMessages(locale: Locale): Promise<Messages> {
  let p = merged.get(locale);
  if (!p) {
    p = (async () => {
      const en = (await LOADERS[DEFAULT_LOCALE]()).default as Messages;
      if (locale === DEFAULT_LOCALE) return en;
      return withFallback(en, (await LOADERS[locale]()).default as Messages);
    })();
    merged.set(locale, p);
  }
  return p;
}

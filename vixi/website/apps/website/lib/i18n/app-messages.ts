import "server-only";
import { createHash } from "node:crypto";
import { DEFAULT_LOCALE, type Locale } from "@vixi/ui/lib/i18n/config";
import { APP_SHARED_NAMESPACES } from "@vixi/ui/lib/i18n/app-namespaces";
import { withFallback, type Messages } from "@vixi/ui/lib/i18n/format";
import { getMessages } from "./messages";

/** The signed-in app's own strings (`app.*`), one file per locale, kept apart from the marketing dictionary. */
const LOADERS: Record<Locale, () => Promise<{ default: unknown }>> = {
  en: () => import("@/messages/app/en.json"),
  fr: () => import("@/messages/app/fr.json"),
  es: () => import("@/messages/app/es.json"),
  de: () => import("@/messages/app/de.json"),
  it: () => import("@/messages/app/it.json"),
  "pt-BR": () => import("@/messages/app/pt-BR.json"),
  nl: () => import("@/messages/app/nl.json"),
  sv: () => import("@/messages/app/sv.json"),
  pl: () => import("@/messages/app/pl.json"),
  tr: () => import("@/messages/app/tr.json"),
  ru: () => import("@/messages/app/ru.json"),
  uk: () => import("@/messages/app/uk.json"),
  ja: () => import("@/messages/app/ja.json"),
  ko: () => import("@/messages/app/ko.json"),
  "zh-CN": () => import("@/messages/app/zh-CN.json"),
  "zh-TW": () => import("@/messages/app/zh-TW.json"),
  hi: () => import("@/messages/app/hi.json"),
  id: () => import("@/messages/app/id.json"),
  vi: () => import("@/messages/app/vi.json"),
  th: () => import("@/messages/app/th.json"),
  ar: () => import("@/messages/app/ar.json"),
  fa: () => import("@/messages/app/fa.json"),
  he: () => import("@/messages/app/he.json"),
};

const merged = new Map<Locale, Promise<Messages>>();

/**
 * What the web app's client components read: `app.*` plus the few shared namespaces (sign-in, plan names…), backed by
 * English per key. The marketing dictionary is not sent to /app.
 */
export function getAppMessages(locale: Locale): Promise<Messages> {
  let p = merged.get(locale);
  if (!p) {
    p = (async () => {
      const en = (await LOADERS[DEFAULT_LOCALE]()).default as Messages;
      const own = locale === DEFAULT_LOCALE ? en : withFallback(en, (await LOADERS[locale]()).default as Messages);
      const site = await getMessages(locale);
      const shared: Record<string, unknown> = {};
      for (const ns of APP_SHARED_NAMESPACES) shared[ns] = (site as Record<string, unknown>)[ns];
      return { ...shared, ...own } as Messages;
    })();
    merged.set(locale, p);
  }
  return p;
}

/** Where the browser fetches a locale's app dictionary: a content-hashed URL served by app/i18n/app/[file] (immutable). */
export interface AppMessagesAsset { href: string; hash: string; body: string }
const assets = new Map<Locale, Promise<AppMessagesAsset>>();
export function getAppMessagesAsset(locale: Locale): Promise<AppMessagesAsset> {
  let p = assets.get(locale);
  if (!p) {
    p = getAppMessages(locale).then((m) => {
      const body = JSON.stringify(m);
      const hash = createHash("sha256").update(body).digest("hex").slice(0, 12);
      const href = `/i18n/app/${locale}.${hash}.json`;
      // The web app's server render reads the same dictionary from here (components/app-i18n.tsx): the HTML still has
      // every string, but the page's payload no longer carries the whole dictionary (sf3-bundle).
      const g = globalThis as { [k: symbol]: Map<string, Messages> | undefined };
      (g[APP_MESSAGES_KEY] ??= new Map()).set(href, m);
      return { href, hash, body };
    });
    assets.set(locale, p);
  }
  return p;
}
export const APP_MESSAGES_KEY = Symbol.for("vixi.app-messages");

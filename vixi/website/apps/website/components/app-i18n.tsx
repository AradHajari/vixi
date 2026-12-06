"use client";
/** Web app's language host: the server picks the locale (cookie, then Accept-Language); a pick in Settings saves the cookie and re-renders the layout. */
import "@/lib/zod-jitless"; // first: before anything in the web app parses with zod (CSP, see the file)
import { useRouter } from "next/navigation";
import { use, useCallback, type ReactNode } from "react";
import { I18nProvider } from "@vixi/ui/components/i18n/provider";
import type { Locale } from "@vixi/ui/lib/i18n/config";
import type { Messages } from "@vixi/ui/lib/i18n/format";
import { saveLocale } from "@vixi/ui/lib/i18n/app-locale";

// Same key as lib/i18n/app-messages.ts (server only): where the server render finds the dictionary for `src`.
const KEY = Symbol.for("vixi.app-messages");
const loads = new Map<string, Promise<Messages>>();

/** The dictionary at its content-hashed URL (preloaded by the layout, cached for a year): one retry on a network blip. */
function load(src: string): Promise<Messages> {
  let p = loads.get(src);
  if (!p) {
    const get = () => fetch(src).then((r) => { if (!r.ok) throw new Error(`app messages: HTTP ${r.status}`); return r.json() as Promise<Messages>; });
    p = get().catch(() => new Promise<Messages>((ok, fail) => setTimeout(() => get().then(ok, fail), 800)));
    p.catch(() => loads.delete(src));
    loads.set(src, p);
  }
  return p;
}

/**
 * `src`: the locale's dictionary as a static, immutable JSON (sf3-bundle; it used to be inlined in every no-store HTML
 * response, ~70 KB gz). The server render still has every string (the HTML shows no keys); in the browser, hydration
 * waits for the preloaded file, which arrives alongside the scripts (or from the HTTP cache).
 */
export function AppI18n({ locale, src, children }: { locale: Locale; src: string; children: ReactNode }) {
  const router = useRouter();
  const change = useCallback((l: Locale) => { saveLocale(l); router.refresh(); }, [router]);
  const messages = typeof window === "undefined" ? serverMessages(src) : use(load(src));
  return <I18nProvider locale={locale} messages={messages} onLocaleChange={change}>{children}</I18nProvider>;
}

function serverMessages(src: string): Messages {
  const m = (globalThis as { [k: symbol]: Map<string, Messages> | undefined })[KEY]?.get(src);
  if (!m) throw new Error(`app messages not loaded on the server: ${src}`);
  return m;
}

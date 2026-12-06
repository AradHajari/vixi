/**
 * Which language the signed-in app speaks, shared by the web app, the desktop/mobile shell and Settings.
 * Universal: no React. The shell reads `vixi:locale` (else the OS language); the web app reads the same choice from
 * the `tavix-locale` cookie on the server (app/app/layout.tsx), so a pick made in Settings survives a reload on both.
 */
import { DEFAULT_LOCALE, LOCALES, LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE, LOCALE_INFO, type Locale } from "./config";

export const APP_LOCALE_KEY = "vixi:locale";
/** Fired on `window` by saveLocale, because the browser's `storage` event only reaches the OTHER windows. */
export const LOCALE_CHANGED_EVENT = "vixi:locale-changed";

/** "zh-hk", "pt", "de_AT" … → a supported locale, or null. */
export function normalizeLocale(v: string): Locale | null {
  const exact = LOCALES.find((l) => l.toLowerCase() === v.toLowerCase());
  if (exact) return exact;
  if (/^zh[-_](tw|hk|hant)/i.test(v)) return "zh-TW";
  if (/^zh/i.test(v)) return "zh-CN";
  if (/^pt/i.test(v)) return "pt-BR";
  return LOCALES.find((l) => l === v.split(/[-_]/)[0]!.toLowerCase()) ?? null;
}

/** A supported locale named by a `?lang=` query (QA links, shared deep links), or null. Accepts a query string or URLSearchParams. */
export function localeFromSearch(search: string | URLSearchParams | null | undefined): Locale | null {
  if (!search) return null;
  const v = (typeof search === "string" ? new URLSearchParams(search) : search).get("lang");
  return v ? normalizeLocale(v) : null;
}

/** The saved choice wins, then the first supported language the device or browser lists, then English. */
export function pickLocale(saved: string | null | undefined, languages: readonly string[]): Locale {
  if (saved) { const s = normalizeLocale(saved); if (s) return s; }
  for (const v of languages) { const l = normalizeLocale(v); if (l) return l; }
  return DEFAULT_LOCALE;
}

/** Remembers the choice (localStorage for the shells, the site's cookie for the web app) and tells this window's listeners. */
export function saveLocale(locale: Locale): void {
  try { localStorage.setItem(APP_LOCALE_KEY, locale); } catch { /* private mode */ }
  try { document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=${LOCALE_COOKIE_MAX_AGE}; samesite=lax`; } catch { /* no document */ }
  try { window.dispatchEvent(new Event(LOCALE_CHANGED_EVENT)); } catch { /* no window */ }
}

export function savedLocale(): string | null {
  try { const v = localStorage.getItem(APP_LOCALE_KEY); if (v) return v; } catch { /* ignore */ }
  try { return document.cookie.split("; ").find((c) => c.startsWith(`${LOCALE_COOKIE}=`))?.split("=")[1] ?? null; } catch { return null; }
}

/** lang / dir / data-script on <html>, so layout, fonts and the script rules follow the language at once. */
export function applyDocumentLocale(locale: Locale): void {
  const info = LOCALE_INFO[locale];
  const el = document.documentElement;
  el.lang = locale; el.dir = info.dir; el.dataset.script = info.script;
}

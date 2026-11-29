// Translated copy for plain (non-React) helpers in lib/: relativeTime, connectionLabel, errorMessage, the activity log.
// The signed-in app shell registers its translator (namespace "app.lib") on every render; outside it (tests, SSR, the
// sign-in page) the English fallback passed at each call site is used. Components should still prefer useT() for
// their own text; this is only for helpers that cannot call hooks.
import { formatMessage, type Translator, type Vars } from "./i18n/format";

let current: Translator | null = null;

/** Called by AppRoot with useT("app.lib"). */
export function setUiTranslator(t: Translator | null): void {
  current = t;
}

/** The message at `key` in the registered translator, else `fallback` (English) formatted the same way. */
export function uiText(key: string, fallback: string, vars?: Vars): string {
  if (current && current.has(key)) return current(key, vars);
  return formatMessage(fallback, vars ?? {}, "en");
}

/** BCP-47 locale for Intl (undefined = the browser's own, as before the app was translated). */
export function uiLocale(): string | undefined {
  return current?.locale;
}

// Expo app translations (BUG-QA-2). The app writes its English in the source, so the English string is the key:
// tr("Sign out") returns the device-language text from catalog.json, or the English when there is none.
// catalog.json is built from the website catalogs by scripts/build-i18n.mjs; strings the website lacks are in extra/<locale>.json.
import catalog from "./catalog.json";

export const RTL_LOCALES = ["ar", "fa", "he"];
type Catalog = Record<string, Record<string, string>>;
const C = catalog as Catalog;

const SUPPORTED = [...Object.keys(C), "en"];
/** "zh-Hant-TW", "pt", "de_AT" ... to a supported locale, or null. */
export function normalizeLocale(v: string): string | null {
  const x = v.replace("_", "-");
  const exact = SUPPORTED.find((l) => l.toLowerCase() === x.toLowerCase());
  if (exact) return exact;
  if (/^zh-(tw|hk|hant)/i.test(x)) return "zh-TW";
  if (/^zh/i.test(x)) return "zh-CN";
  if (/^pt/i.test(x)) return "pt-BR";
  const lang = x.split("-")[0]!.toLowerCase();
  return SUPPORTED.find((l) => l === lang) ?? null;
}

/** The first language in the device's preference list that we have, else English. (Not the region format: Intl can say en-US for an Arabic phone.) */
export function deviceLocale(): string {
  const prefs: string[] = [];
  try {
    const { NativeModules, Platform } = require("react-native") as typeof import("react-native"); // lazy: unit tests run without react-native
    if (Platform.OS === "ios") {
      const s = NativeModules.SettingsManager?.settings;
      if (Array.isArray(s?.AppleLanguages)) prefs.push(...s.AppleLanguages);
      if (s?.AppleLocale) prefs.push(s.AppleLocale);
    } else {
      const id = NativeModules.I18nManager?.localeIdentifier;
      if (id) prefs.push(id);
    }
    prefs.push(Intl.DateTimeFormat().resolvedOptions().locale);
  } catch { /* fall through to English */ }
  for (const p of prefs) { const l = normalizeLocale(p); if (l) return l; }
  return "en";
}

let locale = deviceLocale();
let table: Record<string, string> = C[locale] ?? {};
export const currentLocale = () => locale;
/** For tests and the in-app preview. */
export function setLocale(l: string) { locale = normalizeLocale(l) ?? "en"; table = C[locale] ?? {}; }
export const isRtlLocale = () => RTL_LOCALES.includes(locale);
/** Whether the native layout is already mirrored (the iOS bundle declares its languages, so the OS flips it for ar / fa / he). */
export const layoutIsRtl = (): boolean => { try { return (require("react-native") as typeof import("react-native")).I18nManager.isRTL; } catch { return false; } };

/** The device-language text for an English source string; unchanged when there is none or the device is English. */
export function tr(s: string): string {
  if (locale === "en" || !s) return s;
  return table[s] ?? table[s.trim()] ?? s;
}

/** tr() with `{name}` placeholders filled after translating, so word order stays the translator's: trf("Open in {provider}", {provider}). */
export function trf(s: string, vars: Record<string, string | number>): string {
  return tr(s).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

const pluralRules = new Map<string, Intl.PluralRules | null>();
function pluralCategory(n: number): string {
  if (!pluralRules.has(locale)) { try { pluralRules.set(locale, new Intl.PluralRules(locale)); } catch { pluralRules.set(locale, null); } }
  const r = pluralRules.get(locale);
  if (r) return r.select(n);
  return n === 1 ? "one" : "other";
}
/**
 * Counted text with CLDR plural forms. The key (and each translation) lists forms as `category:text` joined by `|`, e.g.
 * trn(n, "one:{n} event|other:{n} events"); pl/ru add few/many, ja/zh need only other. A missing form falls back to other.
 */
export function trn(n: number, s: string, vars: Record<string, string | number> = {}): string {
  const forms = new Map<string, string>();
  for (const part of tr(s).split("|")) { const i = part.indexOf(":"); if (i > 0) forms.set(part.slice(0, i).trim(), part.slice(i + 1)); }
  const text = forms.get(pluralCategory(n)) ?? forms.get("other") ?? s;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k === "n" ? String(n) : k in vars ? String(vars[k]) : m));
}

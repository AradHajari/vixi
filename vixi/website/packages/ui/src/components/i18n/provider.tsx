"use client";
/**
 * Client side of the i18n library: the provider (mounted once by app/[locale]/layout.tsx with the locale's
 * dictionary) and the hooks client components use.
 *
 *   const t = useT("nav");        t("signIn")
 *   const locale = useLocale();
 *   const path = usePathname();   // without the locale prefix: "/fr/about" → "/about"
 */
import { usePathname as useNextPathname } from "../../platform/router";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { DEFAULT_LOCALE, localizePath, stripLocale, type Locale } from "../../lib/i18n/config";
import { isSelfHosted } from "../../lib/edition";
import { createTranslator, type Messages, type Translator, type Vars } from "../../lib/i18n/format";

type Ctx = { locale: Locale; messages: Messages; setLocale?: (l: Locale) => void };
const I18nContext = createContext<Ctx>({ locale: DEFAULT_LOCALE, messages: {} });

/** `onLocaleChange` is how the host (web app layout, shell) switches language; Settings' picker calls it through useSetLocale(). */
export function I18nProvider({ locale, messages, onLocaleChange, children }: { locale: Locale; messages: Messages; onLocaleChange?: (l: Locale) => void; children: ReactNode }) {
  const value = useMemo(() => ({ locale, messages, setLocale: onLocaleChange }), [locale, messages, onLocaleChange]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** Adds namespaces to the dictionary for a subtree (e.g. the demo scripts on the pages that play demos). */
export function I18nExtend({ messages, children }: { messages: Messages; children: ReactNode }) {
  const parent = useContext(I18nContext);
  const value = useMemo(() => ({ locale: parent.locale, messages: { ...parent.messages, ...messages } }), [parent, messages]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** Switches the app's language (undefined where the host does not support it, e.g. the marketing site). */
export function useSetLocale(): ((l: Locale) => void) | undefined {
  return useContext(I18nContext).setLocale;
}

export function useLocale(): Locale {
  return useContext(I18nContext).locale;
}

/** Where these say "Vixi cloud" for where a chat runs, a self-hosted server says "Server". */
const SERVER_NAMED = new Set(["app.chat.devices", "app.chat.origin"]);

export function useT(namespace = ""): Translator {
  const { locale, messages } = useContext(I18nContext);
  const server = SERVER_NAMED.has(namespace) && isSelfHosted();
  return useMemo(() => {
    const t = createTranslator(locale, messages, namespace);
    if (!server) return t;
    const name = createTranslator(locale, messages, "app.selfHosted.server")("label");
    return Object.assign((key: string, vars?: Vars) => (key === "cloud" ? name : t(key, vars)), t);
  }, [locale, messages, namespace, server]);
}

/** The current pathname without its locale prefix (what nav highlighting and path checks compare against). */
export function usePathname(): string {
  return stripLocale(useNextPathname() ?? "/").path;
}

/** Localizes an internal href for the current locale ("/about" → "/fr/about"). */
export function useLocalizedHref(): (href: string) => string {
  const locale = useLocale();
  return (href: string) => localizePath(href, locale);
}

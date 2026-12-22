import { type ComponentType, createContext, type ReactNode, useContext, useMemo } from "react";

import { DEFAULT_LOCALE, type Locale, localizePath } from "../../i18n/locales";
import { createTranslator, type MessageTree, type Translator } from "./format";

export interface I18n {
  locale: Locale;
  messages: MessageTree;
  /** The page's path without its locale prefix: `/fr/download` is `/download`. */
  path: string;
}

const I18nContext = createContext<I18n>({ locale: DEFAULT_LOCALE, messages: {}, path: "/" });

export function I18nProvider({ value, children }: { value: I18n; children: ReactNode }) {
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export const useLocale = (): Locale => useContext(I18nContext).locale;

export const usePagePath = (): string => useContext(I18nContext).path;

export function useT(namespace = ""): Translator {
  const { locale, messages } = useContext(I18nContext);
  return useMemo(
    () => createTranslator(locale, messages, namespace),
    [locale, messages, namespace],
  );
}

export function useLocalizedHref(): (href: string) => string {
  const locale = useLocale();
  return (href) => localizePath(href, locale);
}

/** A hydrated component gets its slice of the messages as a prop (see `islandI18n`), so the page ships only those. */
export function withIslandI18n<P extends object>(Component: ComponentType<P>) {
  return function Island({ i18n, ...props }: P & { i18n: I18n }) {
    return (
      <I18nProvider value={i18n}>
        <Component {...(props as unknown as P)} />
      </I18nProvider>
    );
  };
}

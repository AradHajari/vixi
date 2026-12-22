import type { ComponentType } from "react";

import { messagesFor, type MessageNamespace } from "../../i18n";
import type { Locale } from "../../i18n/locales";
import type { MessageTree } from "./format";
import { type I18n, I18nProvider } from "./provider";

export interface PageProps {
  locale: Locale;
  path: string;
}

/**
 * For components Astro renders to plain HTML. They read every message, so never import this file
 * from a hydrated component: it would send all languages to the browser.
 */
export function withPageI18n<P extends object>(Component: ComponentType<P>) {
  return function PagePart({ locale, path, ...props }: P & PageProps) {
    return (
      <I18nProvider value={{ locale, path, messages: messagesFor(locale) }}>
        <Component {...(props as unknown as P)} />
      </I18nProvider>
    );
  };
}

/** The `i18n` prop of a hydrated component: only the namespaces (or `parent.child` paths) it reads. */
export function islandI18n(
  { locale, path }: PageProps,
  namespaces: ReadonlyArray<MessageNamespace | `${MessageNamespace}.${string}`>,
): I18n {
  const all = messagesFor(locale) as MessageTree;
  const messages: Record<string, unknown> = {};
  for (const namespace of namespaces) {
    const keys = namespace.split(".");
    let from: unknown = all;
    let to = messages;
    keys.forEach((key, index) => {
      from = (from as Record<string, unknown>)[key];
      if (from === undefined) throw new Error(`No messages at ${namespace}`);
      if (index === keys.length - 1) to[key] = from;
      else to = (to[key] ??= {}) as Record<string, unknown>;
    });
  }
  return { locale, path, messages: messages as MessageTree };
}

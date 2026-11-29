/**
 * The app language for the desktop windows that render outside VixiShell (Quick Ask, the approval sheet, the offline and
 * start-up screens): the same saved choice or OS language the shell picks, the same dictionaries, and a switch made in
 * Settings follows into the other windows (they share localStorage, so the `storage` event reaches them) and into this
 * one (the main window's offline and crash screens: `storage` never fires in the window that wrote, so saveLocale also
 * dispatches LOCALE_CHANGED_EVENT).
 */
import { useEffect, useState, type ReactNode } from "react";
import { I18nProvider } from "@vixi/ui/components/i18n/provider";
import { DEFAULT_LOCALE, type Locale } from "@vixi/ui/lib/i18n/config";
import type { Messages } from "@vixi/ui/lib/i18n/format";
import { APP_LOCALE_KEY, LOCALE_CHANGED_EVENT, applyDocumentLocale, pickLocale, savedLocale } from "@vixi/ui/lib/i18n/app-locale";
import { loadMessages } from "../../shell/src/messages";

const current = (): Locale => pickLocale(savedLocale(), navigator.languages ?? [navigator.language]);

export function LocaleRoot({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale>(current);
  const [messages, setMessages] = useState<{ locale: Locale; messages: Messages } | null>(null);
  useEffect(() => {
    const on = (e: StorageEvent) => { if (e.key === APP_LOCALE_KEY) setLocale(current()); };
    const here = () => setLocale(current());
    window.addEventListener("storage", on);
    window.addEventListener(LOCALE_CHANGED_EVENT, here);
    return () => { window.removeEventListener("storage", on); window.removeEventListener(LOCALE_CHANGED_EVENT, here); };
  }, []);
  useEffect(() => {
    let live = true;
    const use = (l: Locale, m: Messages) => { if (live) { applyDocumentLocale(l); setMessages({ locale: l, messages: m }); } };
    loadMessages(locale).then((m) => use(locale, m), () => loadMessages(DEFAULT_LOCALE).then((m) => use(DEFAULT_LOCALE, m)));
    return () => { live = false; };
  }, [locale]);
  if (!messages) return null;
  return <I18nProvider locale={messages.locale} messages={messages.messages}>{children}</I18nProvider>;
}

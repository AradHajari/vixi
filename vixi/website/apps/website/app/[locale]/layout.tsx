import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import { I18nProvider } from "@vixi/ui/components/i18n/provider";
import { DEFAULT_LOCALE, LOCALE_INFO, isLocale } from "@vixi/ui/lib/i18n/config";
import { getMessages, getT } from "@/lib/i18n/server";
import { clientMessages } from "@/lib/i18n/client-messages";
import { RootDocument, baseMetadata, baseViewport } from "@/lib/root-document";
import "../marketing-site.css";

/** Every public page (marketing site + auth) lives under this segment; English is served unprefixed by proxy.ts. */
// Fast builds: only English is pre-rendered (24 languages x every page took ~6 min); the other locales render on first
// request and are cached. The layout 404s anything that is not a locale.
export const dynamicParams = true;
export function generateStaticParams() {
  return [{ locale: DEFAULT_LOCALE }];
}

export const viewport: Viewport = baseViewport;

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return baseMetadata;
  const t = await getT("meta", locale);
  const title = t("default.title");
  const description = t("default.description");
  // No `alternates` here: each page sets its own canonical + hreflang (lib/i18n/metadata.ts pageMetadata).
  return {
    ...baseMetadata,
    title: { default: title, template: t("titleTemplate") },
    description,
    openGraph: { type: "website", siteName: "Vixi AI", title, description, locale: LOCALE_INFO[locale].og },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function LocaleLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  // only what client components read (lib/i18n/client-messages.ts); page copy stays on the server
  const messages = clientMessages(await getMessages(locale));
  return (
    <RootDocument locale={locale}>
      <I18nProvider locale={locale} messages={messages}>{children}</I18nProvider>
    </RootDocument>
  );
}

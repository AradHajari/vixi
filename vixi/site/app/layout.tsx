import type { Metadata, Viewport } from "next";
import { Inter, Inter_Tight } from "next/font/google";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { SiteHeader, SkipLink } from "@/components/site/header";
import { SiteFooter } from "@/components/site/footer";
import { THEME_SCRIPT } from "@/components/site/theme";
import { LOCALE_INFO, type Locale } from "@/i18n/config";
import { SITE_URL } from "@/lib/site";
import "./globals.css";

// The display face paints the hero headline (the LCP), so only it is preloaded; body Inter loads from the CSS.
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap", preload: false });
const interTight = Inter_Tight({ subsets: ["latin"], weight: ["500", "600", "700", "800"], variable: "--font-inter-tight", display: "swap" });

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("common.meta");
  return {
    metadataBase: new URL(SITE_URL),
    applicationName: "Vixi AI",
    title: { default: t("title"), template: "%s · Vixi AI" },
    description: t("description"),
    openGraph: { type: "website", siteName: "Vixi AI", title: t("title"), description: t("description"), locale: "en_US" },
    twitter: { card: "summary_large_image", title: t("title"), description: t("description") },
    formatDetection: { telephone: false },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [{ media: "(prefers-color-scheme: light)", color: "#ffffff" }, { media: "(prefers-color-scheme: dark)", color: "#000000" }],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = (await getLocale()) as Locale;
  const t = await getTranslations("common");
  // Client components get only the shared "common" strings; page copy stays on the server (passed as props).
  const messages = await getMessages();
  return (
    <html lang={locale} dir={LOCALE_INFO[locale].dir} data-theme="light" className={`${inter.variable} ${interTight.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <NextIntlClientProvider messages={{ common: messages.common }}>
          <SkipLink label={t("skipToContent")} />
          <SiteHeader />
          <main id="main">{children}</main>
          <SiteFooter />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}

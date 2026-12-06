/**
 * The <html>/<body> shell shared by the three root layouts (app/[locale] for the site, app/app for the web app,
 * app/(capture) for campaign captures) and app/global-not-found.tsx.
 */
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { NextRouter } from "@/components/next-router";
import { fontClassName } from "@/lib/fonts";
import { DEFAULT_LOCALE, LOCALE_INFO, type Locale } from "@vixi/ui/lib/i18n/config";
import { siteUrl } from "@vixi/ui/lib/brand";
import { themeScript } from "@vixi/ui/lib/theme-script";
import { ThemeSync } from "@vixi/ui/components/ui";

export const baseMetadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  applicationName: "Vixi AI",
  icons: {
    icon: [{ url: "/favicon.ico?v=6", sizes: "48x48" }, { url: "/icon.svg?v=5", type: "image/svg+xml" }],
    apple: [{ url: "/apple-touch-icon.png?v=5", sizes: "180x180" }],
  },
};

export const baseViewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [{ media: "(prefers-color-scheme: light)", color: "#ffffff" }, { media: "(prefers-color-scheme: dark)", color: "#000000" }],
};


export function RootDocument({ locale = DEFAULT_LOCALE, children }: { locale?: Locale; children: ReactNode }) {
  const info = LOCALE_INFO[locale];
  return (
    <html lang={locale} dir={info.dir} data-script={info.script} data-theme="light" data-scroll-behavior="smooth" className={fontClassName(locale)} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      {/* Every page follows a live OS light/dark switch, the sign-in and sign-up pages included (outside the app's AppRoot). */}
      <body><ThemeSync /><NextRouter>{children}</NextRouter></body>
    </html>
  );
}

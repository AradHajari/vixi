import type { Metadata } from "next";
import { Suspense } from "react";
import { NextSearchParams } from "@/components/next-search-params";
import { AppRoot } from "@vixi/ui/components/app/app-root";
import { RouteBoundary } from "@vixi/ui/components/screen-boundary";
import { cookies, headers } from "next/headers";
import { AppI18n } from "@/components/app-i18n";
import { getAppMessagesAsset } from "@/lib/i18n/app-messages";
import { preload } from "react-dom";
import { LOCALE_COOKIE } from "@vixi/ui/lib/i18n/config";
import { pickLocale } from "@vixi/ui/lib/i18n/app-locale";
import { RootDocument, baseMetadata, baseViewport } from "@/lib/root-document";
import { runtimeConfig } from "@vixi/ui/lib/env";
import "../site.css";

// Rendered per request so Next can put proxy.ts's CSP nonce on its scripts.
export const dynamic = "force-dynamic";

export const metadata: Metadata = { ...baseMetadata, title: { default: "Vixi AI", template: "%s · Vixi AI" }, robots: { index: false, follow: false } };
export const viewport = baseViewport;

/**
 * Root layout of the web app (/app/**). Unprefixed (the language is a preference, not part of the URL): the locale comes
 * from the `tavix-locale` cookie (the site's switcher and Settings -> Language set it), else the browser's Accept-Language.
 * Each page renders inside RouteBoundary (no error.tsx: it would sit inside and hide React's component stack from the
 * report): one page that fails, on the server or in the browser, shows the crash screen there, not a blank app.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const saved = (await cookies()).get(LOCALE_COOKIE)?.value;
  const accept = ((await headers()).get("accept-language") ?? "").split(",").map((p) => p.split(";")[0]!.trim()).filter(Boolean);
  const locale = pickLocale(saved, accept);
  // The strings: a content-hashed static JSON (immutable cache), fetched in parallel with the scripts, not inlined here.
  const messages = await getAppMessagesAsset(locale);
  preload(messages.href, { as: "fetch", crossOrigin: "anonymous" });
  return (
    <RootDocument locale={locale}>
      {/* The API/edge URLs in the page itself (hoisted to <head>): the client starts without fetching /config.json first. */}
      <meta name="vixi-runtime" content={JSON.stringify(runtimeConfig())} />
      <AppI18n locale={locale} src={messages.href}>
        <Suspense><NextSearchParams><AppRoot><RouteBoundary>{children}</RouteBoundary></AppRoot></NextSearchParams></Suspense>
      </AppI18n>
    </RootDocument>
  );
}

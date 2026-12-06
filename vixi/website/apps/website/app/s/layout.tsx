import type { Metadata, Viewport } from "next";
import { RootDocument, baseMetadata } from "@/lib/root-document";
import { shareLocale } from "@/lib/share-locale";
import "@vixi/ui/styles/globals.css";

// Public file links (docs/FILES.md §6). Rendered per request (no cache: a stopped link must stop at once) so proxy.ts's
// CSP nonce lands on Next's scripts; never indexed; the token in the URL is the credential, so no referrer leaves the page.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  ...baseMetadata,
  title: "Shared file · Vixi AI",
  description: "A file shared with Vixi AI.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
  // A generic card for link unfurlers (iMessage, Slack, WhatsApp): never a preview of the private file.
  openGraph: { title: "Shared file · Vixi AI", description: "A file shared with Vixi AI.", siteName: "Vixi AI", images: ["/icon-512.png"] },
};

export const viewport: Viewport = {
  width: "device-width", initialScale: 1, viewportFit: "cover",
  themeColor: [{ media: "(prefers-color-scheme: light)", color: "#ffffff" }, { media: "(prefers-color-scheme: dark)", color: "#000000" }],
};

/** A root layout of its own (the site lives under app/[locale], the web app under app/app). */
export default async function SharedFileLayout({ children }: { children: React.ReactNode }) {
  return <RootDocument locale={await shareLocale()}>{children}</RootDocument>;
}

import type { Metadata, Viewport } from "next";
import { RootDocument, baseMetadata } from "@/lib/root-document";
import "@vixi/ui/styles/globals.css";

// Public phone capture (docs/education/CONTRACT.md §7). Rendered per request so proxy.ts's CSP nonce lands on Next's
// scripts; never indexed; the token in the URL is the credential, so no referrer leaves the page.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  ...baseMetadata,
  title: "Vixi AI camera",
  description: "Take photos on your phone and send them to Vixi AI on your laptop.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, maximumScale: 1, viewportFit: "cover", themeColor: "#000000" };

/** A root layout of its own (the site lives under app/[locale], the web app under app/app). */
export default function CaptureLayout({ children }: { children: React.ReactNode }) {
  return <RootDocument>{children}</RootDocument>;
}

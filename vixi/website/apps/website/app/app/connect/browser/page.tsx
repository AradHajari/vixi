import type { Metadata } from "next";
import { ConnectBrowser } from "@vixi/ui/components/app/connect-browser";

export const metadata: Metadata = { title: "Connect your browser" };

// Opened by Hermes for Chrome (docs/BROWSER.md): /app/connect/browser?code=XXXX-XXXX&name=…
export default async function ConnectBrowserPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  return <ConnectBrowser code={one(sp.code).trim()} name={one(sp.name).trim().slice(0, 80)} />;
}

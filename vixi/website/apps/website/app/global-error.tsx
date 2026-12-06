"use client";
// Last line for the whole site and web app: a root layout that failed to render. It replaces the root layout, so it
// brings its own document, stylesheet and theme (the same inline theme script RootDocument renders; proxy.ts allows it
// by hash). English: the dictionaries live in the layout that just failed.
// The crash screen and its stylesheet load on demand (global-error-screen.tsx), so they stay out of every route's bundle.
import dynamic from "next/dynamic";
import { Component, useEffect, type ReactNode } from "react";
import { themeScript } from "@vixi/ui/lib/theme-script";

/** Shown while the crash screen loads, and if its chunk cannot load (ChunkLoadError): plain text and a retry, inline-styled. */
function Fallback({ onRetry }: { onRetry?: () => void }) {
  return (
    <div role="alert" style={{ minHeight: "100dvh", display: "grid", placeItems: "center", padding: 16, font: "16px/1.5 system-ui, sans-serif", textAlign: "center" }}>
      <div>
        <h1 style={{ fontSize: 22, margin: "0 0 12px" }}>Something went wrong</h1>
        {onRetry && <button type="button" onClick={onRetry} style={{ font: "inherit", padding: "8px 18px", borderRadius: 10, border: "1px solid #ccc", background: "transparent", color: "inherit", cursor: "pointer" }}>Try again</button>}
      </div>
    </div>
  );
}

const GlobalErrorScreen = dynamic(() => import("./global-error-screen"), { ssr: false, loading: () => <Fallback /> });

/**
 * next/dynamic is React.lazy: a chunk that fails to load throws, and nothing sits above global-error to catch it, so
 * the page would go blank. That is the likely case right after a deploy (the old build's chunks are gone, which is
 * often what crashed the layout in the first place), so a failed load shows the plain fallback; its retry reloads the page.
 */
class LoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: unknown) { console.error("[vixi] crash screen failed to load", e); }
  render() { return this.state.failed ? <Fallback onRetry={() => window.location.reload()} /> : this.props.children; }
}

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(`[vixi] app crashed: ${error.message}${error.digest ? ` (digest ${error.digest})` : ""}\n${error.stack ?? ""}`); }, [error]);
  const message = error.digest ? `${error.message} (digest ${error.digest})` : error.message;
  return (
    <html lang="en" data-theme="light" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
      <body className="bg-paper text-ink">
        <LoadBoundary><GlobalErrorScreen message={message} stack={error.stack} onRetry={reset} /></LoadBoundary>
      </body>
    </html>
  );
}

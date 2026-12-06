"use client";
// The crash screen for app/global-error.tsx, in its own chunk: global-error.tsx loads it with next/dynamic only when the
// root layout has crashed. Imported statically, every route (the public site too) listed the app stylesheet and the
// crash screen's import chain (@hermes/client, protocol, zod) in its client manifest, and the browser preloaded the
// unused 260 KB app CSS on every marketing page (QA round 2b).
import { CrashScreen } from "@vixi/ui/components/screen-boundary";
import "./site.css";

export default function GlobalErrorScreen({ message, stack, onRetry }: { message: string; stack?: string; onRetry: () => void }) {
  return <CrashScreen crash={{ boundary: "next:root", message, stack }} variant="app" onRetry={onRetry} />;
}

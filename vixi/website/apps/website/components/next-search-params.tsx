"use client";
/**
 * Feeds Next's own useSearchParams() to the shared UI for pages that are rendered per request (the app, sign-in/up).
 * It needs a Suspense boundary above it; the callers add one. Static marketing pages use the window-based fallback in
 * next-router.tsx instead, which would not see the query during hydration.
 */
import { useSearchParams } from "next/navigation";
import { useMemo, type ReactNode } from "react";
import { SearchParamsProvider } from "@vixi/ui/platform/router";

export function NextSearchParams({ children }: { children: ReactNode }) {
  const sp = useSearchParams();
  const value = useMemo(() => new URLSearchParams(sp?.toString() ?? ""), [sp]);
  return <SearchParamsProvider value={value}>{children}</SearchParamsProvider>;
}

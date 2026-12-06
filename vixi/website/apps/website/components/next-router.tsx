"use client";
/**
 * Hands Next.js's router to the shared UI (@vixi/ui/platform/router). Mounted once, in RootDocument.
 * Next's useSearchParams() would force every static marketing page to bail out to client rendering (it needs a
 * Suspense boundary), so the query string comes from window.location instead: empty on the server, live after
 * hydration, and updated on every pushState/replaceState/popstate (which is how the app router navigates).
 */
import { useParams, usePathname, useRouter } from "next/navigation";
import { useMemo, useSyncExternalStore, type ReactNode } from "react";
import { NAV_STOPPED, RouterProvider, appLink, type RouterActions, type RouterState } from "@vixi/ui/platform/router";

let patched = false;
const listeners = new Set<() => void>();
function patchHistory() {
  if (patched || typeof window === "undefined") return;
  patched = true;
  const emit = () => listeners.forEach((l) => l());
  for (const k of ["pushState", "replaceState"] as const) {
    const orig = history[k].bind(history);
    history[k] = ((...a: Parameters<History["pushState"]>) => { orig(...a); queueMicrotask(emit); }) as History["pushState"];
  }
  window.addEventListener("popstate", emit);
}
function subscribe(fn: () => void) { patchHistory(); listeners.add(fn); return () => { listeners.delete(fn); }; }
const search = () => window.location.search;
const noSearch = () => "";
/**
 * The chat page (/app) is one client component keyed on its query (?s=<chat>): a switch to another chat through
 * router.push was a server round trip (an RSC render of the force-dynamic layout, ~1 RTT + render, before the chat could
 * show; sf2-perf). A query-only change there is a native pushState instead, which Next's router takes over (usePathname /
 * useSearchParams follow, Back/Forward work). Every other navigation goes through Next as before.
 */
export function shallowHref(href: string, loc: Pick<Location, "href" | "origin" | "pathname"> | undefined = typeof window === "undefined" ? undefined : window.location): boolean {
  if (!loc) return false;
  try {
    const u = new URL(href, loc.href);
    return u.origin === loc.origin && u.pathname === loc.pathname && u.pathname === "/app";
  } catch { return false; }
}

/**
 * Every /app page is rendered per request, so a move to another page needs the server. Without it Next's router gives up
 * and asks the browser to load the page: the browser's own "no internet" page replaces the app and all that was in it.
 * So a move that cannot reach the server does not start: the app stays where it is and says why (NAV_STOPPED).
 * Offline: stop. The app's live link is down while the browser says online (Wi-Fi with no internet): ask the server first.
 */
export function navCheck(online: boolean, linkDown: boolean): "go" | "stop" | "ask" {
  return !online ? "stop" : linkDown ? "ask" : "go";
}
const reachable = () => fetch("/icon.svg", { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(3000) }).then(() => true, () => false);
function move(go: () => void) {
  const stop = () => window.dispatchEvent(new CustomEvent(NAV_STOPPED, { detail: { offline: navigator.onLine === false } }));
  const c = navCheck(navigator.onLine !== false, appLink.down);
  if (c === "go") go();
  else if (c === "stop") stop();
  else void reachable().then((ok) => (ok ? go() : stop()));
}

export function NextRouter({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const qs = useSyncExternalStore(subscribe, search, noSearch);
  const params = useParams() as Record<string, string>;
  const actions = useMemo<RouterActions>(() => ({
    push: (href, o) => { if (shallowHref(href)) window.history.pushState(null, "", href); else move(() => router.push(href, { scroll: o?.scroll })); },
    replace: (href, o) => { if (shallowHref(href)) window.history.replaceState(null, "", href); else move(() => router.replace(href, { scroll: o?.scroll })); },
    back: () => router.back(),
    forward: () => router.forward(),
    refresh: () => router.refresh(),
    prefetch: (href) => router.prefetch(href),
  }), [router]);
  const state = useMemo<RouterState>(() => ({ pathname, searchParams: new URLSearchParams(qs), params: params ?? {} }), [pathname, qs, params]);
  return <RouterProvider state={state} actions={actions}>{children}</RouterProvider>;
}

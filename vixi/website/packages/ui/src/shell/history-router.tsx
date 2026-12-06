"use client";
/** RouterImpl over the History API, for shells that have no framework router (Tauri, Capacitor, the shell dev server). */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { RouterProvider, type RouterActions, type RouterState } from "../platform/router";
import { matchRoute, type RouteDef } from "./match";

export function HistoryRouter({ routes, children }: { routes: RouteDef[]; children: ReactNode }) {
  const [loc, setLoc] = useState(() => ({ path: location.pathname, search: location.search }));
  const sync = useCallback(() => setLoc({ path: location.pathname, search: location.search }), []);
  useEffect(() => { window.addEventListener("popstate", sync); return () => window.removeEventListener("popstate", sync); }, [sync]);
  const actions = useMemo<RouterActions>(() => {
    const go = (mode: "push" | "replace", href: string, scroll?: boolean) => {
      const u = new URL(href, location.href);
      history[mode === "push" ? "pushState" : "replaceState"](null, "", u.pathname + u.search + u.hash);
      sync();
      if (scroll !== false && mode === "push") window.scrollTo(0, 0);
    };
    return { push: (h, o) => go("push", h, o?.scroll), replace: (h, o) => go("replace", h, o?.scroll), back: () => history.back(), forward: () => history.forward(), refresh: () => sync(), prefetch: () => undefined };
  }, [sync]);
  const state = useMemo<RouterState>(() => ({
    pathname: loc.path,
    searchParams: new URLSearchParams(loc.search),
    params: matchRoute(routes, loc.path)?.params ?? {},
  }), [loc, routes]);
  return <RouterProvider state={state} actions={actions}>{children}</RouterProvider>;
}

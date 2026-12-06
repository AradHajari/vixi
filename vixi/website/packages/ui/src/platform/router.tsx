"use client";
/**
 * The one routing surface of the shared UI. Components import Link / useRouter / usePathname / useSearchParams /
 * useParams from here; the host (Next.js on the web, the history router in the Tauri and Capacitor shells) supplies
 * the implementation through <RouterProvider>. Nothing in @vixi/ui imports next/*.
 */
import { createContext, useContext, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from "react";

export interface RouterState { pathname: string; searchParams: URLSearchParams; params: Record<string, string> }
/** Navigation methods. The host keeps these identities stable across navigations (components list `router` in effect dependencies). */
export interface RouterActions {
  push(href: string, opts?: { scroll?: boolean }): void;
  replace(href: string, opts?: { scroll?: boolean }): void;
  back(): void;
  forward(): void;
  refresh(): void;
  prefetch(href: string): void;
}
export type RouterImpl = RouterState & RouterActions;

const StateCtx = createContext<RouterState | null>(null);
const ActionsCtx = createContext<RouterActions | null>(null);
const SearchCtx = createContext<URLSearchParams | null>(null);

/** Overrides the query string for a subtree. The web uses it where the page is rendered per request (the app, sign-in) so the
 *  first render, hydration included, sees the real query exactly as Next's own useSearchParams does. */
export function SearchParamsProvider({ value, children }: { value: URLSearchParams; children: ReactNode }) {
  return <SearchCtx.Provider value={value}>{children}</SearchCtx.Provider>;
}

export function RouterProvider({ state, actions, children }: { state: RouterState; actions: RouterActions; children: ReactNode }) {
  return <ActionsCtx.Provider value={actions}><StateCtx.Provider value={state}>{children}</StateCtx.Provider></ActionsCtx.Provider>;
}

function useState_(): RouterState {
  const r = useContext(StateCtx);
  if (!r) throw new Error("@vixi/ui: no <RouterProvider> above this component");
  return r;
}

export const usePathname = (): string => useState_().pathname;
export function useSearchParams(): URLSearchParams {
  const o = useContext(SearchCtx);
  const st = useState_();
  return o ?? st.searchParams;
}
export function useParams<T extends Record<string, string> = Record<string, string>>(): T { return useState_().params as T; }
/** Stable across navigations, like Next's useRouter. */
export function useRouter(): RouterActions {
  const a = useContext(ActionsCtx);
  if (!a) throw new Error("@vixi/ui: no <RouterProvider> above this component");
  return a;
}
/** `useRouter`, but null outside a <RouterProvider> instead of throwing: for a component mounted in many lightweight
 *  test/preview harnesses that never wrap one, where in-app navigation is a nice-to-have, not core to what it renders. */
export function useRouterOptional(): RouterActions | null {
  return useContext(ActionsCtx);
}

/** The app's live link. A host whose section changes need its server (the web) looks here before it moves. */
export const appLink = { down: false };
/** Fired on `window` by such a host when it did not start a move: `detail.offline` says whether the device itself is offline. */
export const NAV_STOPPED = "vixi:nav-stopped";

export type Href = string | { pathname?: string; query?: Record<string, string | number | undefined>; hash?: string };
export function hrefString(h: Href): string {
  if (typeof h === "string") return h;
  const q = h.query ? Object.entries(h.query).filter(([, v]) => v !== undefined).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&") : "";
  return `${h.pathname ?? ""}${q ? `?${q}` : ""}${h.hash ? `#${h.hash.replace(/^#/, "")}` : ""}`;
}

const isInternal = (href: string) => href.startsWith("/") && !href.startsWith("//");

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  href: Href;
  replace?: boolean;
  scroll?: boolean;
  prefetch?: boolean | null;
}

/** An <a> that navigates through the router for in-app paths; modified clicks, targets, downloads and external URLs go to the browser. */
export default function Link({ href, replace, scroll, prefetch: _prefetch, onClick, target, ...rest }: LinkProps) {
  const r = useContext(ActionsCtx);
  const h = hrefString(href);
  const click = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || !r) return;
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if ((target && target !== "_self") || rest.download !== undefined || !isInternal(h)) return;
    e.preventDefault();
    (replace ? r.replace : r.push)(h, { scroll });
  };
  return <a {...rest} target={target} href={h} onClick={click} />;
}
export { Link };

"use client";
/**
 * The app as a shell hosts it: providers, history router, the auth screens and every /app page. Tauri and Capacitor
 * mount <VixiShell host={…}/>; the web app does not use this (Next.js owns its routing) but renders the same pages.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AppRoot } from "../components/app/app-root";
import { AuthForm } from "../components/auth-form";
import { SETUP_LINK_EVENT, SetupGate } from "../components/setup-wizard";
import { captureSetupToken } from "../lib/setup-token";
import { AuthBrandPanel } from "../components/brand/auth-panel";
import { OAuthCallback } from "../components/oauth-callback";
import { ScreenBoundary } from "../components/screen-boundary";
import { useThemeSync } from "../components/ui";
import { I18nProvider, useT } from "../components/i18n/provider";
import { type Locale } from "../lib/i18n/config";
import { applyDocumentLocale, localeFromSearch, pickLocale, saveLocale, savedLocale } from "../lib/i18n/app-locale";
import type { Messages } from "../lib/i18n/format";
import { setHost, type Host } from "../platform/host";
import { usePathname, useRouter } from "../platform/router";
import { HistoryRouter } from "./history-router";
import { matchRoute } from "./match";
import { APP_ROUTES, AppRoutes } from "./routes";
import { externalLinkTarget } from "./external-link";
import { handleBack } from "../lib/back-stack";

export interface ShellProps {
  host: Host;
  /** Dictionary for a locale (the shell bundles them as lazy chunks). */
  loadMessages: (locale: Locale) => Promise<Messages>;
  /** Overrides the saved/OS locale (tests, screenshots). */
  locale?: Locale;
  /** The host’s own prompts over the app (the desktop’s connect-this-computer and update pills): rendered inside the app’s language, outside its router. */
  overlay?: ReactNode;
}

export { pickLocale };

// Before the router, the sign-in redirect or a crash report can read the address: a setup link's code leaves it at once.
// A link pasted into a tab that is already open only changes the hash: take it out and start again with the code in memory.
if (typeof window !== "undefined") {
  captureSetupToken();
  window.addEventListener("hashchange", () => { if (captureSetupToken()) window.dispatchEvent(new Event(SETUP_LINK_EVENT)); });
}

const AUTH_PATHS = ["/signin", "/signup", "/auth/callback"];

function Redirect({ to }: { to: string }) {
  const r = useRouter();
  useEffect(() => { r.replace(to); }, [r, to]);
  return null;
}

/** Sign-in frame: the form, plus on wide windows (desktop ≥ lg, tablets in landscape) the same mascot panel as the website. */
export function AuthFrame({ children }: { children: ReactNode }) {
  const b = useT("brand");
  const a = useT("auth.layout");
  return (
    <div className="grid min-h-dvh bg-paper lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <main id="main" className="flex min-h-dvh flex-col items-center px-[var(--gutter)] pb-10 pt-[max(24px,env(safe-area-inset-top))] lg:justify-center lg:pt-10">
        {children}
      </main>
      <AuthBrandPanel tagline={b("tagline")} body={a("body")} />
    </div>
  );
}

function NotFound() {
  const t = useT("app.common");
  return <div className="p-8 text-center text-muted">{t("notFound")}</div>;
}

function Frame({ host }: { host: Host }) {
  const path = usePathname();
  const router = useRouter();
  useEffect(() => host.onDeepLink?.((p) => router.push(p)), [host, router]);
  // Android Back: closes the open sheet / menu / drawer / modal first (lib/back-stack.ts), else the host navigates.
  useEffect(() => host.onBack?.(() => handleBack()), [host]);
  useEffect(() => { const id = requestAnimationFrame(() => host.ready?.()); return () => cancelAnimationFrame(id); }, [host]);
  // One boundary per route, keyed by the path: a screen that fails to render shows the crash screen in place of that
  // screen only (the sidebar and the other routes keep working), and navigating away clears it.
  const screen = (children: ReactNode) => <ScreenBoundary name={`route:${path}`} resetKey={path}>{children}</ScreenBoundary>;
  if (path === "/") return <Redirect to="/app" />;
  if (path === "/signin" || path === "/signup") return <AuthFrame>{screen(<SetupGate><AuthForm mode={path === "/signup" ? "signup" : "signin"} /></SetupGate>)}</AuthFrame>;
  if (path === "/auth/callback") return <AuthFrame>{screen(<OAuthCallback />)}</AuthFrame>;
  return (
    <AppRoot>
      {screen(<AppRoutes pathname={path} notFound={<NotFound />} />)}
    </AppRoot>
  );
}

/** `?lang=ar` on the first load: saved as the choice and removed from the address bar (once). */
function urlLocale(): Locale | null {
  const l = localeFromSearch(location.search);
  if (!l) return null;
  saveLocale(l);
  try {
    const u = new URL(location.href);
    u.searchParams.delete("lang");
    history.replaceState(history.state, "", u.pathname + u.search + u.hash);
  } catch { /* no history */ }
  return l;
}

export function VixiShell({ host, loadMessages, locale: forced, overlay }: ShellProps) {
  setHost(host);
  // Here, not only in AppRoot: sign-in, sign-up and the OAuth return render outside it and must follow a live
  // light/dark switch of the OS too (they kept the boot theme until the app opened).
  useThemeSync();
  // Low-power styles key off the host kind (vixi.css: a phone app runs each mascot loop once).
  useEffect(() => { document.documentElement.setAttribute("data-host-kind", host.kind); }, [host]);
  const [locale, setLocaleState] = useState<Locale>(() => forced ?? urlLocale() ?? pickLocale(savedLocale(), navigator.languages ?? [navigator.language]));
  const [messages, setMessages] = useState<Messages | null>(null);
  useEffect(() => {
    let live = true;
    // The previous dictionary stays on screen until the new one has loaded, then lang/dir/script switch together.
    void loadMessages(locale).then((m) => { if (live) { applyDocumentLocale(locale); setMessages(m); } });
    return () => { live = false; };
  }, [locale, loadMessages]);
  const changeLocale = useCallback((l: Locale) => { saveLocale(l); setLocaleState(l); }, []);

  // Links that leave the app (other origins, target=_blank, marketing pages) open in the system browser.
  const isAppPath = useCallback((p: string) => AUTH_PATHS.includes(p) || p === "/" || !!matchRoute(APP_ROUTES, p), []);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a) return;
      const url = externalLinkTarget({ href: a.href, download: a.hasAttribute("download"), target: a.target }, location, host.origin(), isAppPath);
      if (!url) return;
      e.preventDefault(); e.stopPropagation();
      void host.openExternal(url);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [host, isAppPath]);

  const routes = useMemo(() => APP_ROUTES, []);
  if (!messages) return null;
  return (
    <I18nProvider locale={locale} messages={messages} onLocaleChange={changeLocale}>
      <HistoryRouter routes={routes}><Frame host={host} /></HistoryRouter>
      {overlay}
    </I18nProvider>
  );
}


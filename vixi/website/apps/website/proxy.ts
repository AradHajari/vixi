/**
 * Locale routing (Next 16 proxy). Every public page lives under app/[locale]; English has no prefix.
 *
 *   /fr/about            → served as is (fr)
 *   /en/about, /en       → 308 to /about, / (one URL per page)
 *   /pt-br/about         → 308 to /pt-BR/about (canonical casing)
 *   /about               → cookie `tavix-locale` (the switcher's choice), else Accept-Language:
 *                          a non-English match → 307 to /fr/about; otherwise rewritten to /en/about (URL unchanged)
 *
 * No loops: redirects only ever go from an unprefixed path to a prefixed one or from /en/… to unprefixed, and an
 * explicit cookie of "en" stops detection. The matcher skips the web app, route handlers, metadata files and
 * static assets (see isUnlocalizedPath). OAuth callbacks (/auth/…) are always served in English, never redirected.
 *
 * On the app hosts (app.tavix.dev, app-staging.tavix.dev) "/" and a bare locale root 308 to /app (lib/app-host.ts).
 *
 * The web app (/app) and the phone capture page (/c/<token>) get a per-request Content-Security-Policy instead: a fresh nonce for Next's scripts, the
 * inline theme script by hash, the runtime API/edge hosts and exactly what Stripe.js needs (lib/csp.ts). Every other page
 * this proxy serves gets the site policy (lib/csp.ts siteCsp): prerendered, so no nonce, but scripts only from ourselves.
 */
import { createHash, randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { appCsp, siteCsp } from "@/lib/csp";
import { appHostRedirect, requestHost } from "@/lib/app-host";
import { runtimeConfig } from "@vixi/ui/lib/env";
import { themeScript } from "@vixi/ui/lib/theme-script";
import { localeFromSearch } from "@vixi/ui/lib/i18n/app-locale";
import { DEFAULT_LOCALE, LOCALE_COOKIE_MAX_AGE, LOCALE_COOKIE, canonicalLocale, isLocale, isUnlocalizedPath, matchAcceptLanguage } from "@vixi/ui/lib/i18n/config";

/** Image/metadata routes nested in pages (/en/about/opengraph-image…) are fetched by crawlers as is. */
const METADATA_ROUTE = /\/(opengraph-image|twitter-image|icon|apple-icon)(-[\w]+)?$/;

/** Marks a request this proxy rewrote to /en/…, so the internal pass over the rewritten URL doesn't redirect it back. */
const REWRITTEN = "x-tavix-locale-rewrite";

const THEME_HASH = `'sha256-${createHash("sha256").update(themeScript).digest("base64")}'`;

/** The web app (/app), the phone capture page (/c/<token>) and shared file links (/s/<token>): unlocalized, app CSP. */
const isAppPath = (p: string) => /^\/(app|c|s)(\/|$)/.test(p);
const isPrefetch = (req: NextRequest) => req.headers.has("next-router-prefetch") || req.headers.get("purpose") === "prefetch";

function appWithCsp(req: NextRequest) {
  const nonce = randomBytes(16).toString("base64");
  const rt = runtimeConfig();
  const csp = appCsp({ nonce, apiUrl: rt.apiUrl, edgeUrl: rt.edgeUrl || null, scriptHashes: [THEME_HASH], dev: process.env.NODE_ENV === "development", workspace: true });
  const headers = new Headers(req.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("content-security-policy", csp);
  return res;
}

/** The public site's policy on a response that serves a page (not on redirects). Replaces next.config's baseline. */
function withSiteCsp(res: NextResponse) {
  const rt = runtimeConfig();
  res.headers.set("content-security-policy", siteCsp({ apiUrl: rt.apiUrl, edgeUrl: rt.edgeUrl || null, dev: process.env.NODE_ENV === "development" }));
  return res;
}

export function proxy(req: NextRequest) {
  const url = req.nextUrl;
  const { pathname } = url;
  // app.tavix.dev / app-staging.tavix.dev serve this same site: their root is the web app, not the marketing home.
  const appHome = appHostRedirect(requestHost(req.headers.get("x-forwarded-host"), req.headers.get("host")), pathname);
  if (appHome) {
    // Keep the visitor's own query (?lang=, utm…); a locale root's language wins over a ?lang already there.
    const to = url.clone();
    const target = new URL(appHome, "http://x");
    to.pathname = target.pathname;
    for (const [k, v] of target.searchParams) to.searchParams.set(k, v);
    return NextResponse.redirect(to, 308);
  }
  if (isAppPath(pathname)) {
    if (isPrefetch(req)) return NextResponse.next();
    // /app?lang=ar: remember the language in the cookie the server layout reads, then drop the param (one URL, no flash).
    const lang = pathname.startsWith("/app") ? localeFromSearch(url.searchParams) : null;
    if (lang) {
      const to = url.clone();
      to.searchParams.delete("lang");
      const res = NextResponse.redirect(to, 307);
      res.cookies.set(LOCALE_COOKIE, lang, { path: "/", maxAge: LOCALE_COOKIE_MAX_AGE, sameSite: "lax" });
      return res;
    }
    return appWithCsp(req);
  }
  if (isUnlocalizedPath(pathname) || req.headers.get(REWRITTEN) === "1") return withSiteCsp(NextResponse.next());

  const seg = pathname.split("/")[1] ?? "";
  const prefixed = canonicalLocale(seg);

  if (prefixed) {
    const rest = pathname.slice(seg.length + 1) || "/";
    if (seg !== prefixed) {
      const to = url.clone();
      to.pathname = prefixed === DEFAULT_LOCALE ? rest : `/${prefixed}${rest === "/" ? "" : rest}`;
      return NextResponse.redirect(to, 308);
    }
    if (prefixed === DEFAULT_LOCALE && !METADATA_ROUTE.test(pathname)) {
      const to = url.clone();
      to.pathname = rest;
      return NextResponse.redirect(to, 308);
    }
    return withSiteCsp(NextResponse.next());
  }

  if (!pathname.startsWith("/auth/")) {
    const saved = req.cookies.get(LOCALE_COOKIE)?.value;
    const preferred = isLocale(saved) ? saved : matchAcceptLanguage(req.headers.get("accept-language"));
    if (preferred && preferred !== DEFAULT_LOCALE) {
      const to = url.clone();
      to.pathname = `/${preferred}${pathname === "/" ? "" : pathname}`;
      const res = NextResponse.redirect(to, 307);
      res.headers.set("Vary", "Accept-Language, Cookie");
      return res;
    }
  }

  const to = new URL(url.toString());
  to.pathname = `/${DEFAULT_LOCALE}${pathname === "/" ? "" : pathname}`;
  // NextURL reports a 127.x/::1 server host as "localhost". Next serves a rewrite internally only when its origin
  // equals the server's own (http://$HOSTNAME:$PORT); otherwise it proxies it over HTTP, which is slow and resets
  // under load. So a server bound to a loopback IP (local runs, e2e) gets its own host back.
  const bound = process.env.HOSTNAME;
  if (to.hostname === "localhost" && bound && /^(127\.\d+\.\d+\.\d+|::1|\[::1\])$/.test(bound)) to.hostname = bound;
  const headers = new Headers(req.headers);
  headers.set(REWRITTEN, "1");
  return withSiteCsp(NextResponse.rewrite(to, { request: { headers } }));
}

// Prefetches skip the CSP pass (their HTML is discarded; the navigation that follows gets a fresh nonce). The matcher
// must stay a literal (Next reads it statically).

export const config = {
  // Everything except Next internals, files with an extension (static assets, sitemap.xml, robots.txt, config.json,
  // install/node.sh), /.well-known (universal links) and the CSP paths; other unlocalized paths return early above.
  // The web app (/app) and the phone capture page (/c/<token>) are matched separately for their CSP, except router
  // prefetches (they carry no document to protect).
  matcher: [
    "/((?!_next/|api/|app(?:/|$)|c/|\\.well-known/|.*\\.[a-zA-Z0-9]{2,5}$).*)",
    { source: "/app", missing: [{ type: "header", key: "next-router-prefetch" }, { type: "header", key: "purpose", value: "prefetch" }] },
    { source: "/app/:path*", missing: [{ type: "header", key: "next-router-prefetch" }, { type: "header", key: "purpose", value: "prefetch" }] },
    { source: "/c/:path*", missing: [{ type: "header", key: "next-router-prefetch" }, { type: "header", key: "purpose", value: "prefetch" }] },
  ],
};

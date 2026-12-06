// app.tavix.dev (and app-staging) are routed to this same web service (infra/dokploy/specs/web.json). On those hosts
// the marketing home makes no sense: the root and a bare locale root go to the web app instead.
import { DEFAULT_LOCALE, canonicalLocale } from "@vixi/ui/lib/i18n/config";

const APP_HOST = /^app(?:-staging)?\.tavix\.dev$/i;

/** The host the visitor asked for (Traefik's X-Forwarded-Host first), lowercased, without a port. */
export function requestHost(forwarded: string | null, host: string | null): string {
  return ((forwarded ?? host ?? "").split(",")[0] ?? "").trim().toLowerCase().replace(/:\d+$/, "");
}

/**
 * Where an app-host request for the root should go: "/app" for "/" and "/en", "/app?lang=<locale>" for another locale
 * root (the proxy turns ?lang into the language cookie). Null for any other host or path.
 */
export function appHostRedirect(host: string, pathname: string): string | null {
  if (!APP_HOST.test(host)) return null;
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return "/app";
  const seg = path.slice(1);
  if (seg.includes("/")) return null;
  const locale = canonicalLocale(seg);
  if (!locale) return null;
  return locale === DEFAULT_LOCALE ? "/app" : `/app?lang=${locale}`;
}

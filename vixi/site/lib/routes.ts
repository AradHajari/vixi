import redirects from "../redirects.json" with { type: "json" };
import { USE_CASE_SLUGS } from "./use-cases";

/**
 * Every indexable page, for sitemap.xml and the Playwright route + link checks. Redirect pages (/help, /support,
 * /signin, /signup) are not listed: they are noindex and nginx answers them with a 301.
 */
export const DOCS_PAGES = ["getting-started", "desktop", "mobile", "cloud", "self-host", "privacy-security"] as const;

export const PAGES: Array<{ path: string; priority: number }> = [
  { path: "/", priority: 1 },
  { path: "/pricing", priority: 0.9 },
  { path: "/downloads", priority: 0.9 },
  { path: "/use-cases", priority: 0.8 },
  ...USE_CASE_SLUGS.map((s) => ({ path: `/use-cases/${s}`, priority: 0.7 })),
  { path: "/integrations", priority: 0.7 },
  { path: "/security", priority: 0.7 },
  { path: "/trust", priority: 0.5 },
  { path: "/about", priority: 0.6 },
  { path: "/brand", priority: 0.4 },
  { path: "/status", priority: 0.3 },
  { path: "/docs", priority: 0.8 },
  ...DOCS_PAGES.map((p) => ({ path: `/docs/${p}`, priority: 0.6 })),
  { path: "/privacy", priority: 0.3 },
  { path: "/terms", priority: 0.3 },
];

/** Pages that redirect: source → destination (redirects.json; served by nginx.conf and scripts/serve.mjs). */
export const REDIRECTS: Record<string, string> = Object.fromEntries(Object.entries(redirects).filter(([k]) => k.startsWith("/")));

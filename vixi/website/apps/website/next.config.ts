import path from "node:path";
import type { NextConfig } from "next";
import { ENT_REDIRECTS, ENT_SLUGS } from "@vixi/ui/lib/brand";

const config: NextConfig = {
  output: "standalone",
  // Parallel dev servers / e2e builds (one per worker or agent) can each use their own build dir.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Monorepo: trace workspace packages (packages/client, packages/protocol) into the standalone bundle.
  outputFileTracingRoot: path.resolve(process.cwd(), "../.."),
  turbopack: { root: path.resolve(process.cwd(), "../..") },
  transpilePackages: ["@hermes/client", "@hermes/protocol", "@vixi/ui"],
  // Share images under dynamic segments (use-cases/[slug], for/[audience]) render at request time and read their
  // fonts from the source tree (lib/og.tsx), so ship those with the standalone server.
  outputFileTracingIncludes: { "/**/opengraph-image*": ["./assets/fonts/og/**"] },
  poweredByHeader: false,
  // Bundle analysis only (NEXT_SOURCEMAPS=1 next build): browser source maps for source-map-explorer.
  productionBrowserSourceMaps: process.env.NEXT_SOURCEMAPS === "1",
  // Shown in "Report a problem" so a report says which build it came from. Set NEXT_PUBLIC_APP_VERSION at release time.
  env: { NEXT_PUBLIC_APP_VERSION: process.env.NEXT_PUBLIC_APP_VERSION ?? process.env.npm_package_version ?? "dev" },
  // Local dev + Playwright use 127.0.0.1 (same origin as the mock API).
  allowedDevOrigins: ["127.0.0.1"],
  images: { unoptimized: true },
  reactStrictMode: true,
  // app/global-not-found.tsx: the 404 for URLs outside every root layout (the site lives under app/[locale]).
  experimental: { globalNotFound: true },
  // Canonical site is the apex (https://tavix.dev); www.tavix.dev redirects there. Other hosts (app., staging,
  // the sslip.io aliases) are served as-is. Vixi AI for Work lives at /enterprise; /teams (its old URL) and /work redirect there (in every locale).
  async redirects() {
    return [
      { source: "/:path*", has: [{ type: "host", value: "www.tavix.dev" }], destination: "https://tavix.dev/:path*", permanent: true },
      { source: "/teams", destination: "/enterprise", permanent: true },
      { source: "/:locale([a-z]{2}|[a-z]{2}-[A-Za-z]{2})/teams", destination: "/:locale/enterprise", permanent: true },
      // The retired Enterprise sub-pages land on their section of the one-page story.
      ...ENT_SLUGS.flatMap((slug) => [
        { source: `/enterprise/${slug}`, destination: `/enterprise#${ENT_REDIRECTS[slug]}`, permanent: true },
        { source: `/:locale([a-z]{2}|[a-z]{2}-[A-Za-z]{2})/enterprise/${slug}`, destination: `/:locale/enterprise#${ENT_REDIRECTS[slug]}`, permanent: true },
      ]),
      // The Chrome extension and the computer connector (vixi-node) are retired: the Vixi desktop app shares your Chrome
      // and computer now. Their old download and installer links land on the Download page (one hop each).
      ...["/dl/vixi-ai-chrome.zip", "/dl/tavix-chrome.zip", "/dl/hermes-chrome.zip", "/install/node.sh"].map((source) => ({ source, destination: "/downloads", permanent: true })),
      // "/login" is the most common guess for the sign-in page; only /signin exists.
      { source: "/login", destination: "/signin", permanent: false },
      { source: "/:locale([a-z]{2}|[a-z]{2}-[A-Za-z]{2})/login", destination: "/:locale/signin", permanent: false },
      { source: "/work", destination: "/enterprise", permanent: false },
      { source: "/:locale([a-z]{2}|[a-z]{2}-[A-Za-z]{2})/work", destination: "/:locale/enterprise", permanent: false },
    ];
  },
  async headers() {
    // public/ files have stable (unhashed) names: a week in the browser, then revalidated in the background.
    // /_next/static is hashed and already immutable.
    const media = "public, max-age=604800, stale-while-revalidate=2592000";
    return [{
      source: "/:path((?!_next/).+\\.(?:svg|png|webp|avif|jpg|jpeg|gif|ico|mp4|webm|woff2))",
      headers: [{ key: "Cache-Control", value: media }],
    }, {
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "X-Frame-Options", value: "DENY" },
        // Baseline for every response (proxy.ts replaces it on pages: the nonce policy for /app, /c, /s, the site policy elsewhere): no
        // plugins, no <base> tricks, forms only to ourselves, never framed. Script/style sources stay with the app policy.
        { key: "Content-Security-Policy", value: "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'" },
        // payment: Apple Pay / Google Pay run inside Stripe's iframes (docs/PAYMENTS.md); nobody else gets it.
        { key: "Permissions-Policy", value: 'camera=(), microphone=(self), geolocation=(), payment=(self "https://js.stripe.com")' },
        // HTTPS only (payment pages; PCI). No `preload`: .dev is already HSTS-preloaded at the TLD, and the
        // 159-69-251-42.sslip.io aliases are not ours to preload.
        { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
      ],
    }, {
      // Phone capture page (docs/education/CONTRACT.md §7): the only place the camera is allowed. Same key as above,
      // so this later rule overrides it for /c/*.
      source: "/c/:path*",
      headers: [
        { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=()" },
        { key: "Referrer-Policy", value: "no-referrer" },
      ],
    }, {
      // The signed-in app (F5/F6): "Use my location" on a weather or map card asks the browser for the position, so /app gets
      // geolocation for itself only (the browser still asks the user; nothing else on the site or in a frame gets it).
      source: "/app",
      headers: [{ key: "Permissions-Policy", value: 'camera=(), microphone=(self), geolocation=(self), payment=(self "https://js.stripe.com")' }],
    }, {
      source: "/app/:path*",
      headers: [{ key: "Permissions-Policy", value: 'camera=(), microphone=(self), geolocation=(self), payment=(self "https://js.stripe.com")' }],
    }, {
      // Shared file links (docs/FILES.md §6): public, token in the URL, never indexed; no device features at all.
      source: "/s/:path*",
      headers: [
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "X-Robots-Tag", value: "noindex" },
      ],
    }, {
      // UX-RC-10: staging serves the same web image as production, so its canonical / og:url / sitemap name tavix.dev (the
      // one canonical site; NEXT_PUBLIC_* is fixed at build). Staging must not compete with it in search results: noindex.
      source: "/:path*",
      has: [{ type: "host", value: "(?<stagingHost>[a-z0-9.-]+-staging\\.tavix\\.dev)" }],
      headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
    }, {
      // Universal links: Apple fetches this extensionless file and wants JSON.
      source: "/.well-known/apple-app-site-association",
      headers: [{ key: "Content-Type", value: "application/json" }],
    }];
  },
};

export default config;

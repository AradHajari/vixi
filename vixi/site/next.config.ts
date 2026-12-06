import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

/**
 * Static export: `next build` writes plain HTML, CSS and JS to out/, which nginx serves (see Dockerfile).
 * There is no server at runtime, so every page is prerendered and redirects live in nginx.conf
 * (plus a small meta-refresh page for each, so the static files also work behind any other host).
 */
const config: NextConfig = {
  output: "export",
  poweredByHeader: false,
  reactStrictMode: true,
  images: { unoptimized: true },
  // Local dev and the Playwright/screenshot scripts use 127.0.0.1.
  allowedDevOrigins: ["127.0.0.1"],
  turbopack: { root: import.meta.dirname },
};

export default withNextIntl(config);

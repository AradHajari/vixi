// The origin shown in the one-line install command. A spoofed Host / X-Forwarded-Host header must not be able to put
// someone else's server in front of `curl … | sh`: when no canonical URL is configured, only our own hosts (and
// localhost for development) are trusted, anything else falls back to the production site.
const CANONICAL = "https://tavix.dev";
const OWN_HOST = /^(?:[a-z0-9-]+\.)*tavix\.dev(?::\d+)?$/i;
const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/;

export function installOrigin(o: { webUrl: string | null; host: string | null; proto: string | null }): string {
  if (o.webUrl) return o.webUrl.replace(/\/+$/, "");
  const host = (o.host ?? "").trim();
  if (LOCAL_HOST.test(host)) return `${o.proto === "https" ? "https" : "http"}://${host}`;
  if (OWN_HOST.test(host)) return `https://${host}`;
  return CANONICAL;
}

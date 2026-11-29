// Server-only runtime env. Read with a dynamic key so Next does not inline NEXT_PUBLIC_* at build time:
// one Docker image works for staging and prod by changing env only.
import { FILES, downloadUrl } from "./downloads";

export interface PublicRuntimeConfig {
  apiUrl: string;
  edgeUrl: string;
  /** The website's Android APK (FILES.android on its own origin); null in the app shells. Not configurable: one source of truth. */
  androidApkUrl: string | null;
  webUrl: string | null;
  /** Website hosts whose front door (Traefik) routes /_api/* to the control API and /_edge/* to the edge, prefix
   *  stripped (infra/dokploy/specs: control/edge domains with path + stripPath). A page served on one of them talks to
   *  both same-origin: no CORS preflight per chat URL (sf3-proxy). Empty: always the absolute hosts. */
  sameOriginHosts?: string[];
}

/** Path prefixes the front door routes to the control API and the edge on the website hosts (keep in step with the specs). */
export const SAME_ORIGIN_API = "/_api";
export const SAME_ORIGIN_EDGE = "/_edge";

const read = (...keys: string[]): string | undefined => {
  for (const k of keys) {
    const v = process.env[k];
    if (v && v.trim()) return v.trim().replace(/\/+$/, "");
  }
  return undefined;
};

/**
 * The runtime as a page on `loc` should use it: on a same-origin website host the API and edge bases become this origin's
 * /_api and /_edge (`directApiUrl` keeps the API's own origin for cookies that must belong to it). Anything else (another
 * host, the desktop/phone shells, which pass their own runtime) is returned unchanged.
 */
export function sameOriginRuntime(rt: PublicRuntimeConfig, loc: { protocol: string; hostname: string; origin: string } | undefined): PublicRuntimeConfig & { directApiUrl?: string } {
  if (!loc || !/^https?:$/.test(loc.protocol) || !rt.sameOriginHosts?.includes(loc.hostname.toLowerCase())) return rt;
  return { ...rt, apiUrl: loc.origin + SAME_ORIGIN_API, edgeUrl: loc.origin + SAME_ORIGIN_EDGE, directApiUrl: rt.apiUrl };
}

export function runtimeConfig(): PublicRuntimeConfig {
  const webUrl = read("NEXT_PUBLIC_HERMES_WEB_URL", "HERMES_WEB_URL") ?? null;
  return {
    apiUrl: read("NEXT_PUBLIC_HERMES_API_URL", "HERMES_API_URL") ?? "http://127.0.0.1:4010",
    edgeUrl: read("NEXT_PUBLIC_HERMES_EDGE_URL", "HERMES_EDGE_URL") ?? "",
    androidApkUrl: downloadUrl(FILES.android, webUrl),
    webUrl,
    sameOriginHosts: (read("HERMES_SAME_ORIGIN_HOSTS") ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean),
  };
}

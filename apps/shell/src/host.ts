import { webHost, type Host } from "@vixi/ui/platform/host";

interface Runtime { apiUrl: string; edgeUrl: string; webUrl: string }

/** A same-origin JSON document with absolute API and edge URLs, or null (missing, or the static server's index.html). */
async function runtimeFrom(path: string): Promise<Runtime | null> {
  try {
    const r = await fetch(path, { cache: "no-store", redirect: "error", headers: { accept: "application/json" } });
    if (!r.ok) return null;
    const j = (await r.json()) as Partial<Record<keyof Runtime, unknown>> | null;
    const url = (v: unknown) => (typeof v === "string" && /^(https?|wss?):\/\//.test(v) ? v.replace(/^ws/, "http").replace(/\/+$/, "") : null);
    const [apiUrl, edgeUrl] = [url(j?.apiUrl), url(j?.edgeUrl)];
    return apiUrl && edgeUrl ? { apiUrl, edgeUrl, webUrl: url(j?.webUrl) ?? location.origin } : null;
  } catch {
    return null;
  }
}

/**
 * The shell in a plain browser. A production build asks the server it came from (/config.json, then
 * /.well-known/vixi.json), so one static build works on any self-hosted domain. Development, `vite preview` and the
 * Playwright harness use the dev server's same-origin proxies (vite.config.ts); VITE_API_URL points a build at a real API.
 */
export async function browserHost(): Promise<Host> {
  const env = import.meta.env;
  const found = env.PROD && !env.VITE_API_URL ? (await runtimeFrom("/config.json")) ?? (await runtimeFrom("/.well-known/vixi.json")) : null;
  const harness = env.DEV || ["localhost", "127.0.0.1"].includes(location.hostname);
  const at = found ?? {
    apiUrl: env.VITE_API_URL ?? (harness ? `${location.origin}/__api` : location.origin),
    edgeUrl: env.VITE_EDGE_URL ?? (harness ? `${location.origin}/__edge` : location.origin),
    webUrl: env.VITE_WEB_URL ?? (env.DEV ? "https://www-staging.vixi.example" : location.origin),
  };
  return { ...webHost(), runtime: { ...at, androidApkUrl: null }, origin: () => at.webUrl };
}

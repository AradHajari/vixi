import { discoverServer, isLoopbackHost, restoreServerChoice, ServerError, type ServerChoice as ServerEndpoints, type ServerErrorCode } from "../../../../packages/client/src/server";

// Server selection and config discovery: GET <site>/config.json (apps/website/app/config.json → runtimeConfig()).

export const SERVERS = {
  production: "https://tavix.dev",
  staging: "https://www-staging.vixi.example",
} as const;

export type ServerChoice = "production" | "staging" | "custom";

/** Replaced by scripts/build.mjs (esbuild `define`): true only in the Chrome Web Store package (`build.mjs --store`, run by `pnpm zip`). */
declare const __VIXI_STORE_BUILD__: boolean;

/**
 * The Chrome Web Store build offers production and a self-hosted server: Options hides Staging. Dev builds, tests and the
 * site downloads (/dl/vixi-ai-chrome.zip, built without --store and pointed at their site by `server.json`) keep all three.
 */
export const STORE_BUILD: boolean = typeof __VIXI_STORE_BUILD__ === "boolean" ? __VIXI_STORE_BUILD__ : false;

/** The server choices Options offers in this build. */
export function serverChoices(store: boolean = STORE_BUILD): ServerChoice[] {
  return store ? ["production", "custom"] : ["production", "staging", "custom"];
}

export interface Settings {
  server: ServerChoice;
  customOrigin: string;
  /** The exact endpoints the person confirmed for `customOrigin` in Options. */
  customServer?: ServerEndpoints | null;
  deviceName: string;
  allowEvaluate: boolean;
  paused: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  server: "production",
  customOrigin: "",
  deviceName: "",
  allowEvaluate: true,
  paused: false,
};

export interface ServerConfig {
  siteOrigin: string;
  apiUrl: string;
  edgeUrl: string;
  /** Where the web app lives (`/app/...`); the site origin unless config.json says otherwise. */
  appUrl: string;
  fetchedAt: number;
}

const trimSlash = (s: string) => s.replace(/\/+$/, "");

export function normalizeOrigin(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

export function siteOrigin(s: Settings): string {
  if (s.server === "custom") return normalizeOrigin(s.customOrigin) ?? SERVERS.production;
  return SERVERS[s.server] ?? SERVERS.production;
}

export class ConfigError extends Error {}

export async function discover(origin: string, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<ServerConfig> {
  let r: Response;
  try {
    r = await fetchFn(`${origin}/config.json`, { cache: "no-store", headers: { accept: "application/json" } });
  } catch (e) {
    throw new ConfigError(`Could not reach ${origin} (${(e as Error).message})`);
  }
  if (!r.ok) throw new ConfigError(`${origin}/config.json answered HTTP ${r.status}`);
  let j: { apiUrl?: unknown; edgeUrl?: unknown; webUrl?: unknown };
  try {
    j = (await r.json()) as typeof j;
  } catch {
    throw new ConfigError(`${origin}/config.json is not JSON`);
  }
  const apiUrl = typeof j.apiUrl === "string" && j.apiUrl ? trimSlash(j.apiUrl) : "";
  const edgeUrl = typeof j.edgeUrl === "string" && j.edgeUrl ? trimSlash(j.edgeUrl) : "";
  if (!apiUrl || !edgeUrl) throw new ConfigError(`${origin}/config.json has no apiUrl/edgeUrl`);
  const appUrl = typeof j.webUrl === "string" && j.webUrl ? trimSlash(j.webUrl) : origin;
  return { siteOrigin: origin, apiUrl, edgeUrl, appUrl, fetchedAt: now };
}

/** What to say for each reason a self-hosted server is refused. */
export const SERVER_ERRORS: Record<ServerErrorCode, string> = {
  empty: "Enter a server address.",
  invalid: "That isn’t a server address. Enter something like vixi.example.com.",
  insecure: "This address needs https. Plain http works only for this device and private network addresses.",
  official: "That address belongs to Vixi Cloud. Choose Vixi Cloud instead.",
  unreachable: "Can’t reach that server. Check the address and that the server is running.",
  redirected: "That address forwards to another one. Enter the final address instead.",
  notVixi: "There’s no Vixi server at that address.",
  badEndpoints: "That server’s addresses aren’t safe to use. Ask the person who runs it to check its settings.",
};

/**
 * Endpoints of a self-hosted server: exactly what the person confirmed in Options, never looked up again behind their back.
 * Without a confirmation (a zip downloaded from that site), only a server whose endpoints are all under its own host.
 * Development builds also accept a loopback server with just /config.json.
 */
export async function customConfig(s: Settings, origin: string, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<ServerConfig> {
  const of = (c: ServerEndpoints): ServerConfig => ({ siteOrigin: origin, apiUrl: c.apiUrl, edgeUrl: c.edgeUrl, appUrl: c.webUrl, fetchedAt: now });
  const saved = restoreServerChoice(s.customServer ?? null);
  if (saved?.origin === origin) return of(saved);
  if (!STORE_BUILD && isLoopbackHost(new URL(origin).hostname)) return discover(origin, fetchFn, now);
  try {
    const found = await discoverServer(origin, fetchFn);
    if (!found.otherHosts.length) return of(found);
  } catch (e) {
    throw new ConfigError(e instanceof ServerError ? SERVER_ERRORS[e.code] : "Can’t reach that server.");
  }
  throw new ConfigError("Open Options and confirm this server first.");
}

export function wsUrl(edgeUrl: string): string {
  let u = trimSlash(edgeUrl);
  if (u.startsWith("https://")) u = "wss://" + u.slice(8);
  else if (u.startsWith("http://")) u = "ws://" + u.slice(7);
  return `${u}/v1/connect`;
}

export function defaultDeviceName(userAgent: string): string {
  const browser = /Edg\//.test(userAgent) ? "Edge" : /Brave/.test(userAgent) ? "Brave" : /OPR\//.test(userAgent) ? "Opera" : "Chrome";
  const os = /Mac OS X|Macintosh/.test(userAgent) ? "Mac" : /Windows/.test(userAgent) ? "Windows" : /CrOS/.test(userAgent) ? "ChromeOS" : /Linux/.test(userAgent) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}

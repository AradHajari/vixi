// Choosing which server an app signs in to: Vixi Cloud (the app's own default) or a self-hosted server found through
// GET <origin>/.well-known/vixi.json. This decides who receives the person's password and tokens, so every rule that says
// what may be trusted lives here, with no dependencies (the apps, the phone and the browser extension share it).
// Addresses are parsed by hand: React Native's URL class is incomplete, and two parsers that disagree are a bypass.

export const DISCOVERY_PATH = "/.well-known/vixi.json";
/** A discovery document is under 1 KB; anything much larger is not one. */
const MAX_DISCOVERY_CHARS = 16_384;
const DISCOVERY_TIMEOUT_MS = 10_000;

/** Vixi Cloud's own domain. A self-hosted server may never point at it (its tokens would meet another server). */
export const OFFICIAL_DOMAINS = ["tavix.dev"] as const;

export type ServerErrorCode =
  /** Nothing typed. */ | "empty"
  /** Not a server address. */ | "invalid"
  /** Plain http to a host that is neither this device nor on the private network. */ | "insecure"
  /** The address is Vixi Cloud's own: pick Vixi Cloud instead. */ | "official"
  | "unreachable"
  /** The address forwards to another one: type that one instead. */ | "redirected"
  /** It answers, but not as a Vixi server. */ | "notVixi"
  /** Its endpoints are malformed, less secure than the address typed, or inside another network. */ | "badEndpoints";

export class ServerError extends Error {
  constructor(public readonly code: ServerErrorCode) { super(code); this.name = "ServerError"; }
}

/** What an app keeps once the person confirmed a server. `edgeUrl` is the http(s) form the client uses. */
export interface ServerChoice { origin: string; apiUrl: string; edgeUrl: string; webUrl: string }

export interface DiscoveredServer extends ServerChoice {
  edition: "cloud" | "self-hosted";
  version: string;
  needsSetup: boolean;
  /** Endpoint hosts that are neither the typed host nor under it: shown, and trusted only after an explicit yes. */
  otherHosts: string[];
  /** Plain http on this device or the private network: allowed, and said out loud. */
  insecure: boolean;
}

interface Address { scheme: string; host: string; hostname: string; path: string }

const LABEL = "[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?";
const ADDRESS = new RegExp(`^(https?|wss?)://((${LABEL}(?:\\.${LABEL})*|\\[[0-9a-f:]{2,39}\\])(?::([0-9]{1,5}))?)(/[A-Za-z0-9._~/-]*)?$`);
const DEFAULT_PORT: Record<string, string> = { http: "80", ws: "80", https: "443", wss: "443" };

function ipv4(h: string): number[] | null {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return null;
  const parts = h.split(".");
  return parts.every((p) => String(Number(p)) === p && Number(p) < 256) ? parts.map(Number) : null;
}

/** A strict absolute address: no credentials, query, fragment, escapes, non-ASCII look-alikes or unusual number forms. */
function parseAddress(raw: string): Address | null {
  if (raw.length > 300) return null;
  const cut = raw.search(/:\/\//);
  const slash = raw.indexOf("/", cut + 3);
  const m = ADDRESS.exec(slash < 0 ? raw.toLowerCase() : raw.slice(0, slash).toLowerCase() + raw.slice(slash));
  if (!m) return null;
  const [, scheme, , hostname, port, path = ""] = m as unknown as [string, string, string, string, string | undefined, string | undefined];
  if (hostname.length > 253 || (port !== undefined && (Number(port) < 1 || Number(port) > 65535))) return null;
  // Browsers read a last label like 1 or 0x7f as an IPv4 number: only the plain dotted form may look like one.
  if (!hostname.startsWith("[") && /^(\d+|0x[0-9a-f]*)$/.test(hostname.split(".").at(-1)!) && !ipv4(hostname)) return null;
  if (path.split("/").some((s) => s === ".." || s === ".")) return null;
  const p = port === undefined ? "" : String(Number(port));
  return { scheme, hostname, host: p && p !== DEFAULT_PORT[scheme] ? `${hostname}:${p}` : hostname, path };
}

/** This device: localhost, *.localhost (RFC 6761), 127.0.0.0/8 and ::1. */
export function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "[::1]" || ipv4(hostname)?.[0] === 127;
}

/** A private network ADDRESS (RFC 1918, fc00::/7, fe80::/10). Never a name: any DNS server can make a name look local. */
export function isPrivateHost(hostname: string): boolean {
  const v4 = ipv4(hostname);
  if (v4) return v4[0] === 10 || (v4[0] === 172 && v4[1]! >= 16 && v4[1]! <= 31) || (v4[0] === 192 && v4[1] === 168);
  return /^\[(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(hostname);
}

const isLocal = (h: string) => isLoopbackHost(h) || isPrivateHost(h);
const isOfficial = (h: string) => OFFICIAL_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`));
const isIp = (h: string) => h.startsWith("[") || ipv4(h) !== null;

/** `hostname` is `base` or a subdomain of it. An IP address or a bare name (other than localhost) has no subdomains. */
function isUnder(hostname: string, base: string): boolean {
  if (hostname === base) return true;
  return !isIp(base) && (base.includes(".") || base === "localhost") && hostname.endsWith(`.${base}`);
}

/**
 * The origin for what the person typed ("vixi.example.com", "https://vixi.example.com/app", "localhost:8080"). Without a scheme
 * it is https, except for this device and private network addresses, where a self-hosted server has no certificate.
 */
export function parseServerAddress(input: string): { origin: string; host: string; insecure: boolean } {
  const s = input.trim();
  if (!s) throw new ServerError("empty");
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
  let a = parseAddress(withScheme ? s : `https://${s}`);
  if (a && !withScheme && isLocal(a.hostname)) a = parseAddress(`http://${s}`);
  if (!a || (a.scheme !== "https" && a.scheme !== "http")) throw new ServerError("invalid");
  if (isOfficial(a.hostname)) throw new ServerError("official");
  if (a.scheme === "http" && !isLocal(a.hostname)) throw new ServerError("insecure");
  return { origin: `${a.scheme}://${a.host}`, host: a.host, insecure: a.scheme === "http" };
}

/** Checks a discovery document fetched from `origin` (an origin from parseServerAddress). Throws ServerError. */
export function validateDiscovery(doc: unknown, origin: string): DiscoveredServer {
  const base = parseAddress(origin);
  if (!base) throw new ServerError("invalid");
  const d = (doc && typeof doc === "object" && !Array.isArray(doc) ? doc : {}) as Record<string, unknown>;
  if (d.service !== "vixi" || (d.edition !== "cloud" && d.edition !== "self-hosted")) throw new ServerError("notVixi");

  const other = new Set<string>();
  let insecure = base.scheme === "http";
  const endpoint = (v: unknown, schemes: readonly string[]): string => {
    const a = typeof v === "string" ? parseAddress(v) : null;
    if (!a || !schemes.includes(a.scheme)) throw new ServerError("badEndpoints");
    const plain = a.scheme === "http" || a.scheme === "ws";
    // Never less secure than the address the person typed, and plain http only where the address itself may use it.
    if (plain && (base.scheme === "https" || !isLocal(a.hostname))) throw new ServerError("badEndpoints");
    // A server may not point this app at the person's own computer or network unless it was itself reached there.
    if (isLoopbackHost(a.hostname) && !isLoopbackHost(base.hostname)) throw new ServerError("badEndpoints");
    if (isPrivateHost(a.hostname) && !isLocal(base.hostname)) throw new ServerError("badEndpoints");
    if (isOfficial(a.hostname)) throw new ServerError("badEndpoints");
    if (!isUnder(a.hostname, base.hostname)) other.add(a.host);
    if (plain) insecure = true;
    return `${plain ? "http" : "https"}://${a.host}${a.path.replace(/\/+$/, "")}`;
  };
  return {
    origin,
    apiUrl: endpoint(d.apiUrl, ["https", "http"]),
    edgeUrl: endpoint(d.edgeUrl, ["wss", "ws", "https", "http"]),
    webUrl: endpoint(d.webUrl, ["https", "http"]),
    edition: d.edition,
    version: typeof d.version === "string" ? d.version.slice(0, 40) : "",
    needsSetup: d.needsSetup === true,
    otherHosts: [...other],
    insecure,
  };
}

/** Asks `origin` for its discovery document: no cookies, no tokens, no redirects. Throws ServerError. */
export async function discoverServer(origin: string, fetchFn: typeof fetch = (...a) => fetch(...a), timeoutMs = DISCOVERY_TIMEOUT_MS): Promise<DiscoveredServer> {
  const url = origin + DISCOVERY_PATH;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let doc: unknown;
  try {
    const res = await fetchFn(url, {
      redirect: "manual", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
      headers: { accept: "application/json" }, signal: ac.signal,
    });
    // React Native follows redirects whatever `redirect` says, so the final address is checked too.
    if (res.type === "opaqueredirect" || res.redirected || (res.status >= 300 && res.status < 400) || (res.url && res.url !== url)) throw new ServerError("redirected");
    if (!res.ok) throw new ServerError(res.status >= 500 ? "unreachable" : "notVixi");
    const text = await res.text();
    if (text.length > MAX_DISCOVERY_CHARS) throw new ServerError("notVixi");
    try { doc = JSON.parse(text); } catch { throw new ServerError("notVixi"); }
  } catch (e) {
    throw e instanceof ServerError ? e : new ServerError("unreachable");
  } finally {
    clearTimeout(timer);
  }
  return validateDiscovery(doc, origin);
}

/** A choice read back from storage, checked with the same rules again; null when it is damaged or no longer allowed. */
export function restoreServerChoice(raw: unknown): ServerChoice | null {
  try {
    const c = (typeof raw === "string" ? JSON.parse(raw) : raw) as Partial<ServerChoice> | null;
    if (!c || typeof c.origin !== "string" || parseServerAddress(c.origin).origin !== c.origin) return null;
    const { origin, apiUrl, edgeUrl, webUrl } = validateDiscovery({ service: "vixi", edition: "self-hosted", ...c }, c.origin);
    return { origin, apiUrl, edgeUrl, webUrl };
  } catch {
    return null;
  }
}

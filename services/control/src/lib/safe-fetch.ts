// One outbound-fetch guard for every user/tenant-supplied URL (automation monitors, SSO discovery/metadata/token).
// Resolves DNS first and rejects any non-public address (loopback, private, link-local, CGNAT, overlay, IPv4-mapped IPv6),
// rejects single-label / internal names (docker service names such as "hermes-control"), follows redirects by hand and
// re-checks every hop, and caps body size and time.
import { promises as dns } from "node:dns";
import { isIP } from "node:net";
import type { Ctx } from "../context";
import { isPrivateAddress, publicOnlyDispatcher } from "./ssrf";

export class UnsafeUrlError extends Error {
  constructor(what: string) { super(`${what} must be a public web address`); this.name = "UnsafeUrlError"; }
}

export type SafeFetchOpts = {
  what?: string;
  allowHttp?: boolean;
  /** Tests only: permit http loopback (the SSO_ALLOW_INSECURE_ISSUER flag). */
  allowLoopback?: boolean;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
};

const INTERNAL_SUFFIX = /\.(internal|local|localhost|lan|home|corp|intranet|svc|cluster\.local)$/;

/** Hostname shapes that are never public: single-label names (docker/k8s services), localhost, internal TLDs. */
export function isInternalHostname(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (isIP(h)) return false;
  return !h.includes(".") || h === "localhost" || INTERNAL_SUFFIX.test(h);
}

/** Throws UnsafeUrlError unless `raw` is an http(s) URL on a public host (every resolved address public). Returns the URL. */
export async function assertSafeTarget(raw: string, o: SafeFetchOpts = {}): Promise<URL> {
  const what = o.what ?? "URL";
  const bad = () => new UnsafeUrlError(what);
  let u: URL;
  try { u = new URL(raw); } catch { throw bad(); }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (u.username || u.password) throw bad();
  if (o.allowLoopback && u.protocol === "http:" && ["127.0.0.1", "localhost", "::1"].includes(host)) return u;
  if (u.protocol !== "https:" && !(o.allowHttp && u.protocol === "http:")) throw bad();
  if (isInternalHostname(host)) throw bad();
  let addrs: string[];
  if (isIP(host)) addrs = [host];
  else {
    try { addrs = (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address); } catch { throw bad(); }
  }
  if (!addrs.length || addrs.some(isPrivateAddress)) throw bad();
  return u;
}

export type SafeResponse = { status: number; ok: boolean; headers: Headers; url: string; text: string };

/** fetch() with the guards above. Body is read with a hard byte cap (truncated, never unbounded). */
export async function safeFetch(ctx: Ctx, raw: string, init: RequestInit = {}, o: SafeFetchOpts = {}): Promise<SafeResponse> {
  const maxBytes = o.maxBytes ?? 1_000_000;
  const maxRedirects = o.maxRedirects ?? 5;
  const deadline = AbortSignal.timeout(o.timeoutMs ?? 15_000);
  let url = raw;
  let method = init.method, body = init.body;
  for (let hop = 0; ; hop++) {
    const u = await assertSafeTarget(url, o);
    // The connection re-checks the address it really uses (DNS rebinding); a tests-only loopback target is exempt.
    const loopback = o.allowLoopback && u.protocol === "http:" && ["127.0.0.1", "localhost", "::1"].includes(u.hostname.replace(/^\[|\]$/g, ""));
    const res = await ctx.fetch(u.toString(), { ...init, method, body, redirect: "manual", signal: deadline, ...(loopback ? {} : { dispatcher: publicOnlyDispatcher() }) } as RequestInit);
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      void res.body?.cancel().catch(() => {});
      if (hop >= maxRedirects) throw new Error("too many redirects");
      url = new URL(res.headers.get("location")!, u).toString();
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) { method = "GET"; body = undefined; }
      continue;
    }
    return { status: res.status, ok: res.ok, headers: res.headers, url: u.toString(), text: await readCapped(res, maxBytes) };
  }
}

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return (await res.text()).slice(0, max);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  while (n < max) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); n += value.length;
  }
  void reader.cancel().catch(() => {});
  return Buffer.concat(chunks).subarray(0, max).toString("utf8");
}

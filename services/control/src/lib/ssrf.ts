// Outbound-URL guard for tenant-supplied destinations (audit exports): https only, and every address the host resolves
// to must be public. Loopback http is allowed only when the tests-only SSO_ALLOW_INSECURE_ISSUER flag is set.
import { lookup as dnsLookup, promises as dns, type LookupAddress } from "node:dns";
import { isIP } from "node:net";
import { Agent, Dispatcher1Wrapper } from "undici";
import type { Ctx } from "../context";
import { invalid } from "./errors";

export function isPrivateAddress(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (mapped) return isPrivateAddress(mapped[1]!);
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v);
  if (hex) { const n = (parseInt(hex[1]!, 16) << 16) | parseInt(hex[2]!, 16); return isPrivateAddress(`${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`); }
  if (isIP(v) === 4) {
    const [a, b] = v.split(".").map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  if (isIP(v) === 6) {
    const g = ipv6Groups(v);
    const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    // IPv4 inside IPv6: compatible (::a.b.c.d), SIIT (::ffff:0:a.b.c.d) and 6to4 (2002:aabb:ccdd::).
    if (g.slice(0, 6).every((x) => x === 0) && (g[6] || g[7] > 1)) return isPrivateAddress(v4(g[6]!, g[7]!));
    if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0) return isPrivateAddress(v4(g[6]!, g[7]!));
    if (g[0] === 0x2002) return isPrivateAddress(v4(g[1]!, g[2]!));
    return v === "::" || v === "::1" || /^f[cd]/.test(v) || /^fe[89abcdef]/.test(v) || /^ff/.test(v) || v.startsWith("64:ff9b:") || v.startsWith("2001:db8")
      || (g[0] === 0x2001 && g[1] === 0) /* Teredo */ || (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) /* discard */;
  }
  return true; // not an IP literal: treat as unsafe
}

/** The eight 16-bit groups of a valid IPv6 literal (a trailing dotted IPv4 counts as two). */
function ipv6Groups(v: string): number[] {
  const tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(v);
  const s = tail ? v.slice(0, tail.index) + (((+tail[1]! << 8) | +tail[2]!).toString(16)) + ":" + (((+tail[3]! << 8) | +tail[4]!).toString(16)) : v;
  const [head, rest] = s.split("::") as [string, string | undefined];
  const a = head ? head.split(":") : [];
  const b = rest ? rest.split(":") : [];
  const groups = rest === undefined ? a : [...a, ...Array(8 - a.length - b.length).fill("0"), ...b];
  return groups.map((x) => parseInt(x, 16));
}

/** The connect-time half of the guard: the address check above runs before fetch, which then resolves the name again
 *  (a TTL-0 rebinding name can answer public, then private). This lookup runs for the socket itself and refuses any
 *  non-public address, so what is connected to is what was checked (item 121). IP literals skip lookup (checked above). */
export function publicOnlyLookup(hostname: string, opts: object, cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void) {
  dnsLookup(hostname, opts as never, (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => {
    if (err) return cb(err, address, family);
    const list = Array.isArray(address) ? address.map((a) => a.address) : [address];
    if (!list.length || list.some(isPrivateAddress)) return cb(Object.assign(new Error(`${hostname} resolves to a non-public address`), { code: "EBLOCKED" }), address, family);
    cb(null, address, family);
  });
}

let publicOnly: Dispatcher1Wrapper | null = null;
/**
 * undici dispatcher for user/tenant-supplied URLs: every connection goes through publicOnlyLookup. Wrapped for the
 * runtime's built-in fetch: Node 22 (the control image) bundles undici 6, whose fetch dispatches with the v1 handler API
 * that the npm undici 8 Agent refuses ("invalid onRequestStart method", every guarded request failed). The wrapper
 * passes v2 handlers (Node 24+) through unchanged.
 */
export function publicOnlyDispatcher(): Dispatcher1Wrapper {
  return (publicOnly ??= new Dispatcher1Wrapper(new Agent({ connect: { lookup: publicOnlyLookup as never } })));
}

/** Rejections that retrying cannot fix (not https, credentials in the URL, a private address); a failed DNS lookup is not one. */
const notPublic = new WeakSet<object>();
export const isNotPublicUrl = (err: unknown) => typeof err === "object" && err !== null && notPublic.has(err);

/** Throws a generic 400 (never says what the host resolved to) unless `raw` is an https URL whose every address is public. */
export async function assertPublicUrl(ctx: Ctx, raw: string, what: string): Promise<URL> {
  const invalidUrl = () => invalid(`${what} must be a public https URL`);
  const bad = () => { const e = invalidUrl(); notPublic.add(e); return e; };
  let u: URL;
  try { u = new URL(raw); } catch { throw bad(); }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (ctx.env.SSO_ALLOW_INSECURE_ISSUER && u.protocol === "http:" && ["127.0.0.1", "localhost", "::1"].includes(host)) return u;
  if (u.protocol !== "https:" || u.username || u.password) throw bad();
  let addrs: string[];
  if (isIP(host)) addrs = [host];
  else {
    try { addrs = (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address); } catch { throw invalidUrl(); }
  }
  if (!addrs.length || addrs.some(isPrivateAddress)) throw bad();
  return u;
}

/** A fetch that never follows redirects and re-checks the destination right before sending. */
export function guardedFetch(ctx: Ctx, f: typeof fetch): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const u = await assertPublicUrl(ctx, String(input instanceof Request ? input.url : input), "Destination");
    const loopback = u.protocol === "http:"; // only the tests-only SSO_ALLOW_INSECURE_ISSUER loopback passes as http
    const res = await f(input, { ...init, redirect: "manual", ...(loopback ? {} : { dispatcher: publicOnlyDispatcher() }) } as RequestInit);
    if (res.status >= 300 && res.status < 400) throw invalid("Destination redirected");
    return res;
  }) as typeof fetch;
}

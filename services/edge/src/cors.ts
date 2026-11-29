import type { IncomingMessage, ServerResponse } from "node:http";

/** Origin patterns: exact origins or `*` wildcards (`https://*.example.com`, `http://localhost:*`). */
export function makeOriginMatcher(patterns: string[]) {
  const res = patterns.map((p) => {
    if (p === "*") return /^.*$/;
    const esc = p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
    return new RegExp(`^${esc}$`, "i");
  });
  return (origin: string | undefined): boolean => !!origin && res.some((r) => r.test(origin));
}

const ALLOW_HEADERS = "authorization, content-type, accept, last-event-id, x-requested-with, cache-control";
const ALLOW_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS";

/** Sets CORS response headers when the origin is allowed. Returns true if the origin was allowed. */
export function applyCors(req: IncomingMessage, res: ServerResponse, allowed: (o: string | undefined) => boolean): boolean {
  const origin = req.headers.origin;
  res.setHeader("vary", "Origin");
  if (!allowed(origin)) return false;
  res.setHeader("access-control-allow-origin", origin!);
  res.setHeader("access-control-allow-credentials", "true");
  res.setHeader("access-control-expose-headers", "x-hermes-woke, retry-after, content-type, content-range, content-length, accept-ranges, etag");
  return true;
}

export function preflight(req: IncomingMessage, res: ServerResponse, allowed: (o: string | undefined) => boolean) {
  const ok = applyCors(req, res, allowed);
  if (!ok) { res.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: "forbidden", message: "origin not allowed" } })); return; }
  const reqHeaders = req.headers["access-control-request-headers"];
  res.setHeader("access-control-allow-methods", ALLOW_METHODS);
  res.setHeader("access-control-allow-headers", typeof reqHeaders === "string" && /^[\w\-, ]+$/.test(reqHeaders) ? reqHeaders : ALLOW_HEADERS);
  res.setHeader("access-control-max-age", "7200");   // the most Chromium honours: each chat's URLs are new, so a short cache adds a round trip per read
  res.writeHead(204).end();
}

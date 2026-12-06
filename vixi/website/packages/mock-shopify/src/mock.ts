// createMockShopify(): the fake Admin API as a drop-in `fetch`, plus fault injection and state access.
import { handleGraphql, type HandlerResult } from "./engine.js";
import type { CallLog, Failure, FailureKind, MockCore } from "./registry.js";
import { seedStore } from "./seed.js";
import { MockStore } from "./store.js";
import { API_VERSION, DEFAULT_SCOPES, MOCK_SHOP, MOCK_TOKEN } from "./util.js";

export interface MockShopifyOptions {
  shop?: string;
  token?: string;
  scopes?: string[];
  seed?: "empty" | "demo";
  now?: () => number;
  /** Public base of this mock (used for bulk result URLs). Defaults to https://{shop}. */
  baseUrl?: string;
  /** Number of polls a bulk operation reports RUNNING before COMPLETED (default 1). */
  bulkPolls?: number;
  /** When set, the OAuth token exchange verifies these credentials. */
  oauth?: { clientId?: string; clientSecret?: string };
  /** Accept requests for any host (default: only {shop}). The HTTP server always does. */
  anyHost?: boolean;
}

export interface FailOptions { times?: number; when?: "any" | "query" | "mutation" }

export interface MockShopify {
  readonly shop: string;
  readonly token: string;
  readonly scopes: string[];
  readonly baseUrl: string;
  readonly store: MockStore;
  readonly calls: CallLog[];
  /** @internal */
  readonly core: MockCore;
  /** Drop-in for `ctx.fetch`. Throws TypeError("fetch failed") on injected network errors. */
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
  /** Handle a request without the fetch wrapper (used by the HTTP server). */
  handle(req: { method: string; pathname: string; host?: string; headers: Record<string, string | undefined>; body: string }): HandlerResult;
  /** Next call fails: network | network_after (applied, then connection dropped) | 500 | 502 | 503 | 401 | 403 | 429 | throttled | bad_json | timeout. */
  failNext(kind: FailureKind, opts?: FailOptions): void;
  /** The next n GraphQL calls return THROTTLED with extensions.cost.throttleStatus. */
  throttleNext(n?: number): void;
  setScopes(scopes: string[]): void;
  /** Subsequent calls with the current token get HTTP 401. A new OAuth exchange issues a fresh token. */
  revokeToken(): void;
  /** Re-seed the store in place (same `store` object). */
  reset(seed?: "empty" | "demo"): void;
  clearCalls(): void;
}

export function createMockShopify(opts: MockShopifyOptions = {}): MockShopify {
  const now = opts.now ?? Date.now;
  const store = new MockStore(now);
  const shop = opts.shop ?? MOCK_SHOP;
  const core: MockCore = {
    shop, baseUrl: opts.baseUrl ?? `https://${shop}`, token: opts.token ?? MOCK_TOKEN, tokenRevoked: false,
    scopes: new Set(opts.scopes ?? DEFAULT_SCOPES), store, now, calls: [], failures: [], forcedThrottles: 0,
    bucket: { available: 2000, at: now(), max: 2000, rate: 100 }, bulkPolls: opts.bulkPolls ?? 1, requestSeq: 0,
    oauth: { ...(opts.oauth ?? {}), usedCodes: new Set() },
  };
  seedStore(store, opts.seed ?? "empty", shop);

  const notFound = (): HandlerResult => ({ status: 404, headers: { "content-type": "application/json" }, body: JSON.stringify({ errors: "Not Found" }) });

  const handle: MockShopify["handle"] = (req) => {
    if (opts.anyHost !== true && req.host !== undefined && req.host !== core.shop && !core.baseUrl.includes(req.host)) return notFound();
    const m = /^\/admin\/api\/([^/]+)\/graphql\.json$/.exec(req.pathname);
    if (m) {
      if (req.method !== "POST") return { status: 405, headers: { "content-type": "application/json" }, body: JSON.stringify({ errors: "Method Not Allowed" }) };
      return handleGraphql(core, { headers: req.headers, body: req.body });
    }
    if (req.pathname === "/admin/oauth/access_token" && req.method === "POST") return oauthExchange(core, req.headers["content-type"] ?? "", req.body);
    const b = /^\/__mock\/bulk\/([^/]+)\.jsonl$/.exec(req.pathname);
    if (b && req.method === "GET") {
      const file = store.bulkFiles.get(b[1]!);
      if (file === undefined) return notFound();
      return { status: 200, headers: { "content-type": "application/jsonl" }, body: file };
    }
    return notFound();
  };

  const mock: MockShopify = {
    shop,
    get token() { return core.token; },
    get scopes() { return [...core.scopes]; },
    get baseUrl() { return core.baseUrl; },
    store,
    calls: core.calls,
    core,
    handle,
    async fetch(input, init) {
      const isReq = typeof input === "object" && "url" in input && typeof (input as Request).url === "string" && !(input instanceof URL);
      const url = new URL(isReq ? (input as Request).url : String(input));
      const method = (init?.method ?? (isReq ? (input as Request).method : "GET")).toUpperCase();
      const h = new Headers(init?.headers ?? (isReq ? (input as Request).headers : undefined));
      const headers: Record<string, string> = {};
      h.forEach((v, k) => { headers[k.toLowerCase()] = v; });
      let body = "";
      if (init?.body != null) body = typeof init.body === "string" ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : Buffer.from(init.body as ArrayBuffer).toString("utf8");
      else if (isReq && method !== "GET") body = await (input as Request).text();
      const r = handle({ method, pathname: url.pathname, host: opts.anyHost ? undefined : url.host, headers, body });
      if ("networkError" in r) {
        if (r.timeout) { const e = new Error("The operation was aborted due to timeout"); e.name = "TimeoutError"; throw e; }
        throw new TypeError("fetch failed", { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });
      }
      return new Response(r.body, { status: r.status, headers: r.headers });
    },
    failNext(kind, o = {}) { core.failures.push({ kind, when: o.when ?? "any", times: o.times ?? 1 } satisfies Failure); },
    throttleNext(n = 1) { core.forcedThrottles += n; },
    setScopes(scopes) { core.scopes.clear(); for (const s of scopes) core.scopes.add(s); },
    revokeToken() { core.tokenRevoked = true; },
    reset(seed) { seedStore(store, seed ?? opts.seed ?? "empty", shop); core.calls.length = 0; core.failures.length = 0; core.forcedThrottles = 0; core.tokenRevoked = false; core.bucket.available = core.bucket.max; core.bucket.at = now(); },
    clearCalls() { core.calls.length = 0; },
  };
  return mock;
}

function oauthExchange(core: MockCore, contentType: string, body: string): HandlerResult {
  let p: Record<string, string> = {};
  try { p = contentType.includes("json") ? JSON.parse(body || "{}") : Object.fromEntries(new URLSearchParams(body)); } catch { /* fallthrough */ }
  const err = (description: string, status = 400): HandlerResult => ({ status, headers: { "content-type": "application/json" }, body: JSON.stringify({ error: "invalid_request", error_description: description }) });
  if (core.oauth.clientId && p.client_id !== core.oauth.clientId) return err("The client_id is invalid");
  if (core.oauth.clientSecret && p.client_secret !== core.oauth.clientSecret) return err("The client_secret is invalid");
  const code = p.code;
  if (!code || code.startsWith("bad") || core.oauth.usedCodes.has(code)) return err("The authorization code was not found or was already used");
  core.oauth.usedCodes.add(code);
  if (core.tokenRevoked) { core.token = `shpat_mock_${(++core.requestSeq).toString(16).padStart(28, "0")}`; core.tokenRevoked = false; }
  return {
    status: 200, headers: { "content-type": "application/json", "x-shopify-api-version": API_VERSION },
    body: JSON.stringify({ access_token: core.token, scope: [...core.scopes].join(",") }),
  };
}

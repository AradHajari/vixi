// Shopify Admin GraphQL transport (docs/SHOPIFY.md "Engine"): one place that talks to {shop}/admin/api/{v}/graphql.json.
// Reads retry on 429/THROTTLED/5xx; a mutation is sent at most once and a failure after send is TRANSPORT_AMBIGUITY.
import { Kind, parse, type DocumentNode, type OperationDefinitionNode } from "graphql";
import type { Ctx } from "../../context";
import type { GraphqlCost, NormalizedResult, ShopBinding, ShopifyLimits, UserError } from "./types";

export const DEFAULT_LIMITS: ShopifyLimits = {
  maxDocumentBytes: 100_000,
  maxVariablesBytes: 2_000_000,
  maxResponseBytes: 500_000,
  maxRequestedQueryCost: 1_000,
  timeoutMs: 30_000,
};

export type TransportErrorCode = "GRAPHQL_PARSE" | "DOCUMENT_LIMIT" | "VARIABLES_LIMIT" | "QUERY_COST_LIMIT_EXCEEDED" | "TRANSPORT_AMBIGUITY" | "THROTTLED" | "UNAUTHORIZED" | "SHOP_UNAVAILABLE" | "TIMEOUT";
export type TransportError = Error & { code: TransportErrorCode; status?: number; requestId?: string | null };
const err = (code: TransportErrorCode, message: string, extra: Partial<TransportError> = {}): TransportError => Object.assign(new Error(message), { code }, extra);

export interface ExecOpts {
  /** retry reads on 429/THROTTLED/5xx (default true; mutations are never retried) */
  retryReads?: boolean;
  /** injectable for tests */
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
}

const SAMPLE_BYTES = 16 * 1024;
const BACKOFF_BASE_MS = 500;
const BACKOFF_CAP_MS = 8_000;
const RETRY_AFTER_CAP_MS = 30_000;
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function limitsFor(b: ShopBinding): ShopifyLimits { return { ...DEFAULT_LIMITS, ...(b.limits ?? {}) }; }

function operationKind(ast: DocumentNode): "query" | "mutation" {
  const ops = ast.definitions.filter((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION);
  if (!ops.length) throw err("GRAPHQL_PARSE", "Document has no operation.");
  if (ops.some((o) => o.operation === "subscription")) throw err("GRAPHQL_PARSE", "Subscriptions are not supported.");
  return ops.some((o) => o.operation === "mutation") ? "mutation" : "query"; // conservative: any mutation = no retries
}

function num(v: unknown): number | null { return typeof v === "number" && Number.isFinite(v) ? v : null; }
function costOf(json: any): GraphqlCost {
  const c = json?.extensions?.cost, t = c?.throttleStatus;
  return { requested: num(c?.requestedQueryCost), actual: num(c?.actualQueryCost), available: num(t?.currentlyAvailable), max: num(t?.maximumAvailable), restoreRate: num(t?.restoreRate) };
}

/** Every `userErrors` / `*UserErrors` array anywhere in `data`. */
export function collectUserErrors(data: unknown): UserError[] {
  const out: UserError[] = [];
  const walk = (v: unknown, path: string) => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${path}[${i}]`)); return; }
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      const p = path ? `${path}.${k}` : k;
      if ((k === "userErrors" || k.endsWith("UserErrors")) && Array.isArray(val)) {
        for (const e of val) {
          if (!e || typeof e !== "object") continue;
          const o = e as Record<string, unknown>;
          out.push({ field: Array.isArray(o.field) ? o.field.map(String) : null, message: String(o.message ?? ""), code: o.code != null ? String(o.code) : null, path });
        }
      } else walk(val, p);
    }
  };
  walk(data, "");
  return out;
}

function categorize(e: { message: string; extensions?: Record<string, unknown> }): { category: string; message: string; code?: string } {
  const code = typeof e.extensions?.code === "string" ? e.extensions.code : undefined;
  const msg = e.message ?? "";
  let category = "graphql_error";
  if (code === "ACCESS_DENIED" || /access denied|required access|not approved to access|protected customer data/i.test(msg)) category = "missing_scope_or_protected_access";
  else if (code === "THROTTLED" || /throttled/i.test(msg)) category = "throttled";
  else if (code === "MAX_COST_EXCEEDED") category = "query_cost";
  else if (code === "NOT_FOUND" || /not found|does not exist|couldn't find/i.test(msg)) category = "not_found";
  else if (code === "INTERNAL_SERVER_ERROR") category = "shopify_internal";
  else if (/field .* (doesn't exist|is not defined)|argument .* (doesn't exist|is required)|variable .* (is invalid|of type)|parse error|syntax error/i.test(msg)) category = "invalid_query";
  return { category, message: msg, ...(code ? { code } : {}) };
}

export function normalize(json: any, requestId: string | null): NormalizedResult {
  const errors: NormalizedResult["errors"] = typeof json?.errors === "string" ? [{ message: json.errors }] : Array.isArray(json?.errors) ? json.errors.map((e: any) => ({ message: String(e?.message ?? "error"), ...(e?.extensions ? { extensions: e.extensions } : {}) })) : [];
  const data = json?.data ?? null;
  const user_errors = collectUserErrors(data);
  const error_summary = errors.map(categorize);
  for (const u of user_errors) error_summary.push({ category: "user_error", message: u.message, ...(u.code ? { code: u.code } : {}) });
  return { ok: !errors.length && !user_errors.length, data, errors, error_summary, user_errors, cost: costOf(json), request_id: requestId };
}

/** Oversized `data` is dropped: `truncated:true`, `sample` = first 16 KB. Errors, user_errors and cost are kept. */
export function boundedResult(b: ShopBinding, r: NormalizedResult): NormalizedResult {
  const max = limitsFor(b).maxResponseBytes;
  if (r.data == null) return r;
  const text = JSON.stringify(r.data);
  const size = Buffer.byteLength(text, "utf8");
  if (size <= max) return r;
  return {
    ...r, data: null, truncated: true, sample: text.slice(0, SAMPLE_BYTES), original_size_bytes: size,
    message: `Response was ${size} bytes (limit ${max}). Narrow the query: fewer fields, a smaller \`first\`, or use shopify_bulk_query for large exports.`,
  };
}

function backoff(attempt: number, retryAfterMs: number | null): number {
  if (retryAfterMs != null) return Math.min(retryAfterMs, RETRY_AFTER_CAP_MS);
  return Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** attempt);
}
function retryAfter(h: Headers): number | null {
  const v = h.get("retry-after");
  if (!v) return null;
  const s = Number(v);
  return Number.isFinite(s) && s >= 0 ? s * 1000 : null;
}
/** Wait for the bucket to refill enough for the request, when Shopify told us the numbers. */
function throttleWait(c: GraphqlCost): number | null {
  if (c.requested != null && c.available != null && c.restoreRate) {
    const need = c.requested - c.available;
    if (need > 0) return Math.ceil((need / c.restoreRate) * 1000);
  }
  return null;
}

export async function executeGraphql(
  ctx: Ctx, b: ShopBinding, document: string, variables: Record<string, unknown> = {}, opts: ExecOpts = {},
): Promise<NormalizedResult> {
  const limits = limitsFor(b);
  if (Buffer.byteLength(document, "utf8") > limits.maxDocumentBytes) throw err("DOCUMENT_LIMIT", `Document exceeds ${limits.maxDocumentBytes} bytes.`);
  const vjson = JSON.stringify(variables ?? {});
  if (Buffer.byteLength(vjson, "utf8") > limits.maxVariablesBytes) throw err("VARIABLES_LIMIT", `variables exceed ${limits.maxVariablesBytes} bytes.`);
  let ast: DocumentNode;
  try { ast = parse(document, { noLocation: true }); }
  catch (e) { throw err("GRAPHQL_PARSE", `GraphQL syntax error: ${(e as Error).message}`); }
  const kind = operationKind(ast);
  const isMutation = kind === "mutation";
  const retries = isMutation || opts.retryReads === false ? 0 : (opts.maxRetries ?? 3);
  const sleep = opts.sleep ?? defaultSleep;

  const token = await b.getToken();
  const url = `https://${b.shop}/admin/api/${b.apiVersion}/graphql.json`;
  const body = `{"query":${JSON.stringify(document)},"variables":${vjson}}`;

  for (let attempt = 0; ; attempt++) {
    const canRetry = attempt < retries;
    let res: Response;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), limits.timeoutMs);
    try {
      res = await ctx.fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json", "x-shopify-access-token": token }, body, signal: ac.signal });
    } catch (e) {
      clearTimeout(timer);
      const aborted = (e as Error)?.name === "AbortError";
      if (isMutation) throw err("TRANSPORT_AMBIGUITY", `The request to ${b.shop} failed after it may have been sent (${aborted ? "timeout" : (e as Error).message}). The change may or may not have been applied; check the store before retrying.`);
      if (canRetry) { await sleep(backoff(attempt, null)); continue; }
      throw aborted ? err("TIMEOUT", `Shopify did not answer within ${limits.timeoutMs} ms.`) : err("SHOP_UNAVAILABLE", `Could not reach ${b.shop}: ${(e as Error).message}`);
    }
    let text: string;
    try { text = await res.text(); }
    catch (e) {
      clearTimeout(timer);
      if (isMutation) throw err("TRANSPORT_AMBIGUITY", `The response from ${b.shop} was cut off (${(e as Error).message}). The change may or may not have been applied.`);
      if (canRetry) { await sleep(backoff(attempt, null)); continue; }
      throw err("SHOP_UNAVAILABLE", `The response from ${b.shop} was cut off.`);
    }
    clearTimeout(timer);
    const requestId = res.headers.get("x-request-id");
    const status = res.status;

    if (status === 401) throw err("UNAUTHORIZED", "Shopify rejected the access token (revoked or invalid). Reconnect the store.", { status, requestId });
    if (status === 429) {
      if (canRetry) { await sleep(backoff(attempt, retryAfter(res.headers))); continue; }
      throw err("THROTTLED", "Shopify rate limit hit. Try again shortly.", { status, requestId });
    }
    if (status >= 500) {
      if (isMutation) throw err("TRANSPORT_AMBIGUITY", `Shopify answered ${status} after the request was sent. The change may or may not have been applied; check the store before retrying.`, { status, requestId });
      if (canRetry) { await sleep(backoff(attempt, retryAfter(res.headers))); continue; }
      throw err("SHOP_UNAVAILABLE", `Shopify is unavailable (${status}).`, { status, requestId });
    }
    if (status === 402 || status === 404 || status === 423) throw err("SHOP_UNAVAILABLE", status === 404 ? "Shop not found (it may have been closed or renamed)." : `The shop is unavailable (${status}): frozen, locked or unpaid.`, { status, requestId });

    let json: any;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (json == null || typeof json !== "object") {
      if (isMutation && status >= 200 && status < 300) throw err("TRANSPORT_AMBIGUITY", "Shopify returned an unreadable response. The change may or may not have been applied.", { status, requestId });
      if (status >= 400) return { ok: false, data: null, errors: [{ message: `HTTP ${status}` }], error_summary: [{ category: status === 403 ? "forbidden" : "http_error", message: `HTTP ${status}`, code: String(status) }], user_errors: [], cost: costOf(null), request_id: requestId };
      if (canRetry) { await sleep(backoff(attempt, null)); continue; }
      throw err("SHOP_UNAVAILABLE", "Shopify returned an unreadable response.", { status, requestId });
    }
    if (status >= 400 && !json.errors && !json.data) {
      const msg = typeof json.errors === "string" ? json.errors : String(json.error ?? json.message ?? `HTTP ${status}`);
      json = { errors: [{ message: msg, extensions: status === 403 ? { code: "ACCESS_DENIED" } : undefined }] };
    }

    const r = normalize(json, requestId);
    const throttled = r.errors.some((e) => e.extensions?.code === "THROTTLED");
    if (throttled) {
      if (!isMutation && canRetry) { await sleep(backoff(attempt, throttleWait(r.cost) ?? null)); continue; }
      throw err("THROTTLED", "Shopify query cost throttle hit. Try again shortly or reduce the query cost.", { status, requestId });
    }
    const costExceeded = r.errors.some((e) => e.extensions?.code === "MAX_COST_EXCEEDED");
    if (costExceeded || (!isMutation && r.cost.requested != null && r.cost.requested > limits.maxRequestedQueryCost)) {
      throw err("QUERY_COST_LIMIT_EXCEEDED", `Query cost ${r.cost.requested ?? "too high"} exceeds the limit of ${limits.maxRequestedQueryCost}. Request fewer nodes or fields per call.`, { status, requestId });
    }
    return boundedResult(b, r);
  }
}

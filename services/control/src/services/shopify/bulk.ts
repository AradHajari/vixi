// shopify_bulk_query: read-only bulk export (bulkOperationRunQuery) with polling and a capped JSONL download.
// Bulk mutations are not supported here (bulkOperationRunMutation needs a staged-upload transport).
import { Kind, parse, visit } from "graphql";
import type { Ctx } from "../../context";
import { executeGraphql } from "./transport";
import { hasIntrospection } from "./operation";
import type { ShopBinding } from "./types";

export const BULK_DEFAULT_ROWS = 2000;
export const BULK_MAX_ROWS = 10_000;
const DEFAULT_WAIT_S = 25;
const MAX_WAIT_S = 55;

const RUN = `mutation BulkRun($q: String!) { bulkOperationRunQuery(query: $q) { bulkOperation { id status } userErrors { field message code } } }`;
const FIELDS = `id status errorCode objectCount rootObjectCount fileSize url partialDataUrl createdAt completedAt`;
const CURRENT = `query BulkCurrent { currentBulkOperation(type: QUERY) { ${FIELDS} } }`;
const BY_ID = `query BulkById($id: ID!) { bulkOperation(id: $id) { ${FIELDS} } }`;

interface Op { id: string; status: string; errorCode?: string | null; objectCount?: string | number; rootObjectCount?: string | number; url?: string | null; partialDataUrl?: string | null }
export interface BulkOpts { sleep?: (ms: number) => Promise<void> }

function bulkErr(code: string, message: string) { return Object.assign(new Error(message), { code }); }

/** The query must be a single read-only query: no mutation/subscription, no introspection. */
function checkQuery(query: string): void {
  let ast;
  try { ast = parse(query, { noLocation: true }); } catch (e) { throw bulkErr("GRAPHQL_PARSE", `GraphQL syntax error: ${(e as Error).message}`); }
  const ops = ast.definitions.filter((d) => d.kind === Kind.OPERATION_DEFINITION);
  if (!ops.length) throw bulkErr("GRAPHQL_PARSE", "Provide a GraphQL query to export.");
  if (hasIntrospection(ast)) throw bulkErr("GRAPHQL_PARSE", "Introspection (__schema / __type) is not available in a bulk export.");
  let bad: string | null = null;
  visit(ast, { OperationDefinition(n) { if (n.operation !== "query") bad = n.operation; } });
  if (bad) throw bulkErr("BULK_READ_ONLY", `shopify_bulk_query only runs queries (got a ${bad}). Use batched mutations for writes.`);
}

async function fetchOp(ctx: Ctx, b: ShopBinding, id: string | null): Promise<Op | null> {
  if (id) {
    const r = await executeGraphql(ctx, b, CURRENT, {}, { retryReads: true });
    const cur = (r.data as any)?.currentBulkOperation as Op | null | undefined;
    if (cur && cur.id === id) return cur;
    const r2 = await executeGraphql(ctx, b, BY_ID, { id }, { retryReads: true });
    return ((r2.data as any)?.bulkOperation as Op | null) ?? null;
  }
  const r = await executeGraphql(ctx, b, CURRENT, {}, { retryReads: true });
  return ((r.data as any)?.currentBulkOperation as Op | null) ?? null;
}

/** Reads JSONL from `url` (no auth header), stopping after `max` rows. */
async function downloadRows(ctx: Ctx, url: string, max: number): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }> {
  if (!/^https:\/\//i.test(url)) throw bulkErr("BULK_DOWNLOAD", "Bulk result URL is not https.");
  const res = await ctx.fetch(url);
  if (!res.ok) throw bulkErr("BULK_DOWNLOAD", `Downloading the bulk result failed (${res.status}).`);
  const rows: Record<string, unknown>[] = [];
  let truncated = false;
  const take = (line: string): boolean => {
    const t = line.trim();
    if (!t) return true;
    if (rows.length >= max) { truncated = true; return false; }
    try { rows.push(JSON.parse(t)); } catch { /* skip malformed line */ }
    return true;
  };
  if (!res.body) {
    for (const l of (await res.text()).split("\n")) if (!take(l)) break;
    return { rows, truncated };
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  outer: for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!take(line)) { await reader.cancel().catch(() => {}); break outer; }
    }
  }
  if (!truncated && buf) take(buf);
  return { rows, truncated };
}

export async function bulkQuery(
  ctx: Ctx, b: ShopBinding, args: { query: string; resume?: string; max_rows?: number; wait_s?: number }, opts: BulkOpts = {},
): Promise<Record<string, unknown>> {
  const maxRows = Math.min(BULK_MAX_ROWS, Math.max(1, Math.floor(args.max_rows ?? BULK_DEFAULT_ROWS)));
  const waitMs = Math.min(MAX_WAIT_S, Math.max(0, args.wait_s ?? DEFAULT_WAIT_S)) * 1000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const deadline = ctx.clock.now() + waitMs;
  let resumed = false;

  let id: string | null = args.resume ?? null;
  if (id) resumed = true;
  else {
    if (!args.query || typeof args.query !== "string") throw bulkErr("GRAPHQL_PARSE", "Provide `query` (or `resume` with an operation id).");
    checkQuery(args.query);
    const r = await executeGraphql(ctx, b, RUN, { q: args.query }, { retryReads: false });
    const payload = (r.data as any)?.bulkOperationRunQuery;
    const ues = r.user_errors;
    if (ues.length) {
      const inProgress = ues.some((u) => u.code === "OPERATION_IN_PROGRESS" || /already (in progress|running)|in progress/i.test(u.message));
      if (!inProgress) return { status: "REJECTED", operation_id: null, rows: [], truncated: false, user_errors: ues.map((u) => ({ field: u.field, message: u.message, code: u.code })) };
      const cur = await fetchOp(ctx, b, null);
      if (!cur) return { status: "REJECTED", operation_id: null, rows: [], truncated: false, user_errors: ues.map((u) => ({ message: u.message, code: u.code })) };
      id = cur.id; resumed = true;
    } else if (payload?.bulkOperation?.id) id = payload.bulkOperation.id;
    else if (r.errors.length) return { status: "FAILED", operation_id: null, rows: [], truncated: false, errors: r.errors.map((e) => e.message), error_summary: r.error_summary };
    else throw bulkErr("BULK_START", "Shopify did not return a bulk operation.");
  }

  let delay = 1000;
  for (let polls = 0; ; polls++) {
    const op = await fetchOp(ctx, b, id);
    if (!op) return { status: "NOT_FOUND", operation_id: id, rows: [], truncated: false };
    if (op.status === "COMPLETED") {
      const objectCount = Number(op.objectCount ?? 0);
      const { rows, truncated } = op.url ? await downloadRows(ctx, op.url, maxRows) : { rows: [], truncated: false };
      return { status: "COMPLETED", operation_id: op.id, objectCount, rootObjectCount: Number(op.rootObjectCount ?? 0), rows, truncated, ...(resumed ? { resumed: true } : {}) };
    }
    if (op.status === "FAILED" || op.status === "CANCELED" || op.status === "EXPIRED") {
      const base = { status: op.status, operation_id: op.id, error_code: op.errorCode ?? null, objectCount: Number(op.objectCount ?? 0) };
      if (op.partialDataUrl) {
        const { rows, truncated } = await downloadRows(ctx, op.partialDataUrl, maxRows);
        return { ...base, rows, truncated, partial: true };
      }
      return { ...base, rows: [], truncated: false };
    }
    // CREATED / RUNNING / CANCELING
    if (polls >= 60 || ctx.clock.now() + delay > deadline) return { status: "RUNNING", operation_id: op.id, objectCount: Number(op.objectCount ?? 0), rows: [], truncated: false, ...(resumed ? { resumed: true } : {}) };
    await sleep(delay);
    delay = Math.min(delay * 2, 4000);
  }
}

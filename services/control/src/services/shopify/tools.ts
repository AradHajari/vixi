// The Shopify tool set (docs/SHOPIFY.md "tools.ts"): MCP-style definitions and one dispatcher shared by Hermes (chat) and external
// coding agents (MCP). Results are `{content:[{type:"text",text:JSON}], structuredContent, isError}`; errors are `{ok:false, error:{code,message}}`.
import {
  normalizeShopDomain, SHOPIFY_API_VERSION, SHOPIFY_APPROVAL_MODES, SHOPIFY_SCOPES, SHOPIFY_UNSUPPORTED, shopifyDomainStatus, shopifyMissingScopes,
} from "@hermes/protocol";
import { eq } from "drizzle-orm";
import type { Ctx } from "../../context";
import { shopifyStores } from "../../db/schema";
import { bulkQuery } from "./bulk";
import { callCodingTool, CODING_TOOLS_AGENT, CODING_TOOLS_HERMES } from "./coding";
import { errorCode, ShopifyError } from "./errors";
import { inspectOperation } from "./operation";
import { storeOverview } from "./overview";
import { markNeedsAttention, listStoreRows } from "./stores";
import { boundedResult, DEFAULT_LIMITS, executeGraphql, limitsFor } from "./transport";
import type { ClientIdentity, NormalizedResult, ShopBinding, ToolContent } from "./types";
import { findChange, listChanges, restoreChanges, runMutation, toChange } from "./versions";

export interface ToolDef {
  name: string; title: string; description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const CONFIRM = { type: "string", description: "Must equal this store's shop domain exactly (call shop_context to read it). Guards against writing to the wrong store." };
const REASON = { type: "string", minLength: 3, maxLength: 500, description: "Why, in plain words the store owner can read on the approval card and in History." };

const BASE_TOOLS: ToolDef[] = [
  {
    name: "shop_context", title: "Store context",
    description: "Start here. The connected store: shop domain, API version, granted vs core scopes and which areas work, approval mode, whether writes are allowed, limits, what is not possible, and hints.",
    inputSchema: obj({}), annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "shopify_store_overview", title: "Store overview",
    description: "One call with a snapshot of the store: shop and plan, counts of products/collections/customers/orders, orders and gross sales in the last 7 days, unfulfilled orders, low-stock variants, live theme, locations. Each section succeeds or fails on its own (a missing scope is reported per section).",
    inputSchema: obj({}), annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "shopify_graphql_query", title: "Read store data (GraphQL)",
    description: `Run one read-only Admin GraphQL ${SHOPIFY_API_VERSION} query. Mutations are refused here. Limits: document 100 KB, depth 25, query cost 1000, response 500 KB (use pagination or shopify_bulk_query for more). Check the schema with the Shopify dev MCP before guessing field names.`,
    inputSchema: obj({
      query: { type: "string", description: "The GraphQL query document." },
      variables: { type: "object", description: "Variables for the document." },
      operation_name: { type: "string", description: "Required when the document has several operations." },
    }, ["query"]),
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "shopify_graphql_mutation", title: "Change the store (GraphQL)",
    description: `Run one Admin GraphQL ${SHOPIFY_API_VERSION} mutation. Needs confirm_shop (the exact shop domain) and a reason. Depending on the store's approval mode the owner may be asked to approve first (this call then waits up to ~280 s; an APPROVAL_DENIED answer is final, do not retry). Every change is recorded in History with before/after snapshots where possible (see version_restore). Never retry a mutation that returned TRANSPORT_AMBIGUITY without checking the store first.`,
    inputSchema: obj({
      document: { type: "string", description: "The GraphQL mutation document." },
      variables: { type: "object", description: "Variables for the document." },
      operation_name: { type: "string", description: "Required when the document has several operations." },
      confirm_shop: CONFIRM, reason: REASON,
    }, ["document", "confirm_shop", "reason"]),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "shopify_bulk_query", title: "Export store data (bulk query)",
    description: "Export many records with a Shopify bulk query (read-only; bulk mutations are not supported). Returns capped rows with __parentId links. If it is still running, call again with resume = the returned operation_id.",
    inputSchema: obj({
      query: { type: "string", description: "The inner query, e.g. { products { edges { node { id title } } } }." },
      resume: { type: "string", description: "operation_id of a running bulk operation." },
      max_rows: { type: "integer", minimum: 1, maximum: 10000 },
      wait_s: { type: "integer", minimum: 0, maximum: 55 },
    }, ["query"]),
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "version_history", title: "Store change history",
    description: "Recent recorded changes to this store (newest first) from every client: seq number, who, what, status, whether it can be restored.",
    inputSchema: obj({ limit: { type: "integer", minimum: 1, maximum: 100 }, before_seq: { type: "integer", description: "Page: only changes older than this seq." } }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "version_show", title: "Show a recorded change",
    description: "One recorded change by seq number or id: client, reason, fields, user errors, and which records can be restored.",
    inputSchema: obj({ change: { type: ["string", "integer"], description: "seq number or change id" } }, ["change"]),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "version_restore", title: "Restore a recorded change",
    description: "Put records back as they were before a change (change = seq or id) or undo everything after a checkpoint (checkpoint = seq, newest first). Use dry_run first: it lists what would change and what was edited since (conflicts). Without force a conflict stops the restore. A real restore needs confirm_shop and reason and goes through approval like any write.",
    inputSchema: obj({
      change: { type: ["string", "integer"], description: "seq number or change id to restore" },
      checkpoint: { type: "integer", description: "restore every completed change with seq greater than this" },
      dry_run: { type: "boolean" }, force: { type: "boolean", description: "overwrite edits made since the change" },
      confirm_shop: CONFIRM, reason: REASON,
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
];

const SHOP_ARG = { type: "string", description: "Which store, when several are connected (shop domain). Defaults to the default store." };
const withShop = (t: ToolDef): ToolDef => ({ ...t, inputSchema: { ...t.inputSchema, properties: { ...(t.inputSchema.properties as Record<string, unknown>), shop: SHOP_ARG } } });

/** Hermes (chat): store tools with an optional `shop` selector, plus the coding-delegation tools. */
export const SHOPIFY_TOOLS_HERMES: ToolDef[] = [...BASE_TOOLS.map(withShop), ...(CODING_TOOLS_HERMES as unknown as ToolDef[])];
/** External agents (Claude Code / Codex over MCP): the token fixes the store, so no `shop`; plus the task tools. */
export const SHOPIFY_TOOLS_AGENT: ToolDef[] = [...BASE_TOOLS, ...(CODING_TOOLS_AGENT as unknown as ToolDef[])];

// ---------------------------------------------------------------------------------------------------------------- results
const ok = (data: Record<string, unknown>): ToolContent => ({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });
const fail = (code: string, message: string, extra: Record<string, unknown> = {}): ToolContent => {
  const data = { ok: false, error: { code, message, ...extra } };
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, isError: true };
};

function resultData(r: NormalizedResult, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: r.ok, data: r.data, ...(r.errors.length ? { errors: r.errors, error_summary: r.error_summary } : {}),
    ...(r.user_errors.length ? { user_errors: r.user_errors } : {}), cost: r.cost, request_id: r.request_id,
    ...(r.truncated ? { truncated: true, sample: r.sample, original_size_bytes: r.original_size_bytes, message: r.message } : {}), ...extra,
  };
}

const ERROR_HINTS: Record<string, string> = {
  UNAUTHORIZED: "Shopify rejected the stored token. The store needs to be reconnected in Vixi AI (Connections).",
  THROTTLED: "Shopify is rate limiting this store. Wait a few seconds and retry, or reduce the query cost.",
};

async function toolError(ctx: Ctx, b: ShopBinding, name: string, e: unknown): Promise<ToolContent> {
  const code = errorCode(e);
  if (e instanceof ShopifyError) return fail(e.code, e.message, e.extra);
  if (code === "UNAUTHORIZED") {
    await markNeedsAttention(ctx, b.storeId).catch(() => {});
    return fail("STORE_NEEDS_ATTENTION", ERROR_HINTS.UNAUTHORIZED!);
  }
  if (code && e instanceof Error) {
    const extra: Record<string, unknown> = {};
    const c = (e as { changeId?: unknown }).changeId;
    if (typeof c === "string") extra.changeId = c;
    return fail(code, ERROR_HINTS[code] ?? e.message, extra);
  }
  if (e && typeof e === "object" && typeof (e as { status?: unknown }).status === "number" && e instanceof Error) return fail("REQUEST_FAILED", e.message);
  ctx.log.error({ err: String(e), tool: name, storeId: b.storeId }, "shopify tool failed");
  return fail("INTERNAL", "The Shopify tool failed unexpectedly. Try again.");
}

// ---------------------------------------------------------------------------------------------------------------- guards
function requireConfirm(b: ShopBinding, args: Record<string, unknown>): ToolContent | null {
  const raw = typeof args.confirm_shop === "string" ? args.confirm_shop : "";
  if (!raw || normalizeShopDomain(raw) !== b.shop) {
    return fail("SHOP_CONFIRMATION_REQUIRED", `Set confirm_shop to this store's domain exactly: ${b.shop}. (Call shop_context if unsure.)`, { shop: b.shop });
  }
  return null;
}
function requireReason(args: Record<string, unknown>): { reason: string } | ToolContent {
  const reason = typeof args.reason === "string" ? args.reason.trim() : "";
  if (reason.length < 3) return fail("MUTATION_REASON_REQUIRED", "Give a reason (at least 3 characters) in plain words; the store owner sees it on the approval card and in History.");
  return { reason: reason.slice(0, 500) };
}
const isFail = (v: { reason: string } | ToolContent): v is ToolContent => "content" in v;

const vars = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

// ---------------------------------------------------------------------------------------------------------------- tools
async function shopContext(ctx: Ctx, b: ShopBinding, client: ClientIdentity): Promise<ToolContent> {
  const [row] = await ctx.db.select().from(shopifyStores).where(eq(shopifyStores.id, b.storeId));
  const scopes = b.scopes;
  const missing = shopifyMissingScopes(scopes);
  const hasWrite = scopes ? scopes.some((s) => s.startsWith("write_")) : true;
  const state = row?.state ?? "connected";
  const writesAllowed = state === "connected" && hasWrite;
  const mode = SHOPIFY_APPROVAL_MODES.find((m) => m.value === b.approvalMode);
  const others = (await listStoreRows(ctx, b.userId)).filter((r) => r.id !== b.storeId).map((r) => ({ shop: r.shop, is_default: r.isDefault, state: r.state }));
  const limits = limitsFor(b);
  const hints = [
    "Read with shopify_graphql_query (or shopify_bulk_query for large exports); change with shopify_graphql_mutation (confirm_shop + reason).",
    `Approval mode is "${b.approvalMode}": ${mode?.description ?? ""}${b.confirmHighRisk ? " Money moves always ask." : ""}`,
    "Every change is recorded in History; undo with version_restore (try dry_run first).",
    "Never retry a mutation that was denied or whose outcome is ambiguous.",
  ];
  if (!writesAllowed) hints.unshift(state !== "connected" ? "The store needs attention (token rejected). Ask the owner to reconnect it in Vixi AI." : "This token has no write scopes, so changes will fail.");
  if (missing.length) hints.push(`Some areas are unavailable until these scopes are granted: ${missing.join(", ")}. The owner can reconnect to grant them.`);
  return ok({
    ok: true, shop: b.shop, name: row?.name ?? null, plan: row?.plan ?? null, currency: row?.currency ?? null, api_version: b.apiVersion, state,
    client: { kind: client.kind, label: client.label },
    scopes_granted: scopes, scopes_core: SHOPIFY_SCOPES.core, scopes_missing: missing, domains: shopifyDomainStatus(scopes),
    mode: b.approvalMode, confirm_high_risk: b.confirmHighRisk, writes_allowed: writesAllowed,
    limits: { document_bytes: limits.maxDocumentBytes ?? DEFAULT_LIMITS.maxDocumentBytes, variables_bytes: limits.maxVariablesBytes, response_bytes: limits.maxResponseBytes, query_cost: limits.maxRequestedQueryCost, timeout_ms: limits.timeoutMs, approval_wait_s: 280 },
    not_possible: [...SHOPIFY_UNSUPPORTED], other_stores: others, hints,
  });
}

async function graphqlQuery(ctx: Ctx, b: ShopBinding, args: Record<string, unknown>): Promise<ToolContent> {
  const query = typeof args.query === "string" ? args.query : "";
  if (!query.trim()) return fail("INVALID_ARGUMENT", "query is required.");
  const variables = vars(args.variables);
  const name = typeof args.operation_name === "string" ? args.operation_name : null;
  const insp = inspectOperation(query, variables, name, limitsFor(b));
  if (insp.operationType !== "query") return fail("NOT_A_QUERY", "This document is a mutation. Use shopify_graphql_mutation (with confirm_shop and reason).");
  const r = boundedResult(b, await executeGraphql(ctx, b, query, variables, { retryReads: true }));
  const data = resultData(r);
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, ...(r.ok ? {} : { isError: true }) };
}

async function graphqlMutation(ctx: Ctx, b: ShopBinding, client: ClientIdentity, args: Record<string, unknown>): Promise<ToolContent> {
  const document = typeof args.document === "string" ? args.document : "";
  if (!document.trim()) return fail("INVALID_ARGUMENT", "document is required.");
  const bad = requireConfirm(b, args);
  if (bad) return bad;
  const reason = requireReason(args);
  if (isFail(reason)) return reason;
  const out = await runMutation(ctx, b, client, {
    document, variables: vars(args.variables), operationName: typeof args.operation_name === "string" ? args.operation_name : null, reason: reason.reason,
  });
  const data = resultData(boundedResult(b, out.result), { history: out.version, change_status: out.change.status, approval: out.change.approval });
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, ...(out.result.ok ? {} : { isError: true }) };
}

const compact = (c: ReturnType<typeof toChange>) => ({
  seq: c.seq, id: c.id, title: c.title, client: c.client.label, status: c.status, approval: c.approval, risk: c.risk, reason: c.reason, fields: c.fields,
  restorable: c.status === "completed" && c.entries.some((e) => e.restorable), restore_of: c.restoreOf, at: c.createdAt,
});

async function history(ctx: Ctx, b: ShopBinding, args: Record<string, unknown>): Promise<ToolContent> {
  const limit = Number(args.limit ?? 20);
  const before = args.before_seq != null ? Number(args.before_seq) : undefined;
  const r = await listChanges(ctx, b.userId, { storeId: b.storeId, limit: Number.isFinite(limit) ? limit : 20, before: before && Number.isFinite(before) ? before : undefined });
  return ok({ ok: true, shop: b.shop, changes: r.changes.map(compact), next_before_seq: r.next });
}

async function show(ctx: Ctx, b: ShopBinding, args: Record<string, unknown>): Promise<ToolContent> {
  const ref = args.change;
  if (typeof ref !== "string" && typeof ref !== "number") return fail("INVALID_ARGUMENT", "change (seq number or id) is required.");
  const row = await findChange(ctx, b.userId, b.storeId, ref);
  if (!row) return fail("CHANGE_NOT_FOUND", "No change with that id or number in this store.");
  return ok({ ok: true, change: toChange(row) });
}

async function restore(ctx: Ctx, b: ShopBinding, client: ClientIdentity, args: Record<string, unknown>): Promise<ToolContent> {
  const dryRun = args.dry_run === true;
  let reason = "dry run";
  if (!dryRun) {
    const bad = requireConfirm(b, args);
    if (bad) return bad;
    const r = requireReason(args);
    if (isFail(r)) return r;
    reason = r.reason;
  }
  const change = typeof args.change === "string" || typeof args.change === "number" ? args.change : undefined;
  const checkpoint = args.checkpoint != null && Number.isFinite(Number(args.checkpoint)) ? Number(args.checkpoint) : undefined;
  const out = await restoreChanges(ctx, b, client, { change, checkpoint, dryRun, force: args.force === true, reason });
  const failed = !out.dryRun && !!out.failed;
  return { ...ok({ ok: !failed, ...out }), ...(failed ? { isError: true } : {}) };
}

// ---------------------------------------------------------------------------------------------------------------- dispatcher
const CODING_NAMES = new Set([...CODING_TOOLS_HERMES, ...CODING_TOOLS_AGENT].map((t) => t.name));

export async function callShopifyTool(ctx: Ctx, b: ShopBinding, client: ClientIdentity, name: string, args: Record<string, unknown> = {}): Promise<ToolContent> {
  if (CODING_NAMES.has(name)) return callCodingTool(ctx, b, client, name, args);
  try {
    switch (name) {
      case "shop_context": return await shopContext(ctx, b, client);
      case "shopify_store_overview": return ok({ ok: true, ...(await storeOverview(ctx, b)) });
      case "shopify_graphql_query": return await graphqlQuery(ctx, b, args);
      case "shopify_graphql_mutation": return await graphqlMutation(ctx, b, client, args);
      case "shopify_bulk_query": {
        const query = typeof args.query === "string" ? args.query : "";
        if (!query.trim() && typeof args.resume !== "string") return fail("INVALID_ARGUMENT", "query is required.");
        return ok({ ok: true, ...(await bulkQuery(ctx, b, {
          query, resume: typeof args.resume === "string" ? args.resume : undefined,
          max_rows: args.max_rows != null ? Number(args.max_rows) : undefined, wait_s: args.wait_s != null ? Number(args.wait_s) : undefined,
        })) });
      }
      case "version_history": return await history(ctx, b, args);
      case "version_show": return await show(ctx, b, args);
      case "version_restore": return await restore(ctx, b, client, args);
      default: return fail("UNKNOWN_TOOL", `Unknown tool: ${name}`);
    }
  } catch (e) {
    return toolError(ctx, b, name, e);
  }
}

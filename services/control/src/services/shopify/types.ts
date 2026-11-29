// Shared types of the Shopify engine (docs/SHOPIFY.md). Modules in this folder import from here, never from each other's internals,
// so they can be built in parallel. Function signatures the modules must export are listed at the bottom (contract, not code).
import type { ShopifyApprovalMode, ShopifyChangeEntry, ShopifyClientKind, ShopifyRisk } from "@hermes/protocol";

/** One store of one user, resolved for a call. The token is fetched lazily from the vault and never logged or returned. */
export interface ShopBinding {
  storeId: string;
  userId: string;
  /** acme.myshopify.com */
  shop: string;
  apiVersion: string;
  /** granted scopes, null = unknown */
  scopes: string[] | null;
  approvalMode: ShopifyApprovalMode;
  confirmHighRisk: boolean;
  getToken(): Promise<string>;
  /** Transport limits; defaults in transport.ts. */
  limits?: Partial<ShopifyLimits>;
}

export interface ShopifyLimits {
  maxDocumentBytes: number;     // 100_000
  maxVariablesBytes: number;    // 2_000_000
  maxResponseBytes: number;     // 500_000
  maxRequestedQueryCost: number; // 1_000
  timeoutMs: number;            // 30_000
}

/** Who is calling. External agents carry their connection id. */
export interface ClientIdentity { kind: ShopifyClientKind; label: string; agentConnectionId?: string }

export interface GraphqlCost { requested: number | null; actual: number | null; available: number | null; max: number | null; restoreRate: number | null }
export interface UserError { field?: string[] | null; message: string; code?: string | null; path?: string }
export interface NormalizedResult {
  /** true only when `errors` and every `user_errors` are empty */
  ok: boolean;
  data: unknown;
  errors: Array<{ message: string; extensions?: Record<string, unknown> }>;
  error_summary: Array<{ category: string; message: string; code?: string }>;
  user_errors: UserError[];
  cost: GraphqlCost;
  request_id: string | null;
  /** response exceeded maxResponseBytes: `data` is null and `sample` carries the first 16 KB */
  truncated?: boolean;
  sample?: string;
  original_size_bytes?: number;
  message?: string;
}

export interface TopLevelCall { field: string; alias: string; args: Record<string, unknown> }

export interface MutationClassification {
  risk: ShopifyRisk;
  /** the merchant-readable headline, e.g. "Refund $24.00 on order #1042" or "Update a product" */
  title: string;
  details: string[];
  /** worst impact among the fields: internal < storefront < customer < money < destructive */
  impact: "internal" | "storefront" | "customer" | "money" | "destructive";
  fields: string[];
  /** true when mode/prefs/client say this must wait for the user */
  requiresApproval: boolean;
  unknownFields: string[];
}

export interface ToolContent { content: Array<{ type: "text"; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean }

export interface Recipe {
  /** top-level mutation field this recipe covers */
  field: string;
  /** resource GIDs this call touches (from variables/inline args); empty = cannot tell → recorded only */
  targets(call: TopLevelCall): string[];
  /** GraphQL query (and variables) that reads the current state of one target */
  read(gid: string): { query: string; variables: Record<string, unknown>; path: string };
  /** inverse mutation that puts `before` back; null = not restorable */
  inverse(gid: string, before: unknown, after: unknown): { document: string; variables: Record<string, unknown> } | null;
  label(gid: string, before: unknown, after: unknown): string;
  operation: ShopifyChangeEntry["operation"];
  type: string;
}

/* ------------------------------------------------------------------------------------------------
 * Module contracts (each module exports exactly these; tests import them by these names)
 *
 * transport.ts
 *   export const DEFAULT_LIMITS: ShopifyLimits
 *   export function executeGraphql(ctx: Ctx, b: ShopBinding, document: string, variables?: Record<string, unknown>, opts?: { retryReads?: boolean }): Promise<NormalizedResult>
 *     throws Error & { code: "GRAPHQL_PARSE"|"DOCUMENT_LIMIT"|"VARIABLES_LIMIT"|"QUERY_COST_LIMIT_EXCEEDED"|"TRANSPORT_AMBIGUITY"|"THROTTLED"|"UNAUTHORIZED"|"SHOP_UNAVAILABLE"|"TIMEOUT" }
 *   export function boundedResult(b: ShopBinding, r: NormalizedResult): NormalizedResult
 *
 * operation.ts
 *   export function inspectOperation(document: string, variables: unknown, operationName: string | null | undefined, limits: ShopifyLimits): { ast; operation; operationType: "query"|"mutation"; operationName: string|null; topLevelFields: string[] }
 *   export function topLevelCalls(ast, operation, variables): TopLevelCall[]
 *
 * risk.ts
 *   export function classifyMutation(calls: TopLevelCall[], prefs: { approvalMode: ShopifyApprovalMode; confirmHighRisk: boolean }, client: ClientIdentity): MutationClassification
 *   export const MUTATION_CATALOG: Record<string, { title: string; impact: ...; risk?: ShopifyRisk }>
 *
 * overview.ts   export function storeOverview(ctx: Ctx, b: ShopBinding): Promise<Record<string, unknown>>
 * bulk.ts       export function bulkQuery(ctx: Ctx, b: ShopBinding, args: { query: string; resume?: string; max_rows?: number; wait_s?: number }): Promise<Record<string, unknown>>
 *
 * stores.ts     export function bindingFor(ctx: Ctx, userId: string, sel?: { storeId?: string; shop?: string }): Promise<ShopBinding>   // throws not_connected
 *               export function toStore(row): ShopifyStore ; listStores ; checkStore ; connectWithToken ; disconnectStore ; patchStore
 * approvals.ts  export function requestApproval(ctx, b, client, cls: MutationClassification, reason: string): Promise<{ outcome: "approved"|"denied"|"timeout"|"unavailable"; approvalId: string }>
 *               export function decideApproval(ctx, userId, approvalId, approve: boolean, deviceId: string): Promise<ShopifyApproval>
 * versions.ts   export function runMutation(ctx, b, client, args: { document; variables; operationName; reason }): Promise<{ result: NormalizedResult; change: ShopifyChange; version: ... }>
 *               export function restoreChanges(ctx, b, client, args: { change?: string|number; checkpoint?: number; dryRun?: boolean; force?: boolean; reason: string }): Promise<...>
 *               export const RECIPES: Recipe[]
 * tools.ts      export const SHOPIFY_TOOLS_HERMES / SHOPIFY_TOOLS_AGENT (tool defs) ; export function callShopifyTool(ctx, b, client, name, args): Promise<ToolContent>
 * coding.ts     (agents workstream) export const CODING_TOOLS_HERMES / CODING_TOOLS_AGENT ; export function callCodingTool(ctx, b, client, name, args): Promise<ToolContent>
 * ------------------------------------------------------------------------------------------------ */

// Shopify Store Ops user API (docs/SHOPIFY.md "User API"): typed methods for every `/v1/shopify/*` route, shared by web
// (the Connections dialog) and the Expo Store Ops screens. Shapes are the @hermes/protocol types control returns.
import type {
  AgentCommands, AgentConnection, AgentKind, CodingTask, ShopifyApproval, ShopifyApprovalMode, ShopifyApprovalStatus, ShopifyChange,
  ShopifyChangeEntry, ShopifyDomain, ShopifyStore,
} from "@hermes/protocol";

type Req = <T>(path: string, init?: { method?: string; json?: unknown }) => Promise<T>;
const enc = encodeURIComponent;

/** `GET /v1/shopify/config`. `oauthConfigured` false = this deployment has no Shopify app: connect with an Admin API token. */
export interface ShopifyConfig {
  oauthConfigured: boolean;
  scopesTier: "core" | "full";
  apiVersion: string;
  requiredScopes: string[];
  domains: ShopifyDomain[];
  /** SHOPIFY_UNSUPPORTED: things Vixi AI can't do in Shopify, said up front. */
  unsupported: readonly string[];
}

/** Body of `PATCH /v1/shopify/stores/:id` (the protocol `ShopifyStorePatch`, written out so callers needn't depend on zod). */
export interface ShopifyStorePatchInput { approvalMode?: ShopifyApprovalMode; confirmHighRisk?: boolean; isDefault?: true }

/** One record a restore would put back (services/control/src/services/shopify/versions.ts `PlanStep`). */
export interface ShopifyPlanStep {
  resource: string;
  label: string;
  operation: ShopifyChangeEntry["operation"];
  action: "restore" | "skip" | "conflict" | "gone";
  note?: string;
  conflictFields?: string[];
}
export interface ShopifyPlanChange { id: string; seq: number; title: string; steps: ShopifyPlanStep[] }
/** `restoreChange(id, {dryRun:true})`: what would happen, nothing changed yet. */
export interface ShopifyRestorePlan { dryRun: true; wouldRestore: number; conflicts: number; changes: ShopifyPlanChange[]; message: string }
export interface ShopifyRestoreOutcome {
  dryRun: false;
  restored: Array<{ changeId: string; seq: number; restoreChangeId: string; restoreSeq: number }>;
  failed: { changeId: string; seq: number; restoreChangeId: string; message: string } | null;
  changes: ShopifyPlanChange[];
  message: string;
}
export type ShopifyRestoreResult = ShopifyRestorePlan | ShopifyRestoreOutcome;

export class ShopifyApi {
  constructor(private req: Req) {}

  // ---- connect
  config() { return this.req<ShopifyConfig>("/v1/shopify/config"); }
  stores() { return this.req<ShopifyStore[]>("/v1/shopify/stores"); }
  /** One-tap install: the Shopify authorize URL for `shop` (501 `not_configured` when the deployment has no Shopify app). */
  connectStart(shop: string) { return this.req<{ url: string }>("/v1/shopify/connect/start", { method: "POST", json: { shop } }); }
  /** Custom-app Admin API token: control checks it against the store, then saves it in the vault. */
  connectToken(b: { shop: string; token: string }) { return this.req<ShopifyStore>("/v1/shopify/connect/token", { method: "POST", json: b }); }

  // ---- stores
  checkStore(id: string) { return this.req<ShopifyStore>(`/v1/shopify/stores/${enc(id)}/check`, { method: "POST" }); }
  patchStore(id: string, patch: ShopifyStorePatchInput) { return this.req<ShopifyStore>(`/v1/shopify/stores/${enc(id)}`, { method: "PATCH", json: patch }); }
  disconnectStore(id: string) { return this.req<void>(`/v1/shopify/stores/${enc(id)}`, { method: "DELETE" }); }

  // ---- approvals
  approvals(status: ShopifyApprovalStatus = "pending") { return this.req<ShopifyApproval[]>(`/v1/shopify/approvals?status=${enc(status)}`); }
  decideApproval(id: string, approve: boolean) { return this.req<ShopifyApproval>(`/v1/shopify/approvals/${enc(id)}/decide`, { method: "POST", json: { approve } }); }

  // ---- history
  changes(o: { storeId?: string; limit?: number; before?: number } = {}) {
    const p = new URLSearchParams();
    if (o.storeId) p.set("storeId", o.storeId);
    if (o.limit != null) p.set("limit", String(o.limit));
    if (o.before != null) p.set("before", String(o.before));
    const s = p.toString();
    return this.req<{ changes: ShopifyChange[]; next: number | null }>(`/v1/shopify/changes${s ? `?${s}` : ""}`);
  }
  restoreChange(id: string, o: { dryRun?: boolean; force?: boolean } = {}) {
    return this.req<ShopifyRestoreResult>(`/v1/shopify/changes/${enc(id)}/restore`, { method: "POST", json: o });
  }

  // ---- coding agents
  agents(storeId: string) { return this.req<AgentConnection[]>(`/v1/shopify/stores/${enc(storeId)}/agents`); }
  createAgent(storeId: string, b: { kind: AgentKind; label: string }) {
    return this.req<{ agent: AgentConnection; token: string; commands: AgentCommands }>(`/v1/shopify/stores/${enc(storeId)}/agents`, { method: "POST", json: b });
  }
  revokeAgent(id: string) { return this.req<void>(`/v1/shopify/agents/${enc(id)}`, { method: "DELETE" }); }
  codingTasks(storeId?: string) { return this.req<CodingTask[]>(`/v1/shopify/coding-tasks${storeId ? `?storeId=${enc(storeId)}` : ""}`); }
  cancelCodingTask(id: string) { return this.req<CodingTask>(`/v1/shopify/coding-tasks/${enc(id)}/cancel`, { method: "POST" }); }
}

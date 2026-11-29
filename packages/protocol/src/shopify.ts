// Shopify Store Ops (docs/SHOPIFY.md): shared contract for control, the Hermes plugin, web, mobile and admin.
import { z } from "zod";
import scopes from "../shopify-scopes.json" with { type: "json" };

export const SHOPIFY_API_VERSION = scopes.apiVersion;
export const SHOPIFY_SCOPES = { core: scopes.core as string[], full: scopes.full as string[] };
export const SHOPIFY_SCOPE_NOTES = scopes.protectedOrApprovalGated as Record<string, string>;
export interface ShopifyDomain { id: string; label: string; scopes: string[] }
export const SHOPIFY_DOMAINS = scopes.domains as ShopifyDomain[];

/** `write_x` grants `read_x` too (Shopify's own rule). */
export function shopifyScopeGranted(granted: Iterable<string>, needed: string): boolean {
  const g = new Set(granted);
  if (g.has(needed)) return true;
  return needed.startsWith("read_") && g.has(`write_${needed.slice(5)}`);
}
export function shopifyMissingScopes(granted: Iterable<string> | null | undefined, needed: readonly string[] = SHOPIFY_SCOPES.core): string[] {
  if (!granted) return [];
  const g = [...granted];
  return needed.filter((s) => !shopifyScopeGranted(g, s));
}
/** Domains whose scopes are all (at least one, for "any-of" semantics: every) granted. */
export function shopifyDomainStatus(granted: Iterable<string> | null | undefined): Array<{ id: string; label: string; ok: boolean; missing: string[] }> {
  const g = granted ? [...granted] : [];
  return SHOPIFY_DOMAINS.map((d) => {
    const missing = d.scopes.filter((s) => !shopifyScopeGranted(g, s));
    // A domain works when its primary scope is present; secondary scopes only widen it.
    return { id: d.id, label: d.label, ok: granted ? shopifyScopeGranted(g, d.scopes[0]!) : false, missing };
  });
}

/** `acme`, `acme.myshopify.com`, `https://acme.myshopify.com/admin` → `acme.myshopify.com`; null when not a valid store. */
export function normalizeShopDomain(input: string): string | null {
  let v = input.trim().toLowerCase();
  if (!v) return null;
  if (v.includes("://")) { try { v = new URL(v).hostname; } catch { return null; } }
  v = v.split("/")[0]!.split("?")[0]!;
  if (!v.includes(".")) v += ".myshopify.com";
  return /^[a-z0-9][a-z0-9-]{0,60}\.myshopify\.com$/.test(v) ? v : null;
}

/** Custom-app Admin API access tokens start `shpat_` (`shpca_`/`shppa_` for older app types). A hint only: never block on it. */
export const looksLikeAdminToken = (t: string) => /^shp(at|ca|pa)_[A-Za-z0-9]{16,}$/.test(t.trim());

export const ShopifyApprovalMode = z.enum(["all_mutations", "storefront", "full_auto"]);
export type ShopifyApprovalMode = z.infer<typeof ShopifyApprovalMode>;
export const SHOPIFY_APPROVAL_MODES: ReadonlyArray<{ value: ShopifyApprovalMode; label: string; description: string }> = [
  { value: "all_mutations", label: "Ask for every change", description: "Every write waits for your approval." },
  { value: "storefront", label: "Ask for what shoppers see or money moves", description: "Prices, products, discounts, orders, customers, themes and payments ask first. Notes, tags and drafts do not." },
  { value: "full_auto", label: "Don't ask", description: "Changes run right away and are recorded in History so you can restore them. Recommended: keep \"Always confirm money moves\" on." },
];

export const ShopifyRisk = z.enum(["normal", "high"]);
export type ShopifyRisk = z.infer<typeof ShopifyRisk>;
/** Who made a change. External coding agents are named so the audit trail shows the client. */
export const ShopifyClientKind = z.enum(["hermes", "claude_code", "codex", "user"]);
export type ShopifyClientKind = z.infer<typeof ShopifyClientKind>;
export const AgentKind = z.enum(["claude_code", "codex"]);
export type AgentKind = z.infer<typeof AgentKind>;
export const AGENT_LABELS: Record<AgentKind, string> = { claude_code: "Claude Code", codex: "Codex" };

export type ShopifyStoreState = "connected" | "needs_attention" | "disconnected";
export interface ShopifyStore {
  id: string;
  shop: string;                        // acme.myshopify.com
  name: string | null;                 // shop.name from the last check
  state: ShopifyStoreState;
  isDefault: boolean;
  installKind: "oauth" | "custom_app_token";
  scopes: string[] | null;             // granted (null = unknown)
  missingScopes: string[];             // core scopes not granted
  needsReconnect: boolean;
  plan: string | null;
  currency: string | null;
  approvalMode: ShopifyApprovalMode;
  confirmHighRisk: boolean;            // "Always confirm money moves": asks even in full_auto
  lastCheckAt: string | null;
  lastCheckOk: boolean | null;
  lastCheckError: string | null;
  createdAt: string;
}

export const ShopifyStorePatch = z.object({
  approvalMode: ShopifyApprovalMode.optional(),
  confirmHighRisk: z.boolean().optional(),
  isDefault: z.literal(true).optional(),
}).strict();

export type ShopifyApprovalStatus = "pending" | "approved" | "denied" | "expired" | "cancelled";
export interface ShopifyApproval {
  id: string; storeId: string; shop: string;
  client: { kind: ShopifyClientKind; label: string };
  title: string;                       // "Refund $24.00 on order #1042"
  risk: ShopifyRisk;
  reason: string;                      // the merchant-readable reason the client gave
  details: string[];
  status: ShopifyApprovalStatus;
  createdAt: string; expiresAt: string; decidedAt: string | null;
}

export type ShopifyChangeStatus = "pending" | "completed" | "rejected" | "denied" | "ambiguous" | "restored";
export type ShopifyApprovalOutcome = "not_required" | "approved" | "denied" | "timeout" | "unavailable" | "disabled";
export interface ShopifyChangeEntry {
  resource: string;                    // gid://shopify/Product/1
  type: string;                        // Product
  label: string;
  operation: "create" | "update" | "delete" | "other";
  restorable: boolean;
  note: string | null;
}
export interface ShopifyChange {
  id: string; storeId: string; shop: string; seq: number;
  client: { kind: ShopifyClientKind; label: string };
  title: string; reason: string; risk: ShopifyRisk;
  operationName: string | null; fields: string[];
  status: ShopifyChangeStatus; approval: ShopifyApprovalOutcome;
  userErrors: Array<{ field?: string[] | null; message: string }>;
  entries: ShopifyChangeEntry[];
  restoreOf: string | null;
  createdAt: string; finishedAt: string | null;
}

// ---- external coding agents (Claude Code / Codex connect to the shop-bound MCP)
export interface AgentConnection {
  id: string; storeId: string; shop: string;
  kind: AgentKind; label: string;
  tokenPrefix: string;                 // first chars of the token, for recognising it; the token itself is shown once
  createdAt: string; lastSeenAt: string | null; lastToolName: string | null; revokedAt: string | null;
  /** lastSeenAt within AGENT_CONNECTED_WINDOW_MS and not revoked */
  connected: boolean;
}
export const AGENT_TOKEN_RE = /^tvx_sa_[A-Za-z0-9_-]{43}$/;
export const AGENT_TOKEN_PREFIX_LEN = 12;     // "tvx_sa_" + 5
export const AGENT_CONNECTED_WINDOW_MS = 90_000;
export const MAX_ACTIVE_AGENTS = 10;
export const AGENT_SEEN_THROTTLE_MS = 20_000;
export const CODING_TASK_LOST_AFTER_MS = 180_000; // claimed task with no heartbeat for this long fails as agent_lost

export type CodingTaskStatus = "queued" | "claimed" | "done" | "failed" | "cancelled";
export interface CodingTask {
  id: string; storeId: string; shop: string;
  title: string; brief: string;
  preferredKind: AgentKind | null;
  status: CodingTaskStatus;
  claimedBy: { id: string; kind: AgentKind; label: string } | null;
  progress: Array<{ at: string; text: string }>;
  result: string | null; error: string | null;
  createdAt: string; claimedAt: string | null; finishedAt: string | null;
}
export const CodingTaskCreate = z.object({
  title: z.string().trim().min(3).max(200),
  brief: z.string().trim().min(10).max(12_000),
  preferredKind: AgentKind.optional(),
}).strict();

export const AgentCreate = z.object({ kind: AgentKind, label: z.string().trim().min(1).max(60) }).strict();

export interface AgentCommands { claude_code: string; codex: string; env: string; url: string }
/** The one-time copy-paste commands. `origin` is the API origin (HERMES_API_URL). */
export function agentCommands(origin: string, token: string, serverName = "tavix-shop"): AgentCommands {
  const url = `${origin.replace(/\/$/, "")}/mcp/shopify`;
  return {
    url,
    env: `export TAVIX_SHOP_TOKEN=${token}`,
    claude_code: `claude mcp add --transport http ${serverName} ${url} --header "Authorization: Bearer ${token}"`,
    codex: `codex mcp add ${serverName} --url ${url} --bearer-token-env-var TAVIX_SHOP_TOKEN`,
  };
}

// ---- tools
/** Tools Hermes gets in chat (plugin) and the subset external agents get over MCP. */
export const SHOPIFY_TOOL_LABELS: Record<string, { label: string; icon: string; write?: boolean }> = {
  shop_context: { label: "Checking the store connection", icon: "store" },
  shopify_store_overview: { label: "Reading the store overview", icon: "layout-dashboard" },
  shopify_graphql_query: { label: "Reading store data", icon: "database" },
  shopify_graphql_mutation: { label: "Changing the store", icon: "pencil", write: true },
  shopify_bulk_query: { label: "Exporting store data", icon: "download" },
  version_history: { label: "Looking at store history", icon: "history" },
  version_show: { label: "Opening a recorded change", icon: "history" },
  version_restore: { label: "Restoring a change", icon: "undo-2", write: true },
  coding_agents_status: { label: "Checking connected coding agents", icon: "terminal" },
  coding_task_delegate: { label: "Handing a coding task to your agent", icon: "terminal", write: true },
  coding_task_status: { label: "Checking the coding task", icon: "terminal" },
  coding_task_cancel: { label: "Cancelling the coding task", icon: "terminal", write: true },
};

export type ShopifyDeepLink = { label: string; href: string };

/** "What can I ask?" launcher, shared by web and mobile. `scope` = the domain id in SHOPIFY_DOMAINS (disabled when its scope is missing). */
export interface ShopifyPromptCategory { id: string; label: string; domain: string | null; icon: string; prompts: string[] }
export const SHOPIFY_PROMPTS: ShopifyPromptCategory[] = [
  { id: "overview", label: "Today", domain: null, icon: "layout-dashboard", prompts: [
    "Give me a snapshot of my store: sales, orders to fulfill and anything that needs attention.",
    "What changed in my store this week?",
    "Run a weekly report I can send to my team.",
  ] },
  { id: "products", label: "Products", domain: "catalog", icon: "package", prompts: [
    "Find products with no description or no images and fix the descriptions.",
    "Show my 10 best sellers this month.",
    "Create a draft product from this idea and I'll review it.",
    "Run an SEO cleanup on my product titles and descriptions.",
  ] },
  { id: "orders", label: "Orders", domain: "orders", icon: "receipt", prompts: [
    "Which orders are unfulfilled and how old are they?",
    "Find orders with problems: failed payments, address issues, high risk.",
    "Walk me through refunding an order.",
  ] },
  { id: "customers", label: "Customers", domain: "customers", icon: "users", prompts: [
    "Who are my top 20 customers by lifetime spend?",
    "Find customers who haven't ordered in 90 days and draft a win-back offer.",
    "Create a segment of repeat buyers.",
  ] },
  { id: "marketing", label: "Marketing & sales", domain: "marketing", icon: "megaphone", prompts: [
    "Put a 20% weekend sale on my best sellers, with a way to undo it.",
    "Create a discount code for newsletter subscribers.",
    "Write the copy for a launch email and a homepage banner.",
  ] },
  { id: "inventory", label: "Inventory", domain: "inventory", icon: "boxes", prompts: [
    "What's low on stock and what should I reorder?",
    "Adjust stock for these SKUs after my count.",
    "Which products are out of stock but still published?",
  ] },
  { id: "analytics", label: "Analytics", domain: "analytics", icon: "chart-line", prompts: [
    "How are sales this month versus last month?",
    "Which products have the best margin?",
    "Where does my traffic and revenue come from?",
  ] },
  { id: "settings", label: "Settings & content", domain: "content", icon: "settings", prompts: [
    "Add a FAQ page and link it in the footer menu.",
    "Check my markets, currencies and shipping setup for gaps.",
    "Write a blog post draft about our newest product.",
  ] },
];

export const SHOPIFY_UNSUPPORTED = [
  "Sending Shopify Email campaigns (Vixi can write the content and set up segments, you press send in Shopify Email)",
  "Editing checkout page HTML (only checkout branding settings and Shopify Functions/extensions)",
  "Processing payments or card details",
  "Running ads on Meta, Google or TikTok",
  "Bulk mutations through staged uploads (done as batched GraphQL instead)",
] as const;

export interface ShopifyStoreStatusLine {
  shop: string; isDefault: boolean; state: ShopifyStoreState; approvalMode: ShopifyApprovalMode;
}

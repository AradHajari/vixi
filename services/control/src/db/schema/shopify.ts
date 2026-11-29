// Shopify Store Ops tables.
import { sql } from "drizzle-orm";
import {
  boolean, index, integer, jsonb, pgTable, text, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import { createdAt, ts } from "./common";
import { users } from "./core";

// ---- Shopify Store Ops (docs/SHOPIFY.md)
/** One row per connected store. `connections` (id "shopify") mirrors the default store's state for the Connections list. */
export const shopifyStores = pgTable("shopify_stores", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  shop: text("shop").notNull(),
  name: text("name"),
  state: text("state", { enum: ["connected", "needs_attention", "disconnected"] }).notNull().default("connected"),
  installKind: text("install_kind", { enum: ["oauth", "custom_app_token"] }).notNull(),
  vaultItemId: uuid("vault_item_id"),
  scopes: text("scopes").array(),
  plan: text("plan"),
  currency: text("currency"),
  approvalMode: text("approval_mode", { enum: ["all_mutations", "storefront", "full_auto"] }).notNull().default("storefront"),
  confirmHighRisk: boolean("confirm_high_risk").notNull().default(false),
  isDefault: boolean("is_default").notNull().default(false),
  lastCheckAt: ts("last_check_at"),
  lastCheckOk: boolean("last_check_ok"),
  lastCheckError: text("last_check_error"),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("shopify_stores_user_shop_uq").on(t.userId, t.shop)]);

/** A coding agent (Claude Code / Codex) connected to one store's MCP with its own revocable token. */
export const shopifyAgentConnections = pgTable("shopify_agent_connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  storeId: uuid("store_id").notNull().references(() => shopifyStores.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["claude_code", "codex"] }).notNull(),
  label: text("label").notNull(),
  tokenHash: text("token_hash").notNull(),
  tokenPrefix: text("token_prefix").notNull(),
  createdAt: createdAt(),
  lastSeenAt: ts("last_seen_at"),
  lastToolName: text("last_tool_name"),
  revokedAt: ts("revoked_at"),
}, (t) => [uniqueIndex("shopify_agent_token_uq").on(t.tokenHash), index("shopify_agent_store_idx").on(t.storeId, t.revokedAt)]);

/** Work Hermes hands to a connected coding agent. Claimed atomically (status queued → claimed). */
export const shopifyCodingTasks = pgTable("shopify_coding_tasks", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  storeId: uuid("store_id").notNull().references(() => shopifyStores.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  brief: text("brief").notNull(),
  preferredKind: text("preferred_kind", { enum: ["claude_code", "codex"] }),
  status: text("status", { enum: ["queued", "claimed", "done", "failed", "cancelled"] }).notNull().default("queued"),
  claimedBy: uuid("claimed_by").references(() => shopifyAgentConnections.id, { onDelete: "set null" }),
  progress: jsonb("progress").notNull().default(sql`'[]'::jsonb`),
  result: text("result"),
  error: text("error"),
  createdAt: createdAt(),
  claimedAt: ts("claimed_at"),
  finishedAt: ts("finished_at"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("shopify_tasks_store_idx").on(t.storeId, t.status, t.createdAt)]);

/** Pending/decided approvals for store changes (also the cards shown in every client). */
export const shopifyApprovals = pgTable("shopify_approvals", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  storeId: uuid("store_id").notNull().references(() => shopifyStores.id, { onDelete: "cascade" }),
  clientKind: text("client_kind", { enum: ["hermes", "claude_code", "codex", "user"] }).notNull(),
  clientLabel: text("client_label").notNull(),
  title: text("title").notNull(),
  risk: text("risk", { enum: ["normal", "high"] }).notNull(),
  reason: text("reason").notNull(),
  details: jsonb("details").notNull().default(sql`'[]'::jsonb`),
  status: text("status", { enum: ["pending", "approved", "denied", "expired", "cancelled"] }).notNull().default("pending"),
  createdAt: createdAt(),
  expiresAt: ts("expires_at").notNull(),
  decidedAt: ts("decided_at"),
  decidedBy: text("decided_by"),
}, (t) => [index("shopify_approvals_user_idx").on(t.userId, t.status, t.createdAt)]);

/** Audit + version history: one row per mutation attempt (and per restore), with before/after for restorable resources. */
export const shopifyChanges = pgTable("shopify_changes", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  storeId: uuid("store_id").notNull().references(() => shopifyStores.id, { onDelete: "cascade" }),
  shop: text("shop").notNull(),
  seq: integer("seq").notNull(),
  clientKind: text("client_kind", { enum: ["hermes", "claude_code", "codex", "user"] }).notNull(),
  clientLabel: text("client_label").notNull(),
  agentConnectionId: uuid("agent_connection_id"),
  title: text("title").notNull(),
  reason: text("reason").notNull(),
  risk: text("risk", { enum: ["normal", "high"] }).notNull().default("normal"),
  operationName: text("operation_name"),
  fields: text("fields").array().notNull().default(sql`'{}'::text[]`),
  docSha256: text("doc_sha256").notNull(),
  varsSha256: text("vars_sha256").notNull(),
  status: text("status", { enum: ["pending", "completed", "rejected", "denied", "ambiguous", "restored"] }).notNull().default("pending"),
  approval: text("approval", { enum: ["not_required", "approved", "denied", "timeout", "unavailable", "disabled"] }).notNull().default("not_required"),
  approvalId: uuid("approval_id"),
  requestId: text("request_id"),
  userErrors: jsonb("user_errors").notNull().default(sql`'[]'::jsonb`),
  /** [{resource,type,label,operation,restorable,note, before, after, inverse}] — before/after/inverse stay server-side. */
  entries: jsonb("entries").notNull().default(sql`'[]'::jsonb`),
  restoreOf: uuid("restore_of"),
  createdAt: createdAt(),
  finishedAt: ts("finished_at"),
}, (t) => [uniqueIndex("shopify_changes_store_seq_uq").on(t.storeId, t.seq), index("shopify_changes_user_idx").on(t.userId, t.createdAt)]);

// Audit log, node pairings, chat sessions, file links, alerts, blobs, feedback, and usage metering.
import { sql } from "drizzle-orm";
import {
  bigint, bigserial, boolean, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import { createdAt, ts } from "./common";
import { devices, users } from "./core";

export const audit = pgTable("audit", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: uuid("user_id"),
  actor: text("actor").notNull(),
  action: text("action").notNull(),
  target: text("target"),
  meta: jsonb("meta"),
  at: createdAt(),
  orgId: uuid("org_id"),
  /** The person an agent acted for (delegation), when any. */
  onBehalfOf: uuid("on_behalf_of"),
  evidenceRef: text("evidence_ref"),
}, (t) => [index("audit_user_idx").on(t.userId, t.at), index("audit_org_idx").on(t.orgId, t.at)]);

export const nodePairings = pgTable("node_pairings", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  os: text("os").notNull(),
  publicKey: text("public_key").notNull(),
  state: text("state", { enum: ["pending", "approved", "delivered", "expired"] }).notNull().default("pending"),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  deviceId: uuid("device_id").references(() => devices.id, { onDelete: "cascade" }),
  /** Who asked for the code (pair/start): IP and a coarse "Chrome on macOS", shown on the approve screen. */
  requesterIp: text("requester_ip"),
  requesterAgent: text("requester_agent"),
  expiresAt: ts("expires_at").notNull(),
  createdAt: createdAt(),
}, (t) => [index("node_pairings_code_idx").on(t.code)]);

/**
 * Account-level chat session index (cross-device sessions, docs/handoffs/cross-device-contract.md). The instance sidecar
 * reports each session's title, origin and run state; every device lists the same rows, even while the instance sleeps.
 * The transcript itself stays on the instance.
 */
export const chatSessions = pgTable("chat_sessions", {
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  id: text("id").notNull(),
  title: text("title"),
  originKind: text("origin_kind", { enum: ["cloud", "node"] }).notNull().default("cloud"),
  originDeviceId: uuid("origin_device_id"),
  originName: text("origin_name").notNull().default("Vixi cloud"),
  originOs: text("origin_os"),
  runState: text("run_state").notNull().default("idle"),
  runId: text("run_id"),
  lastSeq: bigint("last_seq", { mode: "number" }).notNull().default(0),
  lastActive: ts("last_active").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  /** The devices the chat uses as the instance reports them (devices-live contract B); GIN-indexed `device_ids` = every one ever connected. */
  devices: jsonb("devices").$type<ChatSessionDevice[]>().notNull().default([]),
  deviceIds: text("device_ids").array().notNull().default(sql`'{}'`),
}, (t) => [primaryKey({ columns: [t.userId, t.id] }), index("chat_sessions_user_active_idx").on(t.userId, t.lastActive)]);
export interface ChatSessionDevice { deviceId: string; state: "connected" | "disconnected"; isDefault: boolean; lastUsedAt: number | null }

/**
 * Public file links (docs/FILES.md §6). Control decides whether a token is live; the bytes stay on the owner's instance.
 * Only `sha256(token)` is stored: the token itself is recomputed from the row id (services/file-links.ts).
 * name/size/mime/kind are a copy of the file's metadata so the public page renders without waking the instance.
 */
export const fileLinks = pgTable("file_links", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  fileId: text("file_id").notNull(),
  tokenHash: text("token_hash").notNull(),
  name: text("name").notNull(),
  size: bigint("size", { mode: "number" }).notNull().default(0),
  mime: text("mime").notNull(),
  kind: text("kind").notNull(),
  hasThumb: boolean("has_thumb").notNull().default(false),
  createdBy: text("created_by", { enum: ["user", "agent"] }).notNull(),
  sessionId: text("session_id"),
  expiresAt: ts("expires_at").notNull(),
  revokedAt: ts("revoked_at"),
  revokeReason: text("revoke_reason", { enum: ["user", "agent", "file_deleted", "expired"] }),
  opens: integer("opens").notNull().default(0),
  lastOpenedAt: ts("last_opened_at"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("file_links_token_uq").on(t.tokenHash), index("file_links_user_file_idx").on(t.userId, t.fileId), index("file_links_expires_idx").on(t.expiresAt)]);

export const alerts = pgTable("alerts", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind").notNull(),
  severity: text("severity", { enum: ["info", "warning", "critical"] }).notNull().default("warning"),
  message: text("message").notNull(),
  userId: uuid("user_id"),
  meta: jsonb("meta"),
  createdAt: createdAt(),
  resolvedAt: ts("resolved_at"),
}, (t) => [index("alerts_created_idx").on(t.createdAt), index("alerts_kind_idx").on(t.kind, t.createdAt)]);

// ------------------------------------------------------------------ Shared blob store (0021_blobs, docs/runbooks/blobs.md)
/** Owned uploads in the control blob store (services/blob-rows.ts). Shape matches education's former 0042 table. */
export const blobs = pgTable("blobs", {
  key: text("key").primaryKey(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  mime: text("mime").notNull(),
  bytes: integer("bytes").notNull(),
  sha256: text("sha256").notNull(),
  width: integer("width"),
  height: integer("height"),
  createdAt: createdAt(),
  deletedAt: ts("deleted_at"),
}, (t) => [index("blobs_owner_idx").on(t.ownerId)]);

// ------------------------------------------------------------------ Problem reports (0051_feedback, POST /v1/feedback)
/** `key` = `<userId|anon>:<client id>` so a retried report (Idempotency-Key = id) stores once. Screenshot lives in the blob store (`feedback/…`, 30-day lifecycle). */
export const feedback = pgTable("feedback", {
  key: text("key").primaryKey(),
  id: text("id").notNull(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind").notNull().default("problem"),
  messageId: text("message_id"),
  note: text("note").notNull(),
  env: jsonb("env").$type<Record<string, unknown>>().notNull(),
  screenshotKey: text("screenshot_key"),
  createdAt: createdAt(),
}, (t) => [index("feedback_created_idx").on(t.createdAt)]);

/** Settings → Usage (0072): one row per metered charge (docs/BILLING.md "Usage and cost"); costs in USD micros. */
export const usageEvents = pgTable("usage_events", {
  id: text("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  occurredAt: ts("occurred_at").notNull(),
  /** As known when written: chat (any model call; refined to helpers/automations when read), images, files, … */
  category: text("category").notNull(),
  /** smart | fast | image | embed | other (the friendly tier, never a model id). */
  tier: text("tier").notNull().default("other"),
  sessionId: text("session_id"),
  requests: integer("requests").notNull().default(1),
  inputTokens: bigint("input_tokens", { mode: "number" }).notNull().default(0),
  outputTokens: bigint("output_tokens", { mode: "number" }).notNull().default(0),
  cacheReadTokens: bigint("cache_read_tokens", { mode: "number" }).notNull().default(0),
  cacheWriteTokens: bigint("cache_write_tokens", { mode: "number" }).notNull().default(0),
  /** Images generated, minutes, calls… (category-specific count; 0 for token-priced rows). */
  units: integer("units").notNull().default(0),
  costMicros: bigint("cost_micros", { mode: "number" }).notNull().default(0),
  source: text("source").notNull().default("litellm"),
  createdAt: createdAt(),
}, (t) => [index("usage_events_user_time_idx").on(t.userId, t.occurredAt), index("usage_events_occurred_idx").on(t.occurredAt)]);

/** Sessions that aren't ordinary chats, reported by the instance (a swarm helper's child session) (0072). */
export const usageSessions = pgTable("usage_sessions", {
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  sessionId: text("session_id").notNull(),
  kind: text("kind").notNull(),
  parentSessionId: text("parent_session_id"),
  runId: text("run_id"),
  label: text("label"),
  createdAt: createdAt(),
}, (t) => [primaryKey({ name: "usage_sessions_pk", columns: [t.userId, t.sessionId] }), index("usage_sessions_created_idx").on(t.createdAt)]);

/** How far the usage copy from each source got (0072). */
export const usageSync = pgTable("usage_sync", {
  source: text("source").primaryKey(),
  cursor: ts("cursor").notNull(),
  syncedAt: ts("synced_at").notNull().defaultNow(),
});

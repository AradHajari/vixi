// Core account, device, instance, vault, connection, and settings tables.
import type { LlmProvider } from "@hermes/protocol";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn, bigint, bigserial, boolean, check, index, integer, jsonb, pgTable, text, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import { orgs } from "./orgs";
import { createdAt, ts } from "./common";

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  passwordHash: text("password_hash"),
  role: text("role", { enum: ["user", "admin"] }).notNull().default("user"),
  /** Vixi AI for Work: 'agent' = an AI teammate principal (never signs in, never uses a seat). */
  kind: text("kind", { enum: ["person", "agent"] }).notNull().default("person"),
  /** v1: a person belongs to at most one org. */
  orgId: uuid("org_id").references((): AnyPgColumn => orgs.id, { onDelete: "set null" }),
  /** Set when the person proved they own the address (emailed code, Google, SSO). Password sign-ups start unverified: no org auto-join or invite acceptance until then. */
  emailVerifiedAt: ts("email_verified_at"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("users_email_uq").on(t.email), index("users_org_idx").on(t.orgId)]);

export const devices = pgTable("devices", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  platform: text("platform", { enum: ["ios", "android", "web", "desktop", "node", "browser"] }).notNull(),
  /** Pairing os for nodes (`macos`, `linux`, `windows`) and browsers (`chrome`, `safari`…), set at approve time; null for apps. */
  os: text("os"),
  publicKey: text("public_key").notNull(),
  createdAt: createdAt(),
  lastSeenAt: ts("last_seen_at"),
  revokedAt: ts("revoked_at"),
  revokedReason: text("revoked_reason"),
  /** Mobile biometric-bound payment key (Ed25519, base64url); the only device key accepted for payment approvals. */
  paymentPublicKey: text("payment_public_key"),
  paymentKeyAt: ts("payment_key_at"),
  /** Last real sign-in on this device (emailed code, password, passkey, Google, SSO). Null for devices that never signed in:
   *  paired computers and browsers, platform-held runtime devices. The "recent sign-in" step-up reads this, never createdAt. */
  authenticatedAt: ts("authenticated_at"),
  /** Paired computers only: the last `POST /v1/runner/facts` body (services/placement.ts RunnerFacts) and when it came.
   *  Null = a node that never reported facts (old desktop): first come, `runner_other`, as before. */
  runnerFacts: jsonb("runner_facts").$type<Record<string, unknown> | null>(),
  runnerFactsAt: ts("runner_facts_at"),
}, (t) => [
  index("devices_user_idx").on(t.userId),
  index("devices_user_active_idx").on(t.userId).where(sql`${t.revokedAt} is null`),
]);

/** Rotating refresh tokens (device tokens). Only sha256 hashes are stored. A token unused for 90 days is dead (the live
 *  token's createdAt is the last refresh, since every use rotates it); routes/auth.ts enforces and purges. */
export const refreshTokens = pgTable("refresh_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  deviceId: uuid("device_id").notNull().references(() => devices.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  createdAt: createdAt(),
  rotatedAt: ts("rotated_at"),
  revokedAt: ts("revoked_at"),
}, (t) => [uniqueIndex("refresh_tokens_hash_uq").on(t.tokenHash), index("refresh_tokens_device_idx").on(t.deviceId)]);

export const magicCodes = pgTable("magic_codes", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull(),
  codeHash: text("code_hash").notNull(),
  attempts: integer("attempts").notNull().default(0),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
  /** Keyed hash of the IP that asked for the code ('' = unknown): the send limit is per address + requester. Never the IP itself. */
  ipHash: text("ip_hash"),
  createdAt: createdAt(),
}, (t) => [index("magic_codes_email_idx").on(t.email)]);

export const instances = pgTable("instances", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  status: text("status", { enum: ["provisioning", "running", "waking", "draining", "asleep", "error"] }).notNull().default("provisioning"),
  serviceName: text("service_name").notNull(),
  volumeName: text("volume_name").notNull(),
  image: text("image"),
  node: text("node"),
  tokenHash: text("token_hash"),
  lastActiveAt: ts("last_active_at"),
  lastForegroundAt: ts("last_foreground_at"),
  wokeAt: ts("woke_at"),
  /** The wake actor of the current awake window ("device:…", "system:scheduler", ...); null before 0084. */
  wokeBy: text("woke_by"),
  statusChangedAt: ts("status_changed_at").notNull().defaultNow(),
  wakeRequestedAt: ts("wake_requested_at"),
  drainStartedAt: ts("drain_started_at"),
  /** Why the last sleep happened ("user", "org kill switch", "restart", "stale", ...): a turn cut off by a sleep the
   *  person or their org forced is not resumed on the next wake (HERMES_RESUME_INTERRUPTED, orchestrator env()). */
  lastSleepReason: text("last_sleep_reason"),
  lastSnapshot: jsonb("last_snapshot"),
  lastSnapshotAt: ts("last_snapshot_at"),
  nextCronFireAt: ts("next_cron_fire_at"),
  error: text("error"),
  /** In line for a wake/first start because the worker is full (services/capacity.ts); null = not waiting. */
  queuedAt: ts("queued_at"),
  /** Last time anyone asked about this queued wake (wake/poll/foreground); entries quiet for CAPACITY_QUEUE_FORGET_MS are dropped. */
  queueSeenAt: ts("queue_seen_at"),
  /** On-device runner (services/runner.ts, docs/perf/on-device-offload.md): who runs the agent now. `device` = the paired
   *  computer `runnerDeviceId` holds the tunnel with `runnerTokenHash`; the container stays asleep. Fenced by `runnerGen`. */
  runnerKind: text("runner_kind", { enum: ["cloud", "device"] }).notNull().default("cloud"),
  runnerDeviceId: uuid("runner_device_id"),
  runnerGen: integer("runner_gen").notNull().default(0),
  runnerTokenHash: text("runner_token_hash"),
  runnerOnline: boolean("runner_online").notNull().default(false),
  runnerSeenAt: ts("runner_seen_at"),
  /** Newest state checkpoint (blob key, sha256, the gen that wrote it, by whom); `pending` = written by the device and not
   *  yet imported by the container (its next wake imports it). */
  runnerCkptKey: text("runner_ckpt_key"),
  runnerCkptSha: text("runner_ckpt_sha"),
  runnerCkptGen: integer("runner_ckpt_gen"),
  runnerCkptBy: text("runner_ckpt_by"),
  runnerCkptAt: ts("runner_ckpt_at"),
  runnerCkptPending: boolean("runner_ckpt_pending").notNull().default(false),
  /** Device id the placement wants as primary while another computer still holds the lease (409 runner_handoff); the
   *  holder sees it in heartbeat/facts replies and releases with reason `handoff` when idle. */
  runnerHandoffTo: text("runner_handoff_to"),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("instances_user_uq").on(t.userId),
  uniqueIndex("instances_token_uq").on(t.tokenHash),
  uniqueIndex("instances_runner_token_uq").on(t.runnerTokenHash),
  index("instances_status_idx").on(t.status),
  index("instances_queue_idx").on(t.queuedAt).where(sql`${t.queuedAt} is not null`),
]);

/** Raw activity snapshots (B4) kept for debugging; pruned by the reaper after 7 days. */
export const activity = pgTable("activity", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  instanceId: uuid("instance_id").notNull().references(() => instances.id, { onDelete: "cascade" }),
  at: ts("at").notNull(),
  snapshot: jsonb("snapshot").notNull(),
  receivedAt: createdAt(),
}, (t) => [index("activity_instance_idx").on(t.instanceId, t.at), index("activity_created_idx").on(t.receivedAt)]);

/** Per-user data keys, wrapped with VAULT_MASTER_KEY (AES-256-GCM). */
export const vaultKeys = pgTable("vault_keys", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  wrappedKey: text("wrapped_key").notNull(),
  createdAt: createdAt(),
});

export const vaultItems = pgTable("vault_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  service: text("service").notNull(),
  name: text("name").notNull(),
  /** Site the login was saved for (https://host); null for items without one (API keys, older items). */
  origin: text("origin"),
  /** `user` items are visible to the user and the instance; `system` items (e.g. the LiteLLM key) are not. */
  kind: text("kind", { enum: ["user", "system"] }).notNull().default("user"),
  ciphertext: text("ciphertext").notNull(),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  lastUsedAt: ts("last_used_at"),
}, (t) => [index("vault_items_user_idx").on(t.userId)]);

export const credentialRequests = pgTable("credential_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  service: text("service").notNull(),
  fields: jsonb("fields").notNull(),
  reason: text("reason").notNull(),
  scope: text("scope").notNull(),
  origin: text("origin"),
  status: text("status", { enum: ["pending", "fulfilled", "declined", "expired", "cancelled", "social"] }).notNull().default("pending"),
  /** Status `social` only (QA-160): which "Continue with <provider>" the user chose instead of a password. */
  provider: text("provider"),
  secretRef: uuid("secret_ref"),
  createdBy: text("created_by").notNull(),
  createdAt: createdAt(),
  expiresAt: ts("expires_at").notNull(),
  resolvedAt: ts("resolved_at"),
}, (t) => [index("credential_requests_user_idx").on(t.userId, t.status)]);

/** Services the user asked for a connector for (connector hub). One row per (user, service); admin counts. */
export const connectorRequests = pgTable("connector_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  service: text("service").notNull(),
  url: text("url"),
  reason: text("reason").notNull(),
  status: text("status", { enum: ["requested", "planned", "available", "declined"] }).notNull().default("requested"),
  createdBy: text("created_by").notNull(),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("connector_requests_user_service_idx").on(t.userId, t.service), index("connector_requests_service_idx").on(t.service)]);

export const connections = pgTable("connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  connectionId: text("connection_id").notNull(),
  /** "connecting" is client-local (an open connect dialog) and never stored. */
  state: text("state", { enum: ["not_connected", "connected", "needs_attention"] }).notNull(),
  account: text("account"),
  vaultItemId: uuid("vault_item_id"),
  /** OAuth scopes the provider granted (normalized); null = not recorded yet, ["?"] = provider did not say. */
  scopes: text("scopes").array(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("connections_user_conn_uq").on(t.userId, t.connectionId), index("connections_conn_account_idx").on(t.connectionId, t.account)]);

/** In-progress connection/sign-in flows: OAuth (PKCE), device code, paste token, secret. */
export const connectionFlows = pgTable("connection_flows", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  connectionId: text("connection_id").notNull(),
  kind: text("kind").notNull(),
  state: text("state", { enum: ["pending", "claiming", "complete", "failed", "cancelled", "expired"] }).notNull().default("pending"),
  oauthState: text("oauth_state"),
  data: jsonb("data").notNull().default(sql`'{}'::jsonb`),
  error: text("error"),
  expiresAt: ts("expires_at").notNull(),
  lastPolledAt: ts("last_polled_at"),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("connection_flows_state_uq").on(t.oauthState),
  index("connection_flows_pending_exp_idx").on(t.expiresAt).where(sql`${t.state} = 'pending'`),
]);

/** Telegram bots Vixi created for users through the manager bot (Managed Bots): bot → Vixi user + its Telegram owner. */
export const telegramBots = pgTable("telegram_bots", {
  botId: bigint("bot_id", { mode: "number" }).primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  ownerTgId: bigint("owner_tg_id", { mode: "number" }).notNull(),
  createdAt: createdAt(),
}, (t) => [index("telegram_bots_user_idx").on(t.userId)]);

export const settings = pgTable("settings", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  data: jsonb("data").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** Self-hosted servers only (services/self-hosted.ts): one row, written by the first-run setup. */
export const selfHostedServer = pgTable("self_hosted", {
  id: integer("id").primaryKey().default(1),
  /** Cascade: the owner can only be deleted as the last account (account-deletion.ts), and then setup runs again. */
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  registrationMode: text("registration_mode", { enum: ["single-user", "invite-only", "open"] }).notNull(),
  /** Per provider: the API key sealed with a key derived from VAULT_MASTER_KEY, and the plain address / model. */
  llm: jsonb("llm").$type<Partial<Record<LlmProvider, { sealed?: string; baseUrl?: string; model?: string }>>>().notNull().default({}),
  /** The provider saved last, which answers chat; null = the first one configured through env. */
  chatProvider: text("chat_provider").$type<LlmProvider>(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [check("self_hosted_id_check", sql`${t.id} = 1`)]);

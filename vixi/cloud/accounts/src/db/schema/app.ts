import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organization, user } from "./auth";

export const instanceStatus = pgEnum("instance_status", [
  "provisioning",
  "running",
  "sleeping",
  "error",
  "deleting",
]);

/**
 * One agent container per user. The row outlives the user during deletion (no FK) so the
 * provisioner can still find the container, volume and model key it must remove.
 */
export const instance = pgTable(
  "instance",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    slug: text("slug").notNull(),
    status: instanceStatus("status").notNull().default("provisioning"),
    plan: text("plan").notNull().default("free"),
    keepAwake: boolean("keep_awake").notNull().default(false),
    containerName: text("container_name").notNull(),
    volumeName: text("volume_name").notNull(),
    /** SHA-256 (hex) of the instance token the agent uses to call the Vixi API. */
    instanceTokenHash: text("instance_token_hash"),
    /** The same token, encrypted, so a recreated container gets the token it already had. */
    instanceTokenEncrypted: text("instance_token_encrypted"),
    image: text("image"),
    lastError: text("last_error"),
    lastBackupAt: timestamp("last_backup_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("instance_user_id_uq").on(t.userId),
    uniqueIndex("instance_slug_uq").on(t.slug),
    uniqueIndex("instance_token_hash_uq").on(t.instanceTokenHash),
  ],
);

/**
 * One LiteLLM virtual key per user, shared by their cloud agent and a local desktop agent
 * (`/api/me/model-access`). Budget and models follow the plan. No FK: account deletion revokes the
 * key at LiteLLM first (the provisioner's teardown), then removes the row.
 */
export const modelKey = pgTable("model_key", {
  userId: text("user_id").primaryKey(),
  alias: text("alias").notNull().unique(),
  /** The key, AES-256-GCM sealed with VIXI_ENCRYPTION_KEY (AAD: user id). */
  keyEncrypted: text("key_encrypted").notNull(),
  /** The plan, allowance and models the key was last configured for (see keySignature). */
  signature: text("signature").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  rotatedAt: timestamp("rotated_at", { withTimezone: true }),
});

export const billingCustomer = pgTable("billing_customer", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  stripeCustomerId: text("stripe_customer_id").notNull().unique(),
  /** Set once the account has started a trial; one trial per account. */
  trialUsedAt: timestamp("trial_used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One row per Stripe subscription, kept after it ends. Written only from Stripe's own state. */
export const subscription = pgTable(
  "subscription",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    stripeCustomerId: text("stripe_customer_id").notNull(),
    plan: text("plan").notNull(),
    interval: text("interval").notNull(),
    status: text("status").notNull(),
    priceId: text("price_id").notNull(),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    trialEnd: timestamp("trial_end", { withTimezone: true }),
    /** Stripe's `created` of the event we last applied; older snapshots are ignored. */
    stripeEventCreated: integer("stripe_event_created").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index("subscription_user_idx").on(t.userId)],
);

/** Webhook dedupe: an event id is processed at most once. */
export const stripeEvent = pgTable("stripe_event", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The stable id a user's store purchases carry: StoreKit's `appAccountToken` and Play's
 * `obfuscatedAccountId`. Created on first use and never changed.
 */
export const storeAccount = pgTable("store_account", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  accountToken: uuid("account_token").notNull().unique().defaultRandom(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One row per App Store subscription (keyed by its original transaction id) or Google Play
 * purchase token, kept after it ends. Written only from verified store state (src/lib/store).
 * `status` uses Stripe's words for the entitled states (active, trialing, past_due) so
 * ENTITLED_STATUSES applies; entitlement also ends at `expires_at` even if a notification is lost.
 */
export const storeSubscription = pgTable(
  "store_subscription",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    store: text("store").$type<"apple" | "google">().notNull(),
    /** Apple: originalTransactionId. Google: the purchase token (needed to re-query the Play API). */
    storeId: text("store_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    productId: text("product_id").notNull(),
    plan: text("plan").notNull(),
    interval: text("interval").notNull(),
    status: text("status").notNull(),
    /** When the entitlement ends: the period end, or the grace period end while `past_due`. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    autoRenew: boolean("auto_renew").notNull().default(false),
    /** "Production" or "Sandbox" (App Store sandbox and TestFlight, Play test purchases). */
    environment: text("environment").notNull(),
    /** Apple: the latest transaction id applied. Google: the latest order id. */
    latestTransactionId: text("latest_transaction_id"),
    /** Apple: purchase date of the latest transaction applied (older transactions are ignored). */
    purchasedAt: timestamp("purchased_at", { withTimezone: true }),
    /** Time (ms) of the snapshot last applied: Apple's signedDate, or when the Play API was read. */
    stateAt: bigint("state_at", { mode: "number" }).notNull().default(0),
    /** Google: the purchase token that replaced this one (upgrade, downgrade or resubscribe). */
    supersededBy: text("superseded_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("store_subscription_store_id_uq").on(t.store, t.storeId),
    index("store_subscription_user_idx").on(t.userId),
  ],
);

/** Store notification dedupe: Apple's notificationUUID or the Pub/Sub messageId, processed once. */
export const storeNotification = pgTable(
  "store_notification",
  {
    store: text("store").notNull(),
    id: text("id").notNull(),
    type: text("type").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.store, t.id] })],
);

export const pushPlatform =pgEnum("push_platform", ["ios", "android", "web"]);

export const pushDevice = pgTable(
  "push_device",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    platform: pushPlatform("platform").notNull(),
    token: text("token").notNull(),
    deviceName: text("device_name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("push_device_user_token_uq").on(t.userId, t.token)],
);

/** Outbox of notifications for the owner's devices; a sender drains it. */
export const pushMessage = pgTable(
  "push_message",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull(),
    url: text("url"),
    category: text("category"),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  },
  (t) => [index("push_message_pending_idx").on(t.status, t.createdAt)],
);

/**
 * Security-relevant events. `userId` is who acted (null for the system); `orgId` is set for events
 * an organization's admins may read (their members' sign-ins, member changes, policy, SSO, team
 * skills and agent admin actions). No FKs: the trail outlives the user and the organization.
 */
export const auditEvent = pgTable(
  "audit_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id"),
    orgId: text("org_id"),
    action: text("action").notNull(),
    data: jsonb("data")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_event_user_idx").on(t.userId, t.createdAt), index("audit_event_org_idx").on(t.orgId, t.createdAt)],
);

/**
 * One-time links that give a browser (the mobile app's WebView) a session for the user whose
 * access token asked for it (`POST /api/me/web-session`). Only a hash of the code is stored; a code
 * lives 60 seconds and is consumed at most once (`used_at` set atomically).
 */
export const webSessionCode = pgTable(
  "web_session_code",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** SHA-256 (base64url) of the code. */
    codeHash: text("code_hash").notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    next: text("next").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("web_session_code_expires_idx").on(t.expiresAt)],
);

/**
 * An organization's policy for its members' cloud agents and the revision of its team skills.
 * Policy maps onto upstream settings, pinned through the agent's managed scope
 * (`/etc/hermes/config.yaml`); `allowedModels` also limits the members' model key at LiteLLM.
 */
export const orgSettings = pgTable("org_settings", {
  orgId: text("org_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  /** Model aliases members may use; empty means every model their plan has. */
  allowedModels: text("allowed_models").array().notNull().default(sql`'{}'::text[]`),
  /** The least strict approval mode members may run: "" (any), "smart" or "manual". */
  approvalFloor: text("approval_floor").notNull().default(""),
  /** Upstream toolsets turned off for every member (`agent.disabled_toolsets`). */
  disabledToolsets: text("disabled_toolsets").array().notNull().default(sql`'{}'::text[]`),
  /** Bumped on every team skill change; the provisioner writes the shared volume when it moves. */
  knowledgeRevision: integer("knowledge_revision").notNull().default(0),
  /** The revision last written to the shared volume (provisioner). */
  knowledgeAppliedRevision: integer("knowledge_applied_revision").notNull().default(-1),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/** Team skills: upstream SKILL.md documents shared read-only with every member's agent. */
export const teamSkill = pgTable(
  "team_skill",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Directory name and skill name: lowercase letters, digits and dashes. */
    name: text("name").notNull(),
    description: text("description").notNull(),
    body: text("body").notNull(),
    updatedBy: text("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [uniqueIndex("team_skill_org_name_uq").on(t.orgId, t.name)],
);

/** The organization's Stripe customer (Team plan), created once. */
export const orgBillingCustomer = pgTable("org_billing_customer", {
  orgId: text("org_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  stripeCustomerId: text("stripe_customer_id").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One row per Team subscription (seat-based: quantity = members), written only from Stripe's
 * state. No FK on the organization: the row is kept after the organization is deleted.
 */
export const orgSubscription = pgTable(
  "org_subscription",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull(),
    stripeCustomerId: text("stripe_customer_id").notNull(),
    /** The subscription item that carries the seat quantity. */
    itemId: text("item_id").notNull(),
    interval: text("interval").notNull(),
    status: text("status").notNull(),
    priceId: text("price_id").notNull(),
    seats: integer("seats").notNull(),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    stripeEventCreated: integer("stripe_event_created").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index("org_subscription_org_idx").on(t.orgId)],
);

export const shareKind = pgEnum("share_kind", ["chat", "file"]);

/**
 * Public share links (`https://app.tavix.dev/s/<token>`): a chat snapshot or a file, uploaded by the
 * owner's agent. The bytes live in object storage under `storage_key` (src/lib/share-store.ts); the
 * row says who, what, until when and whether it was revoked. The token is HMAC(secret, id), so only
 * its SHA-256 is stored and the owner can still copy the URL later (src/lib/shares.ts).
 */
export const shareLink = pgTable(
  "share_link",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: shareKind("kind").notNull(),
    /** SHA-256 (hex) of the public token. */
    tokenHash: text("token_hash").notNull().unique(),
    title: text("title").notNull(),
    /** Object key of the snapshot (JSON) or the file's bytes; null once revoked and removed. */
    storageKey: text("storage_key"),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    /** The agent session the share came from ("links of this chat"); never shown publicly. */
    sessionId: text("session_id"),
    /** Who uploaded it: "desktop" (an access token) or "cloud" (an instance token). */
    source: text("source").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    opens: integer("opens").notNull().default(0),
    lastOpenedAt: timestamp("last_opened_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("share_link_user_idx").on(t.userId, t.createdAt)],
);

/**
 * Hosted app connections (the connector broker, src/lib/connectors): one row per account a user
 * connected to an app such as Gmail or GitHub. The row id is the `connectionId` the agent sees. The
 * provider's tokens are AES-256-GCM sealed with VIXI_ENCRYPTION_KEY (AAD: the row id), so a sealed
 * value cannot be moved to another row. Status uses the agent's six-state vocabulary:
 * pending, active, failed, expired, revoked, inactive.
 */
export const connectorAccount = pgTable(
  "connector_account",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Connector slug, e.g. `gmail`. */
    connector: text("connector").notNull(),
    /** OAuth app the grant comes from, e.g. `google`. */
    provider: text("provider").notNull(),
    status: text("status").notNull().default("pending"),
    statusReason: text("status_reason"),
    /** What the provider calls the account (an email address or login); the app's name until known. */
    label: text("label").notNull(),
    /** The user's own name for the account; unique per user and connector among accounts in use. */
    alias: text("alias"),
    /** Retired by a newer connection of the same provider account; kept for the record, never used. */
    disabled: boolean("disabled").notNull().default(false),
    /** The provider's stable id for the account (Google `sub`, GitHub user id, ...). */
    providerAccountId: text("provider_account_id"),
    scopes: jsonb("scopes").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Sealed JSON `{ accessToken, refreshToken?, expiresAt?, tokenType? }`. Null until connected. */
    tokensEncrypted: text("tokens_encrypted"),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index("connector_account_user_idx").on(t.userId, t.connector),
    uniqueIndex("connector_account_alias_uq")
      .on(t.userId, t.connector, t.alias)
      .where(sql`${t.alias} is not null and ${t.disabled} = false`),
  ],
);

/**
 * One browser authorization in flight for a connector account: the `state` the provider echoes back
 * (only its hash is stored), the PKCE verifier (sealed), and where the browser goes when it is done.
 * A link lives 15 minutes and is consumed at most once.
 */
export const connectorAuthRequest = pgTable(
  "connector_auth_request",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** SHA-256 (hex) of the state value. */
    stateHash: text("state_hash").notNull().unique(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => connectorAccount.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    codeVerifierEncrypted: text("code_verifier_encrypted").notNull(),
    returnTo: text("return_to"),
    op: text("op"),
    initiator: text("initiator"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("connector_auth_request_connection_idx").on(t.connectionId)],
);

/** The user's own connector rules (the policy's `member` layer): which apps and tools the agent may use. */
export const connectorPolicy = pgTable("connector_policy", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  body: jsonb("body").$type<Record<string, unknown>>().notNull(),
  revision: text("revision").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Telegram "Create with QR" pairings (src/lib/telegram-pairing.ts). A pairing lives ten minutes. The
 * new bot's token is never stored: the poll that first sees the bot created fetches it from Telegram
 * and hands it to the caller (the user's own agent), once. Rows are deleted a day after they end.
 */
export const telegramPairing = pgTable(
  "telegram_pairing",
  {
    /** Public pairing id (also inside the suggested bot username). */
    id: text("id").primaryKey(),
    /** SHA-256 (base64url) of the poll token, the bearer credential of the client that started it. */
    pollTokenHash: text("poll_token_hash").notNull(),
    /** Lowercase; Telegram's managed-bot update is matched on it. */
    suggestedUsername: text("suggested_username").notNull().unique(),
    botName: text("bot_name").notNull(),
    /** waiting → created (Telegram reported the bot) → claimed (token handed over). */
    status: text("status").notNull().default("waiting"),
    /** The managed bot's Telegram user id, needed for getManagedBotToken. */
    botUserId: text("bot_user_id"),
    botUsername: text("bot_username"),
    /** Telegram user id of the person who created the bot (the agent's allowed user). */
    ownerTelegramId: text("owner_telegram_id"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("telegram_pairing_expires_idx").on(t.expiresAt)],
);

/**
 * Diagnostics bundles users send from the app or `vixi debug share --vixi` (src/lib/diagnostics.ts).
 * The bundle is in object storage under `objectKey`; only Vixi staff read it (admin console). Kept
 * 30 days, then the row and the object are deleted.
 */
export const diagnosticReport = pgTable(
  "diagnostic_report",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** "agent" (a cloud agent, instance token) or "app" (a signed-in desktop or CLI, OAuth token). */
    source: text("source").notNull(),
    instanceId: uuid("instance_id"),
    /** pending (upload URL issued) → uploaded. */
    status: text("status").notNull().default("pending"),
    objectKey: text("object_key").notNull(),
    contentType: text("content_type").notNull(),
    /** The size the client announced; the upload must match it. */
    sizeBytes: integer("size_bytes").notNull(),
    /** SHA-256 (base64url) of the one-time upload token in the upload URL; cleared once used. */
    uploadTokenHash: text("upload_token_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("diagnostic_report_created_idx").on(t.createdAt),
    index("diagnostic_report_user_idx").on(t.userId, t.createdAt),
  ],
);

/**
 * Opt-in usage stats (`POST /v1/telemetry`, upstream's shared-metrics contract), stored only as daily
 * totals per metric and dimension set: no install id, account or address is kept.
 */
export const telemetryDaily = pgTable(
  "telemetry_daily",
  {
    /** UTC day of the package's period end, YYYY-MM-DD. */
    day: text("day").notNull(),
    metric: text("metric").notNull(),
    /** Canonical JSON of the dimensions (sorted keys): the row's identity. */
    dimensionsKey: text("dimensions_key").notNull(),
    dimensions: jsonb("dimensions").$type<Record<string, string>>().notNull(),
    total: bigint("total", { mode: "number" }).notNull().default(0),
    /** How many packages contributed. */
    packages: integer("packages").notNull().default(0),
  },
  (t) => [uniqueIndex("telemetry_daily_uq").on(t.day, t.metric, t.dimensionsKey)],
);

/** Package ids seen in the last 30 days, so a resent package is not counted twice. */
export const telemetryPackage = pgTable(
  "telemetry_package",
  {
    packageId: uuid("package_id").primaryKey(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("telemetry_package_received_idx").on(t.receivedAt)],
);

/**
 * Phone approvals (vixi/CONTRACT.md "Phone approvals"): an agent (the user's cloud instance, or a
 * desktop-local agent signed in to the same account) asks its owner to approve a step or answer a
 * question; the phone answers from the notification or the app, and the agent long-polls for the
 * decision. The agent's own approval policy (manual / smart / off) decides whether it asks at all;
 * this table only carries the question and the answer.
 */
export const approvalRequest = pgTable(
  "approval_request",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** `cloud` (instance token) or `desktop` (the user's desktop bearer plus an agent id). */
    agentKind: text("agent_kind").notNull(),
    /** The instance id, or the desktop agent's own id. Decisions are only handed to this agent. */
    agentRef: text("agent_ref").notNull(),
    agentLabel: text("agent_label").notNull(),
    /** The agent's own id for the request; (user, agent, request id) is unique, so a retry is idempotent. */
    requestId: text("request_id").notNull(),
    /** `approval` or `question`. */
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    /** The redacted command or question, as the agent showed it. */
    body: text("body").notNull(),
    detail: text("detail"),
    choices: jsonb("choices").$type<string[]>(),
    /** `normal` may be approved from the notification; `high` only in the app (hold, then biometrics). */
    risk: text("risk").notNull().default("normal"),
    /** The body is the whole command; when the agent had to cut it, only the app may approve it. */
    complete: boolean("complete").notNull().default(true),
    url: text("url"),
    /** pending → approved | denied | answered (by the phone) | expired | settled (answered on the agent). */
    status: text("status").notNull().default("pending"),
    /** `once` or `deny` for approvals (upstream's choice names); `reply` for an answered question. */
    choice: text("choice"),
    replyText: text("reply_text"),
    decidedVia: text("decided_via"),
    decidedDeviceId: uuid("decided_device_id"),
    /** When the agent took the decision off the queue, and what it reported back. */
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    outcome: text("outcome"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("approval_request_agent_req_uq").on(t.userId, t.agentRef, t.requestId),
    index("approval_request_user_status_idx").on(t.userId, t.status, t.expiresAt),
    index("approval_request_agent_idx").on(t.agentRef, t.status),
  ],
);

/**
 * One single-use action token per (approval, device), sent only inside that device's push. A
 * notification action (Approve / Deny / Reply without opening the app) presents it instead of a
 * bearer. Only its SHA-256 is stored, and it dies with the approval.
 */
export const approvalActionToken = pgTable(
  "approval_action_token",
  {
    tokenHash: text("token_hash").primaryKey(),
    approvalId: uuid("approval_id")
      .notNull()
      .references(() => approvalRequest.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id"),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("approval_action_token_approval_idx").on(t.approvalId)],
);

/** Per-user notification preferences: quiet hours in the user's own time zone. */
export const notificationPrefs = pgTable("notification_prefs", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  quietEnabled: boolean("quiet_enabled").notNull().default(false),
  /** Minutes after local midnight; start inclusive, end exclusive, may wrap midnight. */
  quietStart: integer("quiet_start").notNull().default(1320),
  quietEnd: integer("quiet_end").notNull().default(420),
  /** Whether approvals and questions also arrive silently during quiet hours. */
  quietIncludesApprovals: boolean("quiet_includes_approvals").notNull().default(false),
  timeZone: text("time_zone").notNull().default("UTC"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

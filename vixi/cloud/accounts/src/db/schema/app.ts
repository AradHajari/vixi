import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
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

export const pushPlatform = pgEnum("push_platform", ["ios", "android", "web"]);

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

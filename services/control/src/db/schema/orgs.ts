// Organizations, domains, groups, memberships, invites, SSO, org connections, billing, and spaces.
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn, boolean, check, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import { createdAt, ts } from "./common";
import { users } from "./core";

// ------------------------------------------------------------------ Vixi AI for Work (0010_orgs, CONTRACT §1.1)

export const ORG_ROLES = ["owner", "admin", "security_admin", "billing_admin", "member", "guest", "viewer", "school_admin", "teacher", "student", "guardian"] as const;

export const orgs = pgTable("orgs", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  kind: text("kind", { enum: ["company", "school"] }).notNull().default("company"),
  plan: text("plan", { enum: ["team", "business", "enterprise"] }).notNull().default("team"),
  /** Paid seats (from the active subscription; 1 = the owner until checkout). */
  seats: integer("seats").notNull().default(1),
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: createdAt(),
  deletedAt: ts("deleted_at"),
  /** Legal hold (0015): retention jobs delete nothing for this org while set. */
  legalHold: boolean("legal_hold").notNull().default(false),
}, (t) => [uniqueIndex("orgs_slug_uq").on(t.slug)]);

/** One org may add a domain; only one org can have it verified (partial unique index). */
export const orgDomains = pgTable("org_domains", {
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  domain: text("domain").notNull(),
  verifyToken: text("verify_token").notNull(),
  verifiedAt: ts("verified_at"),
  autoJoin: boolean("auto_join").notNull().default(true),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.orgId, t.domain] }), uniqueIndex("org_domains_verified_uq").on(t.domain).where(sql`${t.verifiedAt} is not null`)]);

export const groups = pgTable("groups", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  parentId: uuid("parent_id").references((): AnyPgColumn => groups.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  /** SCIM external id. */
  externalId: text("external_id"),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("groups_name_uq").on(t.orgId, t.name, t.parentId), // NULLS NOT DISTINCT in SQL
  uniqueIndex("groups_external_uq").on(t.orgId, t.externalId).where(sql`${t.externalId} is not null`),
]);

export const memberships = pgTable("memberships", {
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  role: text("role", { enum: ORG_ROLES }).notNull(),
  status: text("status", { enum: ["active", "invited", "suspended"] }).notNull().default("active"),
  /** SCIM externalId (0014_sso). */
  externalId: text("external_id"),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.orgId, t.userId] }), index("memberships_user_idx").on(t.userId)]);

export const groupMembers = pgTable("group_members", {
  groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
}, (t) => [primaryKey({ columns: [t.groupId, t.userId] })]);

export const invites = pgTable("invites", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  role: text("role", { enum: ORG_ROLES }).notNull(),
  groupIds: uuid("group_ids").array().notNull().default(sql`'{}'`),
  tokenHash: text("token_hash").notNull(),
  /** The accept token sealed with VAULT_MASTER_KEY (services/invites.ts), so admins can copy the link again; null on legacy rows (0065). */
  tokenSealed: text("token_sealed"),
  lastSentAt: ts("last_sent_at"),
  invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
  expiresAt: ts("expires_at").notNull(),
  acceptedAt: ts("accepted_at"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("invites_token_uq").on(t.tokenHash), index("invites_org_idx").on(t.orgId, t.email)]);

/** SSO + SCIM per org. `kind` is null for an org that only uses SCIM (0014_sso). Secrets/certs live in the vault. */
export const orgSso = pgTable("org_sso", {
  orgId: uuid("org_id").primaryKey().references(() => orgs.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["oidc", "saml"] }),
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  enforce: boolean("enforce").notNull().default(false),
  scimTokenHash: text("scim_token_hash"),
  scimTokenCreatedAt: ts("scim_token_created_at"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("org_sso_scim_token_uq").on(t.scimTokenHash).where(sql`${t.scimTokenHash} is not null`)]);

/** IdP subject (OIDC sub / SAML NameID) → person, per org. */
export const ssoIdentities = pgTable("sso_identities", {
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  subject: text("subject").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["oidc", "saml"] }).notNull(),
  createdAt: createdAt(),
  lastLoginAt: ts("last_login_at"),
}, (t) => [primaryKey({ columns: [t.orgId, t.subject] }), index("sso_identities_user_idx").on(t.userId)]);

/** Workspace-level installs; tokens live in vault_items owned by the org's system agent user. */
export const orgConnections = pgTable("org_connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  vaultItemId: uuid("vault_item_id"),
  installedBy: uuid("installed_by").references(() => users.id, { onDelete: "set null" }),
  scopes: text("scopes").array(),
  status: text("status").notNull().default("active"),
  createdAt: createdAt(),
}, (t) => [index("org_connections_org_idx").on(t.orgId, t.provider)]);

/** Org seat subscription (its own processor customer, so per-user plan sync never sees it). */
export const orgBilling = pgTable("org_billing", {
  orgId: uuid("org_id").primaryKey().references(() => orgs.id, { onDelete: "cascade" }),
  processor: text("processor").notNull(),
  customerId: text("customer_id").notNull(),
  subscriptionId: text("subscription_id"),
  plan: text("plan", { enum: ["team", "business", "enterprise"] }),
  interval: text("interval", { enum: ["month", "year"] }),
  seats: integer("seats"),
  status: text("status"),
  currentPeriodEnd: ts("current_period_end"),
  budgetSyncedAt: ts("budget_synced_at"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("org_billing_sub_uq").on(t.processor, t.subscriptionId)]);

/** Spaces (CONTRACT §1.2), created in 0010 because org creation makes the company + personal Spaces. */
export const spaces = pgTable("spaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["personal", "team", "company", "restricted", "shared", "class"] }).notNull(),
  name: text("name").notNull(),
  description: text("description"),
  ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
  classification: text("classification", { enum: ["public", "internal", "confidential", "restricted"] }).notNull().default("internal"),
  discoverable: boolean("discoverable").notNull().default(true),
  createdAt: createdAt(),
}, (t) => [index("spaces_org_idx").on(t.orgId, t.kind), check("spaces_restricted_hidden", sql`${t.kind} <> 'restricted' OR NOT ${t.discoverable}`)]);

export const spaceMembers = pgTable("space_members", {
  spaceId: uuid("space_id").notNull().references(() => spaces.id, { onDelete: "cascade" }),
  principalType: text("principal_type", { enum: ["user", "group", "org"] }).notNull(),
  principalId: uuid("principal_id"),
  role: text("role", { enum: ["reader", "editor", "owner"] }).notNull().default("reader"),
}, (t) => [
  uniqueIndex("space_members_uq").on(t.spaceId, t.principalType, t.principalId), // NULLS NOT DISTINCT in SQL
  index("space_members_principal_idx").on(t.principalType, t.principalId),
]);

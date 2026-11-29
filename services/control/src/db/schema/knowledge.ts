// Company knowledge sources, documents, chunks, answers, gaps, conflicts, access requests, and memories.
import { sql } from "drizzle-orm";
import {
  bigint, bigserial, boolean, customType, index, integer, jsonb, pgTable, text, uniqueIndex, uuid, vector,
} from "drizzle-orm/pg-core";
import { createdAt, ts } from "./common";
import { users } from "./core";
import { orgs, spaces } from "./orgs";

// ---- Knowledge (CONTRACT §1.2, 0011_knowledge.sql; hnsw/gin indexes and generated tsvector are hand-written there)
const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });
const EMBED_DIMS = 1024;
export const CLASSIFICATIONS = ["public", "internal", "confidential", "restricted"] as const;

export const sources = pgTable("sources", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  spaceId: uuid("space_id").notNull().references(() => spaces.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  /** `org:<org_connections.id>` or `user:<connection id>` (the creator's own connection); null for uploads. */
  connectionRef: text("connection_ref"),
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  syncCursor: jsonb("sync_cursor").$type<Record<string, unknown> | null>(),
  status: text("status").notNull().default("idle"),
  lastSyncedAt: ts("last_synced_at"),
  error: text("error"),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  /** Provider webhook state (0017): ids to renew/remove it, Notion's verification token. Never returned to clients. */
  webhook: jsonb("webhook").$type<Record<string, unknown> | null>(),
  /** A source created only for the Exposure report (0017): never synced into the index, hidden from Space source lists. */
  exposureOnly: boolean("exposure_only").notNull().default(false),
}, (t) => [index("sources_space_idx").on(t.orgId, t.spaceId)]);

export const documents = pgTable("documents", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  sourceId: uuid("source_id").notNull().references(() => sources.id, { onDelete: "cascade" }),
  spaceId: uuid("space_id").notNull().references(() => spaces.id, { onDelete: "cascade" }),
  externalId: text("external_id").notNull(),
  title: text("title").notNull(),
  url: text("url"),
  mime: text("mime"),
  ownerEmail: text("owner_email"),
  ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
  authorIds: uuid("author_ids").array().notNull().default(sql`'{}'`),
  classification: text("classification", { enum: CLASSIFICATIONS }).notNull().default("internal"),
  updatedAtSource: ts("updated_at_source"),
  contentHash: text("content_hash"),
  aclUsers: uuid("acl_users").array().notNull().default(sql`'{}'`),
  aclGroups: uuid("acl_groups").array().notNull().default(sql`'{}'`),
  aclPublicInOrg: boolean("acl_public_in_org").notNull().default(false),
  /** The source's own ACL (emails / group ids), kept so it can be re-mapped when people join or groups change. */
  sourceAcl: jsonb("source_acl").$type<{ publicInOrg: boolean; users: string[]; groups: string[] } | null>(),
  /** Raw file (uploads) in the blob store. */
  blobKey: text("blob_key"),
  /** Last time the source confirmed this document's ACL (sync); the live re-check fallback needs < 15 min. */
  checkedAt: ts("checked_at"),
  deletedAt: ts("deleted_at"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("documents_source_ext_uq").on(t.sourceId, t.externalId), index("documents_space_idx").on(t.orgId, t.spaceId)]);

export const chunks = pgTable("chunks", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  orgId: uuid("org_id").notNull(),
  spaceId: uuid("space_id").notNull(),
  ord: integer("ord").notNull(),
  heading: text("heading"),
  text: text("text").notNull(),
  tokens: integer("tokens").notNull(),
  embedding: vector("embedding", { dimensions: EMBED_DIMS }),
  tsv: tsvector("tsv").generatedAlwaysAs(sql`to_tsvector('simple', coalesce("heading", '') || ' ' || "text")`),
  aclUsers: uuid("acl_users").array().notNull().default(sql`'{}'`),
  aclGroups: uuid("acl_groups").array().notNull().default(sql`'{}'`),
  aclPublicInOrg: boolean("acl_public_in_org").notNull().default(false),
}, (t) => [index("chunks_org_space_idx").on(t.orgId, t.spaceId), index("chunks_document_idx").on(t.documentId, t.ord)]);

export interface CitationRow { n: number; documentId: string; chunkId?: number; title?: string; url?: string | null }
export const answers = pgTable("answers", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  spaceId: uuid("space_id").references(() => spaces.id, { onDelete: "cascade" }),
  question: text("question").notNull(),
  answerMd: text("answer_md").notNull(),
  citations: jsonb("citations").$type<CitationRow[]>().notNull().default([]),
  embedding: vector("embedding", { dimensions: EMBED_DIMS }),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  verifiedBy: uuid("verified_by").references(() => users.id, { onDelete: "set null" }),
  verifiedAt: ts("verified_at"),
  reviewAt: ts("review_at"),
  status: text("status", { enum: ["draft", "verified", "archived"] }).notNull().default("draft"),
  gapId: uuid("gap_id"),
  createdAt: createdAt(),
}, (t) => [index("answers_org_idx").on(t.orgId, t.status)]);

export const gaps = pgTable("gaps", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  spaceId: uuid("space_id").references(() => spaces.id, { onDelete: "cascade" }),
  question: text("question").notNull(),
  /** Normalized question (dedupe key). */
  questionKey: text("question_key").notNull(),
  askedBy: uuid("asked_by").references(() => users.id, { onDelete: "set null" }),
  count: integer("count").notNull().default(1),
  lastAskedAt: ts("last_asked_at").notNull().defaultNow(),
  status: text("status", { enum: ["open", "drafted", "closed"] }).notNull().default("open"),
  assignee: uuid("assignee").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("gaps_question_uq").on(t.orgId, t.spaceId, t.questionKey)]); // NULLS NOT DISTINCT in SQL

export const conflicts = pgTable("conflicts", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  docA: uuid("doc_a").notNull().references(() => documents.id, { onDelete: "cascade" }),
  docB: uuid("doc_b").notNull().references(() => documents.id, { onDelete: "cascade" }),
  chunkA: bigint("chunk_a", { mode: "number" }),
  chunkB: bigint("chunk_b", { mode: "number" }),
  summary: text("summary").notNull(),
  status: text("status", { enum: ["open", "resolved", "dismissed"] }).notNull().default("open"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("conflicts_pair_uq").on(t.docA, t.docB, t.chunkA, t.chunkB), index("conflicts_org_idx").on(t.orgId, t.status)]);

export const accessRequests = pgTable("access_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  requesterId: uuid("requester_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
  reason: text("reason").notNull(),
  status: text("status", { enum: ["pending", "approved", "denied"] }).notNull().default("pending"),
  decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
  decidedAt: ts("decided_at"),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("access_requests_pending_uq").on(t.requesterId, t.documentId).where(sql`${t.status} = 'pending'`),
  index("access_requests_owner_idx").on(t.orgId, t.ownerId, t.status),
]);

export const memories = pgTable("memories", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  scope: text("scope", { enum: ["team", "org", "agent"] }).notNull(),
  /** team → group id, org → org id, agent → the agent (or person) whose working memory it is. */
  scopeId: uuid("scope_id"),
  text: text("text").notNull(),
  embedding: vector("embedding", { dimensions: EMBED_DIMS }),
  tsv: tsvector("tsv").generatedAlwaysAs(sql`to_tsvector('simple', "text")`),
  sourceRefs: jsonb("source_refs").$type<Record<string, unknown>>().notNull().default({}),
  aclUsers: uuid("acl_users").array().notNull().default(sql`'{}'`),
  aclGroups: uuid("acl_groups").array().notNull().default(sql`'{}'`),
  aclPublicInOrg: boolean("acl_public_in_org").notNull().default(false),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  deletedAt: ts("deleted_at"),
}, (t) => [index("memories_org_idx").on(t.orgId, t.scope, t.scopeId)]);

// Workspaces tables (docs/handoffs/workspaces-contract.md A, migration drizzle/0077_workspaces.sql, hand-written).
// Additive only: control runs migrate() at boot next to older user images.
import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, primaryKey, real, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { users } from "./schema";
import { todoLists } from "./time-schema";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const owner = () => uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" });

export const WORKSPACE_KINDS = ["general", "learning", "jobs", "coding", "research", "personal"] as const;
export const WORKSPACE_STATUSES = ["active", "paused", "done"] as const;
export const WORKSPACE_ADDED_BY = ["user", "agent", "auto"] as const;
export interface WorkspaceBriefJson { summary: string; done: string[]; facts: string[] }

export const workspaces = pgTable("workspaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: owner(),
  name: text("name").notNull(),
  emoji: text("emoji"),
  color: text("color"),
  kind: text("kind", { enum: WORKSPACE_KINDS }).notNull().default("general"),
  status: text("status", { enum: WORKSPACE_STATUSES }).notNull().default("active"),
  goal: text("goal").notNull().default(""),
  brief: jsonb("brief").$type<WorkspaceBriefJson>().notNull().default({ summary: "", done: [], facts: [] }),
  briefVersion: integer("brief_version").notNull().default(1),
  todoListId: uuid("todo_list_id").references(() => todoLists.id, { onDelete: "set null" }),
  pinned: boolean("pinned").notNull().default(false),
  archivedAt: ts("archived_at"),
  lastActiveAt: ts("last_active_at").notNull().defaultNow(),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("workspaces_user_active_idx").on(t.userId, t.archivedAt, t.lastActiveAt.desc())]);

export const workspaceSessions = pgTable("workspace_sessions", {
  userId: owner(),
  sessionId: text("session_id").notNull(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  addedBy: text("added_by", { enum: WORKSPACE_ADDED_BY }).notNull(),
  addedAt: ts("added_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.sessionId] }), index("workspace_sessions_workspace_idx").on(t.workspaceId)]);

export const workspaceLog = pgTable("workspace_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: owner(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  sessionId: text("session_id").notNull(),
  summary: text("summary").notNull(),
  done: jsonb("done").$type<string[]>().notNull().default([]),
  next: jsonb("next").$type<string[]>().notNull().default([]),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("workspace_log_ws_session_uq").on(t.workspaceId, t.sessionId)]);

export const workspaceBriefVersions = pgTable("workspace_brief_versions", {
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  brief: jsonb("brief").$type<WorkspaceBriefJson>().notNull(),
  actor: text("actor", { enum: ["user", "agent"] }).notNull(),
  sessionId: text("session_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.version] })]);

export const workspaceSuggestions = pgTable("workspace_suggestions", {
  userId: owner(),
  sessionId: text("session_id").notNull(),
  workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  newName: text("new_name"),
  newEmoji: text("new_emoji"),
  relatedSessionIds: text("related_session_ids").array().notNull().default(sql`'{}'`),
  confidence: real("confidence").notNull().default(0),
  createdAt: ts("created_at").notNull().defaultNow(),
  dismissedAt: ts("dismissed_at"),
}, (t) => [primaryKey({ columns: [t.userId, t.sessionId] })]);

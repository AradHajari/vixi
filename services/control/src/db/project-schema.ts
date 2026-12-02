// Software-factory projects (docs/proposals/FACTORY-API.md; migration drizzle/0090_projects.sql, hand-written, additive).
import { index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid, boolean } from "drizzle-orm/pg-core";
import { users } from "./schema";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const owner = () => uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" });

export const AGENT_IDS = ["hermes", "claude-code", "codex", "opencode", "cursor", "antigravity", "gemini", "acp"] as const;
export type AgentId = (typeof AGENT_IDS)[number];
export interface AgentPolicy { allow: AgentId[] | null; defaultAgent: AgentId; defaultModel: string | null }
export const DEFAULT_POLICY: AgentPolicy = { allow: null, defaultAgent: "hermes", defaultModel: null };

export const projects = pgTable("projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: owner(),
  name: text("name").notNull(),
  emoji: text("emoji"),
  color: text("color"),
  computerId: text("computer_id"),
  status: text("status", { enum: ["ready", "cloning", "error"] }).notNull().default("ready"),
  statusDetail: text("status_detail"),
  agentPolicy: jsonb("agent_policy").$type<AgentPolicy>().notNull().default(DEFAULT_POLICY),
  memory: text("memory").notNull().default(""),
  memoryVersion: integer("memory_version").notNull().default(1),
  memoryBy: text("memory_by", { enum: ["user", "agent", "detect"] }).notNull().default("user"),
  memoryUpdatedAt: ts("memory_updated_at").notNull().defaultNow(),
  pinned: boolean("pinned").notNull().default(false),
  archivedAt: ts("archived_at"),
  lastActiveAt: ts("last_active_at").notNull().defaultNow(),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("projects_user_idx").on(t.userId, t.archivedAt, t.lastActiveAt.desc())]);

export const projectRepos = pgTable("project_repos", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  path: text("path").notNull(),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["folder", "github"] }).notNull().default("folder"),
  remoteUrl: text("remote_url"),
  defaultBranch: text("default_branch"),
  vcs: text("vcs", { enum: ["git", "none"] }).notNull().default("git"),
  position: integer("position").notNull().default(0),
}, (t) => [index("project_repos_project_idx").on(t.projectId, t.position)]);

export const projectChats = pgTable("project_chats", {
  userId: owner(),
  sessionId: text("session_id").notNull(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  repoId: uuid("repo_id").references(() => projectRepos.id, { onDelete: "set null" }),
  mode: text("mode", { enum: ["worktree", "shared", "scratch"] }).notNull().default("shared"),
  worktreePath: text("worktree_path"),
  worktreeBranch: text("worktree_branch"),
  baseBranch: text("base_branch"),
  addedAt: ts("added_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.sessionId] }), index("project_chats_project_idx").on(t.projectId)]);

export const projectMemoryVersions = pgTable("project_memory_versions", {
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  text: text("text").notNull(),
  actor: text("actor", { enum: ["user", "agent", "detect"] }).notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.projectId, t.version] })]);

// "Allow for project": approved patterns the plugin auto-approves for coder delegations (migration 0093).
export const APPROVAL_KINDS = ["command", "edit", "read", "search"] as const;
export const projectApprovals = pgTable("project_approvals", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  agent: text("agent").notNull(),
  kind: text("kind", { enum: APPROVAL_KINDS }).notNull(),
  pattern: text("pattern").notNull(),
  pathScope: text("path_scope"),
  createdBy: text("created_by", { enum: ["user", "agent"] }).notNull().default("user"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("project_approvals_project_idx").on(t.projectId, t.createdAt)]);

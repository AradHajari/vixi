// AI teammates, workflows, policies, approvals, audit exports, org metrics, and exposure findings.
import { sql } from "drizzle-orm";
import type { StepState } from "@hermes/protocol";
import {
  type AnyPgColumn, bigint, bigserial, boolean, date, doublePrecision, index, integer, jsonb, numeric, pgTable, primaryKey, text, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import { createdAt, ts } from "./common";
import { users } from "./core";
import { orgs, spaces } from "./orgs";
import { documents, sources } from "./knowledge";

// ------------------------------------------------------------------ Vixi AI for Work: teammates (0012, CONTRACT §1.3)

export const AGENT_STAGE_VALUES = ["draft", "shadow", "supervised", "autonomous", "paused", "retired"] as const;

export const agents = pgTable("agents", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  ownerId: uuid("owner_id").notNull().references(() => users.id),
  name: text("name").notNull(),
  avatar: text("avatar"),
  job: text("job").notNull(),
  /** 1–2 sentence human description (0020); null → the kit's summary, if any. */
  summary: text("summary"),
  template: text("template"),
  stage: text("stage", { enum: AGENT_STAGE_VALUES }).notNull().default("shadow"),
  spaceIds: uuid("space_ids").array().notNull().default(sql`'{}'`),
  /** Every assigned Space was taken away by the server (owner lost it, removed from the Space, offboarding): the teammate
   *  reads no Spaces, instead of the org-wide ones an empty space_ids means (0064). Cleared when a manager sets spaceIds. */
  spacesNone: boolean("spaces_none").notNull().default(false),
  /** Tool allowlist; '*' = the role default. */
  tools: text("tools").array().notNull().default(sql`'{*}'`),
  browserDomains: jsonb("browser_domains").$type<{ allow: string[]; deny: string[] }>().notNull().default({ allow: [], deny: [] }),
  budgetCentsMonth: integer("budget_cents_month").notNull().default(0),
  spentCentsMonth: integer("spent_cents_month").notNull().default(0),
  schedule: jsonb("schedule").$type<Record<string, unknown>>(),
  mailbox: text("mailbox"),
  slackIdentity: jsonb("slack_identity"),
  /** {cadence, channel, lastSentAt?} */
  digest: jsonb("digest").$type<{ cadence: string; channel: string; lastSentAt?: string }>(),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("agents_mailbox_uq").on(t.mailbox).where(sql`${t.mailbox} is not null`), index("agents_org_idx").on(t.orgId, t.stage), index("agents_owner_idx").on(t.ownerId)]);

export const agentTasks = pgTable("agent_tasks", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** The teammate (agents.user_id) or, for workflow steps on the owner's own Vixi, a person (0018: FK to users). */
  agentId: uuid("agent_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  source: text("source", { enum: ["slack", "email", "schedule", "workflow", "web", "ticket", "agent", "teams", "gchat", "meeting", "mobile"] }).notNull().default("web"),
  requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  input: jsonb("input").$type<Record<string, unknown>>().notNull().default({}),
  status: text("status", { enum: ["queued", "running", "waiting_approval", "done", "failed", "cancelled"] }).notNull().default("queued"),
  /** Shadow mode: what it would do. */
  proposal: jsonb("proposal").$type<Record<string, unknown>>(),
  accepted: boolean("accepted"),
  result: jsonb("result").$type<Record<string, unknown>>(),
  costCents: integer("cost_cents").notNull().default(0),
  /** The Hermes session the task was delivered into (links runRef.sessionId back to the task). */
  sessionId: text("session_id"),
  startedAt: ts("started_at"),
  finishedAt: ts("finished_at"),
  createdAt: createdAt(),
}, (t) => [index("agent_tasks_agent_idx").on(t.agentId, t.createdAt), index("agent_tasks_org_idx").on(t.orgId, t.createdAt)]);

export const delegations = pgTable("delegations", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  grantorId: uuid("grantor_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  agentId: uuid("agent_id").notNull().references(() => agents.userId, { onDelete: "cascade" }),
  tools: text("tools").array().notNull(),
  resources: jsonb("resources").$type<Record<string, string[]>>().notNull().default({}),
  expiresAt: ts("expires_at").notNull(),
  revokedAt: ts("revoked_at"),
  createdAt: createdAt(),
}, (t) => [index("delegations_grantor_idx").on(t.grantorId)]);

export const workflows = pgTable("workflows", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  ownerId: uuid("owner_id").notNull().references(() => users.id),
  agentId: uuid("agent_id").references(() => agents.userId, { onDelete: "set null" }),
  name: text("name").notNull(),
  description: text("description"),
  version: integer("version").notNull().default(1),
  graph: jsonb("graph").notNull(),
  trigger: jsonb("trigger"),
  status: text("status", { enum: ["draft", "active", "paused"] }).notNull().default("draft"),
  budgetCentsRun: integer("budget_cents_run"),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  /** Webhook trigger secret, sealed (AES-GCM, 0015). */
  hookSecret: text("hook_secret"),
  /** Where the workflow came from: {kit, workflow} for starter kits (0015). */
  source: jsonb("source").$type<{ kit: string; workflow: string } | null>(),
}, (t) => [index("workflows_org_idx").on(t.orgId, t.status)]);

/** Every saved version of a workflow (0015); runs pin one. */
export const workflowVersions = pgTable("workflow_versions", {
  workflowId: uuid("workflow_id").notNull().references(() => workflows.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  name: text("name").notNull(),
  description: text("description"),
  graph: jsonb("graph").notNull(),
  trigger: jsonb("trigger"),
  budgetCentsRun: integer("budget_cents_run"),
  createdBy: uuid("created_by"),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.workflowId, t.version] })]);

export const workflowRuns = pgTable("workflow_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  workflowId: uuid("workflow_id").notNull().references(() => workflows.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  triggerPayload: jsonb("trigger_payload"),
  mode: text("mode", { enum: ["live", "dry"] }).notNull().default("live"),
  status: text("status", { enum: ["queued", "running", "waiting", "succeeded", "failed", "cancelled", "refused"] }).notNull().default("queued"),
  steps: jsonb("steps").$type<Record<string, StepState>>().notNull().default({}),
  costCents: integer("cost_cents").notNull().default(0),
  billed: boolean("billed").notNull().default(true),
  error: text("error"),
  startedAt: ts("started_at"),
  finishedAt: ts("finished_at"),
  createdAt: createdAt(),
  // 0015
  /** Dedupe key for the trigger delivery (webhook delivery id, email message id, schedule fire time…). */
  triggerKey: text("trigger_key"),
  replayOf: uuid("replay_of").references((): AnyPgColumn => workflowRuns.id, { onDelete: "set null" }),
  triggeredBy: uuid("triggered_by"),
  agentId: uuid("agent_id"),
  estimateCents: integer("estimate_cents").notNull().default(0),
  tainted: boolean("tainted").notNull().default(false),
  leaseOwner: text("lease_owner"),
  leaseUntil: ts("lease_until"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("workflow_runs_workflow_idx").on(t.workflowId, t.createdAt), index("workflow_runs_org_idx").on(t.orgId, t.createdAt)]);

/** Exactly-once ledger for workflow side effects (0015): one row per step idempotency key. */
export const workflowEffects = pgTable("workflow_effects", {
  idemKey: text("idem_key").primaryKey(),
  runId: uuid("run_id").notNull().references(() => workflowRuns.id, { onDelete: "cascade" }),
  nodeId: text("node_id").notNull(),
  status: text("status", { enum: ["started", "done"] }).notNull().default("started"),
  result: jsonb("result"),
  createdAt: createdAt(),
  finishedAt: ts("finished_at"),
}, (t) => [index("workflow_effects_run_idx").on(t.runId)]);

// ------------------------------------------------------------------ Vixi AI for Work: policy, approvals, audit (0013, CONTRACT §1.4)

export const policies = pgTable("policies", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  scope: text("scope", { enum: ["org", "role", "group", "agent", "workflow"] }).notNull(),
  /** null for 'org'; a role name for 'role'; a uuid (group/agent user/workflow) otherwise. */
  scopeId: text("scope_id"),
  rules: jsonb("rules").$type<Record<string, unknown>>().notNull().default({}),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("policies_scope_uq").on(t.orgId, t.scope, t.scopeId)]); // NULLS NOT DISTINCT in SQL

export const approvals = pgTable("approvals", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  requesterId: uuid("requester_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  approverId: uuid("approver_id").references(() => users.id, { onDelete: "set null" }),
  onBehalfOf: uuid("on_behalf_of").references(() => users.id, { onDelete: "set null" }),
  runRef: jsonb("run_ref").$type<Record<string, unknown>>().notNull().default({}),
  tool: text("tool").notNull(),
  argsPreview: jsonb("args_preview").$type<Record<string, unknown>>().notNull().default({}),
  risk: jsonb("risk").$type<{ reversibility: number; money: number; reach: number; sensitivity: number; blast: number; score: number }>().notNull(),
  tainted: boolean("tainted").notNull().default(false),
  reason: text("reason"),
  requiresPasskey: boolean("requires_passkey").notNull().default(false),
  status: text("status", { enum: ["pending", "approved", "denied", "expired"] }).notNull().default("pending"),
  channel: text("channel"),
  note: text("note"),
  decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
  decidedAt: ts("decided_at"),
  expiresAt: ts("expires_at").notNull(),
  createdAt: createdAt(),
}, (t) => [index("approvals_org_idx").on(t.orgId, t.status, t.createdAt), index("approvals_approver_idx").on(t.approverId, t.status), index("approvals_requester_idx").on(t.requesterId, t.createdAt)]);

export const auditExports = pgTable("audit_exports", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["s3", "splunk", "datadog", "webhook"] }).notNull(),
  /** {public: {...}, sealed: <AES-GCM of the secrets>} */
  config: jsonb("config").$type<{ public: Record<string, unknown>; sealed: string }>().notNull(),
  /** Last exported audit.id. */
  cursor: bigint("cursor", { mode: "number" }).notNull().default(0),
  status: text("status", { enum: ["active", "paused", "failing"] }).notNull().default("active"),
  lastError: text("last_error"),
  lastRunAt: ts("last_run_at"),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
}, (t) => [index("audit_exports_org_idx").on(t.orgId)]);

export const orgMetrics = pgTable("org_metrics", {
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  day: date("day", { mode: "string" }).notNull(),
  metric: text("metric").notNull(),
  value: numeric("value", { mode: "number" }).notNull(),
}, (t) => [primaryKey({ columns: [t.orgId, t.day, t.metric] })]);

export const exposureFindings = pgTable("exposure_findings", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  sourceId: uuid("source_id"),
  documentId: uuid("document_id"),
  kind: text("kind", { enum: ["link_public", "anyone_in_org", "external_guest", "secret_in_channel", "everyone_group", "stale_share"] }).notNull(),
  severity: text("severity", { enum: ["low", "medium", "high", "critical"] }).notNull(),
  detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  status: text("status", { enum: ["open", "fixed", "ignored"] }).notNull().default("open"),
  foundAt: ts("found_at").notNull().defaultNow(),
  // 0017
  provider: text("provider"),
  /** Stable id of the risk within its source (re-scans update the row instead of adding one). */
  fingerprint: text("fingerprint"),
  lastSeenAt: ts("last_seen_at"),
  /** What the fix did ({action, ...}); also the connector's fix plan before it runs ({plan}). */
  fix: jsonb("fix").$type<Record<string, unknown> | null>(),
  fixedAt: ts("fixed_at"),
  fixedBy: uuid("fixed_by").references(() => users.id, { onDelete: "set null" }),
  ignoredAt: ts("ignored_at"),
  ignoredBy: uuid("ignored_by").references(() => users.id, { onDelete: "set null" }),
}, (t) => [index("exposure_findings_org_idx").on(t.orgId, t.status), uniqueIndex("exposure_findings_fp_idx").on(t.orgId, t.sourceId, t.fingerprint),
  index("exposure_findings_source_idx").on(t.sourceId, t.status)]);

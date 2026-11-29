// Vixi AI for Work workflows (CONTRACT §1.3, §2 "Workflows", §4): request bodies and DTOs for the engine (E2.4) and
// kits end to end (E2.5). Graph validation lives in kits.ts (WorkflowGraph).
import { z } from "zod";
import { KIT_IDS, SwarmStepConfig, WorkflowGraph } from "./kits.ts";

export const WORKFLOW_STATUSES = ["draft", "active", "paused"] as const;
export type WorkflowStatus = (typeof WORKFLOW_STATUSES)[number];
export const RUN_STATUSES = ["queued", "running", "waiting", "succeeded", "failed", "cancelled", "refused"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const STEP_STATUSES = ["pending", "running", "waiting", "retrying", "done", "skipped", "failed"] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

/**
 * Tools a workflow `tool` node may name besides the instance tools in risk.json: they run server-side in control.
 * `open_gaps` files knowledge gaps for unanswered questions (assigned to Space owners); `exposure_scan` runs the
 * exposure scanner. Any other tool must have a risk profile (packages/protocol/risk.json) or compile rejects it.
 */
export const SERVER_TOOLS = ["open_gaps", "exposure_scan", "notify_email", "notify_internal", "notify_slack"] as const;
/** Built-in transform ops (anything else is a `set` mapping of expressions). */
export const TRANSFORM_OPS = ["extract_questions", "fill_questionnaire", "questionnaire_summary", "cluster_questions", "pick"] as const;
/** Fetch sources served by control itself; any other source goes to the connector gateway (owner's / agent's connection). */
export const SERVER_SOURCES = ["knowledge.answer", "knowledge.answer_rows", "knowledge.search", "knowledge.gaps", "workflow_runs", "agent.memory"] as const;

const Name = z.string().trim().min(1).max(120);

export const CreateWorkflowBody = z.object({
  name: Name,
  description: z.string().max(4000).optional(),
  agentId: z.string().uuid().nullable().optional(),
  graph: WorkflowGraph,
  status: z.enum(["draft", "active"]).default("draft"),
  /** Max cost of one run in cents; runs whose estimate is above it are refused, and a run stops when it passes it. */
  budgetCentsRun: z.number().int().min(0).max(10_000_000).nullable().optional(),
});
export type CreateWorkflowBody = z.infer<typeof CreateWorkflowBody>;

/** Every save that changes name/description/graph/budget writes a new version; runs pin the version they started on. */
export const PatchWorkflowBody = z.object({
  name: Name.optional(),
  description: z.string().max(4000).nullable().optional(),
  agentId: z.string().uuid().nullable().optional(),
  graph: WorkflowGraph.optional(),
  status: z.enum(WORKFLOW_STATUSES).optional(),
  budgetCentsRun: z.number().int().min(0).max(10_000_000).nullable().optional(),
});
export type PatchWorkflowBody = z.infer<typeof PatchWorkflowBody>;

export const CompileBody = z.object({ description: z.string().trim().min(10).max(4000), agentId: z.string().uuid().optional() });
export const RunBody = z.object({ payload: z.record(z.string(), z.unknown()).default({}), mode: z.enum(["live", "dry"]).default("live") });
export const ReplayBody = z.object({ mode: z.enum(["live", "dry"]).optional() });
export const RollbackBody = z.object({ version: z.number().int().positive() });
/** Questionnaire / attachment upload for a run (base64 body, ≤ 10 MB decoded). */
export const WorkflowFileBody = z.object({ filename: z.string().trim().min(1).max(200), contentBase64: z.string().min(4).max(14_000_000), mime: z.string().max(200).optional() });

export const FromKitBody = z.object({
  kitId: z.enum(KIT_IDS),
  ownerId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(80).optional(),
  spaceIds: z.array(z.string().uuid()).max(50).default([]),
  /** Connection ids the admin picked for the kit's requiredConnections: {connectionId: 'user'|'org'|<org_connections id>}. */
  connections: z.record(z.string(), z.string().max(100)).default({}),
});
export type FromKitBody = z.infer<typeof FromKitBody>;

/**
 * POST /v1/workflows/from-run and POST /internal/workflows/from-run (docs/SWARM.md §10, "Save as workflow"): a run's
 * spec becomes a workflow `trigger (manual | schedule) → swarm [→ notify owner]`. `schedule` is a 5-field cron.
 */
export const FromRunBody = z.object({
  name: Name,
  description: z.string().max(4000).optional(),
  runSpec: SwarmStepConfig.pick({ goal: true, members: true, budget_usd: true, timeout_s: true, output_schema: true }).strict(),
  schedule: z.string().trim().regex(/^(\S+\s+){4}\S+$/, "a 5-field cron expression").optional(),
  timezone: z.string().max(64).optional(),
  /** Email the run's summary to the owner when it finishes. Default: on for scheduled workflows. */
  notify: z.boolean().optional(),
  /** Run it on a teammate instead of the caller's own Vixi (Work plan; the caller's own teammate or an admin). */
  agentId: z.string().uuid().nullable().optional(),
  /** Default active: the person asked to save it (a schedule starts firing at once). */
  status: z.enum(["draft", "active"]).default("active"),
  /** Where the spec came from (audit only). */
  from: z.object({ runId: z.string().max(40).optional(), sessionId: z.string().max(200).optional() }).optional(),
});
export type FromRunBody = z.infer<typeof FromRunBody>;
export interface FromRunResultDto { workflow: WorkflowDto; estimate: CostEstimate; url: string }

/** Plain, translatable reasons a step failed (the web app shows `stepError.<code>`; `error` stays English for API/audit). */
export const STEP_ERROR_CODES = ["start_failed", "no_report", "no_recipient", "empty_message", "empty_query", "unknown_space"] as const;
export type StepErrorCode = (typeof STEP_ERROR_CODES)[number];

export interface StepState {
  status: StepStatus;
  attempts: number;
  /** runId:nodeId (attempt-independent). Side effects carry it so they happen once. */
  idemKey: string;
  startedAt?: string; finishedAt?: string; retryAt?: string;
  output?: unknown;
  error?: string;
  /** our = control/platform failure (the run is not billed); their = connector/policy/approver. */
  fault?: "our" | "their";
  /** Why it failed, translatable (see STEP_ERROR_CODES); `detail` is the technical text behind it. */
  code?: StepErrorCode;
  detail?: string;
  wait?: { kind: "approval" | "agent_task"; id: string; deadline: string };
  dryRun?: boolean;
  wouldDo?: unknown;
  policy?: { decision: string; reason: string; approvalId?: string; dlp?: string };
  costCents?: number;
  evidenceRef?: string;
}

export interface CostEstimate {
  perRunCents: number;
  /** Upper bound when every branch runs. */
  perRunMaxCents: number;
  runsPerMonth: number | null;
  monthlyCents: number | null;
  breakdown: Array<{ nodeId: string; type: string; cents: number }>;
}

export interface WorkflowDto {
  id: string; orgId: string; ownerId: string; agentId: string | null; name: string; description: string | null; version: number;
  graph: WorkflowGraph; trigger: Record<string, unknown> | null; status: WorkflowStatus; budgetCentsRun: number | null;
  source: { kit: string; workflow: string } | null; webhookUrl: string | null; createdAt: string; updatedAt: string;
}
export interface WorkflowVersionDto { version: number; name: string; description: string | null; graph: WorkflowGraph; budgetCentsRun: number | null; createdBy: string | null; createdAt: string }
export interface WorkflowRunDto {
  id: string; workflowId: string; version: number; mode: "live" | "dry"; status: RunStatus; triggerPayload: Record<string, unknown> | null;
  steps: Record<string, StepState>; costCents: number; estimateCents: number; billed: boolean; error: string | null; replayOf: string | null;
  /** Stable code and step id of the failure behind `error` (derived from the failed step); null when the run did not fail on a step. */
  errorCode: StepErrorCode | null; errorStep: string | null;
  startedAt: string | null; finishedAt: string | null; createdAt: string;
}

/** POST /workflows/compile */
export interface WorkflowCompileResult { name: string; description: string; graph: WorkflowGraph; estimate: CostEstimate; warnings: string[] }
/** POST /workflows/:id/runs and /runs/:id/replay with mode "dry": the run plus what each side-effect step would have done. */
export interface DryRunResult { dryRun: true; run: WorkflowRunDto; wouldDo: Array<{ nodeId: string; wouldDo: unknown; policy: StepState["policy"] | null }> }
/** POST /agents/from-kit */
export interface FromKitResultDto { agent: import("./work.ts").AgentDto; workflows: WorkflowDto[]; missingConnections: Array<{ anyOf: string[]; why: string }> }
/** POST /workflows/files */
export interface WorkflowFileDto { fileId: string; filename: string; mime: string; size: number }

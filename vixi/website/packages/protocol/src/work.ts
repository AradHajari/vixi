// Vixi AI for Work: AI teammates, policy, approvals, audit (docs/enterprise/CONTRACT.md §1.3, §1.4, §2, §3).
import { z } from "zod";
import { partialPatch } from "./partial.ts";
import { isValidCron, isValidTimezone } from "./cron.ts";

export const AGENT_STAGES = ["draft", "shadow", "supervised", "autonomous", "paused", "retired"] as const;
export type AgentStage = (typeof AGENT_STAGES)[number];
export const TASK_SOURCES = ["slack", "email", "schedule", "workflow", "web", "ticket", "agent", "teams", "gchat", "meeting", "mobile"] as const;
export const TASK_STATUSES = ["queued", "running", "waiting_approval", "done", "failed", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Shadow → supervised/autonomous promotion: at least this many decided proposals at this accept rate (CONTRACT §2). */
export const PROMOTION_MIN_PROPOSALS = 10;
export const PROMOTION_MIN_ACCEPT_RATE = 0.8;
/** Approvals expire after this unless the org sets settings.approvalTtlHours. */
export const APPROVAL_TTL_HOURS = 24;
/** File types a Space accepts as uploads (control: services/knowledge/extract.ts EXT_MIME is typed against this list). */
export const UPLOAD_EXTENSIONS = ["pdf", "docx", "xlsx", "md", "markdown", "txt", "html", "htm", "csv"] as const;
export type UploadExtension = (typeof UPLOAD_EXTENSIONS)[number];
/** Largest file a Space upload (and text extraction) takes. */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/** Most files one upload batch takes at a time. */
export const MAX_UPLOAD_FILES = 20;

const Name = z.string().trim().min(1).max(80);
const ToolName = z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9_.*:-]+$/);
const Domains = z.object({ allow: z.array(z.string().trim().toLowerCase().min(1).max(253)).max(200).default([]), deny: z.array(z.string().trim().toLowerCase().min(1).max(253)).max(200).default([]) });
export const AgentDigest = z.object({ cadence: z.enum(["daily", "weekly", "off"]), channel: z.enum(["email", "slack"]).default("email") });
export const AgentSchedule = z.object({
  cron: z.string().max(100).refine(isValidCron, "cron must be 5 fields like \"0 9 * * 1-5\" (minute hour day month weekday)").optional(),
  timezone: z.string().max(60).refine(isValidTimezone, "unknown time zone (use a name like America/Toronto)").optional(),
  prompt: z.string().max(4000).optional(),
}).strict();

export const CreateAgentBody = z.object({
  name: Name,
  template: z.string().max(60).optional(),
  /** Job description / system prompt. Required unless a template supplies it. */
  job: z.string().trim().min(1).max(20_000).optional(),
  /** One or two plain sentences people see on the teammate page (the job itself stays behind "Instructions"). */
  summary: z.string().trim().max(400).optional(),
  ownerId: z.string().uuid().optional(),
  // https only: clients render this as an image/link, and `javascript:` / `data:` / internal-scheme URLs are valid URLs too.
  avatar: z.string().url().max(500).refine((u) => /^https:\/\//i.test(u), "avatar must be an https:// image address").optional(),
  spaceIds: z.array(z.string().uuid()).max(50).default([]),
  tools: z.array(ToolName).max(200).optional(),
  /** Monthly budget in cents (0 = no budget cap beyond the org's). */
  budget: z.number().int().min(0).max(10_000_000).optional(),
  schedule: AgentSchedule.nullable().optional(),
  browserDomains: Domains.optional(),
  digest: AgentDigest.optional(),
  stage: z.enum(["draft", "shadow"]).optional(),
});
export type CreateAgentBody = z.infer<typeof CreateAgentBody>;
export const PatchAgentBody = partialPatch(CreateAgentBody.omit({ template: true, stage: true })).extend({ spaceIds: z.array(z.string().uuid()).max(50).optional() });
export type PatchAgentBody = z.infer<typeof PatchAgentBody>;
export const StageBody = z.object({ stage: z.enum(AGENT_STAGES), override: z.boolean().default(false), reason: z.string().max(500).optional() });
export const CreateTaskBody = z.object({ title: z.string().trim().min(1).max(200), input: z.record(z.string(), z.unknown()).default({}), source: z.enum(TASK_SOURCES).default("web") });
export const DelegationBody = z.object({
  agentId: z.string().uuid(),
  tools: z.array(ToolName).min(1).max(100),
  /** {argName: [allowed values or globs]}; an on-behalf call whose arg is outside the list is denied. */
  resources: z.record(z.string(), z.array(z.string().max(500)).max(200)).default({}),
  expiresAt: z.string().datetime(),
});

export interface AgentDto {
  id: string; orgId: string; ownerId: string; name: string; avatar: string | null; job: string;
  /** Short human description of the job (the kit's summary for kit teammates; null when none was written). */
  summary: string | null; template: string | null;
  stage: AgentStage; spaceIds: string[];
  /** Every assigned Space was taken away (its owner lost it, or it was removed from the Space): reads no Spaces until a
   *  manager assigns some. Otherwise an empty spaceIds means org-wide Spaces only. */
  spacesNone: boolean; tools: string[]; browserDomains: { allow: string[]; deny: string[] };
  budgetCentsMonth: number; spentCentsMonth: number; schedule: Record<string, unknown> | null; mailbox: string | null;
  digest: { cadence: string; channel: string } | null; createdAt: string; updatedAt: string;
  stats: AgentStats;
}
/** Activity summary returned with every teammate (gallery card, detail header). */
export interface AgentStats {
  /** Finished tasks (not proposals). */
  tasksDone: number;
  /** Shadow proposals reviewed / accepted. */
  proposals: number; accepted: number;
  /** Waiting on the owner: unreviewed proposals + pending approvals the teammate asked for. */
  waiting: number;
  lastTask: { id: string; title: string; status: TaskStatus; at: string } | null;
}
export interface DelegationDto {
  id: string; agentId: string; grantorId: string; tools: string[]; resources: Record<string, string[]>; expiresAt: string;
  revokedAt: string | null; createdAt: string;
}
export interface AgentTaskDto {
  id: string; agentId: string; source: string; requestedBy: string | null; title: string; input: Record<string, unknown>;
  status: TaskStatus; proposal: Record<string, unknown> | null; accepted: boolean | null; result: Record<string, unknown> | null;
  costCents: number; startedAt: string | null; finishedAt: string | null; createdAt: string;
}
export interface Scorecard {
  agentId: string; tasksDone: number; tasksFailed: number; proposals: { total: number; decided: number; accepted: number };
  acceptRate: number | null; avgCostCents: number | null; escalations: number; hoursSaved: number; baselineMinutesPerTask: number;
  spentCentsMonth: number; budgetCentsMonth: number;
  promotion: { eligible: boolean; needed: number; rate: number };
}

// ---- policy rules (policies.rules; CONTRACT §3 "Policy rules")

export const POLICY_SCOPES = ["org", "role", "group", "agent", "workflow"] as const;
export type PolicyScope = (typeof POLICY_SCOPES)[number];
/**
 * Rules only ever tighten: `mode` is a ceiling (the strictest of all applicable scopes and the user's own mode wins),
 * `deny`/`approve` are tool globs unioned across scopes, `maxScore` denies anything scoring higher, `tools` (agent and
 * workflow scopes) is an allowlist intersected with the agent's own. There is no allow rule.
 */
export const PolicyRulesSchema = z.object({
  mode: z.enum(["manual", "smart", "auto"]).optional(),
  deny: z.array(ToolName).max(200).optional(),
  approve: z.array(ToolName).max(200).optional(),
  maxScore: z.number().int().min(0).max(3).optional(),
  tools: z.array(ToolName).max(200).optional(),
  approvalTtlHours: z.number().int().min(1).max(24 * 14).optional(),
}).strict();
export type PolicyRulesInput = z.infer<typeof PolicyRulesSchema>;
export const PutPolicyBody = z.object({ scope: z.enum(POLICY_SCOPES), scopeId: z.string().max(80).nullable().optional(), rules: PolicyRulesSchema });
export interface PolicyDto { id: string; scope: PolicyScope; scopeId: string | null; rules: PolicyRulesInput; updatedBy: string | null; updatedAt: string }

// ---- evaluate (instance → control)

export const RunRef = z.object({ sessionId: z.string().max(200).nullable().optional(), taskId: z.string().max(200).nullable().optional() }).passthrough();
export const EvaluateBody = z.object({
  tool: z.string().trim().min(1).max(120),
  args: z.record(z.string(), z.unknown()).default({}),
  context: z.object({
    tainted: z.boolean().default(false),
    taintReasons: z.array(z.string().max(300)).max(20).default([]),
    runRef: RunRef.default({}),
    stage: z.string().max(20).nullable().optional(),
    mode: z.string().max(20).nullable().optional(),
    classification: z.enum(["public", "internal", "confidential", "restricted"]).nullable().optional(),
    recipients: z.array(z.string().max(320)).max(50).default([]),
    /** Person this call acts for (needs a live delegation); also derived from the task the run belongs to. */
    onBehalfOf: z.string().uuid().nullable().optional(),
    workflowId: z.string().uuid().nullable().optional(),
    /** Replaying an accepted shadow proposal: the one-time execution token from `POST /internal/agents/execution`. */
    execution: z.object({ proposalId: z.string().uuid(), token: z.string().min(16).max(200), argsHash: z.string().max(128) }).nullable().optional(),
  }).prefault({}),
});
export type EvaluateBody = z.infer<typeof EvaluateBody>;
export interface EvaluateResult {
  decision: "allow" | "approve" | "deny" | "propose"; reason: string;
  risk: { reversibility: number; money: number; reach: number; sensitivity: number; blast: number; score: number };
  approvalId?: string;
  /** DLP findings on the payload (counts only, never the matched text). */
  dlp?: { action: "allow" | "redact" | "approve" | "block"; findings: Array<{ kind: string; count: number }> };
}

// ---- approvals

export const DecideBody = z.object({
  approve: z.boolean(),
  note: z.string().max(1000).optional(),
  /**
   * Money actions: a WebAuthn assertion for the challenge from POST /approvals/:id/passkey-options (web), or an Ed25519
   * signature by the calling device's payment key over `approvalProofString(id, userId, ts)` (mobile; ts in seconds).
   */
  proof: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("passkey"), response: z.record(z.string(), z.unknown()) }),
    z.object({ kind: z.literal("device"), sig: z.string().min(10).max(200), ts: z.number().int() }),
  ]).optional(),
});
export type DecideInput = z.input<typeof DecideBody>;
/** What a phone's payment key signs to approve a money action (CONTRACT §2 approvals). */
export const approvalProofString = (approvalId: string, userId: string, ts: number) => `approval:v1:${approvalId}:${userId}:approve:${ts}`;
export interface ApprovalDto {
  id: string; orgId: string; requesterId: string; approverId: string | null; onBehalfOf: string | null; runRef: Record<string, unknown>;
  tool: string; argsPreview: Record<string, unknown>; risk: EvaluateResult["risk"]; tainted: boolean; reason: string | null;
  status: "pending" | "approved" | "denied" | "expired"; channel: string | null; note: string | null; decidedBy: string | null;
  requiresPasskey: boolean; decidedAt: string | null; expiresAt: string; createdAt: string;
  /** Who asked: a person, or an AI teammate (then `onBehalfOfName` names the person it acts for, when set). */
  requesterName: string; requesterKind: "person" | "agent"; onBehalfOfName: string | null;
}

// ---- kill switch
export interface KillResult { target: "agent" | "workflow" | "connector" | "org"; id: string | null; resumed: boolean; affected: number; elapsedMs: number }

export const KillBody = z.object({ target: z.enum(["agent", "workflow", "connector", "org"]), id: z.string().uuid().optional(), resume: z.boolean().default(false), reason: z.string().max(500).optional() })
  .refine((b) => b.target === "org" || !!b.id, { message: "id is required for agent, workflow and connector", path: ["id"] });

// ---- audit

export const AuditQuery = z.object({
  actor: z.string().max(200).optional(),
  action: z.string().max(100).optional(),
  userId: z.string().uuid().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  cursor: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export interface AuditEventDto {
  id: number; at: string; actor: string; action: string; userId: string | null; target: string | null; onBehalfOf: string | null;
  evidenceRef: string | null; meta: Record<string, unknown> | null;
}
export const AUDIT_EXPORT_KINDS = ["s3", "splunk", "datadog", "webhook"] as const;
export const AuditExportBody = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("s3"), config: z.object({
    endpoint: z.string().url(), bucket: z.string().min(1).max(255), region: z.string().min(1).max(40).default("auto"), prefix: z.string().max(200).default("tavix-audit"),
    accessKeyId: z.string().min(1).max(200), secretAccessKey: z.string().min(1).max(500),
  }) }),
  z.object({ kind: z.literal("splunk"), config: z.object({ url: z.string().url(), token: z.string().min(1).max(500), index: z.string().max(100).optional(), sourcetype: z.string().max(100).default("tavix:audit") }) }),
  z.object({ kind: z.literal("datadog"), config: z.object({ site: z.string().max(60).default("datadoghq.com"), apiKey: z.string().min(1).max(200), url: z.string().url().optional(), service: z.string().max(60).default("tavix-audit") }) }),
  z.object({ kind: z.literal("webhook"), config: z.object({ url: z.string().url(), secret: z.string().min(16).max(500) }) }),
]);
export type AuditExportBody = z.infer<typeof AuditExportBody>;
export type AuditExportInput = z.input<typeof AuditExportBody>;
export interface AuditExportDto {
  id: string; kind: (typeof AUDIT_EXPORT_KINDS)[number]; config: Record<string, unknown>; cursor: number; status: string;
  lastError: string | null; lastRunAt: string | null; createdAt: string;
}

// ---- analytics (GET /analytics/overview)
export interface AnalyticsDay {
  day: string; questions: number; answersCited: number; searches: number; activeUsers: number; tasksDone: number; hoursSaved: number; spendCents: number;
}
export interface AnalyticsOverview {
  from: string; to: string;
  adoption: { members: number; peakDailyActive: number; activeUserDays: number };
  questions: { asked: number; searches: number; answersWithCitations: number; citedRate: number | null };
  tasksByAgent: Array<{ agentId: string; name: string; stage: AgentStage; done: number; hoursSaved: number }>;
  tasks: { done: number; failed: number; proposalsAccepted: number; proposalsRejected: number };
  hoursSaved: number;
  spend: {
    totalCents: number;
    byAgent: Array<{ agentId: string; name: string; cents: number; monthCents: number; budgetCents: number }>;
    byTeam: Array<{ groupId: string; name: string; cents: number }>;
  };
  knowledgeHealth: {
    coverage: number | null; staleness: number | null; openGaps: number | null; documents: number | null; staleDocuments: number | null;
    verifiedAnswers: number | null; answersDueReview: number | null; openConflicts: number | null;
  };
  risk: {
    blockedActions: number; approvalsRequested: number; approvalsDenied: number; approvalsExpired: number; taintedRuns: number;
    escalations: number; dlpHits: number; exposureFixes: number;
  };
  /** One row per day in [from, to], zero-filled (charts). */
  series: AnalyticsDay[];
}

// ---- Slack app (GET /integrations/slack)
export interface SlackIntegrationView {
  /** The Vixi AI for Work Slack app is configured on this deployment (SLACK_WORK_* env). */
  configured: boolean;
  install: { teamId: string; teamName: string | null; status: string; disabledReason: string | null; installedAt: string } | null;
}

// ---- Microsoft Teams and Google Chat apps (E3.7: GET /integrations/teams | /integrations/gchat)
export interface ChatIntegrationView {
  /** The app is configured on this deployment (TEAMS_* / GCHAT_* env). */
  configured: boolean;
  /** Teams: the Microsoft 365 tenant; Google Chat: the org's verified Workspace domains. */
  install: { externalId: string; name: string | null; domains: string[]; status: string; disabledReason: string | null; installedAt: string } | null;
}

// ---- Meeting teammate (E3.8: /meetings/*)
export const MEETING_BOT_STATUSES = ["scheduled", "joining", "in_call", "processing", "ready", "failed", "cancelled"] as const;
export type MeetingBotStatus = (typeof MEETING_BOT_STATUSES)[number];
export const MEETING_AUTOJOIN_RULES = ["off", "own_meetings", "internal_only", "all"] as const;
export type MeetingAutoJoinRule = (typeof MEETING_AUTOJOIN_RULES)[number];
/** The disclosure in every bot's name (EU AI Act Art. 50). */
export const MEETING_BOT_DISCLOSURE = "Vixi notes (AI)";

export const SendMeetingBotBody = z.object({
  meetingUrl: z.string().trim().url().max(2000),
  agentId: z.string().uuid().nullable().optional(),
  /** Where the notes are filed (the requester must be an owner/editor); default: the requester's personal Space. */
  spaceId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(200).optional(),
  /** When to join (ISO); default now. */
  joinAt: z.string().datetime({ offset: true }).nullable().optional(),
  /** Attendee emails, when known (the notes' audience is the attendees who are org members). */
  attendees: z.array(z.string().trim().toLowerCase().email().max(254)).max(200).default([]),
});
export type SendMeetingBotBody = z.infer<typeof SendMeetingBotBody>;

export interface MeetingActionItem { text: string; owner: string | null; due: string | null; filed: { kind: "tracker" | "task" | "none"; ref: string | null } }
export interface MeetingNotes {
  summary: string; decisions: string[]; actionItems: MeetingActionItem[];
  /** The knowledge document the notes were filed as. */
  documentId: string | null; spaceId: string | null;
  followUp: { approvalId: string | null; status: "pending" | "approved" | "sent" | "denied" | "expired" | "skipped"; to: string[]; subject: string | null } | null;
  crm: { kind: "proposal" | "approval"; ref: string } | null;
}
export interface MeetingBotDto {
  id: string; orgId: string; requestedBy: string; agentId: string | null; provider: string; meetingUrl: string; platform: string;
  title: string | null; botName: string; status: MeetingBotStatus; source: "manual" | "calendar"; joinAt: string | null;
  spaceId: string | null; attendees: string[]; error: string | null; createdAt: string; updatedAt: string;
  /** Present once the transcript is processed (and only for people allowed to read them). */
  notes: MeetingNotes | null;
}

export const MeetingSettingsBody = z.object({
  /** Join my Google Calendar meetings automatically (still subject to the org's rule). */
  autoJoin: z.boolean(),
  spaceId: z.string().uuid().nullable().optional(),
  agentId: z.string().uuid().nullable().optional(),
  /** Where action items are filed when the tracker is connected: Linear team id, Jira project key or Asana project gid. */
  tracker: z.object({ provider: z.enum(["linear", "jira", "asana"]), target: z.string().trim().min(1).max(200) }).nullable().optional(),
});
export type MeetingSettingsBody = z.infer<typeof MeetingSettingsBody>;
export interface MeetingSettings {
  autoJoin: boolean; spaceId: string | null; agentId: string | null; tracker: { provider: "linear" | "jira" | "asana"; target: string } | null;
  /** The org's per-meeting consent rule (orgs.settings.meetings.autoJoin). */
  orgRule: MeetingAutoJoinRule;
  /** Meeting bots are configured on this deployment (RECALL_* env). */
  configured: boolean;
}

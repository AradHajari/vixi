// Strict response schemas for every client.work method (CONTRACT §2), used by contract.test.ts on both the mock API and
// control. `.strict()` everywhere: an extra or missing key on either side fails, so the mock can't drift from control.
// Request bodies are the @hermes/protocol zod schemas; responses there are TS interfaces, mirrored here. The
// `satisfies`-style checks at the bottom keep these schemas and the protocol interfaces in sync at compile time.
import {
  AGENT_STAGES, CLASSIFICATION_LEVELS, MEETING_AUTOJOIN_RULES, MEETING_BOT_STATUSES, KitWorkflow, MEMBERSHIP_STATUSES, ORG_KINDS, ORG_PLAN_IDS, ROLES, RUN_STATUSES, SOURCE_PROVIDERS, SPACE_KINDS,
  SPACE_ROLES, STEP_ERROR_CODES, STEP_STATUSES, TASK_STATUSES, WORKFLOW_STATUSES, WorkflowGraph, Kit,
} from "@hermes/protocol";
import type * as P from "@hermes/protocol";
import type * as C from "@hermes/client";
import { z } from "zod";

const str = z.string();
const iso = z.string().refine((s) => !Number.isNaN(Date.parse(s)), "ISO date");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.string().min(1);
const uuid = z.string().uuid();
const num = z.number();
const int = z.number().int();
const nul = <T extends z.ZodTypeAny>(t: T) => t.nullable();
const rec = z.record(z.string(), z.unknown());
const o = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict();
const role = z.enum(ROLES);
const classification = z.enum(CLASSIFICATION_LEVELS);
const risk = o({ reversibility: num, money: num, reach: num, sensitivity: num, blast: num, score: num });

// ---- org
export const Org = o({ id: uuid, name: str, slug: str, kind: z.enum(ORG_KINDS), plan: z.enum(ORG_PLAN_IDS), seats: int, settings: rec, createdAt: iso });
export const Membership = o({ orgId: uuid, userId: uuid, role, status: z.enum(MEMBERSHIP_STATUSES), createdAt: iso });
export const OrgCurrent = o({
  org: Org, membership: Membership, permissions: z.array(str), seats: o({ total: int, used: int, available: int }),
  usage: o({ members: int, viewers: int, agents: int, pendingInvites: int }), approvalCeiling: nul(z.enum(["manual", "smart", "auto"])),
});
export const OrgMember = o({ userId: uuid, email: str, name: str, kind: z.enum(["person", "agent"]), role, status: z.enum(MEMBERSHIP_STATUSES), groupIds: z.array(uuid), createdAt: iso });
export const OrgInvite = o({
  id: uuid, email: str, role, groupIds: z.array(uuid), expiresAt: iso, acceptedAt: nul(iso), url: nul(str), createdAt: iso,
  invitedByName: nul(str).optional(), expired: z.literal(true).optional(), emailed: z.boolean().optional(),
});
export const InviteResult = o({ invited: z.array(OrgInvite.extend({ url: str, emailed: z.boolean() })), skipped: z.array(o({ email: str, reason: z.enum(["already_member", "agent", "pending"]) })) });
export const OrgGroup = o({ id: uuid, name: str, parentId: nul(uuid), externalId: nul(str), memberIds: z.array(uuid), createdAt: iso });
export const OrgDomain = o({ domain: str, verifiedAt: nul(iso), autoJoin: z.boolean(), txtRecord: str });
export const LeaveOrg = o({ userId: uuid, status: z.literal("suspended"), delegationsRevoked: int });
export const RemoveMember = o({ userId: uuid, status: z.literal("suspended"), delegationsRevoked: int });
export const OrgSsoView = o({
  kind: nul(z.enum(["oidc", "saml"])), enforce: z.boolean(), breakGlassUserId: nul(uuid), config: rec,
  sp: o({ startUrl: str, redirectUri: str, entityId: str, acsUrl: str, metadataUrl: str, scimBaseUrl: str }),
  scim: o({ enabled: z.boolean(), tokenCreatedAt: nul(iso) }), updatedAt: nul(iso),
});
export const ScimToken = o({ token: str, baseUrl: str, createdAt: iso });
export const OrgBilling = o({
  plan: z.enum(ORG_PLAN_IDS), interval: nul(z.enum(["month", "year"])), status: nul(str), seats: int, seatsUsed: int, seatPriceCents: nul(int),
  currency: z.literal("USD"), pooledCreditsCents: int, caps: o({ enabled: z.boolean(), overage: z.boolean() }), currentPeriodEnd: nul(iso),
});
export const OrgCheckout = o({ subscriptionId: str, status: str, clientSecret: nul(str), publishableKey: nul(str), amountCents: int, currency: z.literal("USD") });
export const KillResult = o({ target: z.enum(["agent", "workflow", "connector", "org"]), id: nul(str), resumed: z.boolean(), affected: int, elapsedMs: num });
export const SlackIntegration = o({ configured: z.boolean(), install: nul(o({ teamId: str, teamName: nul(str), status: str, disabledReason: nul(str), installedAt: iso })) });
export const SlackInstallUrl = o({ url: str });
export const ChatIntegration = o({ configured: z.boolean(), install: nul(o({ externalId: str, name: nul(str), domains: z.array(str), status: str, disabledReason: nul(str), installedAt: iso })) });
const meetingNotes = o({
  summary: str, decisions: z.array(str),
  actionItems: z.array(o({ text: str, owner: nul(str), due: nul(str), filed: o({ kind: z.enum(["tracker", "task", "none"]), ref: nul(str) }) })),
  documentId: nul(uuid), spaceId: nul(uuid),
  followUp: nul(o({ approvalId: nul(uuid), status: z.enum(["pending", "approved", "sent", "denied", "expired", "skipped"]), to: z.array(str), subject: nul(str) })),
  crm: nul(o({ kind: z.enum(["proposal", "approval"]), ref: str })),
});
export const MeetingBot = o({
  id: uuid, orgId: uuid, requestedBy: uuid, agentId: nul(uuid), provider: str, meetingUrl: str, platform: str, title: nul(str), botName: str.refine((x) => x.endsWith("Vixi notes (AI)")),
  status: z.enum(MEETING_BOT_STATUSES), source: z.enum(["manual", "calendar"]), joinAt: nul(iso), spaceId: nul(uuid), attendees: z.array(str), error: nul(str),
  createdAt: iso, updatedAt: iso, notes: nul(meetingNotes),
});
export const MeetingSettings = o({
  autoJoin: z.boolean(), spaceId: nul(uuid), agentId: nul(uuid), tracker: nul(o({ provider: z.enum(["linear", "jira", "asana"]), target: str })),
  orgRule: z.enum(MEETING_AUTOJOIN_RULES), configured: z.boolean(),
});

// ---- knowledge
export const Space = o({ id: uuid, name: str, kind: z.enum(SPACE_KINDS), description: nul(str), classification, discoverable: z.boolean(), ownerId: nul(uuid), role: nul(z.enum(SPACE_ROLES)), createdAt: iso });
export const SpaceMember = o({ principalType: z.enum(["user", "group", "org"]), principalId: nul(uuid), role: z.enum(SPACE_ROLES) });
export const Source = o({
  id: uuid, spaceId: uuid, provider: z.enum(SOURCE_PROVIDERS), connectionRef: nul(str), config: rec, status: str, lastSyncedAt: nul(iso), error: nul(str),
  documents: int.optional(), createdAt: iso,
});
export const SpaceDetail = Space.extend({ members: z.array(SpaceMember), sources: z.array(Source) }).strict();
export const UploadResult = o({ document: o({ id: uuid, title: str, mime: nul(str), classification, indexed: z.boolean() }), sourceId: uuid });
export const SearchResult = o({
  chunkId: int, documentId: uuid, title: str, url: nul(str), snippet: str, space: str, spaceId: uuid, owner: nul(str), updatedAt: nul(iso), classification, score: num,
});
export const Citation = o({ n: int, chunkId: int, documentId: uuid, title: str, url: nul(str), owner: nul(str), updatedAt: nul(iso), space: str, classification });
export const AnswerResult = o({
  answer_md: str, citations: z.array(Citation), confidence: z.number().min(0).max(1), verifiedAnswerId: uuid.optional(),
  restrictedHints: z.array(o({ documentTitleRedacted: z.literal(true), ownerName: nul(str), ownerId: nul(uuid), documentId: uuid })), gapId: uuid.optional(), conflictNote: nul(str),
});
export const AccessRequest = o({
  id: uuid, documentId: uuid, requesterId: uuid, ownerId: nul(uuid), reason: str, status: z.enum(["pending", "approved", "denied"]), decidedAt: nul(iso), createdAt: iso,
  sharedInSource: z.boolean().optional(), needsSpaceAccess: z.boolean().optional(), documentTitle: str.optional(), requesterName: str.optional(), spaceId: uuid.optional(), spaceName: str.optional(),
});
export const AccessRequestList = o({ mine: z.array(AccessRequest), toDecide: z.array(AccessRequest) });
export const VerifiedAnswer = o({
  id: uuid, spaceId: nul(uuid), question: str, answer_md: str,
  citations: z.array(o({ n: int, documentId: uuid, chunkId: int.optional(), title: str.optional(), url: nul(str).optional() })),
  status: z.enum(["draft", "verified", "archived"]), verifiedBy: nul(uuid), verifiedAt: nul(iso), reviewAt: nul(iso), createdAt: iso,
});
export const Gap = o({ id: uuid, spaceId: nul(uuid), question: str, count: int, lastAskedAt: iso, status: z.enum(["open", "drafted", "closed"]), assignee: nul(uuid) });
export const Conflict = o({ id: uuid, docA: uuid, docB: uuid, titleA: str, titleB: str, summary: str, status: str, createdAt: iso });
export const Memory = o({ id: uuid, scope: z.enum(["agent", "team", "org"]), scopeId: nul(uuid), text: str, createdAt: iso, score: num.optional() });
const severity = z.enum(["low", "medium", "high", "critical"]);
export const ExposureFinding = o({
  id: uuid, sourceId: str, provider: str, documentId: nul(uuid), kind: z.enum(["link_public", "anyone_in_org", "external_guest", "secret_in_channel", "everyone_group", "stale_share"]), severity,
  detail: z.object({ resource: str, location: str, description: str, fix: str, owner: str.optional(), url: nul(str).optional(), categories: z.array(str).optional() }).passthrough(),
  status: z.enum(["open", "fixed", "ignored"]), foundAt: iso, lastSeenAt: nul(iso), fixedAt: nul(iso), ignoredAt: nul(iso), fixResult: nul(str),
});
export const ExposureSummary = o({
  open: int, fixed: int, ignored: int, bySeverity: o({ low: int, medium: int, high: int, critical: int }), byProvider: z.record(z.string(), int), byKind: z.record(z.string(), int),
  top: z.array(ExposureFinding), lastScanAt: nul(iso), headline: str,
});

// ---- agents
export const AgentStats = o({ tasksDone: int, proposals: int, accepted: int, waiting: int, lastTask: nul(o({ id: uuid, title: str, status: z.enum(TASK_STATUSES), at: iso })) });
export const Agent = o({
  id: uuid, orgId: uuid, ownerId: uuid, name: str, avatar: nul(str), job: str, summary: nul(str), template: nul(str), stage: z.enum(AGENT_STAGES), spaceIds: z.array(uuid), spacesNone: z.boolean(), tools: z.array(str),
  browserDomains: o({ allow: z.array(str), deny: z.array(str) }), budgetCentsMonth: int, spentCentsMonth: int, schedule: nul(rec), mailbox: nul(str),
  digest: nul(o({ cadence: str, channel: str })), createdAt: iso, updatedAt: iso, stats: AgentStats,
});
export const AgentTask = o({
  id: uuid, agentId: uuid, source: str, requestedBy: nul(uuid), title: str, input: rec, status: z.enum(TASK_STATUSES), proposal: nul(rec), accepted: nul(z.boolean()),
  result: nul(rec), costCents: int, startedAt: nul(iso), finishedAt: nul(iso), createdAt: iso,
});
export const Scorecard = o({
  agentId: uuid, tasksDone: int, tasksFailed: int, proposals: o({ total: int, decided: int, accepted: int }), acceptRate: nul(num), avgCostCents: nul(num), escalations: int,
  hoursSaved: num, baselineMinutesPerTask: num, spentCentsMonth: int, budgetCentsMonth: int, promotion: o({ eligible: z.boolean(), needed: int, rate: num }),
});
export const Delegation = o({ id: uuid, agentId: uuid, grantorId: uuid, tools: z.array(str), resources: z.record(z.string(), z.array(str)), expiresAt: iso, revokedAt: nul(iso), createdAt: iso });
export const Kits = z.array(Kit);

// ---- workflows
const stepState = o({
  status: z.enum(STEP_STATUSES), attempts: int, idemKey: str, startedAt: iso.optional(), finishedAt: iso.optional(), retryAt: iso.optional(), output: z.unknown().optional(),
  error: str.optional(), fault: z.enum(["our", "their"]).optional(), wait: o({ kind: z.enum(["approval", "agent_task"]), id: str, deadline: iso }).optional(),
  dryRun: z.boolean().optional(), wouldDo: z.unknown().optional(), policy: o({ decision: str, reason: str, approvalId: str.optional(), dlp: str.optional() }).optional(),
  costCents: num.optional(), evidenceRef: str.optional(),
});
export const Workflow = o({
  id: uuid, orgId: uuid, ownerId: uuid, agentId: nul(uuid), name: str, description: nul(str), version: int, graph: WorkflowGraph, trigger: nul(rec), status: z.enum(WORKFLOW_STATUSES),
  budgetCentsRun: nul(int), source: nul(o({ kit: str, workflow: str })), webhookUrl: nul(str), createdAt: iso, updatedAt: iso,
});
export const WorkflowVersion = o({ version: int, name: str, description: nul(str), graph: WorkflowGraph, budgetCentsRun: nul(int), createdBy: nul(uuid), createdAt: iso });
export const WorkflowRun = o({
  id: uuid, workflowId: uuid, version: int, mode: z.enum(["live", "dry"]), status: z.enum(RUN_STATUSES), triggerPayload: nul(rec), steps: z.record(z.string(), stepState),
  costCents: num, estimateCents: num, billed: z.boolean(), error: nul(str), replayOf: nul(uuid),
  errorCode: nul(z.enum(STEP_ERROR_CODES)), errorStep: nul(str), startedAt: nul(iso), finishedAt: nul(iso), createdAt: iso,
});
export const DryRun = o({ dryRun: z.literal(true), run: WorkflowRun, wouldDo: z.array(o({ nodeId: str, wouldDo: z.unknown(), policy: z.unknown().nullable() })) });
export const StartRun = z.union([WorkflowRun, DryRun]);
export const CostEstimate = o({ perRunCents: num, perRunMaxCents: num, runsPerMonth: nul(num), monthlyCents: nul(num), breakdown: z.array(o({ nodeId: str, type: str, cents: num })) });
export const Estimate = CostEstimate.extend({ budgetCentsRun: nul(int) }).strict();
export const Compile = o({ name: str, description: str, graph: WorkflowGraph, estimate: CostEstimate, warnings: z.array(str) });
export const WorkflowFile = o({ fileId: str, filename: str, mime: str, size: int });
export const FromKit = o({ agent: Agent, workflows: z.array(Workflow), missingConnections: z.array(o({ anyOf: z.array(str), why: str })) });
void KitWorkflow;

// ---- governance
export const Policy = o({ id: uuid, scope: z.enum(["org", "role", "group", "agent", "workflow"]), scopeId: nul(str), rules: rec, updatedBy: nul(uuid), updatedAt: iso });
export const Approval = o({
  id: uuid, orgId: uuid, requesterId: uuid, approverId: nul(uuid), onBehalfOf: nul(uuid), runRef: rec, tool: str, argsPreview: rec, risk, tainted: z.boolean(), reason: nul(str),
  status: z.enum(["pending", "approved", "denied", "expired"]), channel: nul(str), note: nul(str), decidedBy: nul(uuid), requiresPasskey: z.boolean(), decidedAt: nul(iso), expiresAt: iso, createdAt: iso,
  requesterName: z.string().min(1), requesterKind: z.enum(["person", "agent"]), onBehalfOfName: nul(str),
});
export const PasskeyOptions = z.object({ challenge: str }).passthrough();
export const AuditEvent = o({ id: int, at: iso, actor: str, action: str, userId: nul(uuid), target: nul(str), onBehalfOf: nul(uuid), evidenceRef: nul(str), meta: nul(rec) });
export const AuditPage = o({ events: z.array(AuditEvent), nextCursor: nul(int) });
export const AuditExport = o({ id: uuid, kind: z.enum(["s3", "splunk", "datadog", "webhook"]), config: rec, cursor: int, status: str, lastError: nul(str), lastRunAt: nul(iso), createdAt: iso });
export const Analytics = o({
  from: day, to: day, adoption: o({ members: int, peakDailyActive: num, activeUserDays: num }),
  questions: o({ asked: num, searches: num, answersWithCitations: num, citedRate: nul(num) }),
  tasksByAgent: z.array(o({ agentId: uuid, name: str, stage: z.enum(AGENT_STAGES), done: num, hoursSaved: num })),
  tasks: o({ done: num, failed: num, proposalsAccepted: num, proposalsRejected: num }), hoursSaved: num,
  spend: o({ totalCents: num, byAgent: z.array(o({ agentId: uuid, name: str, cents: num, monthCents: num, budgetCents: num })), byTeam: z.array(o({ groupId: uuid, name: str, cents: num })) }),
  knowledgeHealth: o({ coverage: nul(num), staleness: nul(num), openGaps: nul(num), documents: nul(num), staleDocuments: nul(num), verifiedAnswers: nul(num), answersDueReview: nul(num), openConflicts: nul(num) }),
  risk: o({ blockedActions: num, approvalsRequested: num, approvalsDenied: num, approvalsExpired: num, taintedRuns: num, escalations: num, dlpHits: num, exposureFixes: num }),
  series: z.array(o({ day, questions: num, answersCited: num, searches: num, activeUsers: num, tasksDone: num, hoursSaved: num, spendCents: num })),
});
export const Void = z.undefined();

// ---- compile-time: schema ⇔ protocol interface (a field added on one side only breaks `tsc`)
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Ok<T extends true> = T;
type Out<S extends z.ZodTypeAny> = z.output<S>;
export type _Checks = [
  Ok<Same<Out<typeof Space>, P.Space>>, Ok<Same<Out<typeof SearchResult>, P.SearchResult>>, Ok<Same<Out<typeof Citation>, P.Citation>>,
  Ok<Same<Out<typeof AccessRequest>, P.AccessRequest>>, Ok<Same<Out<typeof Memory>, P.Memory>>, Ok<Same<Out<typeof Gap>, P.KnowledgeGap>>,
  Ok<Same<Out<typeof Conflict>, P.KnowledgeConflict>>, Ok<Same<Out<typeof Scorecard>, P.Scorecard>>, Ok<Same<Out<typeof Delegation>, P.DelegationDto>>,
  Ok<Same<Out<typeof AuditEvent>, P.AuditEventDto>>, Ok<Same<Out<typeof KillResult>, P.KillResult>>, Ok<Same<Out<typeof ScimToken>, P.ScimTokenResult>>,
  Ok<Same<Out<typeof ExposureSummary>["bySeverity"], C.ExposureSummary["bySeverity"]>>,
];

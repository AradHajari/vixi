// Vixi AI for Work client: typed methods for every work endpoint in docs/enterprise/CONTRACT.md §2.
// Request bodies and response shapes are the @hermes/protocol types the control API uses, so the client, the mock API
// (packages/mock-api/src/work.ts) and control agree; services/control/test/contract.test.ts checks every method
// against both. Exposure keeps local types here (no protocol DTO yet).
import type {
  AccessRequest, AccessRequestList, AgentDto, AgentStage, AgentTaskDto, AnalyticsOverview, AnswerChannel, AnswerResult, ApprovalDto,
  AuditEventDto, AuditExportInput, AuditExportDto, ClassificationLevel, CreateAgentBody, DelegationDto, InviteResult, Kit, KillResult,
  KnowledgeConflict, KnowledgeGap, Membership, Memory, MyInvite, Org, OrgBilling, OrgCheckoutResult, OrgCurrent, OrgDomain, OrgGroup, OrgInvite,
  OrgMember, OrgPlanId, OrgSsoView, PatchAgentBody, PolicyDto, PolicyRulesInput, PolicyScope, PutSsoInput, Role, ScimTokenResult, Scorecard, SlackIntegrationView,
  ChatIntegrationView, MeetingBotDto, MeetingSettings,
  NotionWebhookState, SearchResult, Source, SourceProvider, Space, SpaceDetail, SpaceKind, SpaceMember, SpaceMemberInput, SpaceRole, TASK_SOURCES, TaskStatus,
  UploadResult, VerifiedAnswer, WorkflowNodeType, CostEstimate, DryRunResult, FromKitResultDto, WorkflowCompileResult, WorkflowDto, WorkflowFileDto,
  WorkflowGraph, WorkflowRunDto, WorkflowStatus, WorkflowVersionDto,
} from "@hermes/protocol";

export type { SpaceKind, SpaceRole, SourceProvider };
export type SpaceClassification = ClassificationLevel;
export type KillTarget = KillResult["target"];
export interface PersonRef { id: string; name: string; kind?: "person" | "agent" }

// ---------- request bodies (the protocol zod inputs, written out so callers needn't depend on zod) ----------
export interface CreateSpaceInput {
  name: string; kind: Exclude<SpaceKind, "personal">; description?: string; classification?: ClassificationLevel; discoverable?: boolean;
  members?: Array<{ principalType: SpaceMemberInput["principalType"]; principalId?: string | null; role?: SpaceRole }>;
}
export interface PatchSpaceInput { name?: string; description?: string | null; classification?: ClassificationLevel; discoverable?: boolean }
export interface UploadFileInput { name: string; mime?: string; contentBase64: string; classification?: ClassificationLevel }
export interface SaveAnswerInput { question: string; answer_md: string; spaceId: string; citations?: Array<{ n: number; documentId: string; chunkId?: number }> }
export interface RememberInput { text: string; scope?: Memory["scope"]; teamId?: string; sourceDocumentIds?: string[] }
export type CreateAgentInput = Omit<CreateAgentBody, "spaceIds"> & { spaceIds?: string[] };
export type PatchAgentInput = PatchAgentBody;
export interface SendMeetingBotInput { meetingUrl: string; agentId?: string | null; spaceId?: string | null; title?: string; joinAt?: string | null; attendees?: string[] }
export interface MeetingSettingsInput { autoJoin: boolean; spaceId?: string | null; agentId?: string | null; tracker?: { provider: "linear" | "jira" | "asana"; target: string } | null }
export interface DelegateBody { agentId: string; tools: string[]; resources?: Record<string, string[]>; expiresAt: string }
export interface PutPolicyInput { scope: PolicyScope; scopeId?: string | null; rules: PolicyRulesInput }
/** Money approvals: a passkey assertion (web, for `approvalPasskeyOptions`) or the phone's payment key signing `approvalProofString(id, userId, ts)` (ts in seconds). */
export type ApprovalProof = { kind: "passkey"; response: Record<string, unknown> } | { kind: "device"; sig: string; ts: number };
export interface DecideApprovalBody { approve: boolean; note?: string; proof?: ApprovalProof }
export interface LeaveResult { userId: string; status: "suspended"; delegationsRevoked: number }
export interface AuditQueryInput { actor?: string; action?: string; userId?: string; from?: string; to?: string; cursor?: number; limit?: number }
export interface AuditPage { events: AuditEventDto[]; nextCursor: number | null }
export interface CreateWorkflowInput { name: string; description?: string; agentId?: string | null; graph: WorkflowGraph; status?: "draft" | "active"; budgetCentsRun?: number | null }
export interface PatchWorkflowInput { name?: string; description?: string | null; agentId?: string | null; graph?: WorkflowGraph; status?: WorkflowStatus; budgetCentsRun?: number | null }
export interface FromKitInput { kitId: string; ownerId?: string; name?: string; spaceIds?: string[]; connections?: Record<string, string> }
/** A live run answers with the run (202); a dry run runs at once and answers with what it would have done. */
export type StartRunResult = WorkflowRunDto | DryRunResult;
export const isDryRun = (r: StartRunResult): r is DryRunResult => (r as DryRunResult).dryRun === true;

// ---------- PENDING (no control implementation yet; the mock serves these) ----------
// ---------- exposure report (routes/exposure.ts, services/exposure) ----------
export type ExposureKind = "link_public" | "anyone_in_org" | "external_guest" | "secret_in_channel" | "everyone_group" | "stale_share";
export type ExposureSeverity = "low" | "medium" | "high" | "critical";
export interface ExposureFinding {
  id: string; sourceId: string; provider: string; documentId: string | null; kind: ExposureKind; severity: ExposureSeverity;
  detail: { resource: string; location: string; description: string; fix: string; owner?: string; url?: string | null; categories?: string[] };
  status: "open" | "fixed" | "ignored"; foundAt: string; lastSeenAt: string | null; fixedAt: string | null; ignoredAt: string | null;
  /** What the fix did: removed_share | already_removed | deleted_message | notified_poster | notified_owner | resolved_in_source. */
  fixResult: string | null;
}
export interface ExposureSummary {
  open: number; fixed: number; ignored: number; bySeverity: Record<ExposureSeverity, number>;
  byProvider: Record<string, number>; byKind: Record<string, number>;
  /** The 10 worst open risks: severity, then most recent. */
  top: ExposureFinding[]; lastScanAt: string | null; headline: string;
}
export interface ExposureFilters { status?: ExposureFinding["status"]; severity?: ExposureSeverity; provider?: string; kind?: ExposureKind; sourceId?: string; limit?: number }
export interface ExposureScanResult { sourceId: string; provider: string; status: "done" | "queued"; findings: number; summary: ExposureSummary }

/** Client methods with no control route yet (the contract test skips them; CONTRACT §2 lists them as pending). */
export const PENDING_WORK_METHODS: readonly string[] = [];

type Req = <T>(path: string, init?: { method?: string; json?: unknown }) => Promise<T>;
const enc = encodeURIComponent;
const qs = (o: Record<string, string | number | boolean | undefined | null>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
};

/** `client.work.*`: all requests go to the control API with the user's bearer token. */
export class WorkApi {
  constructor(private req: Req, private rawFetch: (path: string) => Promise<Response>) {}

  // ---- org
  createOrg(body: { name: string; domain?: string; kind?: "company" | "school" }) { return this.req<OrgCurrent>("/v1/orgs", { method: "POST", json: body }); }
  /** The caller's org, or null when they aren't in one (403/404). */
  async currentOrg(): Promise<OrgCurrent | null> {
    try {
      const r = await this.req<OrgCurrent | { org: null }>("/v1/orgs/mine");
      return r.org ? (r as OrgCurrent) : null;
    } catch (e) {
      const s = (e as { status?: number }).status;
      if (s !== 404) throw e;
    }
    // Older servers have no /orgs/mine.
    try { return await this.req<OrgCurrent>("/v1/orgs/current"); } catch (e) {
      const s = (e as { status?: number }).status;
      if (s === 403 || s === 404) return null;
      throw e;
    }
  }
  updateOrg(body: { name?: string; settings?: Record<string, unknown> }) { return this.req<OrgCurrent>("/v1/orgs/current", { method: "PATCH", json: body }); }
  members() { return this.req<{ members: OrgMember[] }>("/v1/orgs/current/members").then((r) => r.members); }
  updateMember(userId: string, body: { role?: Role; status?: "active" | "suspended" }) { return this.req<Membership>(`/v1/orgs/current/members/${enc(userId)}`, { method: "PATCH", json: body }); }
  /** Leave the organization yourself (offboarding runs as for a removal); the last owner gets a 409. */
  leaveOrg() { return this.req<LeaveResult>("/v1/orgs/current/leave", { method: "POST", json: {} }); }
  removeMember(userId: string) { return this.req<{ userId: string; status: "suspended"; delegationsRevoked: number }>(`/v1/orgs/current/members/${enc(userId)}`, { method: "DELETE" }); }
  invites() { return this.req<{ invites: OrgInvite[] }>("/v1/orgs/current/invites").then((r) => r.invites); }
  invite(body: { emails: string[]; role: Role; groupIds?: string[] }) { return this.req<InviteResult>("/v1/orgs/current/invites", { method: "POST", json: { groupIds: [], ...body } }); }
  revokeInvite(id: string) { return this.req<void>(`/v1/orgs/current/invites/${enc(id)}`, { method: "DELETE" }); }
  acceptInvite(token: string) { return this.req<OrgCurrent>(`/v1/invites/${enc(token)}/accept`, { method: "POST", json: {} }); }
  /** Sends a pending invite again (same link; a new one for invites that predate sealed links) and moves its expiry. */
  resendInvite(id: string) { return this.req<OrgInvite>(`/v1/orgs/current/invites/${enc(id)}/resend`, { method: "POST", json: {} }); }
  /** Invites addressed to the signed-in person's verified email (no token). */
  myInvites() { return this.req<{ invites: MyInvite[] }>("/v1/invites/mine").then((r) => r.invites); }
  acceptMyInvite(id: string) { return this.req<OrgCurrent>(`/v1/invites/mine/${enc(id)}/accept`, { method: "POST", json: {} }); }
  groups() { return this.req<{ groups: OrgGroup[] }>("/v1/orgs/current/groups").then((r) => r.groups); }
  createGroup(body: { name: string; parentId?: string | null }) { return this.req<OrgGroup>("/v1/orgs/current/groups", { method: "POST", json: body }); }
  updateGroup(id: string, body: { name?: string; parentId?: string | null }) { return this.req<OrgGroup>(`/v1/orgs/current/groups/${enc(id)}`, { method: "PATCH", json: body }); }
  deleteGroup(id: string) { return this.req<void>(`/v1/orgs/current/groups/${enc(id)}`, { method: "DELETE" }); }
  setGroupMembers(id: string, userIds: string[]) { return this.req<OrgGroup>(`/v1/orgs/current/groups/${enc(id)}/members`, { method: "PUT", json: { userIds } }); }
  domains() { return this.req<{ domains: OrgDomain[] }>("/v1/orgs/current/domains").then((r) => r.domains); }
  addDomain(domain: string, autoJoin = true) { return this.req<OrgDomain>("/v1/orgs/current/domains", { method: "POST", json: { domain, autoJoin } }); }
  verifyDomain(domain: string) { return this.req<OrgDomain>(`/v1/orgs/current/domains/${enc(domain)}/verify`, { method: "POST", json: {} }); }
  /** Owner / security admin only. */
  sso() { return this.req<OrgSsoView>("/v1/orgs/current/sso"); }
  /** Saving OIDC runs a test connection (discovery + JWKS); SAML parses the metadata. */
  saveSso(body: PutSsoInput) { return this.req<OrgSsoView>("/v1/orgs/current/sso", { method: "PUT", json: body }); }
  deleteSso() { return this.req<void>("/v1/orgs/current/sso", { method: "DELETE" }); }
  /** Rotates the SCIM bearer; the token is returned once. */
  rotateScimToken() { return this.req<ScimTokenResult>("/v1/orgs/current/sso/scim-token", { method: "POST", json: {} }); }
  revokeScimToken() { return this.req<void>("/v1/orgs/current/sso/scim-token", { method: "DELETE" }); }
  /** The org's Slack app install (members.read). */
  slackIntegration() { return this.req<SlackIntegrationView>("/v1/integrations/slack"); }
  /** Slack OAuth URL to open (org.manage); Slack returns to /app/work/admin?slack=installed|error. 501 when not configured. */
  slackInstallUrl() { return this.req<{ url: string }>("/v1/integrations/slack/install"); }
  disconnectSlack() { return this.req<void>("/v1/integrations/slack", { method: "DELETE" }); }
  /** The org's Microsoft Teams app install (members.read). */
  teamsIntegration() { return this.req<ChatIntegrationView>("/v1/integrations/teams"); }
  /** Microsoft admin-consent link to open (org.manage); it returns to /app/work/admin/teams?teams=installed|error. 501 when not configured. */
  teamsInstallUrl() { return this.req<{ url: string }>("/v1/integrations/teams/install"); }
  disconnectTeams() { return this.req<void>("/v1/integrations/teams", { method: "DELETE" }); }
  /** The org's Google Chat app install (members.read). */
  gchatIntegration() { return this.req<ChatIntegrationView>("/v1/integrations/gchat"); }
  /** Connects the org's verified domains and returns the app's Workspace Marketplace link (org.manage). 409 without a verified domain. */
  gchatInstallUrl() { return this.req<{ url: string }>("/v1/integrations/gchat/install"); }
  disconnectGchat() { return this.req<void>("/v1/integrations/gchat", { method: "DELETE" }); }
  billing() { return this.req<OrgBilling>("/v1/orgs/current/billing"); }
  checkout(body: { plan: OrgPlanId; seats: number; interval: "month" | "year" }) { return this.req<OrgCheckoutResult>("/v1/orgs/current/billing/checkout", { method: "POST", json: body }); }
  /** After paying the first invoice in the browser (Stripe.js), or `{fake}` in test mode: applies the new seats. */
  confirmCheckout(body: { fake?: "complete" | "fail" } = {}) { return this.req<OrgBilling>("/v1/orgs/current/billing/confirm", { method: "POST", json: body }); }
  /** `id` is required except for the whole org; `resume` undoes a kill. */
  kill(target: KillTarget, id?: string | null, opts: { resume?: boolean; reason?: string } = {}) {
    return this.req<KillResult>("/v1/orgs/current/kill", { method: "POST", json: { target, ...(id ? { id } : {}), ...opts } });
  }

  // ---- meeting teammate
  /** Sends "<teammate> · Vixi notes (AI)" to a Zoom / Meet / Teams / Webex meeting (now, or at joinAt). 501 when not configured. */
  sendMeetingBot(body: SendMeetingBotInput) { return this.req<MeetingBotDto>("/v1/meetings/bot", { method: "POST", json: body }); }
  /** Meetings I sent a bot to, organized, or attended (notes shared with me). */
  meetingBots() { return this.req<MeetingBotDto[]>("/v1/meetings/bots"); }
  /** One meeting with its notes, decisions and action items (requester, organizer and attendees only). */
  meetingNotes(id: string) { return this.req<MeetingBotDto>(`/v1/meetings/bots/${enc(id)}`); }
  meetingSettings() { return this.req<MeetingSettings>("/v1/meetings/settings"); }
  saveMeetingSettings(body: MeetingSettingsInput) { return this.req<MeetingSettings>("/v1/meetings/settings", { method: "PUT", json: body }); }

  // ---- knowledge
  spaces() { return this.req<{ spaces: Space[] }>("/v1/spaces").then((r) => r.spaces); }
  /** Ids of the Spaces another person can read (agents.manage): the teammate wizard limits a chosen owner's Spaces. */
  spaceIdsFor(userId: string) { return this.req<{ spaceIds: string[] }>(`/v1/spaces?for=${enc(userId)}`).then((r) => r.spaceIds); }
  /** One Space with its members and sources. */
  space(id: string) { return this.req<SpaceDetail>(`/v1/spaces/${enc(id)}`); }
  createSpace(body: CreateSpaceInput) { return this.req<Space>("/v1/spaces", { method: "POST", json: body }); }
  updateSpace(id: string, body: PatchSpaceInput) { return this.req<Space>(`/v1/spaces/${enc(id)}`, { method: "PATCH", json: body }); }
  spaceMembers(id: string) { return this.req<{ members: SpaceMember[] }>(`/v1/spaces/${enc(id)}/members`).then((r) => r.members); }
  setSpaceMembers(id: string, members: Array<Pick<SpaceMember, "principalType" | "principalId" | "role">>) {
    return this.req<{ members: SpaceMember[] }>(`/v1/spaces/${enc(id)}/members`, { method: "PUT", json: { members } }).then((r) => r.members);
  }
  sources(spaceId: string) { return this.req<{ sources: Source[] }>(`/v1/spaces/${enc(spaceId)}/sources`).then((r) => r.sources); }
  /** Uploads have no connection (`connectionRef` null); others take `org:<id>` or `user:<connection>`. */
  addSource(spaceId: string, body: { provider: SourceProvider; connectionRef?: string | null; config?: Record<string, unknown> }) {
    return this.req<Source>(`/v1/spaces/${enc(spaceId)}/sources`, { method: "POST", json: { config: {}, ...body } });
  }
  syncSource(id: string) { return this.req<Source>(`/v1/sources/${enc(id)}/sync`, { method: "POST", json: {} }); }
  removeSource(id: string) { return this.req<void>(`/v1/sources/${enc(id)}`, { method: "DELETE" }); }
  notionWebhook(id: string) { return this.req<NotionWebhookState>(`/v1/sources/${enc(id)}/webhook/notion`); }
  /** The token Notion accepted in its "Verify subscription" dialog: from then on only it signs events. */
  confirmNotionWebhook(id: string, verificationToken: string) { return this.req<{ verified: true }>(`/v1/sources/${enc(id)}/webhook/notion`, { method: "POST", json: { verificationToken } }); }
  rejectNotionWebhook(id: string, verificationToken: string) { return this.req<NotionWebhookState>(`/v1/sources/${enc(id)}/webhook/notion/reject`, { method: "POST", json: { verificationToken } }); }
  /** PDF, DOCX, XLSX, Markdown, text, HTML or CSV, up to 20 MB (base64). Creates the Space's upload source if needed. */
  uploadFile(spaceId: string, body: UploadFileInput) { return this.req<UploadResult>(`/v1/spaces/${enc(spaceId)}/files`, { method: "POST", json: body }); }
  deleteDocument(id: string) { return this.req<void>(`/v1/knowledge/documents/${enc(id)}`, { method: "DELETE" }); }
  search(query: string, opts: { spaceIds?: string[]; limit?: number } = {}) { return this.req<{ results: SearchResult[] }>("/v1/knowledge/search", { method: "POST", json: { query, ...opts } }).then((r) => r.results); }
  answer(question: string, opts: { spaceIds?: string[]; channel?: AnswerChannel } = {}) { return this.req<AnswerResult>("/v1/knowledge/answer", { method: "POST", json: { question, ...opts } }); }
  requestAccess(documentId: string, reason: string) { return this.req<AccessRequest>("/v1/knowledge/access-requests", { method: "POST", json: { documentId, reason } }); }
  /** `mine`: what I asked for; `toDecide`: pending requests for documents I own (with title and requester name). */
  accessRequests() { return this.req<AccessRequestList>("/v1/knowledge/access-requests"); }
  decideAccess(id: string, approve: boolean) { return this.req<AccessRequest>(`/v1/knowledge/access-requests/${enc(id)}/decide`, { method: "POST", json: { approve } }); }
  answers(status?: VerifiedAnswer["status"]) { return this.req<{ answers: VerifiedAnswer[] }>(`/v1/knowledge/answers${qs({ status })}`).then((r) => r.answers); }
  saveAnswer(body: SaveAnswerInput) { return this.req<VerifiedAnswer>("/v1/knowledge/answers", { method: "POST", json: body }); }
  verifyAnswer(id: string, body: { reviewAt?: string; answer_md?: string } = {}) { return this.req<VerifiedAnswer>(`/v1/knowledge/answers/${enc(id)}/verify`, { method: "POST", json: body }); }
  gaps() { return this.req<{ gaps: KnowledgeGap[] }>("/v1/knowledge/gaps").then((r) => r.gaps); }
  /** Drafts an answer for the gap from sources the caller can read (a draft verified answer). */
  draftGap(id: string) { return this.req<VerifiedAnswer>(`/v1/knowledge/gaps/${enc(id)}/draft`, { method: "POST", json: {} }); }
  conflicts() { return this.req<{ conflicts: KnowledgeConflict[] }>("/v1/knowledge/conflicts").then((r) => r.conflicts); }
  memories(scope?: Memory["scope"]) { return this.req<{ memories: Memory[] }>(`/v1/knowledge/memories${qs({ scope })}`).then((r) => r.memories); }
  remember(body: RememberInput) { return this.req<Memory>("/v1/knowledge/memories", { method: "POST", json: body }); }
  forget(id: string) { return this.req<void>(`/v1/knowledge/memories/${enc(id)}`, { method: "DELETE" }); }
  /** Scan one source (200 when done inline, 202 `queued` with a worker). */
  scanExposure(sourceId: string) { return this.req<ExposureScanResult>("/v1/exposure/scan", { method: "POST", json: { sourceId } }); }
  /** The free report for a fresh org: scan a whole workspace connection (`org:<id>`, e.g. Google Drive) without a Space. */
  scanExposureConnection(connectionRef: string) { return this.req<ExposureScanResult>("/v1/exposure/scan", { method: "POST", json: { connectionRef } }); }
  exposureFindings(filters: ExposureFilters = {}) { return this.req<{ findings: ExposureFinding[]; summary: ExposureSummary }>(`/v1/exposure/findings${qs({ ...filters })}`).then((r) => r.findings); }
  /** Counts by severity / provider / kind, the 10 worst open risks and a one-line headline. */
  exposureSummary() { return this.req<ExposureSummary>("/v1/exposure/summary"); }
  /** Runs the fix through the source's connector (idempotent). */
  fixExposure(id: string) { return this.req<ExposureFinding>(`/v1/exposure/findings/${enc(id)}/fix`, { method: "POST", json: {} }); }
  ignoreExposure(id: string, reason?: string) { return this.req<ExposureFinding>(`/v1/exposure/findings/${enc(id)}/ignore`, { method: "POST", json: reason ? { reason } : {} }); }

  // ---- agents (AI teammates)
  agents() { return this.req<{ agents: AgentDto[] }>("/v1/agents").then((r) => r.agents); }
  agent(id: string) { return this.req<AgentDto>(`/v1/agents/${enc(id)}`); }
  /** `job` may be left out when `template` (a kit id) supplies it; the kit also fills tools, budget and digest. */
  createAgent(body: CreateAgentInput) { return this.req<AgentDto>("/v1/agents", { method: "POST", json: body }); }
  updateAgent(id: string, body: PatchAgentInput) { return this.req<AgentDto>(`/v1/agents/${enc(id)}`, { method: "PATCH", json: body }); }
  /** Retires the teammate (final). */
  deleteAgent(id: string) { return this.req<void>(`/v1/agents/${enc(id)}`, { method: "DELETE" }); }
  /** Promotion from shadow needs ≥10 reviewed proposals at ≥80% accepted; `override` (agents.manage) skips the rule. */
  setStage(id: string, stage: AgentStage, opts: { override?: boolean; reason?: string } = {}) { return this.req<AgentDto>(`/v1/agents/${enc(id)}/stage`, { method: "POST", json: { stage, ...opts } }); }
  createTask(agentId: string, body: { title: string; input?: Record<string, unknown>; source?: (typeof TASK_SOURCES)[number] }) { return this.req<AgentTaskDto>(`/v1/agents/${enc(agentId)}/tasks`, { method: "POST", json: { input: {}, ...body } }); }
  tasks(agentId: string, q: { status?: TaskStatus; proposals?: boolean; limit?: number } = {}) { return this.req<{ tasks: AgentTaskDto[] }>(`/v1/agents/${enc(agentId)}/tasks${qs(q)}`).then((r) => r.tasks); }
  acceptTask(agentId: string, taskId: string, note?: string) { return this.req<AgentTaskDto>(`/v1/agents/${enc(agentId)}/tasks/${enc(taskId)}/accept`, { method: "POST", json: note ? { note } : {} }); }
  rejectTask(agentId: string, taskId: string, note?: string) { return this.req<AgentTaskDto>(`/v1/agents/${enc(agentId)}/tasks/${enc(taskId)}/reject`, { method: "POST", json: note ? { note } : {} }); }
  scorecard(agentId: string) { return this.req<Scorecard>(`/v1/agents/${enc(agentId)}/scorecard`); }
  /** The caller's own grants, or all of them with agents.manage. */
  delegations(agentId?: string) { return this.req<{ delegations: DelegationDto[] }>(`/v1/delegations${qs({ agentId })}`).then((r) => r.delegations); }
  delegate(body: DelegateBody) { return this.req<DelegationDto>("/v1/delegations", { method: "POST", json: { resources: {}, ...body } }); }
  revokeDelegation(id: string) { return this.req<void>(`/v1/delegations/${enc(id)}`, { method: "DELETE" }); }
  templates() { return this.req<{ templates: Kit[] }>("/v1/agents/templates").then((r) => r.templates); }

  // ---- workflows (E2.4)
  workflows() { return this.req<{ workflows: WorkflowDto[] }>("/v1/workflows").then((r) => r.workflows); }
  /** `version` returns that saved version's name and graph. */
  workflow(id: string, version?: number) { return this.req<WorkflowDto>(`/v1/workflows/${enc(id)}${qs({ version })}`); }
  createWorkflow(body: CreateWorkflowInput) { return this.req<WorkflowDto>("/v1/workflows", { method: "POST", json: body }); }
  /** Changing name/description/graph/budget saves a new version; runs keep the version they started on. */
  updateWorkflow(id: string, body: PatchWorkflowInput) { return this.req<WorkflowDto>(`/v1/workflows/${enc(id)}`, { method: "PATCH", json: body }); }
  workflowVersions(id: string) { return this.req<{ versions: WorkflowVersionDto[] }>(`/v1/workflows/${enc(id)}/versions`).then((r) => r.versions); }
  rollbackWorkflow(id: string, version: number) { return this.req<WorkflowDto>(`/v1/workflows/${enc(id)}/rollback`, { method: "POST", json: { version } }); }
  /** New webhook secret (webhook-triggered workflows); the URL is in `webhookUrl`. */
  rotateHookSecret(id: string) { return this.req<WorkflowDto>(`/v1/workflows/${enc(id)}/hook-secret`, { method: "POST", json: {} }); }
  /** Drafts a graph from a sentence (501 without a model proxy). */
  compileWorkflow(description: string, agentId?: string) { return this.req<WorkflowCompileResult>("/v1/workflows/compile", { method: "POST", json: agentId ? { description, agentId } : { description } }); }
  startRun(workflowId: string, body: { payload?: Record<string, unknown>; mode: "dry" | "live" }) { return this.req<StartRunResult>(`/v1/workflows/${enc(workflowId)}/runs`, { method: "POST", json: { payload: {}, ...body } }); }
  runs(workflowId: string, limit?: number) { return this.req<{ runs: WorkflowRunDto[] }>(`/v1/workflows/${enc(workflowId)}/runs${qs({ limit })}`).then((r) => r.runs); }
  run(id: string) { return this.req<WorkflowRunDto>(`/v1/runs/${enc(id)}`); }
  /** Same inputs and version; `mode` defaults to the original run's. */
  replayRun(id: string, mode?: "dry" | "live") { return this.req<StartRunResult>(`/v1/runs/${enc(id)}/replay`, { method: "POST", json: mode ? { mode } : {} }); }
  estimate(workflowId: string) { return this.req<CostEstimate & { budgetCentsRun: number | null }>(`/v1/workflows/${enc(workflowId)}/estimate`); }
  /** A questionnaire or attachment for a run (≤ 10 MB); pass the `fileId` in the run payload. */
  uploadWorkflowFile(body: { filename: string; contentBase64: string; mime?: string }) { return this.req<WorkflowFileDto>("/v1/workflows/files", { method: "POST", json: body }); }
  async workflowFile(fileId: string): Promise<Blob> { return (await this.rawFetch(`/v1/workflows/files${qs({ fileId })}`)).blob(); }
  /** A starter kit: the teammate (shadow) plus its workflows as drafts, and which connections are still missing. */
  fromKit(body: FromKitInput) { return this.req<FromKitResultDto>("/v1/agents/from-kit", { method: "POST", json: body }); }

  // ---- policy, approvals, audit, analytics
  policies(scope?: PolicyScope, scopeId?: string) { return this.req<{ policies: PolicyDto[] }>(`/v1/policies${qs({ scope, scopeId })}`).then((r) => r.policies); }
  /** Upserts one scope's rules (strict: unknown keys are a 400). */
  savePolicy(body: PutPolicyInput) { return this.req<PolicyDto>("/v1/policies", { method: "PUT", json: body }); }
  /** Routed to or requested by the caller; `all` = the whole org (policy.manage). */
  approvals(q: { status?: ApprovalDto["status"]; all?: boolean; limit?: number } = {}) { return this.req<{ approvals: ApprovalDto[] }>(`/v1/approvals${qs(q)}`).then((r) => r.approvals); }
  /** WebAuthn request options for approving a money action (`requiresPasskey`); answer them in `decideApproval({proof})`. */
  approvalPasskeyOptions(id: string) { return this.req<Record<string, unknown>>(`/v1/approvals/${enc(id)}/passkey-options`, { method: "POST", json: {} }); }
  decideApproval(id: string, body: DecideApprovalBody) { return this.req<ApprovalDto>(`/v1/approvals/${enc(id)}/decide`, { method: "POST", json: body }); }
  /** The org audit log (audit.read), newest first; `cursor` = the last id seen. `/v1/audit` stays the personal log. */
  audit(q: AuditQueryInput = {}) { return this.req<AuditPage>(`/v1/orgs/current/audit${qs({ ...q })}`); }
  /** The evidence object behind an audit event's `evidenceRef` (audit.read; bearer auth, so fetched, not linked). Other orgs' refs are 404. */
  async auditEvidence(ref: string): Promise<Blob> { return (await this.rawFetch(`/v1/orgs/current/audit/evidence/${enc(ref)}`)).blob(); }
  auditExports() { return this.req<{ exports: AuditExportDto[] }>("/v1/audit/exports").then((r) => r.exports); }
  addAuditExport(body: AuditExportInput) { return this.req<AuditExportDto>("/v1/audit/exports", { method: "POST", json: body }); }
  removeAuditExport(id: string) { return this.req<void>(`/v1/audit/exports/${enc(id)}`, { method: "DELETE" }); }
  /** Days as YYYY-MM-DD; defaults to the last 30 days. */
  analytics(from?: string, to?: string) { return this.req<AnalyticsOverview>(`/v1/analytics/overview${qs({ from, to })}`); }
}

export type { InviteResult, MyInvite, Org, OrgBilling, OrgCheckoutResult, OrgCurrent, OrgDomain, OrgGroup, OrgInvite, OrgMember };

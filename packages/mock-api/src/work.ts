// Vixi AI for Work mock backend (docs/enterprise/CONTRACT.md §2): orgs, members, knowledge, teammates, workflows,
// approvals, audit, analytics. In-memory and stateful. `seed(userId)` gives a user their own copy of the "Acme
// Robotics" demo org (so parallel tests never share state); `POST /v1/orgs` creates an empty org like control.
//
// The mock mirrors the control API: same paths, the @hermes/protocol zod bodies, the same response shapes (ids are
// UUIDs, people are referenced by id) and the same permission rules where they matter for the UI.
// services/control/test/contract.test.ts calls every client.work method against this mock and the real control app
// and checks both against the same strict schemas. Workflows, exposure and audit evidence have no control routes yet
// (PENDING_WORK_METHODS in @hermes/client); the mock keeps serving them. Never use in production.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  AccessRequestBody, AnswerBody, AuditExportBody, AuditQuery, CreateAgentBody, CreateSourceBody, CreateSpaceBody, CreateTaskBody,
  DecideAccessBody, DecideBody, DelegationBody, approvalProofString, KillBody, KITS, MemoryScope, ORG_PLANS, PatchAgentBody, PatchSpaceBody, pooledCreditsCents, orgSeatPriceCents,
  PROMOTION_MIN_ACCEPT_RATE, PROMOTION_MIN_PROPOSALS, PutPolicyBody, PutSsoBody, RememberBody, ROLE_PERMISSIONS, ROLES, SaveAnswerBody, SearchBody,
  SEAT_FREE_ROLES, SUPPORTED_SOURCE_PROVIDERS, SpaceMembersBody, StageBody, TASK_STATUSES, UploadFileBody, VerifyAnswerBody, kitById, roleAllowedFor,
  type AccessRequest, type AgentDto, type AgentStage, type AgentStats, type AgentTaskDto, type AnalyticsOverview, type AnswerResult, type ApprovalDto,
  type AuditEventDto, type AuditExportDto, type Citation, type KillResult, type KnowledgeConflict, type KnowledgeGap, type Memory, type Org,
  type OrgBilling, type OrgCurrent, type OrgDomain, type MyInvite, type OrgGroup, type OrgInvite, type OrgMember, type OrgSsoView, type PolicyDto, type RestrictedHint,
  type Role, type Scorecard, type SearchResult, type Source, type SourceProvider, type Space, type SpaceDetail, type SpaceMember, type UploadResult,
  type VerifiedAnswer, domainTxtRecord, MEETING_BOT_DISCLOSURE, MeetingSettingsBody, SendMeetingBotBody, type ChatIntegrationView, type MeetingBotDto, type MeetingSettings,
} from "@hermes/protocol";
import {
  CompileBody, CreateWorkflowBody, FromKitBody, PatchWorkflowBody, ReplayBody, RollbackBody, RunBody, WorkflowFileBody, WorkflowGraph as WorkflowGraphSchema,
  type CostEstimate, type StepState, type WorkflowCompileResult, type WorkflowDto, type WorkflowGraph, type WorkflowNodeType as NodeType, type WorkflowRunDto, type WorkflowVersionDto,
} from "@hermes/protocol";
import type { ExposureFinding } from "@hermes/client";
import { DOCS, GENERIC_PROPOSALS, KIT_PROPOSALS, NO_ANSWER, PEOPLE, TOPICS, chain, withBranch, type FixtureDoc, type FlowGraph } from "./work-fixtures";

export class WorkError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) { super(message); this.status = status; this.code = code; this.details = details; }
}
const bad = (m: string) => new WorkError(400, "invalid", m);
const forbidden = (m = "Your role can't do this") => new WorkError(403, "forbidden", m);
const notFound = (m = "Not found") => new WorkError(404, "not_found", m);
const conflict = (m: string) => new WorkError(409, "conflict", m);
/** Validates a body with the protocol zod schema, like control's lib/validate.ts. */
function parse<T>(schema: { safeParse: (d: unknown) => { success: true; data: T } | { success: false; error: { issues: Array<{ path: PropertyKey[]; message: string }> } } }, data: unknown): T {
  const r = schema.safeParse(data ?? {});
  if (!r.success) throw bad(r.error.issues.map((i) => `${i.path.map(String).join(".") || "body"}: ${i.message}`).join("; "));
  return r.data;
}

export interface WorkDeps {
  /** The signed-up user behind a mock account. */
  user: (id: string) => { id: string; email: string; name: string } | null;
  later: (fn: () => void, ms: number) => void;
  /** WebAuthn request options for a step-up (payments mock); null when the user has no passkey. */
  passkeyOptions: (userId: string, rpId: string | null) => Record<string, unknown>;
  /** A passkey step-up assertion (payments mock) for money approvals. */
  checkPasskey: (userId: string, proof: unknown) => boolean;
  /** Ed25519 check against the calling device's payment key (mobile money approvals); null when it verifies. */
  checkDeviceSig?: (userId: string, deviceId: string, message: string, sig: string) => null | "no_payment_key" | "bad_signature";
  apiUrl: () => string;
}

interface Person { id: string; email: string; name: string; kind: "person" | "agent"; role: Role; status: "active" | "invited" | "suspended"; groupIds: string[]; createdAt: string; team: string; title: string }
interface InviteRec extends Omit<OrgInvite, "url"> { token: string; orgId: string; invitedBy?: string | null }
interface DomainRec { domain: string; verifyToken: string; verifiedAt: string | null; autoJoin: boolean }
interface SpaceRec { id: string; key: string; kind: Space["kind"]; name: string; description: string | null; ownerId: string; classification: Space["classification"]; discoverable: boolean; createdAt: string; members: SpaceMember[] }
interface SourceRec extends Omit<Source, "documents"> { docCount: number }
interface DocRec { id: string; title: string; spaceId: string; sourceId: string | null; ownerId: string; provider: SourceProvider; updatedAt: string; classification: FixtureDoc["classification"]; snippet: string; url: string | null; acl: { org: boolean; groups: string[]; people: string[] } }
interface AgentRec extends Omit<AgentDto, "stats"> { pausedFrom: AgentStage | null }
interface MemoryRec extends Memory { createdBy: string }
interface AuditRec extends AuditEventDto { orgId: string }
interface SsoState { kind: "oidc" | "saml" | null; config: Record<string, unknown>; enforce: boolean; breakGlassUserId: string | null; scimTokenCreatedAt: string | null; updatedAt: string | null }
interface OrgState {
  org: Org; persons: Map<string, Person>; invites: InviteRec[]; groups: OrgGroup[]; domains: DomainRec[];
  sso: SsoState; scimToken: string | null; billing: { interval: "month" | "year"; status: string; periodEnd: string };
  spaces: SpaceRec[]; sources: SourceRec[]; docs: DocRec[]; answers: VerifiedAnswer[]; gaps: KnowledgeGap[]; conflicts: KnowledgeConflict[];
  accessRequests: AccessRequest[]; memories: MemoryRec[]; findings: ExposureFinding[];
  agents: AgentRec[]; tasks: AgentTaskDto[]; delegations: Array<ReturnType<typeof delegationShape>>; workflows: Array<WorkflowDto & { versions: WorkflowVersionDto[] }>;
  runs: WorkflowRunDto[]; files: Map<string, { mime: string; bytes: Buffer; filename: string }>; policies: PolicyDto[]; approvals: ApprovalDto[]; audit: AuditRec[]; exports: AuditExportDto[];
  evidence: Map<string, { title: string; url: string; action: string; x: number; y: number }>;
  slack: { teamId: string; teamName: string | null; status: string; disabledReason: string | null; installedAt: string } | null;
  teams: ChatIntegrationView["install"]; gchat: ChatIntegrationView["install"];
  meetings: MeetingBotDto[]; meetingPrefs: Map<string, Omit<MeetingSettings, "orgRule" | "configured">>;
  killed: boolean; demo: boolean;
}
const delegationShape = (d: { id: string; agentId: string; grantorId: string; tools: string[]; resources: Record<string, string[]>; expiresAt: string; revokedAt: string | null; createdAt: string }) => d;

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const rid = () => randomUUID();
/** Stable UUID for a fixture key (people, documents, teammates), so fixtures can refer to each other by key. */
const fid = (key: string) => {
  const h = createHash("sha256").update(`acme:${key}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const U = (key: string) => fid(`usr_${key}`);
const iso = (ms: number) => new Date(ms).toISOString();
const ago = (ms: number) => iso(Date.now() - ms);
const ahead = (ms: number) => iso(Date.now() + ms);
const dayKey = (offset: number) => iso(Date.now() - offset * DAY).slice(0, 10);
type Risk = ApprovalDto["risk"];
const risk = (reversibility: number, money: number, reach: number, sensitivity: number, blast = 0): Risk => ({ reversibility, money, reach, sensitivity, blast, score: Math.max(reversibility, money, reach, sensitivity, blast) });
/** Deterministic wobble for analytics series. */
const wave = (i: number, base: number, amp: number) => Math.max(0, Math.round(base + amp * Math.sin(i * 0.9) + (amp / 2) * Math.cos(i * 2.3) + (i % 7 === 5 || i % 7 === 6 ? -base * 0.45 : 0)));
const PROVIDER_LABEL: Record<SourceProvider, string> = {
  drive: "Google Drive", sharepoint: "SharePoint", slack: "Slack", notion: "Notion", confluence: "Confluence", jira: "Jira", linear: "Linear", github: "GitHub",
  gmail: "Gmail", upload: "Uploads", web: "Web pages", zendesk: "Zendesk", hubspot: "HubSpot", salesforce: "Salesforce", meeting: "Meeting notes",
};
/** Providers with a connector in control (SUPPORTED_SOURCE_PROVIDERS); the demo fixtures use more. */
const SUPPORTED: readonly SourceProvider[] = SUPPORTED_SOURCE_PROVIDERS;
const UPLOAD_EXT = ["pdf", "docx", "xlsx", "md", "markdown", "txt", "html", "htm", "csv"];
const DOMAIN_RE = /^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const FREE_MAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "yahoo.com", "icloud.com", "proton.me"]);
const SSO_ADMIN: Role[] = ["owner", "security_admin"];
const STOP = new Set(["the", "and", "for", "what", "who", "how", "did", "does", "our", "your", "you", "are", "was", "with", "about", "this", "that", "from", "can", "has", "have", "when", "where", "which", "why", "its", "into", "any"]);
const terms = (t: string) => t.toLowerCase().split(/\W+/).filter((w) => w.length > 2 && !STOP.has(w));

export function createWork(deps: WorkDeps) {
  const orgs = new Map<string, OrgState>();
  /** Device approval signatures already used (single use, like control). */
  const usedSigs = new Set<string>();
  const userOrg = new Map<string, string>();
  let auditSeq = 1000;

  // ---------------- helpers ----------------
  const stateOf = (uid: string) => { const id = userOrg.get(uid); return id ? orgs.get(id) ?? null : null; };
  const need = (uid: string) => { const s = stateOf(uid); if (!s) throw forbidden("You're not in an organization"); return s; };
  const me = (s: OrgState, uid: string) => { const p = s.persons.get(uid); if (!p || p.status !== "active") throw forbidden("You're not in an organization"); return p; };
  const perms = (role: Role) => ROLE_PERMISSIONS[role] ?? [];
  const can = (s: OrgState, uid: string, ...any: string[]) => any.some((p) => perms(me(s, uid).role).includes(p));
  const req = (s: OrgState, uid: string, ...any: string[]) => { if (!can(s, uid, ...any)) throw forbidden(`Your role can't do this (needs ${any.join(" or ")})`); };
  const nameOf = (s: OrgState, id: string | null | undefined) => (id ? s.persons.get(id)?.name : null) ?? "Someone";
  const groupId = (s: OrgState, name: string) => s.groups.find((g) => g.name === name)?.id ?? "";
  const spaceByKey = (s: OrgState, key: string) => s.spaces.find((x) => x.key === key)!;
  /** Writes an audit row the way control does: actor `device:`/`agent:`/`system`, meta per action. */
  const audit = (s: OrgState, e: { userId: string | null; action: string; actor?: string; target?: string | null; onBehalfOf?: string | null; evidenceRef?: string | null; meta?: Record<string, unknown> | null; at?: string }) => {
    const kind = e.userId ? s.persons.get(e.userId)?.kind : null;
    const ev: AuditRec = {
      id: ++auditSeq, orgId: s.org.id, at: e.at ?? iso(Date.now()), actor: e.actor ?? (kind === "agent" ? `agent:${e.userId}` : e.userId ? `device:${fid(`dev_${e.userId}`)}` : "system"),
      action: e.action, userId: e.userId, target: e.target ?? null, onBehalfOf: e.onBehalfOf ?? null, evidenceRef: e.evidenceRef ?? null, meta: e.meta ?? null,
    };
    s.audit.unshift(ev);
    return ev;
  };
  const seatsUsed = (s: OrgState) => {
    const free = SEAT_FREE_ROLES as readonly string[];
    const people = [...s.persons.values()].filter((p) => p.kind === "person" && p.status !== "suspended" && !free.includes(p.role)).length;
    const pending = s.invites.filter((i) => !i.acceptedAt && Date.parse(i.expiresAt) > Date.now() && !free.includes(i.role)).length;
    return people + pending;
  };
  const current = (s: OrgState, uid: string): OrgCurrent => {
    const p = me(s, uid);
    const used = seatsUsed(s);
    const ps = [...s.persons.values()].filter((x) => x.status !== "suspended");
    return {
      org: s.org, membership: { orgId: s.org.id, userId: uid, role: p.role, status: p.status, createdAt: p.createdAt },
      permissions: [...perms(p.role)], seats: { total: s.org.seats, used, available: Math.max(0, s.org.seats - used) },
      usage: {
        members: ps.filter((x) => x.kind === "person" && !(SEAT_FREE_ROLES as readonly string[]).includes(x.role)).length,
        viewers: ps.filter((x) => x.kind === "person" && (SEAT_FREE_ROLES as readonly string[]).includes(x.role)).length,
        agents: ps.filter((x) => x.kind === "agent").length,
        pendingInvites: s.invites.filter((i) => !i.acceptedAt).length,
      },
      // Strictest mode of the policies for the org, this role and this person's groups (like control).
      approvalCeiling: s.policies.filter((x) => x.scope === "org" || (x.scope === "role" && x.scopeId === p.role) || (x.scope === "group" && !!x.scopeId && p.groupIds.includes(x.scopeId)))
        .map((x) => x.rules.mode).filter((m): m is "manual" | "smart" | "auto" => !!m)
        .reduce<"manual" | "smart" | "auto" | null>((a, m) => (a === null || ["manual", "smart", "auto"].indexOf(m) < ["manual", "smart", "auto"].indexOf(a) ? m : a), null),
    };
  };
  const reserve = (s: OrgState, extra: number) => {
    const used = seatsUsed(s);
    if (used + extra > s.org.seats) {
      throw new WorkError(402, "upgrade_required", `No free seats (${used} of ${s.org.seats} in use).`, { reason: "seats", used, total: s.org.seats, needed: used + extra - s.org.seats, plan: s.org.plan });
    }
  };
  const inviteLink = (i: InviteRec) => `${process.env.HERMES_WEB_URL ?? "http://localhost:3000"}/app/work/join?token=${encodeURIComponent(i.token)}`;
  const inviteView = (i: InviteRec): OrgInvite => {
    const { token: _t, orgId: _o, invitedBy: _b, ...rest } = i;
    return { ...rest, url: inviteLink(i), ...(Date.parse(i.expiresAt) <= Date.now() ? { expired: true } : {}) };
  };
  /** Groups of a person (including parents of nested groups). */
  const groupsOf = (s: OrgState, uid: string) => {
    const ids = new Set(s.groups.filter((g) => g.memberIds.includes(uid)).map((g) => g.id));
    let grew = true;
    while (grew) { grew = false; for (const g of s.groups) if (ids.has(g.id) && g.parentId && !ids.has(g.parentId)) { ids.add(g.parentId); grew = true; } }
    return ids;
  };
  /** Space key: member directly, through a group, the whole org, or the personal owner. */
  const spaceRole = (s: OrgState, sp: SpaceRec, uid: string): Space["role"] => {
    if (sp.kind === "personal") return sp.ownerId === uid ? "owner" : null;
    const gs = groupsOf(s, uid);
    const rank = { reader: 1, editor: 2, owner: 3 } as const;
    let best: Space["role"] = null;
    for (const m of sp.members) {
      const hit = (m.principalType === "user" && m.principalId === uid) || (m.principalType === "group" && m.principalId && gs.has(m.principalId)) || m.principalType === "org";
      if (hit && (!best || rank[m.role] > rank[best])) best = m.role;
    }
    return best;
  };
  /** Source key: the doc's own ACL. */
  const canOpen = (s: OrgState, d: DocRec, uid: string) => {
    if (d.acl.org || d.acl.people.includes(uid)) return true;
    const gs = groupsOf(s, uid);
    return d.acl.groups.some((g) => gs.has(g));
  };
  const visibleDoc = (s: OrgState, d: DocRec, uid: string) => {
    const sp = s.spaces.find((x) => x.id === d.spaceId);
    return !!sp && !!spaceRole(s, sp, uid) && canOpen(s, d, uid);
  };
  const spaceDto = (s: OrgState, sp: SpaceRec, uid: string): Space => ({
    id: sp.id, name: sp.name, kind: sp.kind, description: sp.description, classification: sp.classification, discoverable: sp.discoverable,
    ownerId: sp.ownerId, role: spaceRole(s, sp, uid), createdAt: sp.createdAt,
  });
  const sourceDto = (src: SourceRec, withDocs: boolean): Source => {
    const { docCount, ...rest } = src;
    return withDocs ? { ...rest, documents: docCount } : rest;
  };
  /** The caller's Spaces (GET /spaces): the ones they hold a role in. */
  const spacesFor = (s: OrgState, uid: string) => s.spaces.filter((sp) => spaceRole(s, sp, uid));
  /** Admins manage every non-personal Space (control's canManageSpace). */
  const canManage = (s: OrgState, sp: SpaceRec, uid: string, need: "owner" | "editor") => {
    const r = spaceRole(s, sp, uid);
    return r === "owner" || (need === "editor" && r === "editor") || (sp.kind !== "personal" && can(s, uid, "org.manage"));
  };
  const citationOf = (s: OrgState, d: DocRec, n: number): Citation => {
    const sp = s.spaces.find((x) => x.id === d.spaceId)!;
    return { n, chunkId: chunkOf(d), documentId: d.id, title: d.title, url: d.url, owner: nameOf(s, d.ownerId), updatedAt: d.updatedAt, space: sp.name, classification: d.classification };
  };
  const chunkOf = (d: DocRec) => parseInt(d.id.replace(/-/g, "").slice(0, 8), 16);
  const agentStats = (s: OrgState, a: AgentRec): AgentStats => {
    const ts = s.tasks.filter((t) => t.agentId === a.id);
    const decided = ts.filter((t) => t.proposal && t.accepted !== null);
    const last = [...ts].sort((x, y) => Date.parse(y.createdAt) - Date.parse(x.createdAt))[0];
    return {
      tasksDone: ts.filter((t) => !t.proposal && t.status === "done").length, proposals: decided.length, accepted: decided.filter((t) => t.accepted).length,
      waiting: ts.filter((t) => t.proposal && t.accepted === null && t.status !== "cancelled").length + s.approvals.filter((x) => x.requesterId === a.id && x.status === "pending").length,
      lastTask: last ? { id: last.id, title: last.title, status: last.status, at: last.finishedAt ?? last.createdAt } : null,
    };
  };
  const agentDto = (s: OrgState, a: AgentRec): AgentDto => { const { pausedFrom: _p, ...rest } = a; return { ...rest, stats: agentStats(s, a) }; };
  const agentOf = (s: OrgState, id: string) => { const a = s.agents.find((x) => x.id === id); if (!a) throw notFound("Teammate not found"); return a; };
  const manageAgent = (s: OrgState, uid: string, a: AgentRec) => { if (a.ownerId !== uid && !can(s, uid, "agents.manage")) throw forbidden("Only the teammate's owner or an admin can do this"); };
  const workflowDto = ({ versions: _v, ...w }: OrgState["workflows"][number]): WorkflowDto => w;
  const workflowOf = (s: OrgState, id: string) => { const w = s.workflows.find((x) => x.id === id); if (!w) throw notFound("Workflow not found"); return w; };
  const newApproval = (s: OrgState, a: Partial<ApprovalDto> & Pick<ApprovalDto, "requesterId" | "approverId" | "tool" | "risk">): ApprovalDto => withNames(s, {
    id: rid(), orgId: s.org.id, onBehalfOf: null, runRef: {}, argsPreview: {}, tainted: false, reason: null, status: "pending", channel: "web", note: null,
    decidedBy: null, requiresPasskey: false, decidedAt: null, expiresAt: ahead(DAY), createdAt: iso(Date.now()), requesterName: "", requesterKind: "person", onBehalfOfName: null, ...a,
  });
  /** Requester / on-behalf-of names as control's approvalDto adds them (looked up when served, so renames show). */
  const withNames = (s: OrgState, a: ApprovalDto): ApprovalDto => {
    const r = s.persons.get(a.requesterId) ?? (s.agents.some((x) => x.id === a.requesterId) ? { name: s.agents.find((x) => x.id === a.requesterId)!.name, kind: "agent" as const } : null);
    a.requesterName = r?.name ?? "Someone"; a.requesterKind = r?.kind === "agent" ? "agent" : "person";
    a.onBehalfOfName = a.onBehalfOf ? s.persons.get(a.onBehalfOf)?.name ?? null : null;
    return a;
  };
  /** Offboarding as control's offboardMember: suspend, drop groups, revoke delegations, audit. */
  const offboard = (s: OrgState, by: string, target: Person, via?: string) => {
    if (target.role === "owner" && target.status === "active" && [...s.persons.values()].filter((x) => x.role === "owner" && x.status === "active").length < 2) throw conflict("An organization needs at least one owner");
    target.status = "suspended";
    for (const g of s.groups) g.memberIds = g.memberIds.filter((x) => x !== target.id);
    target.groupIds = [];
    let revoked = 0;
    for (const d of s.delegations) if ((d.grantorId === target.id || d.agentId === target.id) && !d.revokedAt) { d.revokedAt = iso(Date.now()); revoked++; }
    audit(s, { userId: by, action: "org.member.offboard", target: target.id, meta: { role: target.role, kind: target.kind, delegationsRevoked: revoked, ...(via ? { via } : {}) } });
    return { userId: target.id, status: "suspended" as const, delegationsRevoked: revoked };
  };
  /** Who decides an approval: the teammate's owner, else the requester (control's approverFor). */
  const approverFor = (s: OrgState, requesterId: string) => s.agents.find((a) => a.id === requesterId)?.ownerId ?? requesterId;

  // ---------------- runs (shapes as services/workflows/engine.ts) ----------------
  const SIDE_EFFECT: string[] = ["tool", "notify"];
  const nodeCost = (n: WorkflowGraph["nodes"][number]) => n.type === "agent" ? 6 : n.type === "fetch" ? 1 : n.type === "tool" ? (String(n.config.tool ?? "").startsWith("browser") ? 5 : 1) : 0;
  const estimateOf = (g: WorkflowGraph, trigger?: Record<string, unknown> | null): CostEstimate => {
    const breakdown = g.nodes.filter((n) => nodeCost(n) > 0).map((n) => ({ nodeId: n.id, type: n.type, cents: nodeCost(n) }));
    const per = breakdown.reduce((x, y) => x + y.cents, 0);
    const t = (trigger ?? g.nodes[0]?.config ?? {}) as { kind?: string; cron?: string };
    const runs = t.kind === "schedule" ? (/\* \* \*$/.test(t.cron ?? "") ? 30 : 4) : t.kind === "manual" ? null : 120;
    return { perRunCents: per, perRunMaxCents: Math.round(per * 1.5), runsPerMonth: runs, monthlyCents: runs === null ? null : per * runs, breakdown };
  };
  const topo = (g: WorkflowGraph) => {
    const seen = new Set<string>(); const out: WorkflowGraph["nodes"] = [];
    const visit = (id: string) => { if (seen.has(id)) return; const n = g.nodes.find((x) => x.id === id); if (!n) return; seen.add(id); out.push(n); n.next.forEach(visit); };
    if (g.nodes[0]) visit(g.nodes[0].id);
    for (const n of g.nodes) if (!seen.has(n.id)) out.push(n);
    return out;
  };
  const labelOf = (n: WorkflowGraph["nodes"][number]) => String((n.config as Record<string, unknown>).label ?? (n.config as Record<string, unknown>).tool ?? (n.config as Record<string, unknown>).instructions ?? n.id);
  const sampleOutput = (n: WorkflowGraph["nodes"][number]): unknown => {
    switch (n.type) {
      case "trigger": return { started: "test payload" };
      case "fetch": return { results: 14 };
      case "agent": return { text: "Drafted 3 paragraphs with 4 citations", citations: 4 };
      case "condition": return { value: true };
      case "transform": return { fields: 12 };
      case "approval": return { approvalGranted: true };
      default: return { ok: true };
    }
  };
  function execRun(s: OrgState, w: OrgState["workflows"][number], mode: "live" | "dry", payload: Record<string, unknown>, uid: string, replayOf: string | null = null): WorkflowRunDto {
    const id = rid();
    const t0 = Date.now();
    let clock = t0;
    let waiting: { nodeId: string; approvalId: string } | null = null;
    const steps: Record<string, StepState> = {};
    for (const n of topo(w.graph)) {
      const idemKey = `${id}:${n.id}`;
      if (waiting) { steps[n.id] = { status: "pending", attempts: 0, idemKey }; continue; }
      const startedAt = iso(clock);
      if (n.type === "approval" && mode === "live") {
        const approvalId = rid();
        waiting = { nodeId: n.id, approvalId };
        steps[n.id] = { status: "waiting", attempts: 1, idemKey, startedAt, wait: { kind: "approval", id: approvalId, deadline: ahead(3 * DAY) } };
        continue;
      }
      clock += n.type === "agent" ? 4200 : n.type === "tool" ? 1800 : 600;
      const browser = String(n.config.tool ?? "").startsWith("browser");
      const evRef = browser ? rid() : undefined;
      if (evRef) s.evidence.set(evRef, { title: "Vendor portal", url: "https://portal.northwind.io/security/questionnaire", action: labelOf(n), x: 0.62, y: 0.71 });
      const dry = mode === "dry" && SIDE_EFFECT.includes(n.type);
      steps[n.id] = {
        status: "done", attempts: 1, idemKey, startedAt, finishedAt: iso(clock), costCents: nodeCost(n),
        ...(dry ? { dryRun: true, wouldDo: { tool: n.config.tool ?? n.type, summary: `Would ${labelOf(n).charAt(0).toLowerCase()}${labelOf(n).slice(1)} (nothing sent in a dry run)` } } : { output: sampleOutput(n) }),
        ...(evRef ? { evidenceRef: evRef } : {}),
      };
    }
    const est = estimateOf(w.graph);
    const run: WorkflowRunDto = {
      id, workflowId: w.id, version: w.version, mode, status: waiting ? "waiting" : "succeeded", triggerPayload: payload, steps,
      costCents: Object.values(steps).reduce((x, y) => x + (y.costCents ?? 0), 0), estimateCents: est.perRunCents, billed: true, error: null, errorCode: null, errorStep: null, replayOf,
      startedAt: iso(t0), finishedAt: waiting ? null : iso(clock), createdAt: iso(t0),
    };
    s.runs.unshift(run);
    if (waiting) {
      const node = w.graph.nodes.find((x) => x.id === waiting!.nodeId)!;
      s.approvals.unshift(newApproval(s, {
        id: waiting.approvalId, requesterId: w.agentId ?? w.ownerId, approverId: w.agentId ? approverFor(s, w.agentId) : uid,
        runRef: { workflowRunId: run.id, workflowId: w.id, nodeId: node.id, idemKey: `${run.id}:${node.id}` },
        tool: "workflow.approval", reason: `"${w.name}" is waiting for you at "${labelOf(node)}".`, argsPreview: { workflow: w.name, step: labelOf(node) }, risk: risk(2, 0, 1, 1), expiresAt: ahead(3 * DAY),
      }));
    }
    audit(s, { userId: uid, action: mode === "dry" ? "workflow.dry_run" : replayOf ? "workflow.replay" : "workflow.run", target: run.id, meta: { workflowId: w.id, mode } });
    return run;
  }
  /** An approval on a workflow step was decided: finish (or stop) the run. */
  function resumeRun(s: OrgState, runId: string, approve: boolean) {
    const run = s.runs.find((r) => r.id === runId);
    if (!run || run.status !== "waiting") return;
    const t = iso(Date.now());
    for (const [k, st] of Object.entries(run.steps)) {
      if (st.status === "waiting") run.steps[k] = { ...st, status: approve ? "done" : "failed", finishedAt: t, output: { approvalGranted: approve }, ...(approve ? {} : { error: "Denied by the approver", fault: "their" as const }), wait: undefined };
      else if (st.status === "pending") run.steps[k] = approve ? { ...st, status: "done", attempts: 1, startedAt: t, finishedAt: t, output: { ok: true } } : { ...st, status: "skipped" };
    }
    run.status = approve ? "succeeded" : "failed"; run.finishedAt = t; if (!approve) run.error = "An approver said no";
  }

  // ---------------- compile ----------------
  function compile(description: string): WorkflowCompileResult {
    const d = description.toLowerCase();
    const steps: Array<[NodeType, string, Record<string, unknown>?]> = [];
    const notes: string[] = [];
    const day = /monday|tuesday|wednesday|thursday|friday|saturday|sunday/.exec(d)?.[0];
    const time = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)/.exec(d);
    const hour = time ? (Number(time[1]) % 12) + (time[3] === "pm" ? 12 : 0) : 9;
    const hh = `${String(hour).padStart(2, "0")}:${time?.[2] ?? "00"}`;
    let trigger: { kind: string; label: string; cron?: string };
    if (day || /every|weekly|daily|each (morning|week|day)/.test(d)) {
      const label = day ? `Every ${day[0]!.toUpperCase()}${day.slice(1)} at ${hh}` : /daily|every day|each day|morning/.test(d) ? `Every day at ${hh}` : `Every Monday at ${hh}`;
      trigger = { kind: "schedule", label, cron: day ? `0 ${hour} * * ${["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].indexOf(day)}` : `0 ${hour} * * *` };
      notes.push(`Runs ${label.toLowerCase()} in your time zone.`);
    } else if (/email|inbox|mailbox/.test(d)) trigger = { kind: "email", label: "When an email arrives" };
    else if (/slack|channel/.test(d) && /when|message|ask/.test(d)) trigger = { kind: "slack", label: "When someone posts in Slack" };
    else if (/webhook|form/.test(d)) trigger = { kind: "webhook", label: "When the webhook is called" };
    else if (/new (deal|ticket|hire|issue)/.test(d)) trigger = { kind: "event", label: `When a ${/new (deal|ticket|hire|issue)/.exec(d)![1]} is created` };
    else trigger = { kind: "manual", label: "When you start it" };
    steps.push(["trigger", trigger.label]);
    const sources = [["hubspot|crm|pipeline|deal", "Get the pipeline from HubSpot"], ["linear|ticket|issue", "Get this week's Linear issues"], ["github|pull request|pr\\b", "Get merged pull requests"], ["invoice|receipt", "Read the invoice"], ["zendesk|support", "Get new support tickets"], ["calendar|meeting", "Get today's meetings"]] as const;
    let fetched = false;
    for (const [re, label] of sources) if (new RegExp(re).test(d)) { steps.push(["fetch", label]); fetched = true; }
    if (!fetched && /summar|report|status|update/.test(d)) steps.push(["fetch", "Collect the week's activity"]);
    const over = /(over|more than|above)\s*\$?([\d,]+k?)/.exec(d);
    if (over) { steps.push(["condition", `Over $${over[2]}?`]); notes.push(`Only items over $${over[2]} take the approval path.`); }
    if (/summar|write|draft|report|status|brief|update/.test(d)) steps.push(["agent", /summar/.test(d) ? "Write the summary" : /brief/.test(d) ? "Write the brief" : "Write the update"]);
    else if (/extract|match|check|triage|classif/.test(d)) steps.push(["agent", "Check and extract the details"]);
    // "Mia approves" / "approved by Mia"
    const who = /([a-z]+)\s+(?:approves|reviews|signs off)/.exec(d)?.[1] ?? /(?:approv\w*|review\w*|sign[- ]off)\s+(?:by|from)\s+([a-z]+)/.exec(d)?.[1];
    if (/approv|review|sign[- ]off|check with/.test(d)) {
      const name = who && !["it", "the", "them", "and", "before", "then", "owner", "manager", "someone"].includes(who) ? who[0]!.toUpperCase() + who.slice(1) : "The owner";
      steps.push(["approval", `${name} approves`]);
      notes.push(`Nothing goes out until ${name === "The owner" ? "the owner" : name} approves.`);
    }
    if (/quickbooks|bill/.test(d)) steps.push(["tool", "Create the QuickBooks bill", { tool: "quickbooks.create_bill" }]);
    if (/update (the )?(crm|hubspot|deal)/.test(d)) steps.push(["tool", "Update HubSpot", { tool: "hubspot.update_deal" }]);
    const chan = /#([a-z0-9-]+)/.exec(d)?.[1];
    if (/slack|#/.test(d)) steps.push(["notify", `Post to ${chan ? `#${chan}` : "Slack"}`, { tool: "slack.post" }]);
    if (/email (it|them|the)|send .*email|email to/.test(d)) steps.push(["notify", "Send the email", { tool: "gmail.send" }]);
    if (steps.length < 3) steps.push(["agent", "Do the work"], ["notify", "Tell you when it's done"]);
    let graph = chain(steps);
    if (over) {
      const cond = graph.nodes.find((n) => n.type === "condition")!;
      const after = graph.nodes.find((n) => n.type === "approval");
      const idx = after ? graph.nodes.indexOf(after) : -1;
      if (after && graph.nodes[idx + 1]) graph = withBranch(graph, cond.id, graph.nodes[idx + 1]!.id);
    }
    const name = description.replace(/^(every|each)\s+\w+(\s+at\s+[\d:]+\s*(am|pm)?)?,?\s*/i, "").split(/[,.]/)[0]!.trim();
    const g = toGraph(graph, trigger);
    return { name: (name.charAt(0).toUpperCase() + name.slice(1)).slice(0, 60) || "New workflow", description, graph: g, estimate: estimateOf(g), warnings: notes };
  }
  /** The labelled draft as a protocol graph: lower_snake ids, a valid trigger config and each node type's required key. */
  function toGraph(flow: FlowGraph, trigger: { kind: string; label: string; cron?: string }): WorkflowGraph {
    const trig = trigger.kind === "schedule" ? { kind: "schedule", cron: trigger.cron ?? "0 9 * * 1" } : trigger.kind === "slack" ? { kind: "slack", event: "message" }
      : trigger.kind === "event" ? { kind: "event", source: "app", event: "created" } : { kind: trigger.kind };
    const g = {
      nodes: flow.nodes.map((n) => {
        const label = String(n.config.label);
        const base: Record<string, unknown> = { ...n.config };
        if (n.type === "trigger") Object.assign(base, trig, { label: trigger.label });
        if (n.type === "agent") base.instructions = label;
        if (n.type === "fetch") base.source = "knowledge.search";
        if (n.type === "tool") base.tool = n.config.tool ?? "slack.post";
        if (n.type === "approval") base.approver = "owner";
        if (n.type === "condition") base.if = label;
        if (n.type === "notify") base.channel = n.config.tool === "gmail.send" ? "email" : "slack";
        if (n.type === "transform") base.op = "pick";
        return { id: n.id, type: n.type, config: base, next: n.next };
      }),
    };
    return WorkflowGraphSchema.parse(g);
  }


  // ---------------- seeding ----------------
  function emptyOrg(name: string, owner: { id: string; email: string; name: string }, demo: boolean, kind: Org["kind"] = "company"): OrgState {
    const orgId = rid();
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + (demo ? `-${orgId.slice(-4)}` : "");
    const s: OrgState = {
      org: { id: orgId, name, slug, kind, plan: "team", seats: kind === "school" ? 500 : 1, settings: { caps: { enabled: true, overage: false }, retentionDays: 90, allowGuest: true }, createdAt: iso(Date.now()) },
      persons: new Map(), invites: [], groups: [], domains: [], sso: { kind: null, config: {}, enforce: false, breakGlassUserId: null, scimTokenCreatedAt: null, updatedAt: null }, scimToken: null,
      billing: { interval: "month", status: "trialing", periodEnd: ahead(14 * DAY) },
      spaces: [], sources: [], docs: [], answers: [], gaps: [], conflicts: [], accessRequests: [], memories: [], findings: [],
      agents: [], tasks: [], delegations: [], workflows: [], runs: [], files: new Map(), policies: [], approvals: [], audit: [], exports: [], evidence: new Map(), slack: null, teams: null, gchat: null, meetings: [], meetingPrefs: new Map(), killed: false, demo,
    };
    s.persons.set(owner.id, { id: owner.id, email: owner.email, name: owner.name, kind: "person", role: "owner", status: "active", groupIds: [], createdAt: iso(Date.now()), team: "Leadership", title: "Owner" });
    // The org's system agent (control creates one per org; it never uses a seat and isn't a teammate).
    const sys = rid();
    s.persons.set(sys, { id: sys, email: `system.${slug}@agents.vixi.example`, name: `${name} system`, kind: "agent", role: "member", status: "active", groupIds: [], createdAt: iso(Date.now()), team: "", title: "System" });
    s.spaces.push({ id: rid(), key: "company", kind: "company", name, description: "Shared with everyone in the organization.", ownerId: owner.id, classification: "internal", discoverable: true, createdAt: iso(Date.now()), members: [{ principalType: "org", principalId: orgId, role: "reader" }, { principalType: "user", principalId: owner.id, role: "owner" }] });
    personalSpace(s, owner.id);
    orgs.set(orgId, s);
    return s;
  }
  function personalSpace(s: OrgState, uid: string) {
    if (s.spaces.some((x) => x.kind === "personal" && x.ownerId === uid)) return;
    s.spaces.push({ id: rid(), key: `personal-${uid}`, kind: "personal", name: `${nameOf(s, uid)}'s space`, description: "Only you (and your Vixi) can see this.", ownerId: uid, classification: "confidential", discoverable: false, createdAt: iso(Date.now()), members: [{ principalType: "user", principalId: uid, role: "owner" }] });
  }

  /** The Acme Robotics demo org with `uid` in it (owner by default). */
  function seed(uid: string, role: Role = "owner") {
    const u = deps.user(uid);
    if (!u) throw notFound("No such user");
    const old = stateOf(uid);
    if (old) { old.persons.delete(uid); userOrg.delete(uid); }
    const s = emptyOrg("Acme Robotics", u, true);
    s.persons.get(uid)!.role = role;
    s.persons.get(uid)!.title = role === "owner" ? "Operations lead" : role === "viewer" ? "Contractor" : "Team member";
    s.persons.get(uid)!.team = "Eng";
    s.persons.get(uid)!.createdAt = ago(200 * DAY);
    s.org = { ...s.org, plan: "business", seats: 40, createdAt: ago(240 * DAY), settings: { caps: { enabled: true, overage: false }, retentionDays: 365, allowGuest: true } };
    s.billing = { interval: "year", status: "active", periodEnd: ahead(121 * DAY) };
    PEOPLE.forEach((p, i) => s.persons.set(U(p.key), { id: U(p.key), email: p.email, name: p.name, kind: "person", role: p.role, status: "active", groupIds: [], createdAt: ago((230 - i * 5) * DAY), team: p.team, title: p.title }));
    // groups
    const mk = (name: string, parentId: string | null, members: string[]): OrgGroup => ({ id: rid(), name, parentId, externalId: null, memberIds: members, createdAt: ago(200 * DAY) });
    const team = (t: string) => PEOPLE.filter((p) => p.team === t).map((p) => U(p.key));
    const eng = mk("Eng", null, [...team("Eng"), uid]);
    s.groups.push(mk("Sales", null, team("Sales")), eng, mk("Finance", null, team("Finance")), mk("People", null, team("People")), mk("Leadership", null, team("Leadership")),
      mk("Platform", eng.id, [U("chen"), U("oliver"), U("kwame")]));
    for (const g of s.groups) for (const m of g.memberIds) s.persons.get(m)?.groupIds.push(g.id);
    s.invites.push(
      { id: rid(), orgId: s.org.id, email: "ines.ferreira@acme-robotics.com", role: "member", groupIds: [groupId(s, "Sales")], expiresAt: ahead(5 * DAY), acceptedAt: null, token: rid(), createdAt: ago(2 * DAY), invitedByName: "Nora" },
      { id: rid(), orgId: s.org.id, email: "tariq.aziz@acme-robotics.com", role: "member", groupIds: [eng.id], expiresAt: ahead(6 * DAY), acceptedAt: null, token: rid(), createdAt: ago(1 * DAY), invitedByName: "Nora" },
    );
    s.domains.push({ domain: "acme-robotics.com", verifyToken: randomBytes(8).toString("hex"), verifiedAt: ago(220 * DAY), autoJoin: true }, { domain: "acmerobotics.io", verifyToken: randomBytes(8).toString("hex"), verifiedAt: null, autoJoin: false });
    // spaces
    const company = spaceByKey(s, "company");
    company.ownerId = U("nora"); company.members = [{ principalType: "org", principalId: s.org.id, role: "reader" }, { principalType: "user", principalId: U("nora"), role: "owner" }, { principalType: "user", principalId: uid, role: "editor" }];
    company.createdAt = ago(240 * DAY);
    const sp = (key: string, kind: Space["kind"], name: string, description: string, owner: string, classification: Space["classification"], members: SpaceMember[], discoverable = true): SpaceRec =>
      ({ id: rid(), key, kind, name, description, ownerId: U(owner), classification, discoverable: kind === "restricted" ? false : discoverable, createdAt: ago(180 * DAY), members });
    s.spaces.push(
      sp("sales", "team", "Sales", "Playbooks, pricing, call notes and the deal desk.", "dana", "internal", [{ principalType: "group", principalId: groupId(s, "Sales"), role: "reader" }, { principalType: "user", principalId: U("dana"), role: "owner" }]),
      sp("eng", "team", "Engineering", "Runbooks, architecture notes and on-call.", "elena", "internal", [{ principalType: "group", principalId: eng.id, role: "editor" }, { principalType: "user", principalId: U("elena"), role: "owner" }]),
      sp("finance", "team", "Finance", "Budgets, AP, procurement and month-end.", "priya", "confidential", [{ principalType: "group", principalId: groupId(s, "Finance"), role: "editor" }, { principalType: "user", principalId: U("priya"), role: "owner" }]),
      sp("people", "team", "People", "HR policies, hiring and compensation.", "nora", "confidential", [{ principalType: "group", principalId: groupId(s, "People"), role: "editor" }, { principalType: "user", principalId: U("nora"), role: "owner" }], false),
      sp("board", "restricted", "Board", "Board materials and M&A. Named people only.", "alex", "restricted", [{ principalType: "user", principalId: U("alex"), role: "owner" }, { principalType: "user", principalId: U("maya"), role: "editor" }, { principalType: "user", principalId: U("priya"), role: "reader" }]),
      sp("security", "company", "Security & Trust", "Verified answers for questionnaires and customer reviews.", "sean", "internal", [{ principalType: "org", principalId: s.org.id, role: "reader" }, { principalType: "user", principalId: U("sean"), role: "owner" }]),
    );
    // Sources: `config.label` is the display name the UI shows (control stores config as given).
    const src = (space: string, provider: SourceProvider, label: string, docCount: number, status = "idle", error: string | null = null, mins = 18): SourceRec =>
      ({ id: rid(), spaceId: spaceByKey(s, space).id, provider, connectionRef: provider === "upload" ? null : `org:${fid(`conn_${provider}`)}`, config: { label }, status, lastSyncedAt: ago(mins * MIN), error, createdAt: ago(170 * DAY), docCount });
    s.sources.push(
      src("company", "drive", "Company handbook folder", 214), src("company", "notion", "Policies wiki", 96), src("company", "slack", "#announcements, #ask-acme", 1830, "idle", null, 4),
      src("sales", "hubspot", "HubSpot deals and notes", 642), src("sales", "drive", "Sales playbook", 58), src("sales", "slack", "#deals, #deal-desk", 920, "syncing", null, 2),
      src("eng", "github", "acme/robot-os", 3120), src("eng", "confluence", "Runbooks", 187), src("eng", "linear", "Linear: ENG, PLAT", 1402, "error", "The Linear token expired. Reconnect to resume syncing.", 3 * 60),
      src("finance", "drive", "Finance shared drive", 311), src("people", "drive", "People team drive", 148), src("board", "drive", "Board materials", 37),
      src("security", "drive", "Questionnaire library", 126),
    );
    for (const d of DOCS) {
      const spaceId = spaceByKey(s, d.space).id;
      s.docs.push({
        id: fid(d.id), title: d.title, spaceId, sourceId: s.sources.find((x) => x.spaceId === spaceId && x.provider === d.provider)?.id ?? null, ownerId: U(d.owner), provider: d.provider,
        updatedAt: ago(d.daysAgo * DAY), classification: d.classification, snippet: d.snippet, url: d.url,
        acl: { org: !!d.acl.org, groups: (d.acl.groups ?? []).map((g) => groupId(s, g)), people: (d.acl.people ?? []).map((p) => U(p)) },
      });
    }
    const doc = (id: string) => s.docs.find((d) => d.id === fid(id))!;
    const cite = (d: DocRec, n: number) => ({ n, documentId: d.id, chunkId: chunkOf(d), title: d.title, url: d.url });
    const ans = (spaceKey: string, question: string, answer_md: string, docs: DocRec[], by: string | null, verifiedDays: number | null, reviewDays: number | null, status: VerifiedAnswer["status"]): VerifiedAnswer => ({
      id: rid(), spaceId: spaceByKey(s, spaceKey).id, question, answer_md, citations: docs.map((d, i) => cite(d, i + 1)), status,
      verifiedBy: by ? U(by) : null, verifiedAt: verifiedDays === null ? null : ago(verifiedDays * DAY), reviewAt: reviewDays === null ? null : iso(Date.now() + reviewDays * DAY), createdAt: ago(((verifiedDays ?? 3) + 2) * DAY),
    });
    s.answers.push(
      ans("company", "What is our travel per diem?", TOPICS[0]!.answer, [doc("doc_travel_2026"), doc("doc_navan")], "daniel", 30, 60, "verified"),
      ans("security", "Do we have SOC 2 Type II?", TOPICS[2]!.answer, [doc("doc_soc2"), doc("doc_soc2_report")], "sean", 14, 76, "verified"),
      // Past its review date: the UI shows it as needing review.
      ans("company", "How do I request a new laptop?", TOPICS[5]!.answer, [doc("doc_laptop")], "jamal", 200, -20, "verified"),
      ans("sales", "What's our refund policy for annual plans?", "Annual plans can be refunded pro rata within the first 30 days.", [], null, null, null, "draft"),
    );
    const gap = (spaceKey: string, question: string, count: number, lastAsked: number, status: KnowledgeGap["status"], assignee: string | null): KnowledgeGap =>
      ({ id: rid(), spaceId: spaceByKey(s, spaceKey).id, question, count, lastAskedAt: ago(lastAsked), status, assignee: assignee ? U(assignee) : null });
    s.gaps.push(
      gap("people", "What's the parental leave policy for contractors?", 7, 5 * HOUR, "open", "nora"),
      gap("finance", "Who approves AWS spend over $10k?", 4, DAY, "open", "priya"),
      gap("eng", "How do we rotate the staging database password?", 3, 2 * DAY, "drafted", "oliver"),
      gap("sales", "Is there a style guide for customer emails?", 2, 4 * DAY, "open", null),
    );
    const cfl = (a: string, b: string, summary: string, days: number): KnowledgeConflict => ({ id: rid(), docA: doc(a).id, docB: doc(b).id, titleA: doc(a).title, titleB: doc(b).title, summary, status: "open", createdAt: ago(days * DAY) });
    s.conflicts.push(
      cfl("doc_travel_2025", "doc_travel_2026", "The 2025 travel policy says $75/day; the 2026 one says $90/day. I used 2026.", 3),
      cfl("doc_laptop", "doc_handbook", "Laptop delivery is 5 working days in one and 3 in the other.", 9),
    );
    s.accessRequests.push({ id: rid(), documentId: doc("doc_fy27_budget").id, requesterId: U("leo"), ownerId: uid, reason: "Partner asked how many field engineers we're adding in Q4.", status: "pending", decidedAt: null, createdAt: ago(3 * HOUR) });
    s.memories.push(
      { id: rid(), scope: "org", scopeId: null, text: "Acme's fiscal year starts on February 1.", createdAt: ago(90 * DAY), createdBy: U("priya") },
      { id: rid(), scope: "team", scopeId: eng.id, text: "Staging deploys freeze on Fridays after 3 pm.", createdAt: ago(40 * DAY), createdBy: U("elena") },
      { id: rid(), scope: "org", scopeId: null, text: "Customer names in public Slack channels are confidential; use the deal code instead.", createdAt: ago(25 * DAY), createdBy: U("sean") },
    );
    const f = (kind: ExposureFinding["kind"], severity: ExposureFinding["severity"], provider: SourceProvider, resource: string, location: string, description: string, fix: string, owner: string, days: number, status: ExposureFinding["status"] = "open"): ExposureFinding =>
      ({ id: rid(), sourceId: (s.sources.find((x) => x.provider === provider) ?? s.sources[0]!).id, provider, documentId: null, kind, severity, detail: { resource, location, description, fix, owner, url: null }, status, foundAt: ago(days * DAY), lastSeenAt: ago(HOUR), fixedAt: status === "fixed" ? ago(DAY) : null, ignoredAt: null, fixResult: status === "fixed" ? "resolved_in_source" : null });
    s.findings.push(
      f("link_public", "critical", "drive", "Customer contracts 2019–2024", "Drive › Sales › Legal", "Shared with \"Anyone with the link\". 212 signed contracts, including pricing.", "Limit to Acme Robotics", "Tom Becker", 1),
      f("secret_in_channel", "high", "slack", "AWS access key in #eng-random", "Slack › #eng-random (public)", "A message from 2 months ago contains an AWS access key (AKIA…7QX2). 61 people can read it.", "Delete the message and tell Oliver to rotate the key", "Oliver Brown", 1),
      f("everyone_group", "high", "drive", "HR – Performance reviews", "Drive › People", "The folder is shared with the \"Everyone at Acme\" group.", "Limit to the People team", "Nora Quinn", 2),
      f("external_guest", "medium", "slack", "#proj-falcon", "Slack", "kai@northwind.io still has guest access. The project ended 5 months ago.", "Remove the guest", "Mia Johansson", 3),
      f("anyone_in_org", "medium", "drive", "Salary bands 2026.xlsx", "Drive › People › Comp", "Anyone at Acme can view this file.", "Limit to Finance and People", "Nora Quinn", 3),
      f("stale_share", "low", "drive", "14 files shared with a former contractor", "Drive › Eng", "ana.contractor@example.com left in March and still has edit access.", "Remove access", "Elena Petrova", 6),
      f("link_public", "medium", "notion", "Press kit drafts", "Notion › Marketing", "Published to the web with search indexing on.", "Unpublish", "Maya Goldberg", 9, "fixed"),
    );
    // teammates
    const A = (key: string) => fid(`agt_${key}`);
    const agent = (key: string, a: Partial<AgentRec> & Pick<AgentRec, "name" | "stage" | "ownerId" | "template">): AgentRec => ({
      id: A(key), orgId: s.org.id, avatar: null, job: kitById(a.template ?? "")?.agentTemplate.job ?? "", summary: kitById(a.template ?? "")?.agentTemplate.summary ?? null, spaceIds: [], spacesNone: false, tools: [], browserDomains: { allow: [], deny: [] }, budgetCentsMonth: 10_000, spentCentsMonth: 0, schedule: null,
      mailbox: `${a.name.toLowerCase()}.${s.org.slug.replace(/-[a-z0-9]{4}$/, "")}@work.vixi.example`, digest: { cadence: "daily", channel: "email" },
      createdAt: ago(60 * DAY), updatedAt: ago(DAY), pausedFrom: null, ...a,
    });
    s.agents.push(
      agent("penny", { name: "Penny", template: "finance-ap", stage: "autonomous", ownerId: U("priya"), spaceIds: [spaceByKey(s, "finance").id], tools: ["gmail.read", "quickbooks.create_bill", "quickbooks.pay_bill", "ramp.read", "slack.post"], budgetCentsMonth: 15_000, spentCentsMonth: 6_240, schedule: { cron: "*/15 * * * *", prompt: "Check ap@ for new invoices." } }),
      agent("scout", { name: "Scout", template: "crm-hygiene", stage: "shadow", ownerId: U("dana"), spaceIds: [spaceByKey(s, "sales").id], tools: ["hubspot.read", "hubspot.update_deal", "hubspot.create_contact", "gmail.read", "gong.read"], budgetCentsMonth: 8_000, spentCentsMonth: 1_120, schedule: { cron: "0 22 * * *", timezone: "America/New_York" }, digest: { cadence: "weekly", channel: "slack" }, createdAt: ago(6 * DAY) }),
      agent("ivy", { name: "Ivy", template: "security-questionnaire", stage: "supervised", ownerId: U("sean"), spaceIds: [spaceByKey(s, "security").id], tools: ["company_answer", "drive.read", "browser.fill", "browser.submit_form", "email.reply"], browserDomains: { allow: ["vanta.com", "*.securityscorecard.io", "onetrust.com"], deny: [] }, budgetCentsMonth: 12_000, spentCentsMonth: 3_890, createdAt: ago(32 * DAY) }),
    );
    for (const a of s.agents) s.persons.set(a.id, { id: a.id, email: a.mailbox!, name: a.name, kind: "agent", role: "member", status: "active", groupIds: [], createdAt: a.createdAt, team: a.name === "Penny" ? "Finance" : a.name === "Scout" ? "Sales" : "Leadership", title: "AI teammate" });
    const task = (agentId: string, t: Partial<AgentTaskDto> & Pick<AgentTaskDto, "title" | "status">, hoursAgo: number): AgentTaskDto => ({
      id: rid(), agentId, source: "email", requestedBy: null, input: {}, proposal: null, accepted: null, result: null, costCents: 12,
      createdAt: ago(hoursAgo * HOUR), startedAt: ago(hoursAgo * HOUR), finishedAt: t.status === "done" || t.status === "failed" || t.status === "cancelled" ? ago(hoursAgo * HOUR - 4 * MIN) : null, ...t,
    });
    const proposal = (action: string, reason: string, args: Record<string, unknown> = {}) => ({ action, args, reason, tainted: false, stage: "shadow" });
    ["Hexcore Motors #4471", "Brightline Freight #88213", "AWS October", "Kestrel Steel #2201", "Office Depot #5530", "Northwind #NW-2207"].forEach((v, i) =>
      s.tasks.push(task(A("penny"), { title: `Invoice: ${v}`, status: i === 0 ? "waiting_approval" : i === 5 ? "failed" : "done", result: i === 5 ? { summary: "No PO number on the invoice; asked the vendor for it.", status: "blocked" } : { summary: "Bill created in QuickBooks and matched to the PO.", status: "done" }, costCents: 9 + i }, 2 + i * 5)));
    for (let i = 0; i < 40; i++) s.tasks.push(task(A("penny"), { title: `Proposed: quickbooks.create_bill (batch ${i + 1})`, status: i % 20 !== 3 ? "done" : "cancelled", proposal: proposal("quickbooks.create_bill", "Create the bill for this invoice batch."), accepted: i % 20 !== 3, costCents: 8 }, 40 + i * 12));
    // Scout: 7 reviewed proposals (5 accepted) + 5 waiting → promotion needs more reviews.
    for (let i = 0; i < 7; i++) s.tasks.push(task(A("scout"), { title: ["Update Brightline next step", "Add contact to Orbit Health", "Close-lost Vega Foods", "Log call notes on Bolt Logistics", "Fix duplicate contact Sam Rivera", "Move Nimbus Retail to Proposal", "Set close date on Kestrel Farms"][i]!, status: i !== 2 && i !== 4 ? "done" : "cancelled", source: "schedule", proposal: proposal("hubspot.update_deal", "Proposed CRM update"), accepted: i !== 2 && i !== 4, costCents: 6 }, 30 + i * 9));
    KIT_PROPOSALS["crm-hygiene"]!.forEach((p, i) => s.tasks.push(task(A("scout"), { title: p.title, status: "waiting_approval", source: "schedule", proposal: proposal(p.tool, p.summary, { deal: p.title.split(" on ").pop() }), accepted: null, costCents: 5 }, 1 + i)));
    s.tasks.push(task(A("ivy"), { title: "Northwind security questionnaire (212 questions)", status: "waiting_approval", source: "email", requestedBy: U("marcus"), costCents: 640 }, 5));
    for (let i = 0; i < 25; i++) s.tasks.push(task(A("ivy"), { title: `Proposed: browser.fill (answer set ${i + 1})`, status: i % 12 !== 4 ? "done" : "cancelled", proposal: proposal("browser.fill", "Fill the answers from verified answers."), accepted: i % 12 !== 4, costCents: 30 }, 30 + i * 20));
    s.delegations.push(
      { id: rid(), grantorId: U("priya"), agentId: A("penny"), tools: ["quickbooks.create_bill", "quickbooks.pay_bill"], resources: { account: ["Operating account"] }, expiresAt: ahead(5 * DAY), revokedAt: null, createdAt: ago(2 * DAY) },
      { id: rid(), grantorId: U("dana"), agentId: A("scout"), tools: ["hubspot.update_deal"], resources: { pipeline: ["New business"] }, expiresAt: ahead(3 * DAY), revokedAt: null, createdAt: ago(DAY) },
    );
    // workflows: the kits' real graphs (protocol KITS), plus one drafted from a sentence
    const kitFlow = (id: string) => kitById(id)!.workflows[0]!;
    const wf = (name: string, description: string, graph: WorkflowGraph, ownerId: string, agentId: string | null, status: WorkflowDto["status"] = "active", budget: number | null = 50, kit?: string): OrgState["workflows"][number] =>
      ({ id: rid(), orgId: s.org.id, ownerId, agentId, name, description, version: 3, graph, trigger: (graph.nodes[0]?.config ?? null) as Record<string, unknown> | null, status, budgetCentsRun: budget,
        source: kit ? { kit, workflow: kitFlow(kit).id } : null, webhookUrl: null, createdAt: ago(50 * DAY), updatedAt: ago(4 * DAY), versions: [] });
    s.workflows.push(
      wf("Invoice intake", "When an invoice is emailed to ap@, extract it, ask Priya if it's over $1,000, then create the QuickBooks bill and post in #finance.", kitFlow("finance-ap").graph, U("priya"), A("penny"), "active", 50, "finance-ap"),
      wf("Weekly sales status", "Every Monday at 8 am, summarize the HubSpot pipeline and Gong notes, have Dana approve, then post to #sales.", compile("Every Monday at 8am summarize the HubSpot pipeline, Dana approves, then post to #sales").graph, U("dana"), null),
      wf("Security questionnaire intake", "Questionnaires sent to security@ get a reviewed draft and the portal filled.", kitFlow("security-questionnaire").graph, U("sean"), A("ivy"), "active", 400, "security-questionnaire"),
      wf("New hire onboarding", "When a new hire is added in Rippling, build their checklist and book intros.", kitFlow("onboarding-buddy").graph, uid, null, "draft", null, "onboarding-buddy"),
    );
    const finish = (r: WorkflowRunDto, startedAgo: number) => {
      resumeRun(s, r.id, true);
      r.startedAt = ago(startedAgo); r.createdAt = r.startedAt; r.finishedAt = ago(startedAgo - 3 * MIN);
    };
    const inv = s.workflows[0]!;
    for (let i = 0; i < 5; i++) finish(execRun(s, inv, "live", { from: "billing@hexcore.example", subject: `Invoice #44${70 - i}` }, U("priya")), (i + 1) * 9 * HOUR);
    const failed = s.runs[2]!;
    failed.status = "failed"; failed.billed = false; failed.error = "QuickBooks timed out 3 times. Nothing was created; this run isn't billed.";
    for (const n of inv.graph.nodes) {
      if (n.type === "tool") failed.steps[n.id] = { ...failed.steps[n.id]!, status: "failed", attempts: 3, error: "504 Gateway Timeout from quickbooks.api.intuit.com (3 attempts)", fault: "our" };
      if (n.type === "notify") failed.steps[n.id] = { ...failed.steps[n.id]!, status: "skipped", output: undefined };
    }
    finish(execRun(s, s.workflows[2]!, "live", { from: "vendor-risk@northwind.io", attachment: "Northwind_Vendor_Security_2026.xlsx" }, U("sean")), 20 * HOUR + 6 * MIN);
    s.approvals = [];
    s.audit = [];
    // policies (CONTRACT §3 rules: mode ceiling, deny/approve globs, maxScore, tools, approvalTtlHours)
    const pol = (scope: PolicyDto["scope"], scopeId: string | null, rules: PolicyDto["rules"], by: string, days: number): PolicyDto => ({ id: rid(), scope, scopeId, rules, updatedBy: U(by), updatedAt: ago(days * DAY) });
    s.policies.push(
      pol("org", null, { mode: "smart", deny: ["gmail.delete*", "drive.share_public", "*.delete_account"], approvalTtlHours: 24 }, "sean", 12),
      pol("role", "guest", { mode: "manual", deny: ["gmail.send", "slack.post"] }, "sean", 10),
      pol("role", "member", { mode: "smart" }, "sean", 10),
      pol("agent", A("penny"), { mode: "auto", approve: ["quickbooks.pay_bill"] }, "priya", 4),
      pol("agent", A("scout"), { mode: "manual", deny: ["hubspot.delete*"] }, "dana", 6),
      pol("agent", A("ivy"), { mode: "smart", approve: ["browser.submit_form"], maxScore: 2 }, "sean", 8),
    );
    // a meeting Scout took notes in, shared with the user
    {
      const eng = s.spaces.find((x) => x.key === "sales") ?? s.spaces[0]!;
      const meEmail = s.persons.get(uid)?.email.toLowerCase() ?? "";
      s.meetings.push({
        id: rid(), orgId: s.org.id, requestedBy: uid, agentId: A("scout"), provider: "recall", meetingUrl: "https://acme.zoom.us/j/4471182", platform: "zoom", title: "Northwind renewal call",
        botName: `Scout · ${MEETING_BOT_DISCLOSURE}`, status: "ready", source: "calendar", joinAt: ago(3 * HOUR), spaceId: eng.id,
        attendees: [meEmail, "dana@acmerobotics.example", "kai@northwind.io"], error: null, createdAt: ago(4 * HOUR), updatedAt: ago(2 * HOUR),
        notes: {
          summary: "Northwind wants to renew for two years if the R2 gripper firmware ships by March. Pricing stays flat; they asked for a security review refresh.",
          decisions: ["Offer a two-year renewal at the current price", "Share the updated SOC 2 report under NDA"],
          actionItems: [
            { text: "Send the SOC 2 Type II summary to Kai", owner: "Dana", due: "Friday", filed: { kind: "task", ref: rid() } },
            { text: "Confirm the R2 firmware date with Engineering", owner: null, due: null, filed: { kind: "tracker", ref: "ENG-412" } },
          ],
          documentId: null, spaceId: eng.id,
          followUp: { approvalId: null, status: "pending", to: ["kai@northwind.io", "dana@acmerobotics.example"], subject: "Northwind renewal: next steps" },
          crm: { kind: "proposal", ref: rid() },
        },
      });
    }
    // approvals waiting for the user (the user stands in as approver for the demo)
    const apr = (a: Partial<ApprovalDto> & Pick<ApprovalDto, "requesterId" | "tool" | "risk">, mins: number) =>
      newApproval(s, { approverId: uid, createdAt: ago(mins * MIN), expiresAt: ahead(DAY - mins * MIN), ...a });
    s.approvals.push(
      apr({ requesterId: A("ivy"), runRef: { workflowRunId: s.runs[0]!.id, workflowId: s.workflows[2]!.id }, tool: "browser.submit_form", reason: "Submitting a form outside the company needs approval. Ivy filled the portal from verified answers; 24 questions are left blank for Sean.",
        argsPreview: { site: "portal.northwind.io", answers: 188, blank: 24, attachments: ["SOC 2 Type II summary.pdf"] }, risk: risk(2, 0, 3, 2, 1), tainted: true }, 14),
      apr({ requesterId: A("penny"), onBehalfOf: U("priya"), runRef: { taskId: s.tasks[0]!.id }, tool: "quickbooks.pay_bill", reason: "Payments always need approval with a passkey. Invoice #4471 matches PO-1182 and the goods receipt.",
        argsPreview: { vendor: "Hexcore Motors", invoice: "#4471", po: "PO-1182", account: "Operating account", amountMinor: 124_000, currency: "USD" }, risk: risk(3, 2, 3, 1, 0), requiresPasskey: true }, 38),
      apr({ requesterId: U("dana"), runRef: { sessionId: rid() }, tool: "slack.post", reason: "Posting to a channel needs approval in smart mode.", argsPreview: { channel: "#sales", text: "Pipeline up 12% week over week; 3 deals moved to Negotiation." }, risk: risk(2, 0, 2, 1, 0) }, 70),
      apr({ requesterId: U("maya"), runRef: { sessionId: rid() }, tool: "gmail.send", reason: "Sending restricted content outside the company needs approval.", argsPreview: { to: ["jane@sequoia-example.com"], attachment: "Q3 board deck.pdf" }, risk: risk(2, 0, 3, 3, 0) }, 95),
      { ...apr({ requesterId: A("penny"), runRef: { taskId: rid() }, tool: "quickbooks.create_bill", reason: "Bills over $5,000 need approval.", argsPreview: { vendor: "AWS", amountMinor: 841_219, currency: "USD" }, risk: risk(1, 3, 1, 1) }, 26 * 60), status: "approved", decidedAt: ago(25 * HOUR), decidedBy: uid, note: "Looks right." },
      { ...apr({ requesterId: A("ivy"), runRef: { taskId: rid() }, tool: "email.reply", reason: "Ivy read an email from outside Acme, so outbound email needs approval.", argsPreview: { to: ["vega-security@vegafoods.example"], attachment: "Pen test summary.pdf" }, risk: risk(2, 0, 3, 2), tainted: true }, 50 * 60), status: "denied", decidedAt: ago(48 * HOUR), decidedBy: U("sean"), note: "Pen test summary is NDA only." },
    );
    // audit (newest first; metas like control's)
    const ev = (mins: number, userId: string, action: string, extra: { target?: string | null; onBehalfOf?: string | null; evidenceRef?: string | null; meta?: Record<string, unknown> } = {}) => audit(s, { userId, action, at: ago(mins * MIN), ...extra });
    const shotRef = (title: string, url: string, action: string, x: number, y: number) => { const r = rid(); s.evidence.set(r, { title, url, action, x, y }); return r; };
    for (const e of [
      () => ev(6 * 24 * 60, U("alex"), "org.billing.seats", { meta: { from: 35, to: 40 } }),
      () => ev(5 * 24 * 60, U("maya"), "org.member.update", { target: U("leo"), meta: { from: { role: "member", status: "active" }, to: { role: "viewer", status: "active" } } }),
      () => ev(3 * 24 * 60, U("ravi"), "kill.agent", { target: fid("agt_patch"), meta: { reason: "Testing the kill switch", previousStage: "shadow" } }),
      () => ev(50 * 60, A("ivy"), "run.tainted", { meta: { reasons: ["Read an email from outside Acme"] } }),
      () => ev(48 * 60, U("sean"), "approval.deny", { target: s.approvals[5]!.id, meta: { tool: "email.reply", risk: risk(2, 0, 3, 2), via: "web", note: "Pen test summary is NDA only." } }),
      () => ev(25 * 60, uid, "approval.approve", { target: s.approvals[4]!.id, meta: { tool: "quickbooks.create_bill", risk: risk(1, 3, 1, 1), via: "web", note: "Looks right." } }),
      () => ev(420, U("sean"), "org.sso.update", { meta: { kind: "saml", enforce: false } }),
      () => ev(300, A("penny"), "tool.gmail.read", { onBehalfOf: U("priya"), meta: { tool: "gmail.read", count: 6, mailbox: "ap@acme-robotics.com" } }),
      () => ev(240, U("alex"), "exposure.fix", { meta: { resource: "Press kit drafts", provider: "notion" } }),
      () => ev(180, A("penny"), "browser.click", { onBehalfOf: U("priya"), evidenceRef: shotRef("AWS Billing console", "https://us-east-1.console.aws.amazon.com/billing/home#/bills", "Clicked \"Download invoice\"", 0.81, 0.34), meta: { url: "https://us-east-1.console.aws.amazon.com/billing/home", label: "Download invoice" } }),
      () => ev(140, U("maya"), "org.invite", { meta: { count: 1, role: "member", skipped: 0 } }),
      () => ev(80, A("scout"), "agent.propose", { meta: { tool: "hubspot.update_deal", tainted: false } }),
      () => ev(65, U("sean"), "policy.update", { target: s.policies[5]!.id, meta: { scope: "agent", scopeId: A("ivy"), before: { mode: "smart" }, after: s.policies[5]!.rules } }),
      () => ev(52, U("leo"), "knowledge.access.request", { target: doc("doc_fy27_budget").id, meta: { requestId: s.accessRequests[0]!.id, ownerId: uid } }),
      () => ev(38, A("penny"), "approval.request", { target: s.approvals[1]!.id, meta: { tool: "quickbooks.pay_bill", risk: risk(3, 2, 3, 1), tainted: false, requiresPasskey: true } }),
      () => ev(31, U("marcus"), "knowledge.answer", { meta: { queryHash: "9f2c1e", citations: 2, confident: true, channel: "slack_dm" } }),
      () => ev(25, A("penny"), "tool.quickbooks.create_bill", { onBehalfOf: U("priya"), meta: { tool: "quickbooks.create_bill", vendor: "Brightline Freight", amountMinor: 318_000 } }),
      () => ev(14, A("ivy"), "approval.request", { target: s.approvals[0]!.id, meta: { tool: "browser.submit_form", risk: risk(2, 0, 3, 2, 1), tainted: true } }),
      () => ev(9, A("ivy"), "browser.navigate", { evidenceRef: shotRef("Northwind vendor portal", "https://portal.northwind.io/login", "Opened the sign-in page", 0.5, 0.3), meta: { url: "https://portal.northwind.io/login", allowed: false } }),
      () => ev(6, A("ivy"), "browser.fill", { evidenceRef: shotRef("Northwind vendor portal", "https://portal.northwind.io/security/questionnaire", "Typed 188 answers", 0.5, 0.48), meta: { url: "https://portal.northwind.io/security/questionnaire", fields: 188 } }),
    ]) e();
    s.exports.push(
      { id: rid(), kind: "splunk", config: { url: "https://splunk.acme-robotics.com:8088", index: "vixi", sourcetype: "vixi:audit" }, cursor: auditSeq - 3, status: "active", lastError: null, lastRunAt: ago(2 * MIN), createdAt: ago(80 * DAY) },
      { id: rid(), kind: "s3", config: { endpoint: "https://s3.us-east-1.amazonaws.com", bucket: "acme-audit-archive", region: "us-east-1", prefix: "vixi/" }, cursor: auditSeq - 12, status: "error", lastError: "AccessDenied: the key can't write to acme-audit-archive/tavix/", lastRunAt: ago(2 * DAY), createdAt: ago(120 * DAY) },
    );
    userOrg.set(uid, s.org.id);
    return { orgId: s.org.id, slug: s.org.slug };
  }

  function analytics(s: OrgState, from: string, to: string): AnalyticsOverview {
    const days = Math.max(1, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY) + 1);
    const people = [...s.persons.values()].filter((p) => p.kind === "person" && p.status === "active");
    const series = Array.from({ length: days }, (_, i) => {
      const day = iso(Date.parse(`${from}T00:00:00Z`) + i * DAY).slice(0, 10);
      if (!s.demo) return { day, questions: 0, answersCited: 0, searches: 0, activeUsers: 0, tasksDone: 0, hoursSaved: 0, spendCents: 0 };
      const q = wave(i, 48, 14);
      return { day, questions: q, answersCited: Math.round(q * (0.84 + 0.05 * Math.sin(i))), searches: wave(i + 3, 30, 9), activeUsers: wave(i, 28, 4), tasksDone: wave(i + 1, 9, 4), hoursSaved: wave(i, 6, 2), spendCents: wave(i, 1040, 300) };
    });
    const sum = (k: keyof (typeof series)[number]) => series.reduce((n, x) => n + Number(x[k]), 0);
    const byAgent = s.agents.map((a) => { const st = agentStats(s, a); return { a, st }; });
    const groups = ["Eng", "Sales", "Finance", "People", "Leadership"].map((n) => s.groups.find((g) => g.name === n)).filter((g): g is OrgGroup => !!g);
    const questions = sum("questions");
    return {
      from, to,
      adoption: { members: people.length, peakDailyActive: Math.max(0, ...series.map((x) => x.activeUsers)), activeUserDays: sum("activeUsers") },
      questions: { asked: questions, searches: sum("searches"), answersWithCitations: sum("answersCited"), citedRate: questions ? sum("answersCited") / questions : null },
      tasksByAgent: byAgent.map(({ a, st }) => ({ agentId: a.id, name: a.name, stage: a.stage, done: st.tasksDone, hoursSaved: Math.round(st.tasksDone * 12 / 6) / 10 })),
      tasks: { done: sum("tasksDone"), failed: s.demo ? 3 : 0, proposalsAccepted: byAgent.reduce((n, x) => n + x.st.accepted, 0), proposalsRejected: byAgent.reduce((n, x) => n + x.st.proposals - x.st.accepted, 0) },
      hoursSaved: sum("hoursSaved"),
      spend: {
        totalCents: sum("spendCents"),
        byAgent: s.agents.map((a) => ({ agentId: a.id, name: a.name, cents: s.demo ? Math.round(a.spentCentsMonth * 0.9) : 0, monthCents: a.spentCentsMonth, budgetCents: a.budgetCentsMonth })),
        byTeam: s.demo ? groups.map((g, i) => ({ groupId: g.id, name: g.name, cents: [11_840, 7_310, 6_920, 2_105, 3_080][i]! })) : [],
      },
      knowledgeHealth: {
        coverage: questions ? sum("answersCited") / questions : null, staleness: s.docs.length ? s.docs.filter((d) => Date.parse(d.updatedAt) < Date.now() - 180 * DAY).length / s.docs.length : null,
        openGaps: s.gaps.filter((g) => g.status === "open").length, documents: s.docs.length, staleDocuments: s.docs.filter((d) => Date.parse(d.updatedAt) < Date.now() - 180 * DAY).length,
        verifiedAnswers: s.answers.filter((a) => a.status === "verified").length, answersDueReview: s.answers.filter((a) => a.status === "verified" && !!a.reviewAt && Date.parse(a.reviewAt) < Date.now()).length,
        openConflicts: s.conflicts.filter((c) => c.status === "open").length,
      },
      risk: {
        blockedActions: s.demo ? 9 : 0, approvalsRequested: s.approvals.length + (s.demo ? 61 : 0), approvalsDenied: s.approvals.filter((a) => a.status === "denied").length + (s.demo ? 4 : 0),
        approvalsExpired: s.demo ? 2 : 0, taintedRuns: s.demo ? 6 : 0, escalations: s.demo ? 5 : 0, dlpHits: s.demo ? 4 : 0, exposureFixes: s.findings.filter((f) => f.status === "fixed").length,
      },
      series,
    };
  }

  function evidenceSvg(e: { title: string; url: string; action: string; x: number; y: number }) {
    const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
    const W = 960, H = 600, cx = Math.round(e.x * W), cy = Math.round(60 + e.y * (H - 80));
    const rows = Array.from({ length: 6 }, (_, i) => `<rect x="${80}" y="${150 + i * 62}" width="${360}" height="12" rx="6" fill="#d9dbe3"/><rect x="${480}" y="${142 + i * 62}" width="${400}" height="30" rx="8" fill="#fff" stroke="#cfd3dc"/><rect x="${494}" y="${153 + i * 62}" width="${120 + ((i * 53) % 200)}" height="9" rx="4" fill="#8a91a1"/>`).join("");
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="-apple-system,Segoe UI,Roboto,sans-serif">
<rect width="${W}" height="${H}" fill="#f4f5f8"/><rect width="${W}" height="48" fill="#e7e8ee"/>
<circle cx="24" cy="24" r="6" fill="#ff5f57"/><circle cx="44" cy="24" r="6" fill="#febc2e"/><circle cx="64" cy="24" r="6" fill="#28c840"/>
<rect x="96" y="12" width="${W - 120}" height="24" rx="12" fill="#fff"/><text x="114" y="29" font-size="13" fill="#5a6273">${esc(e.url)}</text>
<text x="80" y="104" font-size="24" font-weight="600" fill="#14161c">${esc(e.title)}</text>${rows}
<rect x="${W - 260}" y="${H - 76}" width="180" height="40" rx="20" fill="#14161c"/><text x="${W - 170}" y="${H - 50}" font-size="14" fill="#fff" text-anchor="middle">Submit</text>
<circle cx="${cx}" cy="${cy}" r="22" fill="#5b4ff5" fill-opacity="0.18"/><circle cx="${cx}" cy="${cy}" r="7" fill="#5b4ff5"/>
<rect x="16" y="${H - 44}" width="${Math.min(W - 32, 16 + e.action.length * 8)}" height="28" rx="14" fill="#14161c" fill-opacity="0.85"/><text x="30" y="${H - 25}" font-size="13" fill="#fff">${esc(e.action)}</text>
</svg>`;
  }


  // ---------------- routes ----------------
  type Out = { status: number; body?: unknown; contentType?: string; raw?: string } | null;
  const ok = (body: unknown, status = 200): Out => ({ status, body });
  const str = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");

  function route(uid: string, m: string, p: string, b: Record<string, unknown>, q: URLSearchParams, rpId: string | null = null, deviceId: string | null = null): Out {
    let mm: RegExpMatchArray | null;
    const is = (method: string, re: RegExp) => (m === method && (mm = p.match(re)) ? mm : null);
    const query = Object.fromEntries(q.entries());

    // ---- orgs
    if (is("POST", /^\/v1\/orgs$/)) {
      if (stateOf(uid)) throw conflict("You're already in an organization");
      const name = str(b.name, 80);
      if (!name) throw bad("name: Required");
      const domain = str(b.domain, 253).toLowerCase();
      if (domain && !DOMAIN_RE.test(domain)) throw bad("domain: a domain like example.com");
      if (domain && FREE_MAIL.has(domain)) throw bad("Use your organization's own domain");
      const u = deps.user(uid)!;
      const s = emptyOrg(name, u, false, b.kind === "school" ? "school" : "company");
      if (domain) s.domains.push({ domain, verifyToken: randomBytes(8).toString("hex"), verifiedAt: null, autoJoin: true });
      userOrg.set(uid, s.org.id);
      audit(s, { userId: uid, action: "org.create", target: s.org.id, meta: { kind: "company", domain: domain || null } });
      return ok(current(s, uid), 201);
    }
    // Like control: 200 `{ org: null }` for a person without an organization (no 404 noise in the console, QA #102).
    if (is("GET", /^\/v1\/orgs\/mine$/)) { const s = stateOf(uid); return ok(s && s.persons.get(uid)?.status === "active" ? current(s, uid) : { org: null }); }
    if (is("GET", /^\/v1\/invites\/mine$/)) {
      const email = deps.user(uid)?.email.toLowerCase();
      const mine: MyInvite[] = [];
      for (const o of orgs.values()) {
        for (const i of o.invites) {
          if (i.email !== email || i.acceptedAt || Date.parse(i.expiresAt) <= Date.now()) continue;
          mine.push({ id: i.id, orgId: o.org.id, orgName: o.org.name, orgKind: o.org.kind, role: i.role, inviterName: i.invitedByName ?? null, expiresAt: i.expiresAt });
        }
      }
      return ok({ invites: mine });
    }
    if ((mm = is("POST", /^\/v1\/(?:invites\/mine\/([^/]+)|invites\/([^/]+))\/accept$/))) {
      const byId = mm[1] ? [...orgs.values()].flatMap((o) => o.invites).find((i) => i.id === mm![1]) : undefined;
      const token = byId ? byId.token : decodeURIComponent(mm[2] ?? "");
      const s = [...orgs.values()].find((o) => o.invites.some((i) => i.token === token));
      const inv = s?.invites.find((i) => i.token === token);
      if (!s || !inv || inv.acceptedAt || Date.parse(inv.expiresAt) < Date.now()) throw notFound("This invite has expired or was already used");
      const other = stateOf(uid);
      if (other && other !== s) throw conflict("You're already in another organization");
      if (other) throw conflict("You're already a member");
      const u = deps.user(uid)!;
      if (inv.email !== u.email.toLowerCase()) throw forbidden(`This invite is for ${inv.email}. Sign in with that email to accept it.`);
      inv.acceptedAt = iso(Date.now());
      s.persons.set(uid, { id: uid, email: u.email, name: u.name, kind: "person", role: inv.role, status: "active", groupIds: inv.groupIds, createdAt: iso(Date.now()), team: "Eng", title: inv.role === "viewer" ? "Viewer" : "Team member" });
      for (const g of s.groups) if (inv.groupIds.includes(g.id) && !g.memberIds.includes(uid)) g.memberIds.push(uid);
      personalSpace(s, uid);
      userOrg.set(uid, s.org.id);
      audit(s, { userId: uid, action: "org.invite.accept", target: inv.id, meta: { role: inv.role } });
      return ok(current(s, uid));
    }
    if (!p.startsWith("/v1/orgs/current") && !/^\/v1\/(integrations\/(slack|teams|gchat)|meetings|spaces|sources|knowledge|exposure|agents|delegations|workflows|runs|policies|approvals|audit|analytics)(\/|$)/.test(p)) return null;
    const s = need(uid);
    const meP = me(s, uid);

    if (is("GET", /^\/v1\/orgs\/current$/)) return ok(current(s, uid));
    if (is("PATCH", /^\/v1\/orgs\/current$/)) {
      req(s, uid, "org.manage");
      if (b.name !== undefined) { const n = str(b.name, 80); if (!n) throw bad("name: String must contain at least 1 character(s)"); s.org.name = n; }
      if (b.settings && typeof b.settings === "object") s.org.settings = { ...s.org.settings, ...(b.settings as Record<string, unknown>) };
      audit(s, { userId: uid, action: "org.update", meta: { name: (b.name as string) ?? null, settings: b.settings ? Object.keys(b.settings as object) : [] } });
      return ok(current(s, uid));
    }
    if (is("GET", /^\/v1\/orgs\/current\/members$/)) {
      req(s, uid, "members.read");
      const members: OrgMember[] = [...s.persons.values()].map((x) => ({ userId: x.id, email: x.email, name: x.name, kind: x.kind, role: x.role, status: x.status, groupIds: x.groupIds, createdAt: x.createdAt }));
      return ok({ members });
    }
    if ((mm = is("PATCH", /^\/v1\/orgs\/current\/members\/([^/]+)$/))) {
      req(s, uid, "members.manage");
      const target = s.persons.get(decodeURIComponent(mm[1]!));
      if (!target) throw notFound("Member not found");
      const role = b.role as Role | undefined;
      if (role) {
        if (!(ROLES as readonly string[]).includes(role)) throw bad("role: Invalid enum value");
        if (!roleAllowedFor(role, s.org.kind)) throw bad(`The ${role} role is only for school organizations`);
        const within = (r: Role) => ROLE_PERMISSIONS[r].every((x) => perms(meP.role).includes(x));
        if (!within(role) || !within(target.role)) throw forbidden("You can't manage this role");
        if (target.role === "owner" && role !== "owner" && [...s.persons.values()].filter((x) => x.role === "owner" && x.status === "active").length < 2) throw conflict("An organization needs at least one owner");
        const free = SEAT_FREE_ROLES as readonly string[];
        if (free.includes(target.role) && !free.includes(role)) reserve(s, 1);
      }
      const from = { role: target.role, status: target.status };
      if (role) target.role = role;
      if (b.status === "active" || b.status === "suspended") target.status = b.status;
      audit(s, { userId: uid, action: "org.member.update", target: target.id, meta: { from, to: { role: target.role, status: target.status } } });
      return ok({ orgId: s.org.id, userId: target.id, role: target.role, status: target.status, createdAt: target.createdAt });
    }
    if ((mm = is("DELETE", /^\/v1\/orgs\/current\/members\/([^/]+)$/))) {
      req(s, uid, "members.manage");
      const target = s.persons.get(decodeURIComponent(mm[1]!));
      if (!target) throw notFound("Member not found");
      return ok(offboard(s, uid, target));
    }
    // Self-removal (any active member; SSO enforcement doesn't block it); the last active owner can't leave.
    if (is("POST", /^\/v1\/orgs\/current\/leave$/)) return ok(offboard(s, uid, meP, "leave"));
    if (is("GET", /^\/v1\/orgs\/current\/invites$/)) {
      req(s, uid, "members.manage");
      return ok({ invites: s.invites.filter((i) => !i.acceptedAt && Date.parse(i.expiresAt) > Date.now() - 30 * DAY).map(inviteView) });
    }
    if (is("POST", /^\/v1\/orgs\/current\/invites$/)) {
      req(s, uid, "members.manage");
      const emails = Array.isArray(b.emails) ? [...new Set((b.emails as unknown[]).map((e) => String(e).trim().toLowerCase()).filter(Boolean))] : [];
      if (!emails.length) throw bad("emails: Array must contain at least 1 element(s)");
      const badEmail = emails.find((e) => !EMAIL_RE.test(e));
      if (badEmail) throw bad(`emails: "${badEmail}" isn't a valid email address`);
      const role = (b.role as Role) ?? "member";
      if (role === "owner") throw bad("role: owners can't be invited");
      if (!(ROLES as readonly string[]).includes(role) || !roleAllowedFor(role, s.org.kind)) throw bad("role: Invalid enum value");
      if (!ROLE_PERMISSIONS[role].every((x) => perms(meP.role).includes(x))) throw forbidden("You can't invite with this role");
      const groupIds = Array.isArray(b.groupIds) ? (b.groupIds as string[]) : [];
      const skipped: Array<{ email: string; reason: "already_member" | "agent" | "pending" }> = [];
      const todo = emails.filter((e) => {
        const ex = [...s.persons.values()].find((x) => x.email === e);
        if (ex?.kind === "agent") { skipped.push({ email: e, reason: "agent" }); return false; }
        if (ex && ex.status === "active") { skipped.push({ email: e, reason: "already_member" }); return false; }
        if (s.invites.some((i) => i.email === e && !i.acceptedAt)) { skipped.push({ email: e, reason: "pending" }); return false; }
        return true;
      });
      if (!(SEAT_FREE_ROLES as readonly string[]).includes(role)) reserve(s, todo.length);
      const invitedByName = deps.user(uid)?.name ?? null;
      const invited = todo.map((email) => {
        const i: InviteRec = { id: rid(), orgId: s.org.id, email, role, groupIds, expiresAt: ahead(7 * DAY), acceptedAt: null, token: rid(), createdAt: iso(Date.now()), invitedBy: uid, invitedByName };
        s.invites.push(i);
        return i;
      });
      audit(s, { userId: uid, action: "org.invite", meta: { count: invited.length, role, skipped: skipped.length } });
      // The mock has no email provider: every invite is "not emailed", so the UI shows the link to share.
      return ok({ invited: invited.map((i) => ({ ...inviteView(i), url: inviteLink(i), emailed: false })), skipped }, 201);
    }
    if ((mm = is("POST", /^\/v1\/orgs\/current\/invites\/([^/]+)\/resend$/))) {
      req(s, uid, "members.manage");
      const i = s.invites.find((x) => x.id === mm![1] && !x.acceptedAt);
      if (!i) throw notFound("Invite not found");
      if (Date.parse(i.expiresAt) <= Date.now() && !(SEAT_FREE_ROLES as readonly string[]).includes(i.role)) reserve(s, 1);
      i.expiresAt = ahead(7 * DAY);
      audit(s, { userId: uid, action: "org.invite.resend", target: i.id });
      return ok({ ...inviteView(i), url: inviteLink(i), emailed: false });
    }
    if ((mm = is("DELETE", /^\/v1\/orgs\/current\/invites\/([^/]+)$/))) {
      req(s, uid, "members.manage");
      const i = s.invites.findIndex((x) => x.id === mm![1] && !x.acceptedAt);
      if (i < 0) throw notFound("Invite not found");
      s.invites.splice(i, 1);
      audit(s, { userId: uid, action: "org.invite.revoke", target: mm[1] });
      return { status: 204 };
    }
    if (is("GET", /^\/v1\/orgs\/current\/groups$/)) { req(s, uid, "members.read"); return ok({ groups: s.groups }); }
    if (is("POST", /^\/v1\/orgs\/current\/groups$/)) {
      req(s, uid, "members.manage");
      const name = str(b.name, 80);
      if (!name) throw bad("name: Required");
      const parentId = (b.parentId as string | null) ?? null;
      if (s.groups.some((g) => g.name.toLowerCase() === name.toLowerCase())) throw conflict("A group with this name already exists here");
      const g: OrgGroup = { id: rid(), name, parentId, externalId: null, memberIds: [], createdAt: iso(Date.now()) };
      s.groups.push(g);
      audit(s, { userId: uid, action: "org.group.create", target: g.id, meta: { name } });
      return ok(g, 201);
    }
    if ((mm = is("PATCH", /^\/v1\/orgs\/current\/groups\/([^/]+)$/))) {
      req(s, uid, "members.manage");
      const g = s.groups.find((x) => x.id === mm![1]);
      if (!g) throw notFound("Group not found");
      if (b.name !== undefined) { const n = str(b.name, 80); if (!n) throw bad("name: String must contain at least 1 character(s)"); g.name = n; }
      if (b.parentId !== undefined) { if (b.parentId === g.id) throw bad("A group can't be inside itself"); g.parentId = (b.parentId as string | null) ?? null; }
      audit(s, { userId: uid, action: "org.group.update", target: g.id, meta: { name: (b.name as string) ?? null, parentId: b.parentId } });
      return ok(g);
    }
    if ((mm = is("DELETE", /^\/v1\/orgs\/current\/groups\/([^/]+)$/))) {
      req(s, uid, "members.manage");
      const g = s.groups.find((x) => x.id === mm![1]);
      if (!g) throw notFound("Group not found");
      s.groups = s.groups.filter((x) => x.id !== g.id).map((x) => (x.parentId === g.id ? { ...x, parentId: null } : x));
      for (const pr of s.persons.values()) pr.groupIds = pr.groupIds.filter((x) => x !== g.id);
      audit(s, { userId: uid, action: "org.group.delete", target: g.id });
      return { status: 204 };
    }
    if ((mm = is("PUT", /^\/v1\/orgs\/current\/groups\/([^/]+)\/members$/))) {
      req(s, uid, "members.manage");
      const g = s.groups.find((x) => x.id === mm![1]);
      if (!g) throw notFound("Group not found");
      const ids = Array.isArray(b.userIds) ? [...new Set(b.userIds as string[])] : [];
      if (ids.some((x) => !s.persons.has(x) || s.persons.get(x)!.status === "suspended")) throw bad("Every group member must be a member of the organization");
      g.memberIds = ids;
      for (const pr of s.persons.values()) pr.groupIds = s.groups.filter((x) => x.memberIds.includes(pr.id)).map((x) => x.id);
      audit(s, { userId: uid, action: "org.group.members", target: g.id, meta: { count: ids.length } });
      return ok(g);
    }
    const domainDto = (d: DomainRec): OrgDomain => ({ domain: d.domain, verifiedAt: d.verifiedAt, autoJoin: d.autoJoin, txtRecord: domainTxtRecord(d.verifyToken) });
    if (is("GET", /^\/v1\/orgs\/current\/domains$/)) { req(s, uid, "org.manage"); return ok({ domains: s.domains.map(domainDto) }); }
    if (is("POST", /^\/v1\/orgs\/current\/domains$/)) {
      req(s, uid, "org.manage");
      const domain = str(b.domain, 253).toLowerCase();
      if (!DOMAIN_RE.test(domain)) throw bad("domain: a domain like example.com");
      if (FREE_MAIL.has(domain)) throw bad("Use your organization's own domain");
      let d = s.domains.find((x) => x.domain === domain);
      if (!d) { d = { domain, verifyToken: randomBytes(8).toString("hex"), verifiedAt: null, autoJoin: b.autoJoin !== false }; s.domains.push(d); } else d.autoJoin = b.autoJoin !== false;
      audit(s, { userId: uid, action: "org.domain.add", target: domain });
      return ok(domainDto(d), 201);
    }
    if ((mm = is("POST", /^\/v1\/orgs\/current\/domains\/([^/]+)\/verify$/))) {
      req(s, uid, "org.manage");
      const d = s.domains.find((x) => x.domain === decodeURIComponent(mm![1]!));
      if (!d) throw notFound("Domain not found");
      if (!d.verifiedAt) {
        // The mock can't do DNS: "*.io" domains report "not found yet" so the error state is testable.
        if (d.domain.endsWith(".io")) throw new WorkError(400, "not_verified", `We couldn't find the TXT record on ${d.domain} yet. DNS changes can take a few minutes, sometimes up to an hour.`, { reason: "dns_txt_missing", domain: d.domain });
        d.verifiedAt = iso(Date.now());
        audit(s, { userId: uid, action: "org.domain.verify", target: d.domain });
      }
      return ok(domainDto(d));
    }

    // ---- SSO + SCIM (owner / security_admin, like control)
    const ssoAdmin = () => { if (!SSO_ADMIN.includes(meP.role)) throw forbidden("Only an owner or security admin can change single sign-on"); };
    const ssoView = (): OrgSsoView => {
      const base = deps.apiUrl().replace(/\/$/, "");
      const slug = s.org.slug;
      return {
        kind: s.sso.kind, enforce: s.sso.enforce, breakGlassUserId: s.sso.breakGlassUserId, config: s.sso.kind ? s.sso.config : {},
        sp: { startUrl: `${base}/v1/sso/${slug}/start`, redirectUri: `${base}/v1/sso/${slug}/callback`, entityId: `${base}/v1/sso/${slug}/metadata`, acsUrl: `${base}/v1/sso/${slug}/acs`, metadataUrl: `${base}/v1/sso/${slug}/metadata`, scimBaseUrl: `${base}/scim/v2` },
        scim: { enabled: !!s.scimToken, tokenCreatedAt: s.sso.scimTokenCreatedAt }, updatedAt: s.sso.updatedAt,
      };
    };
    if (is("GET", /^\/v1\/orgs\/current\/sso$/)) { ssoAdmin(); return ok(ssoView()); }
    if (is("PUT", /^\/v1\/orgs\/current\/sso$/)) {
      ssoAdmin();
      const body = parse(PutSsoBody, b);
      const common = { jit: body.config.jit ?? true, defaultRole: body.config.defaultRole ?? "member", groupMap: body.config.groupMap ?? {} };
      if (body.breakGlassUserId) {
        const bg = s.persons.get(body.breakGlassUserId);
        if (!bg || bg.role !== "owner" || bg.status !== "active") throw bad("breakGlassUserId: the break-glass account must be an active owner");
      }
      if (body.kind === "oidc") {
        const c = body.config;
        if (!/^https:\/\//.test(c.issuer)) throw bad("Test connection failed: the issuer must be an https:// URL");
        const had = s.sso.kind === "oidc" && s.sso.config.hasClientSecret === true;
        if (!c.clientSecret && !had) throw bad("config.clientSecret: required");
        s.sso.config = { ...common, issuer: c.issuer.replace(/\/+$/, ""), clientId: c.clientId, scopes: c.scopes ?? [], claims: c.claims ?? {}, hasClientSecret: true };
      } else {
        const c = body.config;
        const manual = c.entryPoint || c.idpIssuer || c.certs?.length;
        if (manual && (!c.entryPoint || !c.idpIssuer || !c.certs?.length)) throw bad("SAML metadata: entryPoint, idpIssuer and certs are all required without metadata");
        if (c.certs?.some((x) => !/BEGIN CERTIFICATE|^[A-Za-z0-9+/=\s]{40,}$/.test(x))) throw bad("SAML metadata: the certificate should be PEM text starting with -----BEGIN CERTIFICATE-----");
        if (!c.metadataXml && !c.metadataUrl && !manual && s.sso.kind !== "saml") throw bad("config: provide metadataXml, metadataUrl, or entryPoint + idpIssuer + certs");
        const fp = (x: string) => createHash("sha256").update(x).digest("hex").match(/../g)!.slice(0, 32).join(":").toUpperCase();
        s.sso.config = {
          ...common, idpIssuer: c.idpIssuer ?? (c.metadataUrl ? new URL(c.metadataUrl).origin : "https://idp.example"), entryPoint: c.entryPoint ?? `${c.metadataUrl ? new URL(c.metadataUrl).origin : "https://idp.example"}/sso/saml`,
          certFingerprints: (c.certs ?? [c.metadataXml ?? c.metadataUrl ?? "cert"]).map(fp), ...(c.metadataUrl ? { metadataUrl: c.metadataUrl } : {}),
          allowIdpInitiated: c.allowIdpInitiated ?? false, attributes: c.attributes ?? {},
        };
      }
      s.sso.kind = body.kind; s.sso.enforce = body.enforce;
      if (body.breakGlassUserId !== undefined) s.sso.breakGlassUserId = body.breakGlassUserId ?? null;
      s.sso.updatedAt = iso(Date.now());
      audit(s, { userId: uid, action: "org.sso.update", meta: { kind: body.kind, enforce: body.enforce, breakGlass: body.breakGlassUserId ?? null } });
      return ok(ssoView());
    }
    if (is("DELETE", /^\/v1\/orgs\/current\/sso$/)) {
      ssoAdmin();
      if (s.sso.kind) { s.sso = { ...s.sso, kind: null, config: {}, enforce: false, updatedAt: iso(Date.now()) }; audit(s, { userId: uid, action: "org.sso.delete" }); }
      return { status: 204 };
    }
    if (is("POST", /^\/v1\/orgs\/current\/sso\/scim-token$/)) {
      ssoAdmin();
      s.scimToken = `tvx_scim_${randomBytes(24).toString("base64url")}`;
      s.sso.scimTokenCreatedAt = iso(Date.now());
      audit(s, { userId: uid, action: "org.scim.token_rotate", meta: { fingerprint: createHash("sha256").update(s.scimToken).digest("hex").slice(0, 8) } });
      return ok({ token: s.scimToken, baseUrl: ssoView().sp.scimBaseUrl, createdAt: s.sso.scimTokenCreatedAt }, 201);
    }
    if (is("DELETE", /^\/v1\/orgs\/current\/sso\/scim-token$/)) {
      ssoAdmin();
      s.scimToken = null; s.sso.scimTokenCreatedAt = null;
      audit(s, { userId: uid, action: "org.scim.token_revoke" });
      return { status: 204 };
    }
    // ---- Slack app (the mock "installs" at once: the OAuth URL points back at the web app)
    if (is("GET", /^\/v1\/integrations\/slack$/)) { req(s, uid, "members.read"); return ok({ configured: true, install: s.slack }); }
    if (is("GET", /^\/v1\/integrations\/slack\/install$/)) {
      req(s, uid, "org.manage");
      s.slack = { teamId: "T0ACME001", teamName: s.org.name, status: "active", disabledReason: null, installedAt: iso(Date.now()) };
      audit(s, { userId: uid, action: "slack.install", target: s.slack.teamId, meta: { teamName: s.slack.teamName } });
      // Control returns Slack's authorize URL; the mock "installs" at once and sends the tab back to the web app (as Slack's callback does).
      return ok({ url: `/app/work/admin/slack?slack=installed&state=${randomBytes(12).toString("base64url")}` });
    }
    if (is("DELETE", /^\/v1\/integrations\/slack$/)) {
      req(s, uid, "org.manage");
      if (!s.slack || s.slack.status !== "active") throw notFound("Slack isn't connected");
      s.slack = { ...s.slack, status: "disabled", disabledReason: "uninstalled" };
      audit(s, { userId: uid, action: "slack.uninstall", target: s.slack.teamId });
      return { status: 204 };
    }
    // ---- Microsoft Teams and Google Chat apps (the mock "installs" at once)
    const chatInstall = (externalId: string, name: string | null, domains: string[]): NonNullable<ChatIntegrationView["install"]> =>
      ({ externalId, name, domains, status: "active", disabledReason: null, installedAt: iso(Date.now()) });
    if (is("GET", /^\/v1\/integrations\/teams$/)) { req(s, uid, "members.read"); return ok({ configured: true, install: s.teams }); }
    if (is("GET", /^\/v1\/integrations\/teams\/install$/)) {
      req(s, uid, "org.manage");
      s.teams = chatInstall(fid(`tenant_${s.org.id}`), null, []);
      audit(s, { userId: uid, action: "teams.install", target: s.teams.externalId });
      // Control returns Microsoft's admin-consent link; the mock consents at once and comes back like the callback does.
      return ok({ url: `/app/work/admin/teams?teams=installed&state=${randomBytes(12).toString("base64url")}` });
    }
    if (is("DELETE", /^\/v1\/integrations\/teams$/)) {
      req(s, uid, "org.manage");
      if (!s.teams || s.teams.status !== "active") throw notFound("Microsoft Teams isn't connected");
      s.teams = { ...s.teams, status: "disabled", disabledReason: "uninstalled" };
      audit(s, { userId: uid, action: "teams.disable", target: s.teams.externalId });
      return { status: 204 };
    }
    if (is("GET", /^\/v1\/integrations\/gchat$/)) { req(s, uid, "members.read"); return ok({ configured: true, install: s.gchat }); }
    if (is("GET", /^\/v1\/integrations\/gchat\/install$/)) {
      req(s, uid, "org.manage");
      const domains = s.domains.filter((d) => d.verifiedAt).map((d) => d.domain).sort();
      if (!domains.length) throw conflict("Verify your company's email domain first (Admin › Domains). Google Chat maps people by their verified work domain.");
      s.gchat = chatInstall(domains[0]!, domains[0]!, domains);
      audit(s, { userId: uid, action: "gchat.install", target: domains.join(",") });
      return ok({ url: "https://workspace.google.com/marketplace/app/vixi_ai_for_work/000000000000" });
    }
    if (is("DELETE", /^\/v1\/integrations\/gchat$/)) {
      req(s, uid, "org.manage");
      if (!s.gchat || s.gchat.status !== "active") throw notFound("Google Chat isn't connected");
      s.gchat = { ...s.gchat, status: "disabled", disabledReason: "uninstalled" };
      audit(s, { userId: uid, action: "gchat.disable", target: s.gchat.externalId });
      return { status: 204 };
    }

    // ---- meeting teammate
    const meetingPlatform = (url: string) => {
      try {
        const u = new URL(url);
        if (u.protocol !== "https:") return null;
        const h = u.hostname.toLowerCase();
        return /(^|\.)zoom\.us$/.test(h) ? "zoom" : h === "meet.google.com" ? "google_meet" : /^teams\.(microsoft|live)\.com$/.test(h) ? "teams" : /(^|\.)webex\.com$/.test(h) ? "webex" : null;
      } catch { return null; }
    };
    const myEmail = () => s.persons.get(uid)?.email.toLowerCase() ?? "";
    const canSeeMeeting = (m: MeetingBotDto) => m.requestedBy === uid || m.attendees.includes(myEmail());
    const meetingSettingsDto = (): MeetingSettings => {
      const pfx = s.meetingPrefs.get(uid) ?? { autoJoin: false, spaceId: null, agentId: null, tracker: null };
      const rule = ((s.org.settings.meetings as { autoJoin?: MeetingSettings["orgRule"] } | undefined)?.autoJoin) ?? "internal_only";
      return { ...pfx, orgRule: rule, configured: true };
    };
    if (is("POST", /^\/v1\/meetings\/bot$/)) {
      req(s, uid, "chat.personal");
      const body = parse(SendMeetingBotBody, b);
      const platform = meetingPlatform(body.meetingUrl);
      if (!platform) throw bad("Paste a Zoom, Google Meet, Microsoft Teams or Webex meeting link");
      if (s.killed) throw conflict("Vixi AI is paused for your organization right now");
      const agent = body.agentId ? s.agents.find((a) => a.id === body.agentId && a.stage !== "retired") : null;
      if (body.agentId && !agent) throw bad("That teammate isn't available");
      const writable = spacesFor(s, uid).filter((sp) => { const r = spaceRole(s, sp, uid); return r === "owner" || r === "editor"; })
        .sort((x, y) => (x.kind === "personal" ? -1 : y.kind === "personal" ? 1 : 0));
      const spaceId = body.spaceId ?? writable[0]?.id ?? null;
      if (spaceId && !writable.some((sp) => sp.id === spaceId)) throw forbidden("You can only file notes into a Space you own or edit");
      const t = iso(Date.now());
      const joinLater = body.joinAt && Date.parse(body.joinAt) > Date.now() + MIN;
      const m: MeetingBotDto = {
        id: rid(), orgId: s.org.id, requestedBy: uid, agentId: agent?.id ?? null, provider: "recall", meetingUrl: body.meetingUrl, platform, title: body.title ?? null,
        botName: `${agent ? `${agent.name} · ` : ""}${MEETING_BOT_DISCLOSURE}`, status: joinLater ? "scheduled" : "joining", source: "manual", joinAt: body.joinAt ?? null,
        spaceId, attendees: [...new Set([...(body.attendees ?? []), myEmail()])], error: null, createdAt: t, updatedAt: t, notes: null,
      };
      s.meetings.unshift(m);
      audit(s, { userId: uid, action: "meeting.bot.create", target: m.id, meta: { platform, agentId: m.agentId, spaceId } });
      return ok(m, 201);
    }
    if (is("GET", /^\/v1\/meetings\/bots$/)) { req(s, uid, "chat.personal"); return ok(s.meetings.filter(canSeeMeeting)); }
    if ((mm = is("GET", /^\/v1\/meetings\/bots\/([^/]+)$/))) {
      req(s, uid, "chat.personal");
      const m = s.meetings.find((x) => x.id === decodeURIComponent(mm![1]!));
      if (!m || !canSeeMeeting(m)) throw notFound("Meeting not found");
      return ok(m);
    }
    if (is("GET", /^\/v1\/meetings\/settings$/)) { req(s, uid, "chat.personal"); return ok(meetingSettingsDto()); }
    if (is("PUT", /^\/v1\/meetings\/settings$/)) {
      req(s, uid, "chat.personal");
      const body = parse(MeetingSettingsBody, b);
      if (body.spaceId) {
        const sp = s.spaces.find((x) => x.id === body.spaceId);
        const r = sp ? spaceRole(s, sp, uid) : null;
        if (r !== "owner" && r !== "editor") throw forbidden("You can only file notes into a Space you own or edit");
      }
      if (body.agentId && !s.agents.some((a) => a.id === body.agentId && a.stage !== "retired")) throw bad("That teammate isn't available");
      s.meetingPrefs.set(uid, { autoJoin: body.autoJoin, spaceId: body.spaceId ?? null, agentId: body.agentId ?? null, tracker: body.tracker ?? null });
      audit(s, { userId: uid, action: "meeting.settings", target: uid, meta: { autoJoin: body.autoJoin } });
      return ok(meetingSettingsDto());
    }
    const billingDto = (): OrgBilling => {
      const plan = ORG_PLANS.find((x) => x.id === s.org.plan)!;
      return {
        plan: s.org.plan, interval: s.billing.interval, status: s.billing.status, seats: s.org.seats, seatsUsed: seatsUsed(s),
        seatPriceCents: plan.selfServe ? orgSeatPriceCents(plan.id as "team" | "business", s.billing.interval) : null, currency: "USD", pooledCreditsCents: s.org.seats * pooledCreditsCents(s.org.plan),
        caps: (s.org.settings.caps as OrgBilling["caps"]) ?? { enabled: true, overage: false }, currentPeriodEnd: s.billing.periodEnd,
      };
    };
    if (is("GET", /^\/v1\/orgs\/current\/billing$/)) { req(s, uid, "billing.manage"); return ok(billingDto()); }
    if (is("POST", /^\/v1\/orgs\/current\/billing\/checkout$/)) {
      req(s, uid, "billing.manage");
      const plan = ORG_PLANS.find((x) => x.id === b.plan);
      if (!plan || !plan.selfServe) throw bad("Pick the Team or Business plan; Enterprise is set up with our team");
      const seats = Math.floor(Number(b.seats));
      if (!Number.isFinite(seats) || seats < plan.minSeats) throw bad(`The ${plan.name} plan starts at ${plan.minSeats} seats`);
      if (plan.maxSeats && seats > plan.maxSeats) throw bad(`The ${plan.name} plan goes up to ${plan.maxSeats} seats; choose Business`);
      if (seats < seatsUsed(s)) throw bad(`${seatsUsed(s)} seats are in use. Remove people or invites first.`);
      if (s.billing.status === "active" && plan.id !== s.org.plan) throw conflict("Changing plans is done with our team. Contact sales from Admin › Billing.");
      const interval = b.interval === "year" ? "year" : "month";
      const before = s.org.seats;
      s.org = { ...s.org, plan: plan.id, seats };
      s.billing = { ...s.billing, interval, status: "active" };
      audit(s, { userId: uid, action: "org.billing.seats", meta: { from: before, to: seats, plan: plan.id } });
      return ok({ subscriptionId: `sub_${randomBytes(6).toString("hex")}`, status: "active", clientSecret: null, publishableKey: null, amountCents: seats * plan.seatPriceCents![interval] * (interval === "year" ? 12 : 1), currency: "USD" });
    }
    // The mock's checkout is paid at once (no processor), so confirming only re-reads the billing view; `fake: fail`
    // declines like control's fake processor.
    if (is("POST", /^\/v1\/orgs\/current\/billing\/confirm$/)) {
      req(s, uid, "billing.manage");
      if (b.fake === "fail") throw new WorkError(402, "payment_failed", "Your card was declined (test mode). Try again or use another card.");
      return ok(billingDto());
    }
    if (is("POST", /^\/v1\/orgs\/current\/kill$/)) {
      req(s, uid, "policy.manage");
      const body = parse(KillBody, b);
      const t0 = Date.now();
      const id = body.id ?? null;
      let affected = 0;
      if (body.target === "agent") {
        const a = agentOf(s, String(id));
        if (body.resume) {
          if (a.stage === "paused") { const prev = a.pausedFrom ?? "shadow"; a.stage = prev === "autonomous" ? "supervised" : prev; a.pausedFrom = null; affected = 1; }
        } else {
          if (a.stage !== "paused" && a.stage !== "retired") { a.pausedFrom = a.stage; a.stage = "paused"; affected = 1; }
          s.tasks.forEach((t) => { if (t.agentId === a.id && (t.status === "running" || t.status === "queued")) t.status = "cancelled"; });
          s.approvals.forEach((x) => { if (x.requesterId === a.id && x.status === "pending") { x.status = "denied"; x.decidedAt = iso(Date.now()); x.decidedBy = uid; x.note = "Stopped with the kill switch"; } });
        }
        a.updatedAt = iso(Date.now());
      } else if (body.target === "workflow") {
        const w = workflowOf(s, String(id));
        w.status = body.resume ? "active" : "paused"; affected = 1;
      } else if (body.target === "connector") {
        const src = s.sources.find((x) => x.id === id || x.connectionRef === `org:${id}`);
        if (!src) throw notFound("Connection not found");
        for (const x of s.sources) if (x.connectionRef === src.connectionRef) { x.status = body.resume ? "idle" : "paused"; affected++; }
      } else {
        s.killed = !body.resume;
        const { killedAt: _k, ...rest } = s.org.settings as Record<string, unknown>;
        s.org.settings = body.resume ? rest : { ...rest, killedAt: iso(Date.now()) };
        if (!body.resume) {
          s.agents.forEach((a) => { if (a.stage !== "paused" && a.stage !== "retired") { a.pausedFrom = a.stage; a.stage = "paused"; affected++; } });
          s.workflows.forEach((w) => { if (w.status === "active") { w.status = "paused"; affected++; } });
        } else affected = 1;
      }
      audit(s, { userId: uid, action: `kill.${body.target}${body.resume ? ".resume" : ""}`, target: id ?? s.org.id, meta: { reason: body.reason ?? null, affected } });
      const out: KillResult = { target: body.target, id, resumed: body.resume, affected, elapsedMs: Date.now() - t0 };
      return ok(out);
    }

    // ---- knowledge: spaces
    if (is("GET", /^\/v1\/spaces$/) && query.for !== undefined) {
      // ?for=<userId>: ids of the Spaces that person can read (the teammate wizard disables the rest for a chosen owner).
      req(s, uid, "knowledge.ask");
      return ok({ spaceIds: spacesFor(s, query.for).map((x) => x.id) });
    }
    if (is("GET", /^\/v1\/spaces$/)) { req(s, uid, "knowledge.ask"); return ok({ spaces: spacesFor(s, uid).map((x) => spaceDto(s, x, uid)) }); }
    if (is("POST", /^\/v1\/spaces$/)) {
      req(s, uid, "spaces.create");
      const body = parse(CreateSpaceBody, b);
      if (body.kind === "company" && !can(s, uid, "org.manage")) throw forbidden("Only admins can create company-wide Spaces");
      if (body.kind === "class") throw bad("Class Spaces are for school organizations");
      if (body.kind === "restricted" && body.discoverable) throw bad("Restricted Spaces are never discoverable");
      const classification = body.classification ?? (body.kind === "restricted" ? "restricted" : "internal");
      const extra = (body.members ?? []).filter((x) => !(x.principalType === "user" && x.principalId === uid)).map((x) => ({ principalType: x.principalType, principalId: x.principalType === "org" ? s.org.id : x.principalId ?? null, role: x.role }));
      const x: SpaceRec = {
        id: rid(), key: rid(), kind: body.kind, name: body.name, description: body.description ?? null, ownerId: uid, classification, discoverable: body.kind === "restricted" ? false : body.discoverable ?? true, createdAt: iso(Date.now()),
        members: [{ principalType: "user", principalId: uid, role: "owner" }, ...extra, ...(body.kind === "company" ? [{ principalType: "org" as const, principalId: s.org.id, role: "reader" as const }] : [])],
      };
      s.spaces.push(x);
      audit(s, { userId: uid, action: "space.create", target: x.id, meta: { kind: x.kind, classification, discoverable: x.discoverable } });
      return ok(spaceDto(s, x, uid), 201);
    }
    const loadSpace = (id: string) => { const x = s.spaces.find((y) => y.id === id); if (!x) throw notFound("Space not found"); return x; };
    /** Visible to the caller (a member) or managed by them (admins, non-personal). */
    const visibleSpace = (id: string) => { const x = loadSpace(id); if (!spaceRole(s, x, uid) && !canManage(s, x, uid, "owner")) throw notFound("Space not found"); return x; };
    const managedSpace = (id: string, need: "owner" | "editor") => {
      const x = loadSpace(id);
      if (!canManage(s, x, uid, need)) {
        if (!spaceRole(s, x, uid)) throw notFound("Space not found");
        throw forbidden(need === "owner" ? "Only the Space's owners can do this" : "Only the Space's owners and editors can do this");
      }
      return x;
    };
    const sourcesOf = (spaceId: string) => s.sources.filter((x) => x.spaceId === spaceId);
    if ((mm = is("GET", /^\/v1\/spaces\/([^/]+)$/))) {
      req(s, uid, "knowledge.ask");
      const x = visibleSpace(mm[1]!);
      const out: SpaceDetail = { ...spaceDto(s, x, uid), members: x.members, sources: sourcesOf(x.id).map((y) => sourceDto(y, true)) };
      return ok(out);
    }
    if ((mm = is("PATCH", /^\/v1\/spaces\/([^/]+)$/))) {
      req(s, uid, "knowledge.ask");
      const body = parse(PatchSpaceBody, b);
      const x = managedSpace(mm[1]!, "owner");
      if (x.kind === "personal" && (body.discoverable || body.classification)) throw bad("Personal Spaces are always private");
      if (x.kind === "restricted" && body.discoverable) throw bad("Restricted Spaces are never discoverable");
      if (body.name) x.name = body.name;
      if (body.description !== undefined) x.description = body.description;
      if (body.classification) x.classification = body.classification;
      if (body.discoverable !== undefined) x.discoverable = body.discoverable;
      audit(s, { userId: uid, action: "space.update", target: x.id, meta: { fields: Object.keys(body) } });
      return ok(spaceDto(s, x, uid));
    }
    if ((mm = is("GET", /^\/v1\/spaces\/([^/]+)\/members$/))) { req(s, uid, "knowledge.ask"); return ok({ members: visibleSpace(mm[1]!).members }); }
    if ((mm = is("PUT", /^\/v1\/spaces\/([^/]+)\/members$/))) {
      req(s, uid, "knowledge.ask");
      const body = parse(SpaceMembersBody, b);
      const x = managedSpace(mm[1]!, "owner");
      if (x.kind === "personal") throw bad("Personal Spaces can't be shared");
      const list: SpaceMember[] = body.members.map((y) => ({ principalType: y.principalType, principalId: y.principalType === "org" ? s.org.id : y.principalId ?? null, role: y.role }));
      if (list.some((y) => y.principalType !== "org" && !y.principalId)) throw bad("Every user and group member needs a principalId");
      if (list.some((y) => y.principalType === "user" && (!s.persons.has(y.principalId!) || s.persons.get(y.principalId!)!.status === "suspended"))) throw bad("Every member must be in the organization");
      if (list.some((y) => y.principalType === "group" && !s.groups.some((g) => g.id === y.principalId))) throw bad("Unknown group");
      if (!list.some((y) => y.principalType === "user" && y.role === "owner")) throw bad("A Space needs at least one person as owner");
      if (x.kind === "company" && !list.some((y) => y.principalType === "org")) throw bad("Company Spaces always include the whole organization");
      x.members = list;
      audit(s, { userId: uid, action: "space.members", target: x.id, meta: { count: list.length } });
      return ok({ members: x.members });
    }
    // ---- knowledge: sources + uploads
    if ((mm = is("GET", /^\/v1\/spaces\/([^/]+)\/sources$/))) { req(s, uid, "knowledge.ask"); return ok({ sources: sourcesOf(visibleSpace(mm[1]!).id).map((y) => sourceDto(y, true)) }); }
    if ((mm = is("POST", /^\/v1\/spaces\/([^/]+)\/sources$/))) {
      req(s, uid, "knowledge.ask");
      const body = parse(CreateSourceBody, b);
      const x = managedSpace(mm[1]!, "editor");
      if (!SUPPORTED.includes(body.provider)) throw bad(`${body.provider} sources aren't available yet`);
      if (body.provider === "upload") {
        const have = sourcesOf(x.id).find((y) => y.provider === "upload");
        if (have) return ok(sourceDto(have, false));
      } else if (body.provider === "web") {
        const urls = [...(Array.isArray(body.config.urls) ? body.config.urls as unknown[] : []), ...(body.config.sitemapUrl !== undefined ? [body.config.sitemapUrl] : [])];
        if (!urls.length || !urls.every((u) => typeof u === "string" && /^https:\/\/\S{4,}$/.test(u))) throw bad("Add https URLs (config.urls) or a sitemap (config.sitemapUrl)");
        const verified = s.domains.filter((d) => d.verifiedAt).map((d) => d.domain);
        if (!urls.every((u) => { const h = new URL(String(u)).hostname; return verified.some((d) => h === d || h.endsWith(`.${d}`)); })) throw bad("Web sources can only crawl your verified domains (https)");
      } else {
        const ids = (k: string) => Array.isArray(body.config[k]) && (body.config[k] as unknown[]).length > 0;
        if (body.provider === "drive" && !ids("folderIds") && !ids("fileIds")) throw bad("Pick at least one Drive folder or file (config.folderIds / config.fileIds)");
        if (body.provider === "slack" && !ids("channelIds")) throw bad("Pick at least one Slack channel (config.channelIds)");
        if (body.provider === "notion" && typeof body.config.rootPageId !== "string") throw bad("Share a root page with the integration and set config.rootPageId");
        if (body.provider === "github" && !ids("repos") && typeof body.config.org !== "string") throw bad("Pick repositories (config.repos: [\"owner/name\"]) or a whole organization (config.org)");
        if (body.provider === "confluence" && !ids("spaceKeys")) throw bad("Pick at least one Confluence space (config.spaceKeys)");
        if (body.provider === "jira" && !ids("projectKeys")) throw bad("Pick at least one Jira project (config.projectKeys)");
        if (body.provider === "linear" && !ids("teamIds")) throw bad("Pick at least one Linear team (config.teamIds)");
        const ref = body.connectionRef ?? "";
        if (!ref.startsWith("org:") && !ref.startsWith("user:")) throw bad("connectionRef must be org:<connection id> or user:<connection>");
        if (ref.startsWith("org:") && !can(s, uid, "org.manage")) throw forbidden("Only admins can attach workspace connections");
      }
      const src: SourceRec = { id: rid(), spaceId: x.id, provider: body.provider, connectionRef: body.provider === "upload" || body.provider === "web" ? null : body.connectionRef ?? null, config: body.config, status: "idle", lastSyncedAt: null, error: null, createdAt: iso(Date.now()), docCount: 0 };
      s.sources.push(src);
      if (body.provider !== "upload") {
        src.status = "syncing";
        deps.later(() => { src.status = "idle"; src.lastSyncedAt = iso(Date.now()); src.docCount = 48; }, 1500);
      }
      audit(s, { userId: uid, action: "knowledge.source.create", target: src.id, meta: { provider: body.provider, spaceId: x.id, connectionRef: src.connectionRef } });
      return ok(sourceDto(src, false), 201);
    }
    const managedSource = (id: string) => { const src = s.sources.find((x) => x.id === id); if (!src) throw notFound("Source not found"); managedSpace(src.spaceId, "editor"); return src; };
    if ((mm = is("POST", /^\/v1\/sources\/([^/]+)\/sync$/))) {
      req(s, uid, "knowledge.ask");
      const src = managedSource(mm[1]!);
      if (src.provider !== "upload") {
        src.status = "syncing"; src.error = null;
        deps.later(() => { src.status = "idle"; src.lastSyncedAt = iso(Date.now()); src.docCount += 3; }, 1200);
      }
      return ok(sourceDto(src, false), 202);
    }
    if ((mm = is("DELETE", /^\/v1\/sources\/([^/]+)$/))) {
      req(s, uid, "knowledge.ask");
      const src = managedSource(mm[1]!);
      s.sources = s.sources.filter((x) => x !== src);
      s.docs = s.docs.filter((d) => d.sourceId !== src.id);
      audit(s, { userId: uid, action: "knowledge.source.delete", target: src.id, meta: { provider: src.provider } });
      return { status: 204 };
    }
    if ((mm = is("POST", /^\/v1\/spaces\/([^/]+)\/files$/))) {
      req(s, uid, "knowledge.ask");
      const body = parse(UploadFileBody, b);
      const x = managedSpace(mm[1]!, "editor");
      const ext = body.name.toLowerCase().split(".").pop() ?? "";
      if (!UPLOAD_EXT.includes(ext)) throw bad(`Upload PDF, DOCX, XLSX, Markdown, text, HTML or CSV files (not .${ext})`);
      const bytes = Buffer.from(body.contentBase64, "base64");
      if (!bytes.length) throw bad("The file is empty");
      if (bytes.length > 20 * 1024 * 1024) throw bad("Files can be up to 20 MB");
      let src = sourcesOf(x.id).find((y) => y.provider === "upload");
      if (!src) { src = { id: rid(), spaceId: x.id, provider: "upload", connectionRef: null, config: {}, status: "idle", lastSyncedAt: iso(Date.now()), error: null, createdAt: iso(Date.now()), docCount: 0 }; s.sources.push(src); }
      const text = ["md", "markdown", "txt", "csv", "html", "htm"].includes(ext) ? bytes.toString("utf8").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : `${body.name} (${bytes.length} bytes)`;
      const mime = body.mime ?? ({ md: "text/markdown", markdown: "text/markdown", txt: "text/plain", csv: "text/csv", html: "text/html", htm: "text/html", pdf: "application/pdf" } as Record<string, string>)[ext] ?? "application/octet-stream";
      const d: DocRec = { id: rid(), title: body.name, spaceId: x.id, sourceId: src.id, ownerId: uid, provider: "upload", updatedAt: iso(Date.now()), classification: body.classification ?? x.classification, snippet: text.slice(0, 600), url: null, acl: { org: true, groups: [], people: [] } };
      s.docs.push(d);
      src.docCount++; src.lastSyncedAt = iso(Date.now());
      audit(s, { userId: uid, action: "knowledge.upload", target: d.id, meta: { spaceId: x.id, mime, bytes: bytes.length } });
      const out: UploadResult = { document: { id: d.id, title: d.title, mime, classification: d.classification, indexed: true }, sourceId: src.id };
      return ok(out, 201);
    }
    if ((mm = is("DELETE", /^\/v1\/knowledge\/documents\/([^/]+)$/))) {
      req(s, uid, "knowledge.ask");
      const d = s.docs.find((x) => x.id === mm![1]);
      if (!d) throw notFound("Document not found");
      managedSpace(d.spaceId, "editor");
      if (d.provider !== "upload") throw bad("Remove synced documents in their source (or detach the source)");
      s.docs = s.docs.filter((x) => x !== d);
      const src = s.sources.find((x) => x.id === d.sourceId);
      if (src) src.docCount = Math.max(0, src.docCount - 1);
      audit(s, { userId: uid, action: "knowledge.document.delete", target: d.id });
      return { status: 204 };
    }
    // ---- knowledge: search + answers
    /** Uploaded/fixture docs the caller can read, ranked by shared terms. */
    const retrieve = (text: string, spaceIds?: string[]) => {
      const words = terms(text);
      return s.docs.filter((d) => visibleDoc(s, d, uid) && (!spaceIds?.length || spaceIds.includes(d.spaceId))).map((d) => {
        const hay = new Set(terms(`${d.title} ${d.snippet}`));
        return { d, score: words.filter((w) => hay.has(w)).length / Math.max(1, words.length) };
      }).filter((r) => r.score > 0).sort((a, z) => z.score - a.score || Date.parse(z.d.updatedAt) - Date.parse(a.d.updatedAt));
    };
    if (is("POST", /^\/v1\/knowledge\/search$/)) {
      req(s, uid, "knowledge.ask");
      const body = parse(SearchBody, b);
      const results: SearchResult[] = retrieve(body.query, body.spaceIds).slice(0, body.limit ?? 10).map(({ d, score }) => {
        const sp = s.spaces.find((x) => x.id === d.spaceId)!;
        return { chunkId: chunkOf(d), documentId: d.id, title: d.title, url: d.url, snippet: d.snippet.slice(0, 300), space: sp.name, spaceId: sp.id, owner: nameOf(s, d.ownerId), updatedAt: d.updatedAt, classification: d.classification, score: Number(score.toFixed(4)) };
      });
      audit(s, { userId: uid, action: "knowledge.search", meta: { queryHash: createHash("sha256").update(body.query).digest("hex").slice(0, 16), documentIds: results.map((r) => r.documentId), channel: "web" } });
      return ok({ results });
    }
    if (is("POST", /^\/v1\/knowledge\/answer$/)) {
      req(s, uid, "knowledge.ask");
      const body = parse(AnswerBody, b);
      if (body.channel === "slack_private" && !body.audience?.length) throw bad("Private channel answers need the channel's members in audience");
      const question = body.question;
      const topic = TOPICS.find((t) => t.match.test(question));
      const hintsFor = (ids: string[]): RestrictedHint[] => ids.map((id) => s.docs.find((d) => d.id === fid(id))).filter((d): d is DocRec => {
        if (!d || visibleDoc(s, d, uid) || meP.role === "guest") return false;
        const sp = s.spaces.find((x) => x.id === d.spaceId)!;
        return sp.discoverable && sp.kind !== "restricted" && sp.kind !== "personal" && sp.classification !== "restricted" && d.classification !== "restricted";
      }).map((d) => ({ documentTitleRedacted: true as const, ownerName: nameOf(s, d.ownerId), ownerId: d.ownerId, documentId: d.id }));
      const verifiedQ = topic?.verifiedQuestion ? s.answers.find((a) => a.question === topic.verifiedQuestion && a.status === "verified" && (!a.reviewAt || Date.parse(a.reviewAt) > Date.now())) : undefined;
      let out: AnswerResult;
      if (verifiedQ && verifiedQ.citations.every((c) => { const d = s.docs.find((x) => x.id === c.documentId); return d && visibleDoc(s, d, uid); })) {
        out = { answer_md: verifiedQ.answer_md, citations: verifiedQ.citations.map((c, i) => citationOf(s, s.docs.find((x) => x.id === c.documentId)!, i + 1)), confidence: 0.95, verifiedAnswerId: verifiedQ.id, restrictedHints: [], conflictNote: null };
      } else {
        const docs = topic ? topic.docs.map((id) => s.docs.find((d) => d.id === fid(id))).filter((d): d is DocRec => !!d && visibleDoc(s, d, uid)) : [];
        const hits = docs.length ? docs : retrieve(question, body.spaceIds).slice(0, 3).map((r) => r.d);
        const hints = hintsFor(topic?.hidden ?? []);
        if (topic && docs.length) out = { answer_md: topic.answer, citations: docs.map((d, i) => citationOf(s, d, i + 1)), confidence: topic.confidence, restrictedHints: hints, conflictNote: null };
        else if (hits.length) {
          const first = (t: string) => (t.match(/[^.!?\n]+[.!?]?/)?.[0] ?? t).trim().replace(/[.!?]?$/, "");
          out = { answer_md: `${first(hits[0]!.snippet)} [1].`, citations: [citationOf(s, hits[0]!, 1)], confidence: terms(question).filter((w) => terms(hits[0]!.snippet + " " + hits[0]!.title).includes(w)).length >= 2 ? 0.9 : 0.4, restrictedHints: hints, conflictNote: null };
        } else out = { answer_md: hints.length ? `${NO_ANSWER} Someone owns a document that may help; you can ask them for access.` : NO_ANSWER, citations: [], confidence: 0, restrictedHints: hints, conflictNote: null };
      }
      // Like control: a conflict note needs one side cited and the other cited or retrieved for this question, so an
      // answer never carries a disagreement about something it didn't use.
      const cited = out.citations.map((c) => c.documentId);
      const used = new Set([...cited, ...retrieve(question, body.spaceIds).slice(0, 8).map((r) => r.d.id)]);
      const c = s.conflicts.find((x) => x.status === "open" && ((cited.includes(x.docA) && used.has(x.docB)) || (cited.includes(x.docB) && used.has(x.docA)))
        && [x.docA, x.docB].every((id) => { const d = s.docs.find((y) => y.id === id); return d && visibleDoc(s, d, uid); }));
      out.conflictNote = c?.summary ?? null;
      if (out.confidence < 0.5) {
        const spaceId = body.spaceIds?.length === 1 ? body.spaceIds[0]! : null;
        let g = s.gaps.find((x) => x.question.toLowerCase() === question.toLowerCase() && x.spaceId === spaceId);
        if (g) { g.count++; g.lastAskedAt = iso(Date.now()); if (g.status === "closed") g.status = "open"; } else { g = { id: rid(), spaceId, question, count: 1, lastAskedAt: iso(Date.now()), status: "open", assignee: null }; s.gaps.unshift(g); }
        out.gapId = g.id;
      }
      audit(s, { userId: uid, action: "knowledge.answer", meta: { queryHash: createHash("sha256").update(question).digest("hex").slice(0, 16), documentIds: cited, citations: cited.length, confident: out.confidence >= 0.5, channel: body.channel ?? "web" } });
      return ok(out);
    }
    // ---- knowledge: access requests
    if (is("POST", /^\/v1\/knowledge\/access-requests$/)) {
      req(s, uid, "knowledge.ask");
      const body = parse(AccessRequestBody, b);
      if (meP.role === "guest") throw forbidden("Guests can't request access to company documents");
      const d = s.docs.find((x) => x.id === body.documentId);
      const sp = d ? s.spaces.find((x) => x.id === d.spaceId) : null;
      if (!d || !sp || !sp.discoverable || ["restricted", "personal"].includes(sp.kind) || sp.classification === "restricted" || d.classification === "restricted") throw notFound("Document not found");
      if (visibleDoc(s, d, uid)) throw conflict("You can already open this document");
      const dup = s.accessRequests.find((r) => r.documentId === d.id && r.requesterId === uid && r.status === "pending");
      const r: AccessRequest = dup ?? { id: rid(), documentId: d.id, requesterId: uid, ownerId: d.ownerId, reason: body.reason, status: "pending", decidedAt: null, createdAt: iso(Date.now()) };
      if (!dup) s.accessRequests.unshift(r);
      audit(s, { userId: uid, action: "knowledge.access.request", target: d.id, meta: { requestId: r.id, ownerId: r.ownerId } });
      return ok(r, 201);
    }
    if (is("GET", /^\/v1\/knowledge\/access-requests$/)) {
      req(s, uid, "knowledge.ask");
      return ok({
        mine: s.accessRequests.filter((r) => r.requesterId === uid),
        toDecide: s.accessRequests.filter((r) => r.ownerId === uid && r.status === "pending").map((r) => {
          const d = s.docs.find((x) => x.id === r.documentId);
          const sp = d ? s.spaces.find((x) => x.id === d.spaceId) : undefined;
          return { ...r, documentTitle: d?.title ?? "", requesterName: nameOf(s, r.requesterId), ...(sp ? { spaceId: sp.id, spaceName: sp.name } : {}) };
        }),
      });
    }
    if ((mm = is("POST", /^\/v1\/knowledge\/access-requests\/([^/]+)\/decide$/))) {
      req(s, uid, "knowledge.ask");
      const body = parse(DecideAccessBody, b);
      const r = s.accessRequests.find((x) => x.id === mm![1]);
      if (!r) throw notFound("Request not found");
      const d = s.docs.find((x) => x.id === r.documentId);
      const sp = d ? s.spaces.find((x) => x.id === d.spaceId) : undefined;
      if (r.ownerId !== uid && !(sp && canManage(s, sp, uid, "owner"))) throw forbidden("Only the document's owner can decide this");
      if (r.status !== "pending") throw conflict("This request was already decided");
      r.status = body.approve ? "approved" : "denied"; r.decidedAt = iso(Date.now());
      if (d && body.approve && !d.acl.people.includes(r.requesterId)) d.acl.people.push(r.requesterId);
      const needsSpaceAccess = !!(body.approve && sp && !spaceRole(s, sp, r.requesterId));
      audit(s, { userId: uid, action: body.approve ? "knowledge.access.approve" : "knowledge.access.deny", target: r.documentId, meta: { requestId: r.id, requesterId: r.requesterId, sharedInSource: false } });
      return ok({ ...r, ...(body.approve ? { sharedInSource: false, needsSpaceAccess } : {}), ...(sp ? { spaceId: sp.id, spaceName: sp.name } : {}) });
    }
    // ---- knowledge: verified answers, gaps, conflicts
    const readableCitations = (cs: VerifiedAnswer["citations"]) => cs.every((c) => { const d = s.docs.find((x) => x.id === c.documentId); return d && visibleDoc(s, d, uid); });
    if (is("GET", /^\/v1\/knowledge\/answers$/)) {
      req(s, uid, "knowledge.ask");
      const status = ["draft", "verified", "archived"].includes(query.status ?? "") ? query.status : undefined;
      const mine = new Set(spacesFor(s, uid).map((x) => x.id));
      return ok({ answers: s.answers.filter((a) => (!status || a.status === status) && (!a.spaceId || mine.has(a.spaceId) || can(s, uid, "org.manage")) && readableCitations(a.citations)) });
    }
    if (is("POST", /^\/v1\/knowledge\/answers$/)) {
      req(s, uid, "knowledge.ask");
      const body = parse(SaveAnswerBody, b);
      const x = visibleSpace(body.spaceId);
      if (!readableCitations(body.citations)) throw bad("You can only cite documents you can open");
      const a: VerifiedAnswer = {
        id: rid(), spaceId: x.id, question: body.question, answer_md: body.answer_md,
        citations: body.citations.map((c) => { const d = s.docs.find((y) => y.id === c.documentId)!; return { n: c.n, documentId: c.documentId, chunkId: c.chunkId ?? chunkOf(d), title: d.title, url: d.url }; }),
        status: "draft", verifiedBy: null, verifiedAt: null, reviewAt: null, createdAt: iso(Date.now()),
      };
      s.answers.unshift(a);
      audit(s, { userId: uid, action: "knowledge.answer.save", target: a.id, meta: { spaceId: x.id } });
      return ok(a, 201);
    }
    if ((mm = is("POST", /^\/v1\/knowledge\/answers\/([^/]+)\/verify$/))) {
      req(s, uid, "knowledge.ask");
      const body = parse(VerifyAnswerBody, b);
      const a = s.answers.find((x) => x.id === mm![1]);
      if (!a) throw notFound("Answer not found");
      const sp = a.spaceId ? s.spaces.find((x) => x.id === a.spaceId) : null;
      if (!sp || !canManage(s, sp, uid, "editor")) throw forbidden("Only the Space's owners and editors can verify answers");
      if (body.answer_md) a.answer_md = body.answer_md;
      a.status = "verified"; a.verifiedBy = uid; a.verifiedAt = iso(Date.now()); a.reviewAt = body.reviewAt ?? ahead(90 * DAY);
      for (const g of s.gaps) if (g.question.toLowerCase() === a.question.toLowerCase()) g.status = "closed";
      audit(s, { userId: uid, action: "knowledge.answer.verify", target: a.id, meta: { reviewAt: a.reviewAt } });
      return ok(a);
    }
    if (is("GET", /^\/v1\/knowledge\/gaps$/)) {
      req(s, uid, "knowledge.ask");
      const managed = new Set(spacesFor(s, uid).filter((x) => spaceRole(s, x, uid) !== "reader").map((x) => x.id));
      return ok({ gaps: s.gaps.filter((g) => can(s, uid, "org.manage") || (g.spaceId && managed.has(g.spaceId))) });
    }
    if ((mm = is("POST", /^\/v1\/knowledge\/gaps\/([^/]+)\/draft$/))) {
      req(s, uid, "knowledge.ask");
      const g = s.gaps.find((x) => x.id === mm![1]);
      if (!g) throw notFound("Gap not found");
      const hits = retrieve(g.question).slice(0, 3).map((r) => r.d);
      const spaceId = g.spaceId ?? spacesFor(s, uid).find((x) => x.kind !== "personal")?.id ?? null;
      if (!spaceId) throw bad("Pick a Space for the draft");
      const a: VerifiedAnswer = {
        id: rid(), spaceId, question: g.question,
        answer_md: hits.length ? `## ${g.question}\n\n${hits.map((d, i) => `${d.snippet.split(/(?<=[.!?])\s/)[0]} [${i + 1}]`).join("\n\n")}` : `## ${g.question}\n\nNothing written down yet. Add the answer here.`,
        citations: hits.map((d, i) => ({ n: i + 1, documentId: d.id, chunkId: chunkOf(d), title: d.title, url: d.url })),
        status: "draft", verifiedBy: null, verifiedAt: null, reviewAt: null, createdAt: iso(Date.now()),
      };
      s.answers.unshift(a);
      g.status = "drafted";
      audit(s, { userId: uid, action: "knowledge.gap.draft", target: g.id, meta: { answerId: a.id, sources: hits.length } });
      return ok(a, 201);
    }
    if (is("GET", /^\/v1\/knowledge\/conflicts$/)) {
      req(s, uid, "knowledge.ask");
      const readable = (id: string) => { const d = s.docs.find((x) => x.id === id); return !!d && visibleDoc(s, d, uid); };
      return ok({ conflicts: s.conflicts.filter((c) => c.status === "open" && readable(c.docA) && readable(c.docB)) });
    }
    if (is("POST", /^\/v1\/knowledge\/conflicts\/scan$/)) { req(s, uid, "org.manage"); return ok({ found: 0 }); }
    // ---- knowledge: memories
    const memoryVisible = (x: MemoryRec) => x.scope === "org" || (x.scope === "team" && !!x.scopeId && groupsOf(s, uid).has(x.scopeId)) || x.createdBy === uid;
    const memoryDto = ({ createdBy: _c, ...x }: MemoryRec): Memory => x;
    if (is("GET", /^\/v1\/knowledge\/memories$/)) {
      req(s, uid, "knowledge.ask");
      const scope = query.scope === undefined ? undefined : parse(MemoryScope, query.scope);
      return ok({ memories: s.memories.filter((x) => (!scope || x.scope === scope) && memoryVisible(x)).map(memoryDto) });
    }
    if (is("POST", /^\/v1\/knowledge\/memories$/)) {
      req(s, uid, "chat.personal");
      const body = parse(RememberBody, b);
      if (/\b(AKIA[0-9A-Z]{12,}|sk-[A-Za-z0-9]{16,}|password\s*[:=])/i.test(body.text)) throw bad("That looks like a secret; keep secrets in the vault, not in memories");
      if (body.scope === "team" && (!body.teamId || !groupsOf(s, uid).has(body.teamId))) throw bad("teamId: pick one of your teams");
      const x: MemoryRec = { id: rid(), scope: body.scope, scopeId: body.scope === "team" ? body.teamId! : body.scope === "agent" ? uid : null, text: body.text, createdAt: iso(Date.now()), createdBy: uid };
      s.memories.unshift(x);
      audit(s, { userId: uid, action: "knowledge.memory.create", target: x.id, meta: { scope: x.scope } });
      return ok(memoryDto(x), 201);
    }
    if ((mm = is("DELETE", /^\/v1\/knowledge\/memories\/([^/]+)$/))) {
      req(s, uid, "knowledge.ask");
      const x = s.memories.find((y) => y.id === mm![1]);
      if (!x || (!memoryVisible(x) && x.createdBy !== uid)) throw notFound("Memory not found");
      const allowed = x.createdBy === uid || (x.scope === "team" && groupsOf(s, uid).has(x.scopeId ?? "")) || can(s, uid, "org.manage");
      if (!allowed) throw forbidden("You can't delete this memory");
      s.memories = s.memories.filter((y) => y !== x);
      audit(s, { userId: uid, action: "knowledge.memory.delete", target: x.id, meta: { scope: x.scope } });
      return { status: 204 };
    }
    // ---- exposure report (routes/exposure.ts; policy.manage)
    const exposureSummary = () => {
      const open = s.findings.filter((f) => f.status === "open");
      const rank = { critical: 0, high: 1, medium: 2, low: 3 } as const;
      const bySeverity = { critical: 0, high: 0, medium: 0, low: 0 };
      const byProvider: Record<string, number> = {};
      const byKind: Record<string, number> = {};
      for (const f of open) { bySeverity[f.severity]++; byProvider[f.provider] = (byProvider[f.provider] ?? 0) + 1; byKind[f.kind] = (byKind[f.kind] ?? 0) + 1; }
      const urgent = bySeverity.critical + bySeverity.high;
      const scans = s.audit.filter((e) => e.action === "exposure.scan");
      return {
        open: open.length, fixed: s.findings.filter((f) => f.status === "fixed").length, ignored: s.findings.filter((f) => f.status === "ignored").length,
        bySeverity, byProvider, byKind, top: [...open].sort((x, y) => rank[x.severity] - rank[y.severity] || Date.parse(y.foundAt) - Date.parse(x.foundAt)).slice(0, 10), lastScanAt: scans[0]?.at ?? null,
        headline: open.length ? `${open.length} overshared item${open.length === 1 ? "" : "s"} found${urgent ? `, ${urgent} need${urgent === 1 ? "s" : ""} fixing first` : ""}.` : "Nothing overshared in the sources we checked.",
      };
    };
    const findingOf = (id: string) => { const f = s.findings.find((x) => x.id === id); if (!f) throw notFound("Finding not found"); return f; };
    if (is("POST", /^\/v1\/exposure\/scan$/)) {
      req(s, uid, "policy.manage");
      let src: SourceRec | undefined;
      if (typeof b.sourceId === "string") { src = s.sources.find((x) => x.id === b.sourceId); if (!src) throw notFound("Source not found"); }
      else if (typeof b.connectionRef === "string" && /^org:[0-9a-f-]{36}$/i.test(b.connectionRef)) {
        src = s.sources.find((x) => x.connectionRef === b.connectionRef);
        if (!src) throw notFound("Connection not found");
      } else throw bad("body: give sourceId or connectionRef (org:<id>)");
      if (!["drive", "slack", "notion", "github"].includes(src.provider)) throw bad(`The Exposure report doesn't cover ${src.provider} sources yet (it covers drive, slack, notion, github)`);
      audit(s, { userId: uid, action: "exposure.scan", target: src.id, meta: { provider: src.provider } });
      return ok({ sourceId: src.id, provider: src.provider, status: "done", findings: s.findings.filter((f) => f.status === "open" && f.sourceId === src!.id).length, summary: exposureSummary() });
    }
    if (is("GET", /^\/v1\/exposure\/findings$/)) {
      req(s, uid, "policy.manage");
      const f = (k: string) => query[k];
      const list = s.findings.filter((x) => (!f("status") || x.status === f("status")) && (!f("severity") || x.severity === f("severity"))
        && (!f("provider") || x.provider === f("provider")) && (!f("kind") || x.kind === f("kind")) && (!f("sourceId") || x.sourceId === f("sourceId")));
      return ok({ findings: list.slice(0, Number(query.limit) || 1000), summary: exposureSummary() });
    }
    if (is("GET", /^\/v1\/exposure\/summary$/)) { req(s, uid, "policy.manage"); return ok(exposureSummary()); }
    if ((mm = is("POST", /^\/v1\/exposure\/findings\/([^/]+)\/ignore$/))) {
      req(s, uid, "policy.manage");
      const f = findingOf(mm[1]!);
      if (f.status === "fixed") throw conflict("This finding is already fixed");
      if (f.status === "open") {
        f.status = "ignored"; f.ignoredAt = iso(Date.now());
        audit(s, { userId: uid, action: "exposure.ignore", target: f.id, meta: { resource: f.detail.resource, reason: str(b.reason, 500) || null } });
      }
      return ok(f);
    }
    if ((mm = is("POST", /^\/v1\/exposure\/findings\/([^/]+)\/fix$/))) {
      req(s, uid, "policy.manage");
      const f = findingOf(mm[1]!);
      if (f.status === "fixed") return ok(f);
      f.status = "fixed"; f.fixedAt = iso(Date.now()); f.ignoredAt = null;
      f.fixResult = f.provider === "drive" ? "removed_share" : f.kind === "secret_in_channel" && f.provider === "slack" ? "deleted_message" : "notified_owner";
      audit(s, { userId: uid, action: "exposure.fix", target: f.id, meta: { resource: f.detail.resource, provider: f.provider, result: f.fixResult } });
      return ok(f);
    }

    // ---- agents (any org member reads; owner or agents.manage changes)
    if (is("GET", /^\/v1\/agents\/templates$/)) return ok({ templates: KITS });
    if (is("GET", /^\/v1\/agents$/)) return ok({ agents: s.agents.map((a) => agentDto(s, a)) });
    if (is("POST", /^\/v1\/agents$/)) {
      req(s, uid, "agents.create");
      const body = parse(CreateAgentBody, b);
      const kit = body.template ? kitById(body.template) : undefined;
      if (body.template && !kit) throw bad("Unknown template");
      const job = body.job ?? kit?.agentTemplate.job;
      if (!job) throw bad("job: a job description is required (or pick a template)");
      const ownerId = body.ownerId ?? uid;
      if (ownerId !== uid && !can(s, uid, "agents.manage")) throw forbidden("Only admins can create a teammate owned by someone else");
      const owner = s.persons.get(ownerId);
      if (!owner || owner.kind !== "person" || owner.status !== "active") throw bad("The owner must be an active person in the organization");
      if (body.spaceIds.some((x) => !s.spaces.some((y) => y.id === x))) throw bad("Unknown Space");
      const tmpl = kit?.agentTemplate;
      const id = rid();
      const slug = s.org.slug.replace(/-[a-z0-9]{4}$/, "");
      const a: AgentRec = {
        id, orgId: s.org.id, ownerId, name: body.name, avatar: body.avatar ?? null, job, summary: body.summary || tmpl?.summary || null, template: kit?.id ?? null, stage: body.stage ?? "shadow",
        spaceIds: body.spaceIds, spacesNone: false, tools: body.tools ?? tmpl?.tools ?? ["*"], browserDomains: body.browserDomains ?? tmpl?.browserDomains ?? { allow: [], deny: [] },
        budgetCentsMonth: body.budget ?? tmpl?.budgetCentsMonth ?? 0, spentCentsMonth: 0, schedule: body.schedule ?? null, mailbox: `${body.name.toLowerCase().replace(/[^a-z0-9]+/g, "")}-${id.slice(0, 6)}.${slug}@agents.vixi.example`,
        digest: body.digest ?? (tmpl ? { cadence: tmpl.digest.cadence, channel: tmpl.digest.channel } : { cadence: "weekly", channel: "email" }),
        createdAt: iso(Date.now()), updatedAt: iso(Date.now()), pausedFrom: null,
      };
      s.agents.push(a);
      s.persons.set(id, { id, email: a.mailbox!, name: a.name, kind: "agent", role: "member", status: "active", groupIds: [], createdAt: a.createdAt, team: "", title: "AI teammate" });
      // Demo: a shadow teammate shows what it would have done last week (control fills this from real runs).
      if (a.stage === "shadow") {
        const list = KIT_PROPOSALS[a.template ?? ""] ?? [];
        const props = [...list.map((x) => ({ title: x.title, tool: x.tool, summary: x.summary })), ...GENERIC_PROPOSALS.map((t) => ({ title: t, tool: a.tools[0] ?? "slack.post", summary: "From last week's activity: what I would have done." }))].slice(0, 10);
        props.forEach((x, i) => s.tasks.push({ id: rid(), agentId: a.id, source: "agent", requestedBy: null, title: x.title, input: {}, status: "waiting_approval", proposal: { action: x.tool, args: {}, reason: x.summary, tainted: false, stage: "shadow" }, accepted: null, result: null, costCents: 3, createdAt: ago((10 - i) * 40 * MIN), startedAt: null, finishedAt: null }));
      }
      audit(s, { userId: uid, action: "agent.create", target: id, meta: { name: a.name, template: a.template, ownerId, stage: a.stage, mailbox: a.mailbox, budgetCents: a.budgetCentsMonth } });
      return ok(agentDto(s, a), 201);
    }
    if ((mm = is("GET", /^\/v1\/agents\/([^/]+)$/))) return ok(agentDto(s, agentOf(s, mm[1]!)));
    if ((mm = is("PATCH", /^\/v1\/agents\/([^/]+)$/))) {
      const a = agentOf(s, mm[1]!);
      const body = parse(PatchAgentBody, b);
      manageAgent(s, uid, a);
      if (body.ownerId && body.ownerId !== a.ownerId && !can(s, uid, "agents.manage")) throw forbidden("Only admins can change a teammate's owner");
      if (body.spaceIds?.some((x) => !s.spaces.some((y) => y.id === x))) throw bad("Unknown Space");
      if (body.name) a.name = body.name;
      if (body.job) a.job = body.job;
      if (body.summary !== undefined) a.summary = body.summary || null;
      if (body.ownerId) a.ownerId = body.ownerId;
      if (body.avatar) a.avatar = body.avatar;
      if (body.spaceIds) { a.spaceIds = body.spaceIds; a.spacesNone = false; }
      if (body.tools) a.tools = body.tools;
      if (body.budget !== undefined) a.budgetCentsMonth = body.budget;
      if (body.schedule !== undefined) a.schedule = body.schedule;
      if (body.browserDomains) a.browserDomains = body.browserDomains;
      if (body.digest) a.digest = body.digest;
      a.updatedAt = iso(Date.now());
      audit(s, { userId: uid, action: "agent.update", target: a.id, meta: { fields: Object.keys(body) } });
      return ok(agentDto(s, a));
    }
    if ((mm = is("DELETE", /^\/v1\/agents\/([^/]+)$/))) {
      const a = agentOf(s, mm[1]!); manageAgent(s, uid, a);
      audit(s, { userId: uid, action: "agent.retire", target: a.id, meta: { previousStage: a.stage } });
      a.stage = "retired"; a.updatedAt = iso(Date.now());
      s.persons.get(a.id)!.status = "suspended";
      s.delegations.forEach((d) => { if (d.agentId === a.id && !d.revokedAt) d.revokedAt = iso(Date.now()); });
      return { status: 204 };
    }
    if ((mm = is("POST", /^\/v1\/agents\/([^/]+)\/stage$/))) {
      const a = agentOf(s, mm[1]!);
      const body = parse(StageBody, b);
      manageAgent(s, uid, a);
      if (a.stage === "retired") throw conflict("This teammate is retired");
      if (s.killed && body.stage !== "paused" && body.stage !== "retired") throw conflict("The organization kill switch is on. Resume the organization first.");
      const promoting = ["draft", "shadow", "paused"].includes(a.stage) && ["supervised", "autonomous"].includes(body.stage);
      if (promoting) {
        const st = agentStats(s, a);
        const rate = st.proposals ? st.accepted / st.proposals : 0;
        if (st.proposals < PROMOTION_MIN_PROPOSALS || rate < PROMOTION_MIN_ACCEPT_RATE) {
          if (!(body.override && can(s, uid, "agents.manage"))) throw conflict(`${a.name} needs at least ${PROMOTION_MIN_PROPOSALS} reviewed proposals with ${PROMOTION_MIN_ACCEPT_RATE * 100}% accepted first (now ${st.proposals} reviewed, ${Math.round(rate * 100)}% accepted).`);
          audit(s, { userId: uid, action: "agent.stage.override", target: a.id, meta: { from: a.stage, to: body.stage, reason: body.reason ?? null, decided: st.proposals, rate } });
        }
      }
      if (body.stage === "paused" && a.stage !== "paused") a.pausedFrom = a.stage;
      audit(s, { userId: uid, action: "agent.stage", target: a.id, meta: { from: a.stage, to: body.stage } });
      a.stage = body.stage; a.updatedAt = iso(Date.now());
      return ok(agentDto(s, a));
    }
    if ((mm = is("GET", /^\/v1\/agents\/([^/]+)\/tasks$/))) {
      const a = agentOf(s, mm[1]!);
      const status = query.status ? parse({ safeParse: (v: unknown) => (TASK_STATUSES as readonly unknown[]).includes(v) ? { success: true as const, data: v as AgentTaskDto["status"] } : { success: false as const, error: { issues: [{ path: ["status"], message: "Invalid enum value" }] } } }, query.status) : undefined;
      const proposals = query.proposals === undefined ? undefined : query.proposals === "true";
      const limit = Math.min(500, Number(query.limit ?? 100) || 100);
      return ok({ tasks: s.tasks.filter((t) => t.agentId === a.id && (!status || t.status === status) && (proposals === undefined || !!t.proposal === proposals)).sort((x, y) => Date.parse(y.createdAt) - Date.parse(x.createdAt)).slice(0, limit) });
    }
    if ((mm = is("POST", /^\/v1\/agents\/([^/]+)\/tasks$/))) {
      const a = agentOf(s, mm[1]!);
      const body = parse(CreateTaskBody, b);
      if (body.input.onBehalfOf !== undefined && body.input.onBehalfOf !== uid) throw forbidden("A task can only act on your own behalf");
      const t: AgentTaskDto = { id: rid(), agentId: a.id, source: body.source, requestedBy: uid, title: body.title, input: body.input, status: "queued", proposal: null, accepted: null, result: null, costCents: 0, createdAt: iso(Date.now()), startedAt: null, finishedAt: null };
      s.tasks.unshift(t);
      if (a.stage !== "paused" && a.stage !== "retired" && !s.killed) deps.later(() => { t.status = "running"; t.startedAt = iso(Date.now()); deps.later(() => { t.status = "done"; t.finishedAt = iso(Date.now()); t.costCents = 7; t.result = { summary: "Done. Details are in the digest.", status: "done" }; }, 1500); }, 300);
      audit(s, { userId: uid, action: "agent.task.create", target: t.id, meta: { agentId: a.id, source: body.source } });
      return ok(t, 201);
    }
    if ((mm = is("POST", /^\/v1\/agents\/([^/]+)\/tasks\/([^/]+)\/(accept|reject)$/))) {
      const a = agentOf(s, mm[1]!); manageAgent(s, uid, a);
      const t = s.tasks.find((x) => x.id === mm![2] && x.agentId === a.id);
      if (!t || !t.proposal) throw notFound("Proposal not found");
      if (t.accepted !== null) throw conflict("This proposal was already reviewed");
      const accept = mm[3] === "accept";
      t.accepted = accept; t.status = accept ? "done" : "cancelled"; t.finishedAt = iso(Date.now()); t.result = { reviewedBy: uid, note: str(b.note, 1000) || null };
      audit(s, { userId: uid, action: accept ? "agent.proposal.accept" : "agent.proposal.reject", target: t.id, meta: { agentId: a.id, tool: t.proposal.action } });
      return ok(t);
    }
    if ((mm = is("GET", /^\/v1\/agents\/([^/]+)\/scorecard$/))) {
      const a = agentOf(s, mm[1]!);
      const st = agentStats(s, a);
      const ts = s.tasks.filter((t) => t.agentId === a.id);
      const done = ts.filter((t) => !t.proposal && t.status === "done");
      const total = ts.filter((t) => t.proposal).length;
      const rate = st.proposals ? st.accepted / st.proposals : 0;
      const base = kitById(a.template ?? "")?.baselineMinutesPerTask ?? 15;
      const sc: Scorecard = {
        agentId: a.id, tasksDone: st.tasksDone, tasksFailed: ts.filter((t) => !t.proposal && t.status === "failed").length,
        proposals: { total, decided: st.proposals, accepted: st.accepted }, acceptRate: st.proposals ? st.accepted / st.proposals : null,
        avgCostCents: done.length ? Math.round(done.reduce((n, t) => n + t.costCents, 0) / done.length) : null,
        escalations: s.approvals.filter((x) => x.requesterId === a.id).length + ts.filter((t) => t.status === "failed").length,
        hoursSaved: Math.round(((st.tasksDone + st.accepted) * base) / 6) / 10, baselineMinutesPerTask: base,
        spentCentsMonth: a.spentCentsMonth, budgetCentsMonth: a.budgetCentsMonth,
        promotion: { eligible: st.proposals >= PROMOTION_MIN_PROPOSALS && rate >= PROMOTION_MIN_ACCEPT_RATE, needed: Math.max(0, PROMOTION_MIN_PROPOSALS - st.proposals), rate },
      };
      return ok(sc);
    }
    if (is("GET", /^\/v1\/delegations$/)) {
      const agentId = query.agentId;
      return ok({ delegations: s.delegations.filter((d) => (!agentId || d.agentId === agentId) && (can(s, uid, "agents.manage") || d.grantorId === uid)).sort((x, y) => Date.parse(y.createdAt) - Date.parse(x.createdAt)) });
    }
    if (is("POST", /^\/v1\/delegations$/)) {
      if (meP.kind !== "person") throw notFound("Route not found");
      const body = parse(DelegationBody, b);
      const a = agentOf(s, body.agentId);
      if (a.stage === "retired") throw conflict("This teammate is retired");
      const exp = Date.parse(body.expiresAt);
      if (exp <= Date.now()) throw bad("expiresAt must be in the future");
      if (exp > Date.now() + 90 * DAY) throw bad("Delegations last at most 90 days");
      const d = { id: rid(), agentId: a.id, grantorId: uid, tools: body.tools, resources: body.resources, expiresAt: iso(exp), revokedAt: null, createdAt: iso(Date.now()) };
      s.delegations.unshift(d);
      audit(s, { userId: uid, action: "delegation.grant", target: d.id, meta: { agentId: a.id, tools: body.tools, resources: body.resources, expiresAt: d.expiresAt } });
      return ok(d, 201);
    }
    if ((mm = is("DELETE", /^\/v1\/delegations\/([^/]+)$/))) {
      const d = s.delegations.find((x) => x.id === mm![1]);
      if (!d) throw notFound("Delegation not found");
      if (d.grantorId !== uid && !can(s, uid, "agents.manage")) throw forbidden("Only the person who granted it or an admin can revoke it");
      if (!d.revokedAt) d.revokedAt = iso(Date.now());
      audit(s, { userId: uid, action: "delegation.revoke", target: d.id, meta: { agentId: d.agentId } });
      return { status: 204 };
    }

    // ---- workflows (routes/workflows.ts)
    const manageWf = (w: OrgState["workflows"][number]) => { if (w.ownerId !== uid && !can(s, uid, "agents.manage")) throw forbidden("Only the workflow's owner or an admin can change it"); };
    const started = (w: OrgState["workflows"][number], mode: "live" | "dry", payload: Record<string, unknown>, replayOf: string | null = null, version?: number): Out => {
      // As engine.ts startRun (manual runs): kill switch, paused workflow, paused teammate → refused (409).
      if (s.killed) throw conflict("Your organization's kill switch is on, so workflows can't run.");
      if (w.status === "paused") throw conflict("This workflow is paused.");
      const ag = w.agentId ? s.agents.find((x) => x.id === w.agentId) : null;
      if (mode === "live" && ag && (ag.stage === "paused" || ag.stage === "retired")) throw conflict(`${ag.name} is ${ag.stage}.`);
      const est = estimateOf(w.graph);
      if (w.budgetCentsRun !== null && est.perRunCents > w.budgetCentsRun) throw new WorkError(402, "over_cap", `The estimate (${est.perRunCents}¢) is over this workflow's per-run budget`);
      const run = execRun(s, version ? { ...w, version } : w, mode, payload, uid, replayOf);
      if (mode === "dry") {
        const wouldDo = Object.entries(run.steps).filter(([, x]) => x.dryRun && x.wouldDo).map(([nodeId, x]) => ({ nodeId, wouldDo: x.wouldDo, policy: x.policy ?? null }));
        return ok({ dryRun: true, run, wouldDo });
      }
      return ok(run, 202);
    };
    if (is("GET", /^\/v1\/workflows$/)) return ok({ workflows: [...s.workflows].sort((x, y) => Date.parse(y.updatedAt) - Date.parse(x.updatedAt)).map(workflowDto) });
    if (is("POST", /^\/v1\/workflows\/compile$/)) {
      req(s, uid, "workflows.create");
      const body = parse(CompileBody, b);
      if (body.agentId) agentOf(s, body.agentId);
      return ok(compile(body.description));
    }
    if (is("POST", /^\/v1\/workflows\/files$/)) {
      req(s, uid, "workflows.create");
      const body = parse(WorkflowFileBody, b);
      const bytes = Buffer.from(body.contentBase64, "base64");
      if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw bad("Files must be between 1 byte and 10 MB");
      const fileId = `${s.org.id}/workflows/uploads/${rid()}/${body.filename.replace(/[^A-Za-z0-9._-]+/g, "_")}`;
      const mime = body.mime ?? "application/octet-stream";
      s.files.set(fileId, { mime, bytes, filename: body.filename });
      audit(s, { userId: uid, action: "workflow.file.upload", target: fileId, meta: { size: bytes.length, filename: body.filename } });
      return ok({ fileId, filename: body.filename, mime, size: bytes.length }, 201);
    }
    if (is("GET", /^\/v1\/workflows\/files$/)) {
      const f = s.files.get(query.fileId ?? "");
      if (!f) throw notFound("File not found");
      return { status: 200, raw: f.bytes.toString("binary"), contentType: f.mime };
    }
    if (is("POST", /^\/v1\/workflows$/)) {
      req(s, uid, "workflows.create");
      const body = parse(CreateWorkflowBody, b);
      if (body.agentId) agentOf(s, body.agentId);
      const w: OrgState["workflows"][number] = {
        id: rid(), orgId: s.org.id, ownerId: uid, agentId: body.agentId ?? null, name: body.name, description: body.description ?? null, version: 1, graph: body.graph,
        trigger: (body.graph.nodes[0]?.config ?? null) as Record<string, unknown> | null, status: body.status, budgetCentsRun: body.budgetCentsRun ?? null, source: null, webhookUrl: null,
        createdAt: iso(Date.now()), updatedAt: iso(Date.now()), versions: [],
      };
      w.versions.push({ version: 1, name: w.name, description: w.description, graph: w.graph, budgetCentsRun: w.budgetCentsRun, createdBy: uid, createdAt: w.createdAt });
      s.workflows.unshift(w);
      audit(s, { userId: uid, action: "workflow.create", target: w.id, meta: { name: w.name } });
      return ok(workflowDto(w), 201);
    }
    if ((mm = is("GET", /^\/v1\/workflows\/([^/]+)\/versions$/))) {
      const w = workflowOf(s, mm[1]!);
      return ok({ versions: w.versions.length ? [...w.versions].reverse() : [{ version: w.version, name: w.name, description: w.description, graph: w.graph, budgetCentsRun: w.budgetCentsRun, createdBy: w.ownerId, createdAt: w.updatedAt }] });
    }
    if ((mm = is("POST", /^\/v1\/workflows\/([^/]+)\/rollback$/))) {
      const w = workflowOf(s, mm[1]!); manageWf(w);
      const v = w.versions.find((x) => x.version === parse(RollbackBody, b).version);
      if (!v) throw notFound("Version not found");
      Object.assign(w, { name: v.name, description: v.description, graph: v.graph, budgetCentsRun: v.budgetCentsRun, version: w.version + 1, updatedAt: iso(Date.now()) });
      w.versions.push({ ...v, version: w.version, createdBy: uid, createdAt: w.updatedAt });
      audit(s, { userId: uid, action: "workflow.rollback", target: w.id, meta: { to: v.version } });
      return ok(workflowDto(w));
    }
    if ((mm = is("POST", /^\/v1\/workflows\/([^/]+)\/hook-secret$/))) {
      const w = workflowOf(s, mm[1]!); manageWf(w);
      if ((w.trigger as { kind?: string } | null)?.kind !== "webhook") throw conflict("This workflow doesn't have a webhook trigger");
      w.webhookUrl = `${deps.apiUrl().replace(/\/$/, "")}/hooks/w/${w.id}/${randomBytes(24).toString("base64url")}`;
      return ok(workflowDto(w));
    }
    if ((mm = is("GET", /^\/v1\/workflows\/([^/]+)\/estimate$/))) { const w = workflowOf(s, mm[1]!); return ok({ ...estimateOf(w.graph, w.trigger), budgetCentsRun: w.budgetCentsRun }); }
    if ((mm = is("GET", /^\/v1\/workflows\/([^/]+)\/runs$/))) {
      const w = workflowOf(s, mm[1]!);
      return ok({ runs: s.runs.filter((r) => r.workflowId === w.id).sort((x, y) => Date.parse(y.createdAt) - Date.parse(x.createdAt)).slice(0, Math.min(Number(query.limit) || 50, 200)) });
    }
    if ((mm = is("POST", /^\/v1\/workflows\/([^/]+)\/runs$/))) {
      const w = workflowOf(s, mm[1]!);
      const body = parse(RunBody, b);
      if (body.mode === "live") manageWf(w);
      return started(w, body.mode, body.payload);
    }
    if ((mm = is("GET", /^\/v1\/workflows\/([^/]+)$/))) {
      const w = workflowOf(s, mm[1]!);
      if (query.version) {
        const v = w.versions.find((x) => x.version === Number(query.version));
        if (!v) throw notFound("Version not found");
        return ok({ ...workflowDto(w), version: v.version, name: v.name, graph: v.graph, budgetCentsRun: v.budgetCentsRun });
      }
      return ok(workflowDto(w));
    }
    if ((mm = is("PATCH", /^\/v1\/workflows\/([^/]+)$/))) {
      const w = workflowOf(s, mm[1]!); manageWf(w);
      const body = parse(PatchWorkflowBody, b);
      if (body.status === "active" && s.killed) throw conflict("The organization kill switch is on");
      const content = body.name !== undefined || body.description !== undefined || body.graph !== undefined || body.budgetCentsRun !== undefined;
      if (body.name !== undefined) w.name = body.name;
      if (body.description !== undefined) w.description = body.description;
      if (body.graph) { w.graph = body.graph; w.trigger = (body.graph.nodes[0]?.config ?? null) as Record<string, unknown> | null; }
      if (body.budgetCentsRun !== undefined) w.budgetCentsRun = body.budgetCentsRun;
      if (body.agentId !== undefined) w.agentId = body.agentId;
      if (body.status) w.status = body.status;
      w.updatedAt = iso(Date.now());
      if (content) { w.version++; w.versions.push({ version: w.version, name: w.name, description: w.description, graph: w.graph, budgetCentsRun: w.budgetCentsRun, createdBy: uid, createdAt: w.updatedAt }); }
      audit(s, { userId: uid, action: "workflow.update", target: w.id, meta: { fields: Object.keys(body), version: w.version } });
      return ok(workflowDto(w));
    }
    const runOf = (id: string) => { const r = s.runs.find((x) => x.id === id); if (!r) throw notFound("Run not found"); return r; };
    if ((mm = is("GET", /^\/v1\/runs\/([^/]+)$/))) return ok(runOf(mm[1]!));
    if ((mm = is("POST", /^\/v1\/runs\/([^/]+)\/replay$/))) {
      const r = runOf(mm[1]!);
      const w = workflowOf(s, r.workflowId);
      const mode = parse(ReplayBody, b).mode ?? r.mode;
      if (mode === "live") manageWf(w);
      return started(w, mode, r.triggerPayload ?? {}, r.id, r.version);
    }
    if (is("POST", /^\/v1\/agents\/from-kit$/)) {
      req(s, uid, "agents.create"); req(s, uid, "workflows.create");
      const body = parse(FromKitBody, b);
      const kit = kitById(body.kitId)!;
      const created = route(uid, "POST", "/v1/agents", { name: body.name ?? kit.agentTemplate.name, template: kit.id, ownerId: body.ownerId, spaceIds: body.spaceIds, stage: "shadow" }, new URLSearchParams(), rpId);
      const agent = created!.body as AgentDto;
      const wfs = kit.workflows.map((kw) => {
        const w: OrgState["workflows"][number] = {
          id: rid(), orgId: s.org.id, ownerId: agent.ownerId, agentId: agent.id, name: kw.name, description: kw.description, version: 1, graph: kw.graph,
          trigger: (kw.graph.nodes[0]?.config ?? null) as Record<string, unknown> | null, status: "draft", budgetCentsRun: null, source: { kit: kit.id, workflow: kw.id }, webhookUrl: null,
          createdAt: iso(Date.now()), updatedAt: iso(Date.now()), versions: [],
        };
        s.workflows.unshift(w);
        return workflowDto(w);
      });
      // The mock has no personal connections: Slack counts once the workspace app is installed.
      const missing = kit.requiredConnections.filter((c) => !(c.anyOf.includes("slack") && s.slack?.status === "active") && !c.anyOf.some((id) => body.connections[id]));
      audit(s, { userId: uid, action: "agent.from_kit", target: agent.id, meta: { kitId: kit.id, workflows: wfs.map((w) => w.id), missing: missing.map((m) => m.anyOf) } });
      return ok({ agent, workflows: wfs, missingConnections: missing }, 201);
    }

    // ---- policy, approvals, audit, analytics
    if (is("GET", /^\/v1\/policies$/)) {
      req(s, uid, "policy.manage");
      return ok({ policies: s.policies.filter((x) => (!query.scope || x.scope === query.scope) && (!query.scopeId || x.scopeId === query.scopeId)) });
    }
    if (is("PUT", /^\/v1\/policies$/)) {
      req(s, uid, "policy.manage");
      const body = parse(PutPolicyBody, b);
      const scopeId = body.scope === "org" ? null : body.scopeId ?? null;
      if (body.scope !== "org" && !scopeId) throw bad("scopeId is required for this scope");
      if (body.scope === "role" && !(ROLES as readonly string[]).includes(scopeId!)) throw bad("Unknown role");
      if (body.scope === "group" && !s.groups.some((g) => g.id === scopeId)) throw bad("Unknown group");
      if (body.scope === "agent" && !s.agents.some((a) => a.id === scopeId)) throw bad("Unknown agent");
      if (body.scope === "workflow" && !s.workflows.some((w) => w.id === scopeId)) throw bad("Unknown workflow");
      let x = s.policies.find((y) => y.scope === body.scope && y.scopeId === scopeId);
      const before = x?.rules ?? null;
      if (!x) { x = { id: rid(), scope: body.scope, scopeId, rules: {}, updatedBy: uid, updatedAt: iso(Date.now()) }; s.policies.push(x); }
      x.rules = body.rules; x.updatedBy = uid; x.updatedAt = iso(Date.now());
      audit(s, { userId: uid, action: "policy.update", target: x.id, meta: { scope: body.scope, scopeId, before, after: body.rules } });
      return ok(x);
    }
    const expire = () => { for (const a of s.approvals) if (a.status === "pending" && Date.parse(a.expiresAt) <= Date.now()) { a.status = "expired"; a.decidedAt = iso(Date.now()); } };
    const forDecision = (id: string) => {
      const a = s.approvals.find((x) => x.id === id);
      if (!a) throw notFound("Approval not found");
      if (a.approverId !== uid && !can(s, uid, "policy.manage")) throw forbidden("This approval is routed to someone else");
      return a;
    };
    if (is("GET", /^\/v1\/approvals$/)) {
      expire();
      const status = query.status;
      if (status && !["pending", "approved", "denied", "expired"].includes(status)) throw bad("status: Invalid enum value. Expected 'pending' | 'approved' | 'denied' | 'expired'");
      const all = query.all === "true" && can(s, uid, "policy.manage");
      const limit = Math.min(500, Number(query.limit ?? 100) || 100);
      return ok({ approvals: s.approvals.filter((a) => (all || a.approverId === uid || a.requesterId === uid) && (!status || a.status === status)).sort((x, y) => Date.parse(y.createdAt) - Date.parse(x.createdAt)).slice(0, limit).map((a) => withNames(s, a)) });
    }
    if ((mm = is("POST", /^\/v1\/approvals\/([^/]+)\/passkey-options$/))) {
      const a = forDecision(mm[1]!);
      if (a.status !== "pending") throw conflict(`This approval is already ${a.status}`);
      try { return ok(deps.passkeyOptions(uid, rpId)); } catch { throw conflict("Add a passkey first to approve money actions in the browser."); }
    }
    if ((mm = is("POST", /^\/v1\/approvals\/([^/]+)\/decide$/))) {
      const body = parse(DecideBody, b);
      expire();
      const a = forDecision(mm[1]!);
      if (a.status !== "pending") throw conflict(`This approval is already ${a.status}`);
      let via: "web" | "passkey" | "device" = "web";
      if (body.approve && a.requiresPasskey) {
        const fail = (action: string, reason: string, msg = "Approving a money action needs your passkey or this phone's payment key.") => {
          audit(s, { userId: uid, action, target: a.id, onBehalfOf: a.onBehalfOf, meta: { tool: a.tool, reason } });
          return new WorkError(403, "reauth_required", msg);
        };
        if (body.proof?.kind === "device") {
          if (Math.abs(Date.now() / 1000 - body.proof.ts) > 120) throw fail("approval.device_failed", "stale_timestamp", "Approval timestamp out of range — check this device's clock.");
          const bad = deviceId && deps.checkDeviceSig ? deps.checkDeviceSig(uid, deviceId, approvalProofString(a.id, uid, body.proof.ts), body.proof.sig) : "no_payment_key";
          if (bad) throw fail("approval.device_failed", bad);
          if (usedSigs.has(body.proof.sig)) throw fail("approval.device_failed", "replayed");
          usedSigs.add(body.proof.sig);
          via = "device";
        } else if (body.proof?.kind === "passkey" && deps.checkPasskey(uid, body.proof.response)) {
          via = "passkey";
        } else {
          throw fail("approval.passkey_failed", body.proof ? "bad_passkey" : "missing_proof");
        }
      }
      a.status = body.approve ? "approved" : "denied"; a.decidedAt = iso(Date.now()); a.decidedBy = uid; a.note = body.note?.trim() || null;
      if (typeof a.runRef.workflowRunId === "string") resumeRun(s, a.runRef.workflowRunId, body.approve);
      const taskId = typeof a.runRef.taskId === "string" ? a.runRef.taskId : null;
      const task = taskId ? s.tasks.find((t) => t.id === taskId) : null;
      if (task && task.status === "waiting_approval" && !task.proposal) { task.status = body.approve ? "done" : "cancelled"; task.finishedAt = iso(Date.now()); }
      audit(s, { userId: uid, action: body.approve ? "approval.approve" : "approval.deny", target: a.id, onBehalfOf: a.onBehalfOf, meta: { tool: a.tool, requesterId: a.requesterId, risk: a.risk, via, note: a.note, fallback: a.approverId !== uid } });
      return ok(withNames(s, a));
    }
    if (is("GET", /^\/v1\/orgs\/current\/audit$/)) {
      req(s, uid, "audit.read");
      const aq = parse(AuditQuery, query);
      const prefix = aq.action?.endsWith("*") ? aq.action.slice(0, -1) : null;
      const all = s.audit.filter((e) => (!aq.actor || e.actor === aq.actor) && (!aq.userId || e.userId === aq.userId) && (!aq.action || (prefix !== null ? e.action.startsWith(prefix) : e.action === aq.action))
        && (!aq.from || e.at >= aq.from) && (!aq.to || e.at <= aq.to) && (!aq.cursor || e.id < aq.cursor)).sort((x, y) => y.id - x.id);
      const page = all.slice(0, aq.limit);
      return ok({ events: page.map(({ orgId: _o, ...e }) => e), nextCursor: all.length > aq.limit ? page[page.length - 1]!.id : null });
    }
    if ((mm = is("GET", /^\/v1\/orgs\/current\/audit\/evidence\/([^/]+)$/))) {
      req(s, uid, "audit.read");
      const e = s.evidence.get(decodeURIComponent(mm[1]!));
      if (!e) throw notFound("Evidence not found (it may be past retention)");
      return { status: 200, raw: evidenceSvg(e), contentType: "image/svg+xml" };
    }
    if (is("GET", /^\/v1\/audit\/exports$/)) { req(s, uid, "audit.read"); return ok({ exports: s.exports }); }
    if (is("POST", /^\/v1\/audit\/exports$/)) {
      req(s, uid, "policy.manage");
      const body = parse(AuditExportBody, b);
      const SECRET: Record<string, string[]> = { s3: ["accessKeyId", "secretAccessKey"], splunk: ["token"], datadog: ["apiKey"], webhook: ["secret"] };
      const pub = Object.fromEntries(Object.entries(body.config).filter(([k]) => !SECRET[body.kind]!.includes(k)));
      const x: AuditExportDto = { id: rid(), kind: body.kind, config: pub, cursor: auditSeq, status: "active", lastError: null, lastRunAt: null, createdAt: iso(Date.now()) };
      s.exports.push(x);
      audit(s, { userId: uid, action: "audit.export.create", target: x.id, meta: { kind: x.kind, config: pub } });
      return ok(x, 201);
    }
    if ((mm = is("DELETE", /^\/v1\/audit\/exports\/([^/]+)$/))) {
      req(s, uid, "policy.manage");
      const x = s.exports.find((y) => y.id === mm![1]);
      if (!x) throw notFound("Export not found");
      s.exports = s.exports.filter((y) => y !== x);
      audit(s, { userId: uid, action: "audit.export.delete", target: x.id, meta: { kind: x.kind } });
      return { status: 204 };
    }
    if (is("GET", /^\/v1\/analytics\/overview$/)) {
      req(s, uid, "audit.read");
      const day = /^\d{4}-\d{2}-\d{2}$/;
      if ((query.from && !day.test(query.from)) || (query.to && !day.test(query.to))) throw bad("from/to: days as YYYY-MM-DD");
      const to = query.to ?? dayKey(0);
      const from = query.from ?? iso(Date.parse(`${to}T00:00:00Z`) - 29 * DAY).slice(0, 10);
      if (from > to) throw bad("from must be on or before to");
      return ok(analytics(s, from, to));
    }
    return null;
  }

  return {
    route,
    seed,
    /** GET /v1/sso/discover (CONTRACT §2 SSO): the org that set up SSO on the email's verified domain. */
    ssoDiscover(email: string, apiUrl: string) {
      const domain = email.trim().toLowerCase().split("@")[1] ?? "";
      // Demo orgs share acme-robotics.com; the most recently configured one wins (deterministic in tests).
      const withSso = [...orgs.values()].filter((s) => s.sso.kind).sort((a, b) => (b.sso.updatedAt ?? "").localeCompare(a.sso.updatedAt ?? ""));
      for (const s of withSso) {
        if (domain && s.domains.some((d) => d.domain === domain && d.verifiedAt)) {
          return { sso: true as const, orgName: s.org.name, slug: s.org.slug, kind: s.sso.kind, enforce: s.sso.enforce, startUrl: `${apiUrl}/v1/sso/${encodeURIComponent(s.org.slug)}/start` };
        }
      }
      return { sso: false as const };
    },
    /** Mock SSO sign-in (the identity provider always says yes): the person joins the org as a member just in time,
     *  like control's provisioning. Returns the org name, or null for an unknown slug / an org without SSO. */
    ssoJoin(slug: string, uid: string): string | null {
      const s = [...orgs.values()].find((o) => o.org.slug === slug && o.sso.kind);
      if (!s) return null;
      const other = stateOf(uid);
      if (other && other !== s) return null;
      if (!s.persons.has(uid)) {
        const u = deps.user(uid)!;
        s.persons.set(uid, { id: uid, email: u.email, name: u.name, kind: "person", role: "member", status: "active", groupIds: [], createdAt: iso(Date.now()), team: "Eng", title: "Team member" });
        personalSpace(s, uid);
        userOrg.set(uid, s.org.id);
        audit(s, { userId: uid, action: "org.sso.provision", target: uid, meta: { kind: s.sso.kind } });
      }
      return s.org.name;
    },
    /** The raw token of a pending invite (tests stand in for the invite email). */
    inviteToken(email: string) {
      for (const s of orgs.values()) { const i = s.invites.find((x) => x.email === email.toLowerCase() && !x.acceptedAt); if (i) return i.token; }
      return null;
    },
    /** Test-only (services/control/test/contract.test.ts): the rows the contract test inserts into control's DB. */
    contractSetup(uid: string) {
      const s = need(uid);
      const src = s.sources.find((x) => x.provider === "upload") ?? s.sources[0];
      if (!src) throw bad("Upload a file first");
      const f = (kind: ExposureFinding["kind"], severity: ExposureFinding["severity"], resource: string, fix: string): ExposureFinding => ({
        id: rid(), sourceId: src.id, provider: "drive", documentId: null, kind, severity, detail: { resource, location: "Drive", description: `${resource} is shared too widely.`, fix, url: null },
        status: "open", foundAt: iso(Date.now()), lastSeenAt: iso(Date.now()), fixedAt: null, ignoredAt: null, fixResult: null,
      });
      s.findings.push(f("anyone_in_org", "medium", "Salary bands.xlsx", "Limit to People"), f("stale_share", "low", "Old contractor share", "Remove access"));
      const docs = s.docs.slice(0, 2);
      if (docs.length === 2) s.conflicts.push({ id: rid(), docA: docs[0]!.id, docB: docs[1]!.id, titleA: docs[0]!.title, titleB: docs[1]!.title, summary: "The two notes give different service intervals.", status: "open", createdAt: iso(Date.now()) });
      s.slack = { teamId: "TCONTRACT", teamName: "Contract", status: "active", disabledReason: null, installedAt: iso(Date.now()) };
      s.teams = { externalId: fid(`tenant_${s.org.id}`), name: null, domains: [], status: "active", disabledReason: null, installedAt: iso(Date.now()) };
      const evidenceRef = `${s.org.id}/workflows/contract/evidence/step.json`;
      s.evidence.set(evidenceRef, { title: "Contract evidence", url: "https://contract.test/", action: "Ran a step", x: 0.5, y: 0.5 });
      return { ok: true, evidenceRef };
    },
    reset() { orgs.clear(); userOrg.clear(); },
    /** Org access for the education mock (school console, class org links). Never throws. */
    school: {
      /** The caller's active membership (any org kind). */
      of(uid: string): { org: Org; role: Role; permissions: string[] } | null {
        const s = stateOf(uid);
        const p = s?.persons.get(uid);
        return s && p && p.status === "active" ? { org: s.org, role: p.role, permissions: [...perms(p.role)] } : null;
      },
      org: (orgId: string) => orgs.get(orgId)?.org ?? null,
      members: (orgId: string) => [...(orgs.get(orgId)?.persons.values() ?? [])].filter((p) => p.kind === "person")
        .map((p) => ({ id: p.id, email: p.email, name: p.name, role: p.role, status: p.status, createdAt: p.createdAt })),
      setSettings(orgId: string, settings: Record<string, unknown>) { const s = orgs.get(orgId); if (s) s.org = { ...s.org, settings: { ...s.org.settings, ...settings } }; },
      audit(orgId: string, actorId: string, action: string, summary: string, extra: { target?: string | null; targetLabel?: string | null; meta?: Record<string, unknown>; at?: string } = {}) {
        const s = orgs.get(orgId);
        if (s) audit(s, { userId: actorId, action, target: extra.target ?? null, meta: { ...(extra.meta ?? {}), summary, targetLabel: extra.targetLabel ?? null }, ...(extra.at ? { at: extra.at } : {}) });
      },
      /** Audit rows in the edu console's shape (actor resolved to a person, summary from meta). */
      auditOf: (orgId: string) => {
        const s = orgs.get(orgId);
        if (!s) return [];
        return s.audit.map((e) => {
          const { summary, ...meta } = (e.meta ?? {}) as Record<string, unknown>;
          return { id: String(e.id), at: e.at, actor: { id: e.userId ?? "system", name: e.userId ? nameOf(s, e.userId) : "Vixi AI" }, action: e.action, target: e.target, summary: typeof summary === "string" ? summary : e.action, meta };
        });
      },
      /** A school org (kind 'school') with `admin` as its first member, plus `people` (real or roster-only accounts). */
      create(name: string, admin: { id: string; email: string; name: string; role: Role }, people: Array<{ id: string; email: string; name: string; role: Role }>, settings: Record<string, unknown> = {}, domain?: string) {
        const old = stateOf(admin.id);
        if (old) { old.persons.delete(admin.id); userOrg.delete(admin.id); }
        const s = emptyOrg(name, admin, false, "school");
        s.persons.get(admin.id)!.role = admin.role;
        s.persons.get(admin.id)!.title = "School admin";
        s.org = { ...s.org, plan: "business", createdAt: ago(120 * DAY), settings: { ...s.org.settings, ...settings } };
        if (domain) s.domains.push({ domain, verifyToken: randomBytes(8).toString("hex"), verifiedAt: ago(100 * DAY), autoJoin: true });
        userOrg.set(admin.id, s.org.id);
        for (const p of people) {
          const prev = stateOf(p.id);
          if (prev && prev !== s) { prev.persons.delete(p.id); userOrg.delete(p.id); }
          s.persons.set(p.id, { id: p.id, email: p.email, name: p.name, kind: "person", role: p.role, status: "active", groupIds: [], createdAt: ago(90 * DAY), team: p.role === "student" ? "Students" : "Staff", title: p.role });
          userOrg.set(p.id, s.org.id);
        }
        return s.org.id;
      },
    },
  };
}

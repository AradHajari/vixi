// Vixi AI for Work client for the mobile app (docs/enterprise/CONTRACT.md §2, §7 "Mobile").
// Every call delegates to the shared `@hermes/client` (`hermes.work.*`, the same methods the web uses and that
// services/control/test/contract.test.ts checks against control and the mock), and the types are the @hermes/protocol
// DTOs, so the app's shapes can't drift from the server. Only mobile conveniences live here (`approval(id)` from the
// list, `channel: "mobile"` on answers, accept/reject as one call).
// Everything below the "pure helpers" line has no React Native imports and is unit-tested (work.test.ts).
import type { ApprovalProof as ClientApprovalProof, HermesClient } from "@hermes/client";
import {
  approvalProofString as protocolProofString, approvalView,
  type AccessRequest, type AgentDto, type AgentStage, type AgentTaskDto, type AnswerResult, type ApprovalDto, type Citation,
  type ClassificationLevel, type EvaluateResult, type MyInvite, type OrgCurrent, type RestrictedHint, type Role, type Scorecard, type SearchResult, type Space,
  type DelegationDto, type TaskStatus,
} from "@hermes/protocol";

// ---------- types (the server DTOs) ----------
export type { AccessRequest, AgentStage, DelegationDto, MyInvite, AnswerResult, Citation, RestrictedHint, Scorecard, SearchResult, Space, TaskStatus };
export type Classification = ClassificationLevel;
export type Risk = EvaluateResult["risk"];
export type ApprovalStatus = ApprovalDto["status"];
export type Approval = ApprovalDto & {
  /** Optional server hint for money actions (minor units). Falls back to argsPreview.amount*. */
  amountMinor?: number; currency?: string; taintReasons?: string[];
};
/** Money approvals on the phone: the biometric payment key signs `approvalProofString` (like payments' `pay:v3`). */
export type ApprovalProof = Extract<ClientApprovalProof, { kind: "device" }>;
export type Agent = AgentDto & { ownerName?: string | null };
export type AgentTask = AgentTaskDto;
export type SsoDiscovery = Awaited<ReturnType<HermesClient["ssoDiscover"]>>;

// ---------- API ----------
/** The client surface used here (HermesClient satisfies it; tests pass a WorkApi over a fake transport). */
export type WorkClient = Pick<HermesClient, "work" | "ssoDiscover">;

export function workApi(c: WorkClient) {
  const w = () => c.work;
  return {
    /** null when the caller isn't in an organization (the server answers 403/404). */
    currentOrg: (): Promise<OrgCurrent | null> => w().currentOrg(),
    acceptInvite: (token: string) => w().acceptInvite(token),
    /** Invites for the signed-in account's verified email: joined in one tap, no link needed. */
    myInvites: (): Promise<MyInvite[]> => w().myInvites(),
    acceptMyInvite: (inviteId: string) => w().acceptMyInvite(inviteId),
    /** Admins: send a pending invite again (same link) and push its expiry out. */
    resendInvite: (inviteId: string) => w().resendInvite(inviteId),
    /** Leave the organization (POST /orgs/current/leave); the last owner gets a 409. */
    leaveOrg: () => w().leaveOrg(),

    answer: (question: string, spaceIds?: string[]) => w().answer(question, { spaceIds, channel: "mobile" }),
    search: (query: string, spaceIds?: string[], limit = 20) => w().search(query, { spaceIds, limit }),
    spaces: () => w().spaces(),
    /** Ids of the Spaces this person can read (a teammate never reads more than its owner). */
    spaceIdsFor: (userId: string): Promise<string[]> => w().spaceIdsFor(userId),
    /** Sets the Spaces a teammate reads (PATCH /v1/agents/:id); a 403 carries `details.spaceIds` for the refused ones. */
    setAgentSpaces: (agentId: string, spaceIds: string[]): Promise<Agent> => w().updateAgent(agentId, { spaceIds }),
    requestAccess: (documentId: string, reason: string) => w().requestAccess(documentId, reason),

    approvals: (status: ApprovalStatus | "all" = "pending"): Promise<Approval[]> => w().approvals(status === "all" ? { all: true } : { status }),
    /** Single approval: the list endpoint is the source of truth (there is no GET /approvals/:id in the contract). */
    async approval(approvalId: string): Promise<Approval | null> {
      const all = await w().approvals({ all: true, limit: 200 });
      return all.find((a) => a.id === approvalId) ?? null;
    },
    decide: (approvalId: string, approve: boolean, opts: { note?: string; proof?: ApprovalProof } = {}): Promise<Approval> =>
      w().decideApproval(approvalId, { approve, ...opts }),

    agents: (): Promise<Agent[]> => w().agents(),
    agent: (agentId: string): Promise<Agent> => w().agent(agentId),
    tasks: (agentId: string, opts: { status?: TaskStatus; proposals?: boolean; limit?: number } = {}) => w().tasks(agentId, opts),
    scorecard: (agentId: string) => w().scorecard(agentId),
    /** Gives a teammate a task (POST /v1/agents/:id/tasks); `onBehalfOf` must be the caller's own id. */
    createTask: (agentId: string, title: string, opts: { onBehalfOf?: string } = {}): Promise<AgentTask> =>
      w().createTask(agentId, { title: title.trim(), source: "mobile", ...(opts.onBehalfOf ? { input: { onBehalfOf: opts.onBehalfOf } } : {}) }),
    /** The caller's own delegations to this teammate. */
    delegations: (agentId: string): Promise<DelegationDto[]> => w().delegations(agentId),
    decideProposal: (agentId: string, taskId: string, accept: boolean, note?: string) =>
      accept ? w().acceptTask(agentId, taskId, note) : w().rejectTask(agentId, taskId, note),
    setStage: (agentId: string, stage: AgentStage, reason?: string): Promise<Agent> => w().setStage(agentId, stage, reason ? { reason } : {}),

    ssoDiscover: (email: string): Promise<SsoDiscovery> => c.ssoDiscover(email),
  };
}
export type WorkApi = ReturnType<typeof workApi>;

// ---------- pure helpers ----------

/** Permission check against GET /orgs/current's `permissions`. */
export const can = (org: Pick<OrgCurrent, "permissions"> | null | undefined, perm: string) => !!org?.permissions.includes(perm);

const ROLE_LABELS: Record<string, string> = {
  owner: "Owner", admin: "Admin", security_admin: "Security admin", billing_admin: "Billing admin", member: "Member",
  guest: "Guest", viewer: "Viewer", school_admin: "School admin", teacher: "Teacher", student: "Student", guardian: "Guardian",
};
export const roleLabel = (r: Role | string) => ROLE_LABELS[r] ?? r;

// Risk chips: one per dimension that matters (score ≥ 1), worst first, plus a summary chip.
export type Tone = "dim" | "ok" | "warn" | "bad" | "accent";
export interface Chip { key: string; label: string; tone: Tone; icon: string }
const LEVEL: Tone[] = ["dim", "dim", "warn", "bad"];
const DIM_TEXT: Record<Exclude<keyof Risk, "score">, { icon: string; levels: [string, string, string, string] }> = {
  reversibility: { icon: "arrow-undo", levels: ["Read only", "Changes something", "Sends or posts", "Can't be undone"] },
  money: { icon: "cash", levels: ["No money", "Under $50", "Under $500", "$500 or more"] },
  reach: { icon: "people", levels: ["Just you", "Your team", "Whole company", "Outside the company"] },
  sensitivity: { icon: "lock-closed", levels: ["Public", "Internal", "Confidential", "Restricted"] },
  blast: { icon: "layers", levels: ["One item", "One item", "10+ items", "100+ items"] },
};
export function riskLevel(score: number): { label: string; tone: Tone } {
  return score >= 3 ? { label: "High risk", tone: "bad" } : score === 2 ? { label: "Medium risk", tone: "warn" } : score === 1 ? { label: "Low risk", tone: "ok" } : { label: "No risk", tone: "dim" };
}
export function riskChips(r: Risk): Chip[] {
  const out: Array<Chip & { v: number }> = [];
  for (const k of Object.keys(DIM_TEXT) as Array<keyof typeof DIM_TEXT>) {
    const v = Math.max(0, Math.min(3, Math.round(r[k] ?? 0)));
    if (v < 1 || (k === "blast" && v < 2)) continue;
    out.push({ key: k, label: DIM_TEXT[k].levels[v]!, tone: LEVEL[v]!, icon: DIM_TEXT[k].icon, v });
  }
  out.sort((a, b) => b.v - a.v);
  return out.map(({ v: _v, ...c }) => c);
}

/** Money actions need the biometric payment key on the phone (a passkey on the web). */
export const isMoneyApproval = (a: Pick<Approval, "requiresPasskey" | "risk">) => a.requiresPasskey || (a.risk?.money ?? 0) > 0;

/** The amount for a money approval, if the preview carries one. */
export function approvalAmount(a: Pick<Approval, "amountMinor" | "currency" | "argsPreview">): { minor: number; currency: string } | null {
  const cur = (a.currency ?? (typeof a.argsPreview?.currency === "string" ? a.argsPreview.currency : "USD")).toUpperCase();
  if (typeof a.amountMinor === "number") return { minor: a.amountMinor, currency: cur };
  const p = a.argsPreview ?? {};
  for (const k of ["amountMinor", "amount_minor", "amount_cents"]) if (typeof p[k] === "number") return { minor: p[k] as number, currency: cur };
  for (const k of ["amount", "total"]) {
    const v = p[k];
    const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[^0-9.]/g, "")) : NaN;
    if (Number.isFinite(n) && n > 0) return { minor: Math.round(n * 100), currency: cur };
  }
  return null;
}

/** Who asked, for the approval card: "Dana Lee", "Penny · AI teammate", "Penny · AI teammate for you / for Dana Lee". */
export function requesterLine(a: Pick<Approval, "requesterName" | "requesterKind" | "onBehalfOf" | "onBehalfOfName">, me?: string | null): string {
  const name = a.requesterName?.trim() || "Someone";
  if (a.requesterKind !== "agent") return name;
  const forWhom = a.onBehalfOf && me && a.onBehalfOf === me ? " for you" : a.onBehalfOfName ? ` for ${a.onBehalfOfName}` : "";
  return `${name} · AI teammate${forWhom}`;
}

/** What the payment key signs for a money approval (server verifies against the device's registered payment key). */
export const approvalProofString = protocolProofString;

/** "send_email" → "Send email"; "slack.post_message" → "Slack: post message". */
export function toolLabel(tool: string) {
  const [ns, name] = tool.includes(".") ? [tool.slice(0, tool.indexOf(".")), tool.slice(tool.indexOf(".") + 1)] : ["", tool];
  const words = name.replace(/[_-]+/g, " ").trim();
  const nice = words.charAt(0).toUpperCase() + words.slice(1);
  return ns ? `${ns.charAt(0).toUpperCase() + ns.slice(1)}: ${nice.charAt(0).toLowerCase() + nice.slice(1)}` : nice;
}

/** argsPreview as short "label: value" rows for the card. Readable text only: never JSON, never "[object Object]". */
export function previewRows(preview: Record<string, unknown>, max = 6): Array<{ k: string; v: string }> {
  return approvalView({ argsPreview: preview }, max).rows.map((r) => ({ k: r.label, v: r.value }));
}

const SENDS = /send|post|email|mail|message|share/i;

/**
 * One line for a decided approval: "Approved. Penny will send it to Dana." Future tense on purpose: the decision resumes a run later,
 * so "Sent" would be a claim the card cannot back up.
 */
export function decisionSentence(
  a: Pick<Approval, "tool" | "argsPreview" | "requesterKind" | "requesterName"> & Partial<Pick<Approval, "amountMinor" | "currency">>,
  outcome: "approved" | "denied",
): string {
  const agent = a.requesterKind === "agent";
  const actor = agent ? (a.requesterName?.trim() || "Your teammate") : "Vixi";
  const sends = SENDS.test(a.tool);
  if (outcome === "denied") return agent ? `Denied. ${actor} won't do this.` : sends ? "Denied. Nothing was sent." : "Denied. Vixi won't do this.";
  const target = approvalView(a).target;
  const amount = approvalAmount(a as Approval);
  if (amount && target) return `Approved. ${actor} will pay ${money(amount.minor, amount.currency)} to ${target}.`;
  if (sends && target) return `Approved. ${actor} will send it to ${target}.`;
  return `Approved. ${actor} will go ahead.`;
}

/** Roles with agents.create can give tasks; paused and retired teammates cannot take them. */
export const canGiveTask = (org: Pick<OrgCurrent, "permissions"> | null | undefined, agent: Pick<Agent, "stage">) =>
  can(org, "agents.create") && agent.stage !== "paused" && agent.stage !== "retired";

/** The owner or a role with agents.manage may change what a teammate reads. */
export const canManageAgent = (org: Pick<OrgCurrent, "permissions"> | null | undefined, agent: Pick<Agent, "ownerId">, myId: string | null | undefined) =>
  (!!myId && agent.ownerId === myId) || can(org, "agents.manage");

/** Spaces that can be assigned to a teammate: shared ones the caller belongs to (never a personal Space). */
export const assignableSpaces = (spaces: Space[]): Space[] => spaces.filter((sp) => sp.kind !== "personal" && !!sp.role);

/** The Space ids a 403 refused (the caller or the teammate's owner can't read them), else []. */
export function refusedSpaceIds(e: unknown): string[] {
  const x = e as { status?: number; details?: { spaceIds?: unknown } } | null;
  return x?.status === 403 && Array.isArray(x.details?.spaceIds) ? (x.details.spaceIds as unknown[]).filter((i): i is string => typeof i === "string") : [];
}

/** Why the composer is off, or null when it is on. */
export function taskBlockedReason(org: Pick<OrgCurrent, "permissions"> | null | undefined, agent: Pick<Agent, "stage" | "name">): string | null {
  if (!can(org, "agents.create")) return "Your role can't give tasks.";
  if (agent.stage === "paused" || agent.stage === "retired") return agent.stage === "paused" ? `Resume ${agent.name} to give it tasks.` : `${agent.name} has been retired.`;
  return null;
}

export const taskConfirmation = (agent: Pick<Agent, "stage" | "name">) =>
  agent.stage === "shadow" ? `Added. ${agent.name} will suggest what it would do, and you decide.` : `Sent to ${agent.name}.`;

/** A live (not revoked, not expired) delegation from me, so the task may act on my behalf. */
export const hasLiveDelegation = (ds: Array<Pick<DelegationDto, "grantorId" | "revokedAt" | "expiresAt">>, myId: string | null | undefined, now = Date.now()) =>
  !!myId && ds.some((d) => d.grantorId === myId && !d.revokedAt && Date.parse(d.expiresAt) > now);

/** Splits an answer into text and `[n]` citation markers so the UI can render tappable chips inline. */
export type AnswerPart = { t: "text"; s: string } | { t: "cite"; n: number };
export function answerParts(md: string, known: number[]): AnswerPart[] {
  const set = new Set(known);
  const parts: AnswerPart[] = [];
  let last = 0;
  for (const m of md.matchAll(/\[(\d{1,2})\]/g)) {
    const n = Number(m[1]);
    if (!set.has(n)) continue;
    if (m.index! > last) parts.push({ t: "text", s: md.slice(last, m.index) });
    parts.push({ t: "cite", n });
    last = m.index! + m[0].length;
  }
  if (last < md.length) parts.push({ t: "text", s: md.slice(last) });
  return parts;
}

/** Citations in first-use order, de-duplicated by document. */
export function sourceChips(citations: Citation[]): Citation[] {
  const seen = new Set<string>();
  return [...citations].sort((a, b) => a.n - b.n).filter((c) => (seen.has(c.documentId) ? false : (seen.add(c.documentId), true)));
}

export const confidenceLabel = (c: number) => (c >= 0.75 ? "Confident" : c >= 0.45 ? "Fairly sure" : "Not sure");

const STAGES: Record<AgentStage, { label: string; tone: Tone; blurb: string }> = {
  draft: { label: "Draft", tone: "dim", blurb: "Not started yet." },
  shadow: { label: "Shadow", tone: "accent", blurb: "Proposes what it would do. You decide." },
  supervised: { label: "Supervised", tone: "warn", blurb: "Acts after you approve each step." },
  autonomous: { label: "Autonomous", tone: "ok", blurb: "Acts on its own within policy." },
  paused: { label: "Paused", tone: "bad", blurb: "Stopped. Nothing runs until you resume." },
  retired: { label: "Retired", tone: "dim", blurb: "No longer works here." },
};
export const stageInfo = (s: AgentStage) => STAGES[s] ?? STAGES.draft;

/** Where a paused teammate goes back to: shadow is always allowed (promotion needs its accept rate). */
export const RESUME_STAGE: AgentStage = "shadow";

export interface Digest { done: number; waiting: number; proposals: number; failed: number; spentCents: number; lines: string[] }
/** Today's digest from the teammate's tasks (no digest endpoint in the contract: done, waiting, blocked, spend). */
export function digestOf(tasks: AgentTask[], now = Date.now()): Digest {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const today = (t: AgentTask) => Date.parse(t.finishedAt ?? t.startedAt ?? t.createdAt) >= start.getTime();
  const todays = tasks.filter(today);
  const done = todays.filter((t) => t.status === "done");
  const failed = todays.filter((t) => t.status === "failed");
  const waiting = tasks.filter((t) => t.status === "waiting_approval");
  const proposals = tasks.filter((t) => t.proposal && t.accepted === null && t.status !== "cancelled");
  const spentCents = todays.reduce((n, t) => n + (t.costCents || 0), 0);
  const lines = [
    ...done.slice(0, 3).map((t) => `Done: ${t.title}`),
    ...waiting.slice(0, 2).map((t) => `Waiting on approval: ${t.title}`),
    ...failed.slice(0, 2).map((t) => `Blocked: ${t.title}`),
  ];
  return { done: done.length, waiting: waiting.length, proposals: proposals.length, failed: failed.length, spentCents, lines };
}
export const pendingProposals = (tasks: AgentTask[]) => tasks.filter((t) => t.proposal && t.accepted === null && t.status !== "cancelled");

/** A proposal's human summary: `proposal.summary`, else the tool and its args. */
export function proposalSummary(t: AgentTask): { title: string; detail: string | null } {
  const p = t.proposal ?? {};
  const summary = typeof p.summary === "string" ? p.summary : null;
  const tool = typeof p.tool === "string" ? toolLabel(p.tool) : typeof p.action === "string" ? toolLabel(p.action) : null;
  return { title: summary ?? tool ?? t.title, detail: summary ? t.title : null };
}

export const money = (cents: number, currency = "USD") => {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
  } catch {
    return `$${(cents / 100).toFixed(2)}`;
  }
};

// ---------- links ----------
/**
 * Maps a push payload URL or an incoming link to an in-app path. Accepts `tavix://work/...`, `hermes://work/...`,
 * and web links `https://<host>/app/work/...` (invites: `/app/work/join?token=`). Returns null for anything else.
 */
export function workPathFor(url: string): string | null {
  let path: string;
  let search = "";
  const m = /^(?:tavix|hermes):\/\/\/?([^?#]*)(\?[^#]*)?/i.exec(url);
  if (m) {
    path = "/" + m[1]!;
    search = m[2] ?? "";
  } else {
    const w = /^https?:\/\/[^/]+\/app(\/work(?:\/[^?#]*)?)(\?[^#]*)?/i.exec(url) ?? /^(\/work(?:\/[^?#]*)?)(\?[^#]*)?$/.exec(url);
    if (!w) return null;
    path = w[1]!;
    search = w[2] ?? "";
  }
  path = path.replace(/\/+$/, "");
  const ok = /^\/work$/.test(path) || /^\/work\/(ask|approvals|teammates|spaces|join)$/.test(path)
    || /^\/work\/approvals\/[A-Za-z0-9_-]{1,80}$/.test(path) || /^\/work\/teammates\/[A-Za-z0-9_-]{1,80}$/.test(path);
  if (!ok) return null;
  if (path === "/work/join") {
    const token = new URLSearchParams(search).get("token");
    return token && /^[A-Za-z0-9_-]{4,200}$/.test(token) ? `/work/join?token=${encodeURIComponent(token)}` : "/work/join";
  }
  if (path === "/work/ask") {
    const qv = new URLSearchParams(search).get("q");
    return qv ? `/work/ask?q=${encodeURIComponent(qv.slice(0, 500))}` : "/work/ask";
  }
  return path;
}

/** Pulls an invite token out of a pasted link (`…/app/work/join?token=X`, `tavix://work/join?token=X`) or a bare token. */
export function inviteTokenFrom(input: string): string | null {
  const s = input.trim();
  if (/^[A-Za-z0-9_-]{8,200}$/.test(s)) return s;
  const m = /[?&]token=([A-Za-z0-9_-]{4,200})/.exec(s);
  return m ? m[1]! : null;
}

/** New pending approvals since the last poll (for the in-app "needs you" banner). */
export function newApprovals(prev: Approval[] | null, next: Approval[]): Approval[] {
  if (!prev) return [];
  const had = new Set(prev.map((a) => a.id));
  return next.filter((a) => a.status === "pending" && !had.has(a.id));
}

/** The SSO return the server redirects mobile sign-ins to (routes/sso.ts `?app=1`). */
export const SSO_RETURN_URL = "tavix://auth/callback";
/** Mobile SSO start: the discovery `startUrl` plus the device and `app=1` so the server returns to the app scheme. */
export function ssoAppStartUrl(startUrl: string, device: { platform: string; name: string; publicKey: string }, email?: string) {
  const u = new URL(startUrl);
  u.searchParams.set("app", "1");
  u.searchParams.set("platform", device.platform);
  u.searchParams.set("name", device.name);
  u.searchParams.set("publicKey", device.publicKey);
  if (email && !u.searchParams.has("login_hint")) u.searchParams.set("login_hint", email);
  return u.toString();
}
/** `{exchange}` or `{error}` from the return URL. */
export function parseAuthReturn(url: string): { exchange?: string; error?: string } {
  const i = url.indexOf("?");
  if (i < 0) return {};
  const p = new URLSearchParams(url.slice(i + 1).split("#")[0]);
  return { exchange: p.get("exchange") ?? undefined, error: p.get("error") ?? undefined };
}

// ---------- time ----------
const ms = (v: string | null | undefined) => (v ? Date.parse(v) || 0 : 0);
/** "just now", "5m ago", "3h ago", "2d ago", "Oct 4". */
export function ago(v: string | null | undefined, now = Date.now()): string {
  const t = ms(v);
  if (!t) return "";
  const d = Math.max(0, (now - t) / 1000);
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  if (d < 7 * 86400) return `${Math.floor(d / 86400)}d ago`;
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
/** "in 5m", "in 3h", "in 2d"; "soon" under a minute; "" when past. */
export function until(v: string | null | undefined, now = Date.now()): string {
  const t = ms(v);
  if (!t || t <= now) return "";
  const d = (t - now) / 1000;
  if (d < 60) return "soon";
  if (d < 3600) return `in ${Math.floor(d / 60)}m`;
  if (d < 86400) return `in ${Math.floor(d / 3600)}h`;
  return `in ${Math.floor(d / 86400)}d`;
}

// Policy engine (CONTRACT §3, ENTERPRISE §6.5): a TypeScript evaluator over policies.rules (no Cedar in v1).
// Inputs: org/role/group/agent/workflow policies, the person's own mode (a floor: it can only tighten), the Hermes
// Cloud approvals.deny floors, taint, the agent's stage, delegations, and the org kill switch. Scoring and the core
// decision order come from @hermes/protocol risk.ts, shared with the python plugin.
import {
  classifyTool, decide, DLP_SENSITIVITY, dlpVerdict, normalizeReviewMode, RISK_TABLE, type Classification, type Decision, type DlpVerdict, type EvaluateBody,
  type Mode, type PolicyRulesInput, type Risk, type Stage, type ToolProfile,
} from "@hermes/protocol";
import { and, eq, gt, inArray, isNotNull, isNull, or } from "drizzle-orm";
import type { Ctx } from "../context";
import { agents, agentTasks, delegations, groupMembers, groups, orgDomains, policies, users } from "../db/schema";
import { globMatch } from "../lib/glob";
import { activeMembership } from "../lib/org";
import { orgDlpSettings } from "./dlp";
import { getSettings } from "./settings";

export type AgentRow = typeof agents.$inferSelect;
export type DelegationRow = typeof delegations.$inferSelect;
export type PolicyRow = typeof policies.$inferSelect;

// ---------------------------------------------------------------- floors (mirror of approval_config.py)

/** Hermes Cloud `approvals.deny` floors that always apply (fnmatch globs on terminal-like commands). */
export const ALWAYS_DENY_FLOORS = [
  "*/proc/*/environ*", "*/proc/*/mem*", "*/run/hermes-cloud/secrets*", "*chmod*/run/hermes-cloud*", "*platforms/whatsapp*",
  "*platforms/telegram_account*", "*/.codex/auth.json*", "*.hermes-cloud/coding*", "*browser_vault*",
];
/** Upload floors: blocked in auto mode on the instance, so org policy always routes them to an approval. */
export const UPLOAD_FLOORS = [
  "*curl* -t *", "*curl *--upload-file*", "*curl* -f *@*", "*curl *--form*@*", "*curl *--data-binary @*", "*curl *--data @*",
  "*curl* -d @*", "*curl *--data-raw @*", "*wget *--post-file*", "*wget *--body-file*", "scp *", "* scp *", "sftp *", "* sftp *",
  "rsync * *:*", "*rclone *", "*nc * < *", "*ncat * < *", "*socat *",
];
const COMMAND_ARGS = ["command", "cmd", "code", "script", "path"];

// (Not a RegExp: `.*`-heavy patterns backtrack catastrophically on a long argument; see lib/glob.ts.)
const fnmatch = (pattern: string, s: string): boolean => globMatch(pattern, s, { ci: true });

/**
 * 'deny' when an always-on floor matches the call's command/path args, 'approve' for upload floors, else null.
 *
 * `browser_vault` (saved site logins) is denied for everyone except a person acting for themselves in their own chat
 * (`personalVault`): that is their own vault, filled by exact origin with the password never shown to the model, and the
 * org's own rules still apply on top (deny globs such as `browser_vault` / `browser_*`, the tool allowlists, taint, the
 * browser domain policy, the kill switch, risk and the person's mode). AI teammates, calls made on someone's behalf and
 * workflow steps never get it (docs/AUTO-MODE.md "Saved site logins for org members").
 */
export function floorCheck(tool: string, args: Record<string, unknown>, opts: { personalVault?: boolean } = {}): "deny" | "approve" | null {
  const strings: string[] = [];
  for (const k of COMMAND_ARGS) if (typeof args[k] === "string") strings.push((args[k] as string).replace(/\s+/g, " ").trim());
  if (tool === "browser_vault") return opts.personalVault ? null : "deny";
  if (!strings.length) return null;
  if (strings.some((s) => ALWAYS_DENY_FLOORS.some((p) => fnmatch(p, s)))) return "deny";
  if (strings.some((s) => UPLOAD_FLOORS.some((p) => fnmatch(p, s)))) return "approve";
  return null;
}

// ---------------------------------------------------------------- rules

export interface MergedRules { mode?: Mode; deny: string[]; approve: string[]; maxScore?: number; tools?: string[]; approvalTtlHours?: number }
const STRICT: Mode[] = RISK_TABLE.modeStrictness;

export function strictestMode(...ms: Array<Mode | null | undefined>): Mode | undefined {
  const known = ms.filter((m): m is Mode => !!m && STRICT.includes(m));
  if (!known.length) return undefined;
  return known.reduce((a, b) => (STRICT.indexOf(a) <= STRICT.indexOf(b) ? a : b));
}

/**
 * Combines every applicable scope. Only tightening is expressible: strictest mode, union of deny/approve, lowest
 * maxScore, intersection of tool allowlists, shortest approval TTL. Order of scopes doesn't matter.
 */
export function mergeRules(list: Array<PolicyRulesInput | null | undefined>): MergedRules {
  const out: MergedRules = { deny: [], approve: [] };
  for (const r of list) {
    if (!r) continue;
    out.mode = strictestMode(out.mode, r.mode);
    for (const g of r.deny ?? []) if (!out.deny.includes(g)) out.deny.push(g);
    for (const g of r.approve ?? []) if (!out.approve.includes(g)) out.approve.push(g);
    if (r.maxScore !== undefined) out.maxScore = Math.min(out.maxScore ?? 3, r.maxScore);
    if (r.tools) out.tools = out.tools ? out.tools.filter((t) => r.tools!.some((g) => globMatch(g, t) || g === t)) : [...r.tools];
    if (r.approvalTtlHours !== undefined) out.approvalTtlHours = Math.min(out.approvalTtlHours ?? Infinity, r.approvalTtlHours);
  }
  return out;
}

// ---------------------------------------------------------------- delegations

const asList = (v: unknown): string[] | null =>
  typeof v === "string" ? [v] : Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null;

/** A delegation covers a call when it's live, the tool matches one of its globs, and every constrained arg is listed. */
export function delegationCovers(d: Pick<DelegationRow, "tools" | "resources" | "expiresAt" | "revokedAt">, tool: string, args: Record<string, unknown>, now: number): boolean {
  if (d.revokedAt || d.expiresAt.getTime() <= now) return false;
  if (!d.tools.some((g) => globMatch(g, tool))) return false;
  for (const [k, allowed] of Object.entries(d.resources ?? {})) {
    if (!(k in args) || args[k] == null) continue;
    const vals = asList(args[k]);
    if (!vals) return false;
    if (!vals.every((v) => allowed.some((g) => globMatch(g.toLowerCase(), v.toLowerCase())))) return false;
  }
  return true;
}

// ---------------------------------------------------------------- pure decision

export interface PolicyInput {
  tool: string;
  args: Record<string, unknown>;
  rules: MergedRules;
  /** The person's own mode (null for agents, which have no personal mode). */
  userMode?: Mode | null;
  /** The agent's stage from the DB (never from the instance); null for people. */
  stage?: Stage | null;
  /** Agent tool allowlist (agents.tools); ['*'] or undefined = no restriction. */
  agentTools?: string[] | null;
  tainted?: boolean;
  classification?: Classification | null;
  orgDomains?: string[];
  recipients?: string[];
  orgKilled?: boolean;
  /** Set when the call acts for a person: whether a live delegation covers it. */
  onBehalfOf?: { userId: string; covered: boolean } | null;
  /** DLP findings on the payload (E2.7). Their classification raises sensitivity; block → deny, approve → approval. */
  dlp?: DlpVerdict | null;
  /** The caller can apply redaction itself (workflow steps); otherwise a `redact` verdict needs an approval. */
  dlpRedactable?: boolean;
  /**
   * The owner accepted this exact call (a shadow proposal replayed with its one-time execution token). Shadow doesn't
   * turn it into a proposal again, and approvals the acceptance stands for (stage, mode threshold, approve rules) are
   * covered. Taint, confidential-leaves-the-org, DLP, upload floors and money still need a fresh approval; deny rules,
   * floors, allowlists and the kill switch still apply.
   */
  proposalAccepted?: boolean;
  /** Name checked against the tool allowlists instead of `tool` (gateway operations run under `connected_api`). */
  allowlistTool?: string;
  /** The caller is a person acting for themselves in their own chat: `browser_vault` is their own vault (see floorCheck). */
  personalVault?: boolean;
}
export interface PolicyDecision extends Decision { requiresPasskey: boolean; onBehalfOf: string | null; floor: "deny" | "approve" | null; dlp: DlpVerdict | null }

const CLS_ORDER: Classification[] = ["public", "internal", "confidential", "restricted"];
const maxCls = (a: Classification | null | undefined, b: Classification | null | undefined): Classification | null =>
  !a ? b ?? null : !b ? a : CLS_ORDER.indexOf(a) >= CLS_ORDER.indexOf(b) ? a : b;

export function decidePolicy(i: PolicyInput): PolicyDecision {
  // Recipients the plugin found (args previews may be truncated) count toward reach like ones in the args.
  const args = i.recipients?.length ? { ...i.args, _recipients: i.recipients } : i.args;
  const floor = floorCheck(i.tool, args, { personalVault: i.personalVault });
  const dlp = i.dlp && i.dlp.findings.length ? i.dlp : null;
  // What still leaves after redaction decides sensitivity (redacted kinds don't count when the caller redacts).
  const dlpCls = dlp ? dlp.findings.filter((f) => !(i.dlpRedactable && f.action === "redact")).reduce<Classification | null>((c, f) => maxCls(c, DLP_SENSITIVITY[f.kind]), null) : null;
  const acceptedStage = i.proposalAccepted && (i.stage === "shadow" || i.stage === "draft") ? "supervised" : i.stage;
  let base = decide({
    tool: i.tool, args,
    ctx: {
      orgDomains: i.orgDomains, tainted: !!i.tainted, classification: maxCls(i.classification, dlpCls), userMode: i.userMode ?? null,
      stage: acceptedStage ?? null, floorDenied: floor === "deny", policy: { mode: i.rules.mode, deny: i.rules.deny, approve: i.rules.approve },
    },
  });
  if (i.proposalAccepted && base.decision === "approve") {
    const taintRule = !!i.tainted && (base.risk.reversibility >= 2 || base.risk.reach === 3);
    const leaves = base.risk.sensitivity >= RISK_TABLE.classifications.confidential && base.risk.reach === 3;
    if (!taintRule && !leaves) base = { ...base, decision: "allow", reason: "Your owner accepted this exact action." };
  }
  const profile: ToolProfile = base.profile;
  const risk: Risk = base.risk;
  const requiresPasskey = risk.money > 0 || profile.action === "pay";
  const out = (decision: Decision["decision"], reason: string): PolicyDecision =>
    ({ decision, reason, risk, profile, requiresPasskey, onBehalfOf: i.onBehalfOf?.userId ?? null, floor, dlp });
  const pass = (): PolicyDecision => {
    if (dlp?.action === "approve" || (dlp?.action === "redact" && !i.dlpRedactable)) {
      if (base.decision === "allow") return out("approve", `Data loss prevention: ${dlp.reason} This action needs approval.`);
    }
    return { ...base, requiresPasskey, onBehalfOf: i.onBehalfOf?.userId ?? null, floor, dlp };
  };

  if (i.orgKilled) return out("deny", "Your organization has paused all AI actions (kill switch).");
  if (base.decision === "deny") return { ...base, requiresPasskey, onBehalfOf: i.onBehalfOf?.userId ?? null, floor, dlp };
  if (dlp?.action === "block") return out("deny", `Blocked by data loss prevention: ${dlp.reason}`);
  if (i.onBehalfOf && !i.onBehalfOf.covered) {
    return out("deny", "No active delegation covers this action on that person's behalf (it may have expired or been revoked).");
  }
  const allow = i.agentTools && !i.agentTools.includes("*") ? i.agentTools : null;
  const allowlists = [allow, i.rules.tools ?? null].filter((x): x is string[] => !!x);
  const listed = i.allowlistTool ?? i.tool;
  if (!profile.shadowSafe && allowlists.some((l) => !l.some((g) => globMatch(g, listed) || globMatch(g, i.tool)))) {
    return out("deny", `${listed} isn't one of the tools this teammate may use.`);
  }
  if (i.rules.maxScore !== undefined && risk.score > i.rules.maxScore && base.decision !== "propose") {
    return out("deny", `Your organization's policy blocks actions with risk above ${i.rules.maxScore}.`);
  }
  if (base.decision === "allow" && floor === "approve") return out("approve", "Uploading files to the internet always needs approval.");
  return pass();
}

// ---------------------------------------------------------------- loading inputs from the DB

/** Policies that apply to a principal: org + their role + their groups (+ the agent, + the workflow). */
export async function applicablePolicies(ctx: Ctx, orgId: string, p: { userId: string; role: string; groupIds: string[]; workflowId?: string | null }) {
  const conds = [
    eq(policies.scope, "org"),
    and(eq(policies.scope, "role"), eq(policies.scopeId, p.role)),
    and(eq(policies.scope, "agent"), eq(policies.scopeId, p.userId)),
  ];
  if (p.groupIds.length) conds.push(and(eq(policies.scope, "group"), inArray(policies.scopeId, p.groupIds)));
  if (p.workflowId) conds.push(and(eq(policies.scope, "workflow"), eq(policies.scopeId, p.workflowId)));
  return ctx.db.select().from(policies).where(and(eq(policies.orgId, orgId), or(...conds)));
}

export async function groupIdsOf(ctx: Ctx, orgId: string, userId: string): Promise<string[]> {
  const rows = await ctx.db.select({ id: groups.id }).from(groupMembers).innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .where(and(eq(groupMembers.userId, userId), eq(groups.orgId, orgId)));
  return rows.map((r) => r.id);
}

export async function verifiedDomains(ctx: Ctx, orgId: string): Promise<string[]> {
  const rows = await ctx.db.select({ d: orgDomains.domain }).from(orgDomains).where(and(eq(orgDomains.orgId, orgId), isNotNull(orgDomains.verifiedAt)));
  return rows.map((r) => r.d);
}

export const orgKilled = (settings: Record<string, unknown> | null | undefined) => !!(settings && (settings as { killedAt?: unknown }).killedAt);

export interface EvaluateOutcome extends PolicyDecision { /** Approve only because of the person's own mode (the org alone would allow): the chat asks, no org approval. */ userModeOnly?: boolean; orgId: string | null; agent: AgentRow | null; taskId: string | null; ttlHours?: number; /** Effective taint: the instance's flag or the run's task. */ tainted: boolean }

export interface EvaluateOpts {
  /** Workflow platform steps (notify_*, open_gaps): the teammate's own tool allowlist doesn't apply (workflow policy does). */
  platformTool?: boolean;
  /** The caller applies DLP redaction itself (workflow steps). */
  dlpRedactable?: boolean;
  /** A consumed proposal execution token vouches for this exact call (see PolicyInput.proposalAccepted). */
  proposalAccepted?: boolean;
  /** Gateway operations: check the allowlists against this tool name (e.g. `connected_api`). */
  allowlistTool?: string;
}

/** Everything evaluate needs, read from the DB for the calling instance user. */
export async function evaluateFor(ctx: Ctx, userId: string, b: EvaluateBody, opts: EvaluateOpts = {}): Promise<EvaluateOutcome> {
  const args = b.args ?? {};
  const c = b.context;
  const [u] = await ctx.db.select().from(users).where(eq(users.id, userId));
  const m = await activeMembership(ctx.db, userId);
  const ctxMode = normalizeReviewMode(c.mode ?? undefined);
  const validMode = (x: unknown): Mode | null => (typeof x === "string" && (STRICT as string[]).includes(x) ? (x as Mode) : null);
  if (!u || !m) {
    // Not in an org: only the person's own mode applies (the plugin doesn't normally call this outside an org).
    const d = decidePolicy({ tool: b.tool, args, rules: { deny: [], approve: [] }, userMode: validMode(ctxMode), tainted: c.tainted, classification: c.classification ?? null, dlp: dlpVerdict(args), personalVault: u?.kind === "person" });
    return { ...d, orgId: null, agent: null, taskId: null, tainted: c.tainted };
  }
  const orgId = m.org.id;
  const [agent] = u.kind === "agent" ? await ctx.db.select().from(agents).where(eq(agents.userId, userId)) : [];
  const groupIds = await groupIdsOf(ctx, orgId, userId);
  const rows = await applicablePolicies(ctx, orgId, { userId, role: m.membership.role, groupIds, workflowId: c.workflowId ?? null });
  const rules = mergeRules(rows.map((r) => r.rules as PolicyRulesInput));
  let userMode: Mode | null = null;
  if (u.kind === "person") userMode = validMode(ctxMode) ?? (await getSettings(ctx.db, userId)).reviewMode as Mode;

  // The task this run belongs to (delivered into runRef.sessionId): its on-behalf-of person and inherited taint.
  let task: typeof agentTasks.$inferSelect | undefined;
  // People too: workflow steps delivered to a person's own Vixi are agent_tasks rows of that person (0018).
  if (c.runRef?.sessionId) {
    [task] = await ctx.db.select().from(agentTasks).where(and(eq(agentTasks.agentId, userId), eq(agentTasks.sessionId, String(c.runRef.sessionId)), isNull(agentTasks.proposal))).limit(1);
  }
  const taskInput = (task?.input ?? {}) as { onBehalfOf?: unknown; tainted?: unknown; personal?: unknown };
  // A workflow step on the person's own Vixi: their saved permission mode is a floor, whatever the session's mode.
  if (u.kind === "person" && taskInput.personal === true) {
    userMode = strictestMode(userMode, validMode(normalizeReviewMode((await getSettings(ctx.db, userId)).reviewMode))) ?? userMode;
  }
  const behalf = c.onBehalfOf ?? (typeof taskInput.onBehalfOf === "string" ? taskInput.onBehalfOf : null);
  let onBehalfOf: PolicyInput["onBehalfOf"] = null;
  if (behalf && behalf !== userId) {
    const now = ctx.clock.now();
    const ds = agent ? await ctx.db.select().from(delegations).where(and(
      eq(delegations.agentId, userId), eq(delegations.grantorId, behalf), eq(delegations.orgId, orgId), isNull(delegations.revokedAt),
      gt(delegations.expiresAt, new Date(now)),
    )) : [];
    onBehalfOf = { userId: behalf, covered: ds.some((d) => delegationCovers(d, b.tool, args, now)) };
  }
  const input: PolicyInput = {
    tool: b.tool, args, rules, userMode, stage: (agent?.stage as Stage | undefined) ?? null, agentTools: opts.platformTool ? null : agent?.tools ?? null,
    tainted: c.tainted || taskInput.tainted === true, classification: c.classification ?? null, orgDomains: await verifiedDomains(ctx, orgId),
    recipients: c.recipients, orgKilled: orgKilled(m.org.settings), onBehalfOf,
    dlp: dlpVerdict(args, orgDlpSettings(m.org.settings)), dlpRedactable: !!opts.dlpRedactable,
    proposalAccepted: !!opts.proposalAccepted, allowlistTool: opts.allowlistTool,
    // A person in their own chat only: not a teammate, not on someone's behalf, not a workflow step or delivered task.
    personalVault: u.kind === "person" && !task && taskInput.personal !== true && !c.workflowId && (!behalf || behalf === userId),
  };
  const d = decidePolicy(input);
  // A person's own mode is asked in their chat (the plugin's approve directive). An org approval nobody can answer
  // from the chat wedged the run (TST-safety-live-001); personal workflow steps have no chat, so they keep it.
  const userModeOnly = u.kind === "person" && taskInput.personal !== true && d.decision === "approve" && userMode !== null
    && decidePolicy({ ...input, userMode: null }).decision === "allow";
  const orgTtl = Number((m.org.settings as { approvalTtlHours?: unknown }).approvalTtlHours) || undefined;
  return { ...d, ...(userModeOnly ? { userModeOnly } : {}), orgId, agent: agent ?? null, taskId: task?.id ?? null, ttlHours: rules.approvalTtlHours ?? orgTtl, tainted: c.tainted || taskInput.tainted === true };
}

/** For admins: what a call would get (used by tests and a future policy simulator). */
export const profileOf = (tool: string, args: Record<string, unknown>) => classifyTool(tool, args);

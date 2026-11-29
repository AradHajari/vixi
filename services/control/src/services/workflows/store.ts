// Workflow CRUD with versioning (CONTRACT §2 "Workflows"): every save that changes the definition writes a new row in
// workflow_versions and bumps workflows.version; runs pin the version they started on. Webhook secrets are sealed.
import { createHash, randomBytes } from "node:crypto";
import {
  hasPermission, isValidCron, isValidTimezone, RISK_TABLE, SERVER_TOOLS, TRANSFORM_OPS, WorkflowGraph, type CreateWorkflowBody, type PatchWorkflowBody, type Role,
  type WorkflowDto, type WorkflowVersionDto,
} from "@hermes/protocol";
import { and, desc, eq } from "drizzle-orm";
import type { Ctx } from "../../context";
import { agents, orgs, workflows, workflowVersions } from "../../db/schema";
import { open, safeEqual, seal } from "../../lib/crypto";
import { conflict, forbidden, invalid, notFound } from "../../lib/errors";
import { globMatch } from "../../lib/glob";
import { writeAudit } from "../audit";
import { checkExpr, checkTemplates, exprPaths, templateExprs } from "./expr";
import { syncSchedule } from "./queue";

export type WorkflowRow = typeof workflows.$inferSelect;
export interface WfCaller { userId: string; deviceId: string; orgId: string; role: Role }

const hookKey = (ctx: Ctx) => createHash("sha256").update(Buffer.from(ctx.env.VAULT_MASTER_KEY, "base64")).update("tavix:workflow-hooks:v1").digest();
export const sealHookSecret = (ctx: Ctx, wfId: string, secret: string) => seal(hookKey(ctx), Buffer.from(secret), `wf-hook:${wfId}`);
export const openHookSecret = (ctx: Ctx, w: Pick<WorkflowRow, "id" | "hookSecret">) => (w.hookSecret ? open(hookKey(ctx), w.hookSecret, `wf-hook:${w.id}`).toString() : null);
export function hookSecretMatches(ctx: Ctx, w: Pick<WorkflowRow, "id" | "hookSecret">, given: string): boolean {
  const s = openHookSecret(ctx, w);
  return !!s && safeEqual(s, given);
}

export const triggerOf = (graph: WorkflowGraph) => (graph.nodes[0]?.config ?? null) as Record<string, unknown> | null;

export function workflowDto(ctx: Ctx, w: WorkflowRow, withSecret = false): WorkflowDto {
  const trig = w.trigger as { kind?: string } | null;
  const secret = withSecret && trig?.kind === "webhook" ? openHookSecret(ctx, w) : null;
  return {
    id: w.id, orgId: w.orgId, ownerId: w.ownerId, agentId: w.agentId, name: w.name, description: w.description, version: w.version,
    graph: w.graph as WorkflowGraph, trigger: w.trigger as Record<string, unknown> | null, status: w.status, budgetCentsRun: w.budgetCentsRun,
    source: w.source ?? null, webhookUrl: secret ? `${ctx.env.HERMES_API_URL.replace(/\/$/, "")}/hooks/w/${w.id}/${secret}` : null,
    createdAt: w.createdAt.toISOString(), updatedAt: w.updatedAt.toISOString(),
  };
}

const canManage = (c: WfCaller, w: Pick<WorkflowRow, "ownerId">) => w.ownerId === c.userId || hasPermission(c.role, "agents.manage");
export function assertManageWorkflow(c: WfCaller, w: WorkflowRow) {
  if (!canManage(c, w)) throw forbidden("Only the workflow's owner or an admin can do this");
}

/**
 * Static checks beyond WorkflowGraph: tools must be known (risk table or server tools) and inside the teammate's
 * allowlist, transforms use a known op or a `set` mapping, conditions and templates parse.
 */
export function graphIssues(graph: WorkflowGraph, agentTools?: string[] | null): string[] {
  const issues: string[] = [];
  const allow = agentTools && !agentTools.includes("*") ? agentTools : null;
  for (const n of graph.nodes) {
    const cfg = n.config as Record<string, unknown>;
    if (n.type === "tool") {
      const tool = String(cfg.tool ?? "");
      const server = (SERVER_TOOLS as readonly string[]).includes(tool);
      if (!server && !RISK_TABLE.tools[tool]) issues.push(`${n.id}: unknown tool "${tool}"`);
      else if (!server && allow && !allow.some((g) => g === tool || (g.includes("*") && globMatch(g, tool)))) {
        issues.push(`${n.id}: "${tool}" isn't one of this teammate's tools`);
      }
    }
    if (n.type === "trigger" && cfg.kind === "schedule") {
      if (typeof cfg.cron !== "string" || !isValidCron(cfg.cron)) issues.push(`${n.id}: the schedule needs a valid 5-field cron like "0 9 * * 1-5"`);
      if (cfg.timezone !== undefined && (typeof cfg.timezone !== "string" || !isValidTimezone(cfg.timezone))) issues.push(`${n.id}: unknown time zone "${String(cfg.timezone)}"`);
    }
    if (n.type === "transform" && !(TRANSFORM_OPS as readonly string[]).includes(String(cfg.op ?? "")) && !(cfg.set && typeof cfg.set === "object")) {
      issues.push(`${n.id}: transform needs a known op (${TRANSFORM_OPS.join(", ")}) or a set mapping`);
    }
    if (n.type === "notify" && !["email", "slack"].includes(String(cfg.channel))) issues.push(`${n.id}: notify channel must be email or slack`);
    if (n.type === "swarm") {
      // The run starts with delegate_task on the instance that gets the task: a teammate needs it in its tools.
      if (allow && !allow.some((g) => g === "delegate_task" || (g.includes("*") && globMatch(g, "delegate_task")))) issues.push(`${n.id}: this teammate can't start helpers (add delegate_task to its tools)`);
      const members = Array.isArray(cfg.members) ? cfg.members as Array<{ goal?: unknown }> : [];
      const goals = members.map((m) => String(m?.goal ?? "").trim().toLowerCase());
      if (new Set(goals).size !== goals.length) issues.push(`${n.id}: two helpers have the same goal; give each its own job`);
    }
    if (n.type === "condition" && typeof cfg.if === "string") { try { checkExpr(cfg.if); } catch (e) { issues.push(`${n.id}: condition: ${(e as Error).message}`); } }
    if (n.type === "transform" && cfg.set && typeof cfg.set === "object") {
      for (const [k, v] of Object.entries(cfg.set as Record<string, unknown>)) if (typeof v === "string" && !v.includes("{{")) { try { checkExpr(v); } catch (e) { issues.push(`${n.id}.set.${k}: ${(e as Error).message}`); } }
    }
    for (const m of checkTemplates(cfg)) issues.push(`${n.id}: ${m}`);
    if (n.type === "approval" && Array.isArray(cfg.show)) {
      for (const p of cfg.show) if (typeof p === "string") { try { checkExpr(p); } catch (e) { issues.push(`${n.id}: show "${p}": ${(e as Error).message}`); } }
    }
  }
  return [...issues, ...referenceIssues(graph)];
}

/** Transform keys the engine evaluates as bare paths (no `{{…}}`), e.g. `from: "extract.files"`. */
const BARE_PATH_KEYS = ["rows", "from", "answers", "files", "gaps"];
const SCOPE_ROOTS = new Set(["trigger", "run", "workflow"]);

/** Every expression a node evaluates: templates, condition, approval `show`, transform `set`, bare-path keys. */
export function nodeExprs(n: WorkflowGraph["nodes"][number]): string[] {
  const cfg = n.config as Record<string, unknown>;
  const out = templateExprs(cfg);
  const bare = (v: unknown) => { if (typeof v === "string" && v.trim() && !v.includes("{{")) out.push(v); };
  if (n.type === "condition") bare(cfg.if);
  if (n.type === "approval" && Array.isArray(cfg.show)) cfg.show.forEach(bare);
  if (n.type === "transform" && cfg.set && typeof cfg.set === "object") Object.values(cfg.set as Record<string, unknown>).forEach(bare);
  if (n.type === "transform") for (const k of BARE_PATH_KEYS) bare(cfg[k]);
  if (n.type === "fetch" && cfg.source === "knowledge.answer_rows") bare(cfg.rows);
  if (n.type === "tool" && cfg.tool === "open_gaps") bare(cfg.answers);
  return out;
}

/** Each node's ancestors (every node with a path of `next` edges to it). */
export function ancestorsOf(graph: WorkflowGraph): Map<string, Set<string>> {
  const parents = new Map<string, string[]>(graph.nodes.map((n) => [n.id, []]));
  for (const n of graph.nodes) for (const to of n.next) parents.get(to)?.push(n.id);
  const memo = new Map<string, Set<string>>();
  const visit = (id: string, seen: Set<string>): Set<string> => {
    const hit = memo.get(id);
    if (hit) return hit;
    const out = new Set<string>();
    if (seen.has(id)) return out; // cycles are rejected by WorkflowGraph; guard anyway
    seen.add(id);
    for (const p of parents.get(id) ?? []) { out.add(p); for (const a of visit(p, seen)) out.add(a); }
    memo.set(id, out);
    return out;
  };
  for (const n of graph.nodes) visit(n.id, new Set());
  return memo;
}

const pathsOf = (src: string) => { try { return exprPaths(src); } catch { return []; } };

/**
 * Every reference must name data the step can see when it runs: `trigger` (also by the trigger node's id), `run`,
 * `workflow`, or an earlier step on its path. Anything else renders empty at run time.
 */
export function referenceIssues(graph: WorkflowGraph): string[] {
  const issues: string[] = [];
  const triggerId = graph.nodes.find((n) => n.type === "trigger")?.id;
  const anc = ancestorsOf(graph);
  for (const n of graph.nodes) {
    const ok = anc.get(n.id) ?? new Set<string>();
    const seen = new Set<string>();
    for (const expr of nodeExprs(n)) {
      for (const parts of pathsOf(expr)) {
        const root = String(parts[0]);
        if (SCOPE_ROOTS.has(root) || root === triggerId || ok.has(root) || seen.has(`${expr}|${root}`)) continue;
        seen.add(`${expr}|${root}`);
        issues.push(`${n.id}: "${expr}" refers to "${root}", which isn't an earlier step. Use {{trigger.<field>}} for what the trigger sends, or {{<earlier step>.<field>}}.`);
      }
    }
  }
  return issues;
}

/** Fields later steps read from a step (`{{draft.reply}}` → "reply"): what an agent step must report. */
export function expectedFields(graph: WorkflowGraph, nodeId: string): string[] {
  const anc = ancestorsOf(graph);
  const out = new Set<string>();
  for (const n of graph.nodes) {
    if (!anc.get(n.id)?.has(nodeId)) continue;
    for (const expr of nodeExprs(n)) {
      for (const parts of pathsOf(expr)) {
        const f = parts[1];
        if (parts[0] === nodeId && typeof f === "string" && !["summary", "taskId", "length"].includes(f)) out.add(f);
      }
    }
  }
  return [...out];
}

/**
 * The steps an approval node covers: `config.covers` (else its `next`), followed through conditions, since a condition
 * only routes ("approve → if urgent → email" is still approved). Shared by the engine's policy gate, the approval
 * preview and the compiler's warnings so they always agree.
 */
export function approvalCovers(graph: WorkflowGraph, approval: WorkflowGraph["nodes"][number]): string[] {
  const c = (approval.config as { covers?: unknown }).covers;
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = new Set<string>();
  const walk = (id: string) => {
    if (out.has(id)) return;
    out.add(id);
    const n = byId.get(id);
    if (n?.type === "condition") n.next.forEach(walk);
  };
  (Array.isArray(c) ? c.map(String) : approval.next).forEach(walk);
  return [...out];
}

async function agentFor(ctx: Ctx, c: WfCaller, agentId: string | null | undefined) {
  if (!agentId) return null;
  const [a] = await ctx.db.select().from(agents).where(and(eq(agents.userId, agentId), eq(agents.orgId, c.orgId)));
  if (!a) throw invalid("Unknown teammate");
  if (a.stage === "retired") throw invalid("That teammate is retired");
  if (a.ownerId !== c.userId && !hasPermission(c.role, "agents.manage")) throw forbidden("You can only attach your own teammates");
  return a;
}

export async function getWorkflow(ctx: Ctx, orgId: string, id: string): Promise<WorkflowRow> {
  const [w] = await ctx.db.select().from(workflows).where(and(eq(workflows.id, id), eq(workflows.orgId, orgId)));
  if (!w) throw notFound("Workflow not found");
  return w;
}

export async function versionOf(ctx: Ctx, w: WorkflowRow, version: number) {
  if (version === w.version) return { graph: w.graph as WorkflowGraph, name: w.name, budgetCentsRun: w.budgetCentsRun };
  const [v] = await ctx.db.select().from(workflowVersions).where(and(eq(workflowVersions.workflowId, w.id), eq(workflowVersions.version, version)));
  if (!v) throw notFound("Workflow version not found");
  return { graph: v.graph as WorkflowGraph, name: v.name, budgetCentsRun: v.budgetCentsRun };
}

export async function createWorkflow(ctx: Ctx, c: WfCaller, b: CreateWorkflowBody, o: { source?: { kit: string; workflow: string }; actor?: string } = {}): Promise<WorkflowRow> {
  const agent = await agentFor(ctx, c, b.agentId);
  const issues = graphIssues(b.graph, agent?.tools);
  if (issues.length) throw invalid(issues.join("; "));
  const t = new Date(ctx.clock.now());
  const trigger = triggerOf(b.graph);
  const w = await ctx.db.transaction(async (tx) => {
    const [row] = await tx.insert(workflows).values({
      orgId: c.orgId, ownerId: c.userId, agentId: agent?.userId ?? null, name: b.name, description: b.description ?? null, version: 1,
      graph: b.graph, trigger, status: b.status, budgetCentsRun: b.budgetCentsRun ?? null, source: o.source ?? null, createdAt: t, updatedAt: t,
    }).returning();
    let r = row!;
    if ((trigger as { kind?: string } | null)?.kind === "webhook") {
      [r] = await tx.update(workflows).set({ hookSecret: sealHookSecret(ctx, r.id, randomBytes(24).toString("base64url")) }).where(eq(workflows.id, r.id)).returning() as [WorkflowRow];
    }
    await tx.insert(workflowVersions).values({ workflowId: r.id, version: 1, name: r.name, description: r.description, graph: r.graph, trigger, budgetCentsRun: r.budgetCentsRun, createdBy: c.userId, createdAt: t });
    return r;
  });
  await writeAudit(ctx.db, { userId: c.userId, orgId: c.orgId, actor: o.actor ?? `device:${c.deviceId}`, action: "workflow.create", target: w.id, meta: { name: w.name, agentId: w.agentId, status: w.status, source: o.source ?? null, trigger: (trigger as { kind?: string } | null)?.kind ?? null } });
  if (w.status === "active") await syncSchedule(ctx, w);
  return w;
}

export async function patchWorkflow(ctx: Ctx, c: WfCaller, w: WorkflowRow, b: PatchWorkflowBody): Promise<WorkflowRow> {
  assertManageWorkflow(c, w);
  const agentId = b.agentId === undefined ? w.agentId : b.agentId;
  const agent = b.agentId !== undefined ? await agentFor(ctx, c, b.agentId) : agentId ? (await ctx.db.select().from(agents).where(eq(agents.userId, agentId)))[0] ?? null : null;
  const graph = (b.graph ?? w.graph) as WorkflowGraph;
  if (b.graph || b.agentId !== undefined) {
    const issues = graphIssues(graph, agent?.tools);
    if (issues.length) throw invalid(issues.join("; "));
  }
  const content = b.graph !== undefined || (b.name !== undefined && b.name !== w.name) || (b.description !== undefined && b.description !== w.description)
    || (b.budgetCentsRun !== undefined && b.budgetCentsRun !== w.budgetCentsRun) || (b.agentId !== undefined && b.agentId !== w.agentId);
  if (b.status === "active" && w.status === "paused" && orgKilledSettings(await orgSettings(ctx, w.orgId))) throw conflict("Your organization's kill switch is on");
  const t = new Date(ctx.clock.now());
  const trigger = triggerOf(graph);
  const r = await ctx.db.transaction(async (tx) => {
    const version = content ? w.version + 1 : w.version;
    const patch: Partial<typeof workflows.$inferInsert> = { updatedAt: t, version };
    if (b.name !== undefined) patch.name = b.name;
    if (b.description !== undefined) patch.description = b.description;
    if (b.agentId !== undefined) patch.agentId = b.agentId;
    if (b.graph !== undefined) { patch.graph = b.graph; patch.trigger = trigger; }
    if (b.status !== undefined) patch.status = b.status;
    if (b.budgetCentsRun !== undefined) patch.budgetCentsRun = b.budgetCentsRun;
    if ((trigger as { kind?: string } | null)?.kind === "webhook" && !w.hookSecret) patch.hookSecret = sealHookSecret(ctx, w.id, randomBytes(24).toString("base64url"));
    const [row] = await tx.update(workflows).set(patch).where(eq(workflows.id, w.id)).returning();
    if (content) {
      await tx.insert(workflowVersions).values({ workflowId: w.id, version, name: row!.name, description: row!.description, graph: row!.graph, trigger: row!.trigger, budgetCentsRun: row!.budgetCentsRun, createdBy: c.userId, createdAt: t });
    }
    return row!;
  });
  await writeAudit(ctx.db, { userId: c.userId, orgId: w.orgId, actor: `device:${c.deviceId}`, action: "workflow.update", target: w.id, meta: { keys: Object.keys(b), version: r.version, status: r.status } });
  await syncSchedule(ctx, r);
  return r;
}

async function orgSettings(ctx: Ctx, orgId: string) {
  const [o] = await ctx.db.select({ s: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  return o?.s ?? {};
}
const orgKilledSettings = (s: Record<string, unknown>) => !!(s as { killedAt?: unknown }).killedAt;

export async function listVersions(ctx: Ctx, w: WorkflowRow): Promise<WorkflowVersionDto[]> {
  const rows = await ctx.db.select().from(workflowVersions).where(eq(workflowVersions.workflowId, w.id)).orderBy(desc(workflowVersions.version));
  return rows.map((v) => ({ version: v.version, name: v.name, description: v.description, graph: v.graph as WorkflowGraph, budgetCentsRun: v.budgetCentsRun, createdBy: v.createdBy, createdAt: v.createdAt.toISOString() }));
}

/** Rollback = a new version with an old version's definition. */
export async function rollback(ctx: Ctx, c: WfCaller, w: WorkflowRow, version: number) {
  const v = await versionOf(ctx, w, version);
  const [row] = await ctx.db.select().from(workflowVersions).where(and(eq(workflowVersions.workflowId, w.id), eq(workflowVersions.version, version)));
  return patchWorkflow(ctx, c, w, { graph: v.graph, name: v.name, description: row?.description ?? null, budgetCentsRun: v.budgetCentsRun });
}

export async function rotateHookSecret(ctx: Ctx, c: WfCaller, w: WorkflowRow) {
  assertManageWorkflow(c, w);
  if ((w.trigger as { kind?: string } | null)?.kind !== "webhook") throw conflict("This workflow doesn't have a webhook trigger");
  const [r] = await ctx.db.update(workflows).set({ hookSecret: sealHookSecret(ctx, w.id, randomBytes(24).toString("base64url")) }).where(eq(workflows.id, w.id)).returning();
  await writeAudit(ctx.db, { userId: c.userId, orgId: w.orgId, actor: `device:${c.deviceId}`, action: "workflow.hook.rotate", target: w.id });
  return r!;
}

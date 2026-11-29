// Analytics rollups (ENTERPRISE §2.9, §6.8): daily per-org metrics in org_metrics, built from audit, agent_tasks and
// approvals, and the admin overview. Metric names: plain totals (`tasks_done`) and per-dimension ones
// (`tasks_done:agent:<id>`, `spend_cents:agent:<id>`, `spend_cents:group:<id>`).
//
// Knowledge metrics count audit events written by the knowledge service: `knowledge.answer` (meta.citations = number
// of citations) and `knowledge.search`; knowledge health (coverage, staleness, gaps) is added when 0011 lands.
import { and, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import type { AnalyticsDay, AnalyticsOverview } from "@hermes/protocol";
import { agents, agentTasks, approvals, audit, groupMembers, groups, memberships, orgMetrics, orgs, users } from "../db/schema";
import { baselineMinutes } from "./agents";

const dayStr = (d: Date) => d.toISOString().slice(0, 10);
const dayStart = (day: string) => new Date(`${day}T00:00:00.000Z`);

/** Recomputes one org-day (idempotent upsert). Returns the metrics written. */
export async function rollupDay(ctx: Ctx, orgId: string, day: string): Promise<Record<string, number>> {
  const from = dayStart(day), to = new Date(from.getTime() + 86_400_000);
  const m: Record<string, number> = {};
  const add = (k: string, v: number) => { if (v) m[k] = (m[k] ?? 0) + v; };
  const [o] = await ctx.db.select().from(orgs).where(eq(orgs.id, orgId));
  if (!o) return m;

  const inDay = and(eq(audit.orgId, orgId), gte(audit.at, from), lt(audit.at, to));
  const [au] = await ctx.db.select({ n: sql<number>`count(distinct ${audit.userId})::int` }).from(audit).innerJoin(users, eq(users.id, audit.userId)).where(and(inDay, eq(users.kind, "person")));
  add("active_users", au?.n ?? 0);
  const acts = await ctx.db.select({ action: audit.action, n: sql<number>`count(*)::int`, cited: sql<number>`count(*) filter (where coalesce((${audit.meta}->>'citations')::int, 0) > 0)::int` })
    .from(audit).where(inDay).groupBy(audit.action);
  for (const a of acts) {
    if (a.action === "knowledge.answer") { add("questions", a.n); add("answers_cited", a.cited); }
    if (a.action === "knowledge.search") add("searches", a.n);
    if (a.action === "policy.deny") add("blocked_actions", a.n);
    if (a.action === "run.tainted") add("tainted_runs", a.n);
    if (a.action === "agent.escalation") add("escalations", a.n);
    if (a.action.startsWith("dlp.")) add("dlp_hits", a.n);
    if (a.action === "exposure.fix") add("exposure_fixes", a.n);
    if (a.action === "workflow.run.succeeded") add("workflow_runs_succeeded", a.n);
    if (a.action === "workflow.run.failed") add("workflow_runs_failed", a.n);
  }

  const ags = await ctx.db.select().from(agents).where(eq(agents.orgId, orgId));
  const tasks = await ctx.db.select({ agentId: agentTasks.agentId, status: agentTasks.status, accepted: agentTasks.accepted, proposal: agentTasks.proposal, cost: agentTasks.costCents })
    .from(agentTasks).where(and(eq(agentTasks.orgId, orgId), gte(agentTasks.finishedAt, from), lt(agentTasks.finishedAt, to)));
  const owners = new Map(ags.map((a) => [a.userId, a]));
  const ownerGroups = new Map<string, string[]>();
  if (ags.length) {
    const gm = await ctx.db.select({ userId: groupMembers.userId, groupId: groupMembers.groupId }).from(groupMembers).innerJoin(groups, eq(groups.id, groupMembers.groupId))
      .where(and(eq(groups.orgId, orgId), inArray(groupMembers.userId, [...new Set(ags.map((a) => a.ownerId))])));
    for (const g of gm) ownerGroups.set(g.userId, [...(ownerGroups.get(g.userId) ?? []), g.groupId]);
  }
  for (const t of tasks) {
    const a = owners.get(t.agentId);
    if (t.proposal) {
      if (t.accepted === true) add("proposals_accepted", 1);
      if (t.accepted === false) add("proposals_rejected", 1);
    } else if (t.status === "done") {
      add("tasks_done", 1); add(`tasks_done:agent:${t.agentId}`, 1);
      const hrs = baselineMinutes(o, a?.template ?? null) / 60;
      add("hours_saved", hrs); add(`hours_saved:agent:${t.agentId}`, hrs);
    } else if (t.status === "failed") add("tasks_failed", 1);
    if (t.cost) {
      add("spend_cents", t.cost); add(`spend_cents:agent:${t.agentId}`, t.cost);
      for (const g of (a ? ownerGroups.get(a.ownerId) : undefined) ?? []) add(`spend_cents:group:${g}`, t.cost);
    }
  }

  const aps = await ctx.db.select({ status: approvals.status, n: sql<number>`count(*)::int` }).from(approvals)
    .where(and(eq(approvals.orgId, orgId), gte(approvals.createdAt, from), lt(approvals.createdAt, to))).groupBy(approvals.status);
  for (const a of aps) { add("approvals_requested", a.n); add(`approvals_${a.status}`, a.n); }

  await ctx.db.delete(orgMetrics).where(and(eq(orgMetrics.orgId, orgId), eq(orgMetrics.day, day)));
  const rows = Object.entries(m).map(([metric, value]) => ({ orgId, day, metric, value: Math.round(value * 1000) / 1000 }));
  if (rows.length) await ctx.db.insert(orgMetrics).values(rows);
  return m;
}

/** Job: today and yesterday for every live org. */
export async function rollupOnce(ctx: Ctx) {
  const now = new Date(ctx.clock.now());
  const days = [dayStr(new Date(now.getTime() - 86_400_000)), dayStr(now)];
  const live = await ctx.db.select({ id: orgs.id }).from(orgs).where(isNull(orgs.deletedAt));
  for (const o of live) for (const d of days) await rollupDay(ctx, o.id, d);
  return live.length;
}

const SERIES_METRICS: Record<string, keyof Omit<AnalyticsDay, "day">> = {
  questions: "questions", answers_cited: "answersCited", searches: "searches", active_users: "activeUsers", tasks_done: "tasksDone", hours_saved: "hoursSaved", spend_cents: "spendCents",
};

const STALE_MS = 180 * 86_400_000;

/**
 * Knowledge health (E2.6 hook): counts straight from the knowledge tables (0011). Guarded: each table is checked with
 * to_regclass, so this returns nulls on databases without knowledge. `coverage` = cited answers / questions asked.
 */
export async function knowledgeHealth(ctx: Ctx, orgId: string, citedRate: number | null) {
  const has = async (t: string) => !!(await ctx.db.execute<{ t: string | null }>(sql`select to_regclass(${`public.${t}`})::text as t`))[0]?.t;
  const out = { coverage: citedRate, staleness: null as number | null, openGaps: null as number | null, documents: null as number | null, staleDocuments: null as number | null,
    verifiedAnswers: null as number | null, answersDueReview: null as number | null, openConflicts: null as number | null };
  const now = new Date(ctx.clock.now()).toISOString();
  if (await has("gaps")) out.openGaps = Number((await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from gaps where org_id = ${orgId} and status = 'open'`))[0]?.n ?? 0);
  if (await has("documents")) {
    const [d] = await ctx.db.execute<{ n: number; stale: number }>(sql`select count(*)::int as n, count(*) filter (where updated_at_source < ${new Date(ctx.clock.now() - STALE_MS).toISOString()}::timestamptz)::int as stale
      from documents where org_id = ${orgId} and deleted_at is null`);
    out.documents = Number(d?.n ?? 0); out.staleDocuments = Number(d?.stale ?? 0);
    out.staleness = out.documents ? out.staleDocuments / out.documents : null;
  }
  if (await has("answers")) {
    const [a] = await ctx.db.execute<{ v: number; due: number }>(sql`select count(*) filter (where status = 'verified')::int as v,
      count(*) filter (where status = 'verified' and review_at < ${now}::timestamptz)::int as due from answers where org_id = ${orgId}`);
    out.verifiedAnswers = Number(a?.v ?? 0); out.answersDueReview = Number(a?.due ?? 0);
  }
  if (await has("conflicts")) out.openConflicts = Number((await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from conflicts where org_id = ${orgId} and status = 'open'`))[0]?.n ?? 0);
  return out;
}

export async function overview(ctx: Ctx, orgId: string, from: string, to: string): Promise<AnalyticsOverview> {
  const rows = await ctx.db.select({ metric: orgMetrics.metric, value: sql<number>`sum(${orgMetrics.value})::float8` }).from(orgMetrics)
    .where(and(eq(orgMetrics.orgId, orgId), gte(orgMetrics.day, from), sql`${orgMetrics.day} <= ${to}`)).groupBy(orgMetrics.metric);
  const v = new Map(rows.map((r) => [r.metric, Number(r.value)]));
  const g = (k: string) => v.get(k) ?? 0;
  const ags = await ctx.db.select({ id: agents.userId, name: agents.name, stage: agents.stage, spent: agents.spentCentsMonth, budget: agents.budgetCentsMonth }).from(agents).where(eq(agents.orgId, orgId));
  const grp = await ctx.db.select({ id: groups.id, name: groups.name }).from(groups).where(eq(groups.orgId, orgId));
  const [mem] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, orgId), eq(memberships.status, "active"), eq(users.kind, "person")));
  const [peak] = await ctx.db.select({ n: sql<number>`coalesce(max(${orgMetrics.value}), 0)::float8` }).from(orgMetrics)
    .where(and(eq(orgMetrics.orgId, orgId), eq(orgMetrics.metric, "active_users"), gte(orgMetrics.day, from), sql`${orgMetrics.day} <= ${to}`));
  const questions = g("questions");
  const daily = await ctx.db.select({ day: orgMetrics.day, metric: orgMetrics.metric, value: orgMetrics.value }).from(orgMetrics)
    .where(and(eq(orgMetrics.orgId, orgId), gte(orgMetrics.day, from), sql`${orgMetrics.day} <= ${to}`, inArray(orgMetrics.metric, Object.keys(SERIES_METRICS))));
  const series: AnalyticsDay[] = [];
  for (let t = dayStart(from).getTime(); t <= dayStart(to).getTime() && series.length < 400; t += 86_400_000) {
    series.push({ day: dayStr(new Date(t)), questions: 0, answersCited: 0, searches: 0, activeUsers: 0, tasksDone: 0, hoursSaved: 0, spendCents: 0 });
  }
  for (const r of daily) {
    const row = series.find((x) => x.day === String(r.day).slice(0, 10));
    if (row) row[SERIES_METRICS[r.metric]!] = Number(r.value);
  }
  return {
    from, to,
    adoption: { members: mem?.n ?? 0, peakDailyActive: Number(peak?.n ?? 0), activeUserDays: g("active_users") },
    questions: { asked: questions, searches: g("searches"), answersWithCitations: g("answers_cited"), citedRate: questions ? g("answers_cited") / questions : null },
    tasksByAgent: ags.map((a) => ({ agentId: a.id, name: a.name, stage: a.stage, done: g(`tasks_done:agent:${a.id}`), hoursSaved: g(`hours_saved:agent:${a.id}`) })),
    tasks: { done: g("tasks_done"), failed: g("tasks_failed"), proposalsAccepted: g("proposals_accepted"), proposalsRejected: g("proposals_rejected") },
    hoursSaved: Math.round(g("hours_saved") * 10) / 10,
    spend: {
      totalCents: g("spend_cents"),
      byAgent: ags.map((a) => ({ agentId: a.id, name: a.name, cents: g(`spend_cents:agent:${a.id}`), monthCents: a.spent, budgetCents: a.budget })),
      byTeam: grp.map((x) => ({ groupId: x.id, name: x.name, cents: g(`spend_cents:group:${x.id}`) })).filter((x) => x.cents > 0),
    },
    knowledgeHealth: await knowledgeHealth(ctx, orgId, questions ? g("answers_cited") / questions : null),
    risk: {
      blockedActions: g("blocked_actions"), approvalsRequested: g("approvals_requested"), approvalsDenied: g("approvals_denied"),
      approvalsExpired: g("approvals_expired"), taintedRuns: g("tainted_runs"), escalations: g("escalations"), dlpHits: g("dlp_hits"), exposureFixes: g("exposure_fixes"),
    },
    series,
  };
}


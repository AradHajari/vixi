// Teammate scorecard, digests, monthly budget enforcement, delegations, and org context (BE-24).
import { hasPermission, kitById, PROMOTION_MIN_ACCEPT_RATE, PROMOTION_MIN_PROPOSALS, type Scorecard } from "@hermes/protocol";
import { and, desc, eq, gte, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import { agents, agentTasks, approvals, audit, delegations, users } from "../db/schema";
import { conflict, forbidden, invalid, notFound } from "../lib/errors";
import { writeAudit } from "./audit";
import { ensureModelKey, keySpendUsd, setKeyBudget } from "./litellm";
import { notifyUser, workUrl } from "./notify";
import { type OrgRow } from "../lib/org";
import { applyEntitlements } from "./entitlements";
import { cutOff, getAgent, proposalStats, type AgentCaller, type AgentRow, type TaskRow } from "./agents";

const now = (ctx: Ctx) => new Date(ctx.clock.now());
const actorOf = (c: AgentCaller) => `user:${c.userId}`;

// ---------------------------------------------------------------- scorecard

export function baselineMinutes(o: Pick<OrgRow, "settings">, template: string | null): number {
  const custom = (o.settings as { hoursBaseline?: Record<string, number> } | null)?.hoursBaseline;
  if (template && custom && typeof custom[template] === "number") return custom[template]!;
  if (custom && typeof custom.default === "number") return custom.default;
  return (template ? kitById(template)?.baselineMinutesPerTask : undefined) ?? 15;
}

export async function scorecard(ctx: Ctx, a: AgentRow, o: OrgRow): Promise<Scorecard> {
  const [t] = await ctx.db.select({
    done: sql<number>`count(*) filter (where ${agentTasks.status} = 'done')::int`,
    failed: sql<number>`count(*) filter (where ${agentTasks.status} = 'failed')::int`,
    avgCost: sql<number | null>`avg(${agentTasks.costCents}) filter (where ${agentTasks.status} = 'done')`,
  }).from(agentTasks).where(and(eq(agentTasks.agentId, a.userId), isNull(agentTasks.proposal)));
  const p = await proposalStats(ctx, a.userId);
  const [ap] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(approvals).where(eq(approvals.requesterId, a.userId));
  const [es] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(audit).where(and(eq(audit.userId, a.userId), eq(audit.action, "agent.escalation")));
  const base = baselineMinutes(o, a.template);
  const done = t?.done ?? 0;
  return {
    agentId: a.userId, tasksDone: done, tasksFailed: t?.failed ?? 0,
    proposals: { total: p.total, decided: p.decided, accepted: p.accepted }, acceptRate: p.decided ? p.accepted / p.decided : null,
    avgCostCents: t?.avgCost == null ? null : Math.round(Number(t.avgCost)), escalations: (ap?.n ?? 0) + (es?.n ?? 0),
    hoursSaved: Math.round(((done + p.accepted) * base) / 6) / 10, baselineMinutesPerTask: base,
    spentCentsMonth: a.spentCentsMonth, budgetCentsMonth: a.budgetCentsMonth,
    promotion: { eligible: p.decided >= PROMOTION_MIN_PROPOSALS && p.rate >= PROMOTION_MIN_ACCEPT_RATE, needed: Math.max(0, PROMOTION_MIN_PROPOSALS - p.decided), rate: p.rate },
  };
}

// ---------------------------------------------------------------- digests

export interface Digest { agentId: string; ownerId: string; from: string; to: string; done: number; waiting: number; blocked: number; spendCents: number; subject: string; text: string }

export async function composeDigest(ctx: Ctx, a: AgentRow, from: Date, to: Date): Promise<Digest> {
  const rows = await ctx.db.select().from(agentTasks).where(and(eq(agentTasks.agentId, a.userId), gte(agentTasks.createdAt, from), lt(agentTasks.createdAt, to)));
  const open = await ctx.db.select().from(agentTasks).where(and(eq(agentTasks.agentId, a.userId), eq(agentTasks.status, "waiting_approval")));
  const done = rows.filter((r) => r.status === "done" && !r.proposal);
  const blocked = rows.filter((r) => r.status === "failed");
  const spend = rows.reduce((s, r) => s + r.costCents, 0);
  const list = (xs: TaskRow[]) => xs.slice(0, 10).map((x) => `- ${x.title}`).join("\n");
  const period = a.digest?.cadence === "daily" ? "today" : "this week";
  const text = [
    `${a.name} ${period}: ${done.length} done, ${open.length} waiting on you, ${blocked.length} blocked, $${(spend / 100).toFixed(2)} spent.`,
    done.length ? `\nDone:\n${list(done)}` : "",
    open.length ? `\nWaiting on you:\n${list(open)}` : "",
    blocked.length ? `\nBlocked:\n${list(blocked)}` : "",
    a.budgetCentsMonth ? `\nBudget: $${(a.spentCentsMonth / 100).toFixed(2)} of $${(a.budgetCentsMonth / 100).toFixed(2)} this month.` : "",
  ].filter(Boolean).join("\n");
  return {
    agentId: a.userId, ownerId: a.ownerId, from: from.toISOString(), to: to.toISOString(), done: done.length, waiting: open.length, blocked: blocked.length,
    spendCents: spend, subject: `${a.name}: your ${a.digest?.cadence === "daily" ? "daily" : "weekly"} digest`, text,
  };
}

/** Job: sends due digests (daily = every 24 h, weekly = every 7 days, from the last one). Returns the digests sent. */
export async function runDigests(ctx: Ctx): Promise<Digest[]> {
  const t = now(ctx);
  const rows = await ctx.db.select().from(agents).where(inArray(agents.stage, ["shadow", "supervised", "autonomous", "paused"]));
  const sent: Digest[] = [];
  for (const a of rows) {
    const cadence = a.digest?.cadence;
    if (cadence !== "daily" && cadence !== "weekly") continue;
    const period = (cadence === "daily" ? 1 : 7) * 86_400_000;
    const last = a.digest?.lastSentAt ? Date.parse(a.digest.lastSentAt) : a.createdAt.getTime();
    if (t.getTime() - last < period) continue;
    const d = await composeDigest(ctx, a, new Date(t.getTime() - period), t);
    await notifyUser(ctx, a.ownerId, { kind: "agent_digest", subject: d.subject, text: d.text, url: workUrl(ctx, `teammates/${a.userId}`), push: true, slack: a.digest?.channel === "slack", data: { agentId: a.userId } });
    await ctx.db.update(agents).set({ digest: { ...(a.digest ?? { cadence, channel: "email" }), lastSentAt: t.toISOString() } }).where(eq(agents.userId, a.userId));
    await writeAudit(ctx.db, { userId: a.userId, orgId: a.orgId, actor: "system:digest", action: "agent.digest", target: a.userId, meta: { done: d.done, waiting: d.waiting, blocked: d.blocked, spendCents: d.spendCents } });
    sent.push(d);
  }
  return sent;
}

// ---------------------------------------------------------------- budgets

/** Applies the monthly cap to the agent's LiteLLM key (max_budget, 30-day window). */
export async function syncAgentBudget(ctx: Ctx, a: Pick<AgentRow, "userId" | "budgetCentsMonth">): Promise<boolean> {
  if (!ctx.env.MODEL_PROXY_URL) return true;
  await ensureModelKey(ctx, a.userId); // the org plan's models
  await applyEntitlements(ctx, a.userId, "system:agent"); // records the key plan so plan sync won't reset the budget later
  return setKeyBudget(ctx, a.userId, a.budgetCentsMonth > 0 ? a.budgetCentsMonth / 100 : null);
}

/** Job: refreshes spend; at 100% of the monthly budget the agent is paused and its owner told. */
export async function checkAgentBudgets(ctx: Ctx): Promise<string[]> {
  const rows = await ctx.db.select().from(agents).where(and(ne(agents.stage, "retired"), sql`${agents.budgetCentsMonth} > 0`));
  const monthStart = new Date(Date.UTC(now(ctx).getUTCFullYear(), now(ctx).getUTCMonth(), 1));
  const paused: string[] = [];
  for (const a of rows) {
    const usd = await keySpendUsd(ctx, a.userId);
    let spent: number;
    if (usd !== null) spent = Math.round(usd * 100);
    else {
      const [r] = await ctx.db.select({ s: sql<number>`coalesce(sum(${agentTasks.costCents}), 0)::int` }).from(agentTasks).where(and(eq(agentTasks.agentId, a.userId), gte(agentTasks.createdAt, monthStart)));
      spent = r?.s ?? 0;
    }
    if (spent !== a.spentCentsMonth) await ctx.db.update(agents).set({ spentCentsMonth: spent }).where(eq(agents.userId, a.userId));
    if (spent >= a.budgetCentsMonth && a.stage !== "paused") {
      await ctx.db.update(agents).set({ stage: "paused", updatedAt: now(ctx) }).where(eq(agents.userId, a.userId));
      await cutOff(ctx, a.userId, "system:budget", "monthly budget used");
      await writeAudit(ctx.db, { userId: a.userId, orgId: a.orgId, actor: "system:budget", action: "agent.budget.paused", target: a.userId, meta: { spentCents: spent, budgetCents: a.budgetCentsMonth, previousStage: a.stage } });
      await notifyUser(ctx, a.ownerId, {
        kind: "agent_budget", subject: `${a.name} is paused: monthly budget used`,
        text: `${a.name} has spent $${(spent / 100).toFixed(2)} of its $${(a.budgetCentsMonth / 100).toFixed(2)} monthly budget, so it's paused. Raise the budget and resume it, or it resumes next month.`,
        url: workUrl(ctx, `teammates/${a.userId}`),
      });
      paused.push(a.userId);
    }
  }
  return paused;
}

// ---------------------------------------------------------------- delegations

export async function createDelegation(ctx: Ctx, c: AgentCaller, b: { agentId: string; tools: string[]; resources: Record<string, string[]>; expiresAt: string }) {
  const a = await getAgent(ctx, c.orgId, b.agentId);
  if (a.stage === "retired") throw conflict("This teammate is retired");
  const exp = new Date(b.expiresAt);
  if (exp.getTime() <= ctx.clock.now()) throw invalid("expiresAt must be in the future");
  if (exp.getTime() - ctx.clock.now() > 90 * 86_400_000) throw invalid("Delegations last at most 90 days");
  const [d] = await ctx.db.insert(delegations).values({ orgId: c.orgId, grantorId: c.userId, agentId: a.userId, tools: b.tools, resources: b.resources, expiresAt: exp, createdAt: now(ctx) }).returning();
  await writeAudit(ctx.db, { userId: c.userId, orgId: c.orgId, actor: actorOf(c), action: "delegation.grant", target: d!.id, meta: { agentId: a.userId, tools: b.tools, resources: b.resources, expiresAt: exp.toISOString() } });
  return delegationDto(d!);
}

export const delegationDto = (d: typeof delegations.$inferSelect) => ({
  id: d.id, agentId: d.agentId, grantorId: d.grantorId, tools: d.tools, resources: d.resources, expiresAt: d.expiresAt.toISOString(),
  revokedAt: d.revokedAt?.toISOString() ?? null, createdAt: d.createdAt.toISOString(),
});

export async function listDelegations(ctx: Ctx, c: AgentCaller, agentId?: string) {
  const conds = [eq(delegations.orgId, c.orgId)];
  if (agentId) conds.push(eq(delegations.agentId, agentId));
  if (!hasPermission(c.role, "agents.manage")) conds.push(eq(delegations.grantorId, c.userId));
  return (await ctx.db.select().from(delegations).where(and(...conds)).orderBy(desc(delegations.createdAt))).map(delegationDto);
}

export async function revokeDelegation(ctx: Ctx, c: AgentCaller, id: string) {
  const [d] = await ctx.db.select().from(delegations).where(and(eq(delegations.id, id), eq(delegations.orgId, c.orgId)));
  if (!d) throw notFound("Delegation not found");
  if (d.grantorId !== c.userId && !hasPermission(c.role, "agents.manage")) throw forbidden("Only the person who granted it or an admin can revoke it");
  if (!d.revokedAt) await ctx.db.update(delegations).set({ revokedAt: now(ctx) }).where(eq(delegations.id, id));
  await writeAudit(ctx.db, { userId: c.userId, orgId: c.orgId, actor: actorOf(c), action: "delegation.revoke", target: id, meta: { agentId: d.agentId } });
}

// ---------------------------------------------------------------- org context (for GET /internal/org/context, owned by E1)

/** The `agent` block of the org context for an agent user, or null for people. */
export async function agentContext(ctx: Ctx, userId: string) {
  const [r] = await ctx.db.select({ a: agents, ownerName: users.name }).from(agents).innerJoin(users, eq(users.id, agents.ownerId)).where(eq(agents.userId, userId));
  if (!r) return null;
  return { job: r.a.job, ownerId: r.a.ownerId, ownerName: r.ownerName, stage: r.a.stage, browserDomains: r.a.browserDomains, tools: r.a.tools, template: r.a.template };
}

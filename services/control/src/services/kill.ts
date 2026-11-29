// Kill switch (CONTRACT §2, ENTERPRISE §2.7): per agent, workflow, connector or the whole org. Agents and the org are
// also cut off through the existing revocation path (device revoke → edge drops sockets; instance token cleared; the
// instance is put to sleep, which closes its tunnel), so it takes effect within seconds. Policy evaluate denies
// everything for a killed org and for paused agents.
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import type { Ctx } from "../context";
import { agents, audit, instances, memberships, orgConnections, orgs, workflows } from "../db/schema";
import { notFound } from "../lib/errors";
import { cutOff } from "./agents";
import { writeAudit } from "./audit";
import { cancelRuns } from "./workflows/engine";
import { resyncOrgSchedules, syncSchedule } from "./workflows/queue";

export interface KillCaller { userId: string; deviceId: string; orgId: string }
export interface KillResult { target: string; id: string | null; resumed: boolean; affected: number; elapsedMs: number }

const actor = (c: KillCaller) => `device:${c.deviceId}`;

async function lastKillMeta(ctx: Ctx, orgId: string, action: string, target: string) {
  const [r] = await ctx.db.select({ meta: audit.meta }).from(audit).where(and(eq(audit.orgId, orgId), eq(audit.action, action), eq(audit.target, target))).orderBy(desc(audit.id)).limit(1);
  return (r?.meta ?? {}) as Record<string, unknown>;
}

async function killAgent(ctx: Ctx, c: KillCaller, id: string, reason: string) {
  const [a] = await ctx.db.select().from(agents).where(and(eq(agents.userId, id), eq(agents.orgId, c.orgId)));
  if (!a) throw notFound("Teammate not found");
  if (a.stage !== "retired") await ctx.db.update(agents).set({ stage: "paused", updatedAt: new Date(ctx.clock.now()) }).where(eq(agents.userId, id));
  await cutOff(ctx, id, actor(c), reason);
  return a.stage;
}

export async function kill(ctx: Ctx, c: KillCaller, b: { target: "agent" | "workflow" | "connector" | "org"; id?: string; resume: boolean; reason?: string }): Promise<KillResult> {
  const t0 = Date.now();
  const reason = b.reason?.trim() || "kill switch";
  let affected = 0;
  const id = b.id ?? null;
  const done = async (action: string, target: string, meta: Record<string, unknown>) => {
    await writeAudit(ctx.db, { userId: c.userId, orgId: c.orgId, actor: actor(c), action, target, meta: { reason, ...meta } });
    return { target: b.target, id, resumed: b.resume, affected, elapsedMs: Date.now() - t0 };
  };

  if (b.target === "agent") {
    if (b.resume) {
      const [a] = await ctx.db.select().from(agents).where(and(eq(agents.userId, id!), eq(agents.orgId, c.orgId)));
      if (!a) throw notFound("Teammate not found");
      // Back to where it was, but never straight past supervised: autonomy is re-earned through the stage endpoint.
      const prev = String((await lastKillMeta(ctx, c.orgId, "kill.agent", id!)).previousStage ?? "shadow");
      const to = prev === "autonomous" ? "supervised" : ["draft", "shadow", "supervised"].includes(prev) ? prev : "shadow";
      if (a.stage === "paused") await ctx.db.update(agents).set({ stage: to as "shadow", updatedAt: new Date(ctx.clock.now()) }).where(eq(agents.userId, id!));
      affected = 1;
      return done("kill.agent.resume", id!, { to });
    }
    const prev = await killAgent(ctx, c, id!, reason);
    affected = 1;
    return done("kill.agent", id!, { previousStage: prev });
  }

  if (b.target === "workflow") {
    const [w] = await ctx.db.select().from(workflows).where(and(eq(workflows.id, id!), eq(workflows.orgId, c.orgId)));
    if (!w) throw notFound("Workflow not found");
    const prev = b.resume ? String((await lastKillMeta(ctx, c.orgId, "kill.workflow", id!)).previousStatus ?? "active") : w.status;
    const [nw] = await ctx.db.update(workflows).set({ status: b.resume ? (prev as "active") : "paused", updatedAt: new Date(ctx.clock.now()) }).where(eq(workflows.id, id!)).returning();
    await syncSchedule(ctx, nw!);
    affected = 1 + (b.resume ? 0 : await cancelRuns(ctx, { orgId: c.orgId, workflowId: id! }, `kill switch: ${reason}`));
    return done(b.resume ? "kill.workflow.resume" : "kill.workflow", id!, b.resume ? { to: prev } : { previousStatus: w.status });
  }

  if (b.target === "connector") {
    const [oc] = await ctx.db.select().from(orgConnections).where(and(eq(orgConnections.id, id!), eq(orgConnections.orgId, c.orgId)));
    if (!oc) throw notFound("Connector not found");
    await ctx.db.update(orgConnections).set({ status: b.resume ? "active" : "paused" }).where(eq(orgConnections.id, id!));
    affected = 1;
    return done(b.resume ? "kill.connector.resume" : "kill.connector", id!, { provider: oc.provider });
  }

  // ---- org
  const [o] = await ctx.db.select().from(orgs).where(eq(orgs.id, c.orgId));
  const settings = { ...(o!.settings ?? {}) } as Record<string, unknown>;
  if (b.resume) {
    delete settings.killedAt; delete settings.killedBy;
    await ctx.db.update(orgs).set({ settings }).where(eq(orgs.id, c.orgId));
    await ctx.db.update(orgConnections).set({ status: "active" }).where(and(eq(orgConnections.orgId, c.orgId), eq(orgConnections.status, "paused")));
    // Teammates stay paused: each owner resumes theirs (POST /agents/:id/stage or the agent kill resume).
    return done("kill.org.resume", c.orgId, {});
  }
  settings.killedAt = new Date(ctx.clock.now()).toISOString();
  settings.killedBy = c.userId;
  await ctx.db.update(orgs).set({ settings }).where(eq(orgs.id, c.orgId));
  const live = await ctx.db.select({ id: agents.userId, stage: agents.stage }).from(agents).where(and(eq(agents.orgId, c.orgId), ne(agents.stage, "retired")));
  await Promise.all(live.map(async (a) => {
    await killAgent(ctx, c, a.id, reason);
    await writeAudit(ctx.db, { userId: c.userId, orgId: c.orgId, actor: actor(c), action: "kill.agent", target: a.id, meta: { reason, previousStage: a.stage, via: "org" } });
  }));
  await ctx.db.update(workflows).set({ status: "paused", updatedAt: new Date(ctx.clock.now()) }).where(and(eq(workflows.orgId, c.orgId), ne(workflows.status, "paused")));
  const runsCancelled = await cancelRuns(ctx, { orgId: c.orgId }, `kill switch: ${reason}`);
  await resyncOrgSchedules(ctx, c.orgId);
  await ctx.db.update(orgConnections).set({ status: "paused" }).where(and(eq(orgConnections.orgId, c.orgId), eq(orgConnections.status, "active")));
  // People's Tutis: their tunnels close (sleep); policy denies every action while the org is killed.
  const people = await ctx.db.select({ userId: memberships.userId }).from(memberships).innerJoin(instances, eq(instances.userId, memberships.userId))
    .where(and(eq(memberships.orgId, c.orgId), inArray(instances.status, ["running", "waking", "provisioning"])));
  const liveIds = new Set(live.map((a) => a.id));
  await Promise.all(people.filter((p) => !liveIds.has(p.userId)).map((p) =>
    ctx.orchestrator.sleep(p.userId, { force: true, actor: actor(c), reason: "org kill switch" }).catch(() => undefined)));
  affected = live.length + people.length;
  return done("kill.org", c.orgId, { agents: live.map((a) => ({ id: a.id, previousStage: a.stage })), instancesSlept: people.length, runsCancelled });
}


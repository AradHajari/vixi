// The Vixi plan as a coding-agent meter (same shape as hermes_node/usage_meter.py): the daily allowance and where the person
// stands, plus Vixi's own counted spend for today, this week and this month (the usage ledger). Nothing is estimated.
import { and, eq, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import { usageEvents } from "../db/schema";
import { planUsageFor } from "./plan-usage";

async function spend(ctx: Ctx, userId: string, sinceMs: number): Promise<number> {
  const [r] = await ctx.db.select({ c: sql<number>`coalesce(sum(${usageEvents.costMicros}), 0)::float8` }).from(usageEvents)
    .where(and(eq(usageEvents.userId, userId), sql`${usageEvents.occurredAt} >= ${new Date(sinceMs).toISOString()}::timestamptz`));
  return (r?.c ?? 0) / 1e6;
}

export async function codingMeterForVixi(ctx: Ctx, userId: string) {
  const now = ctx.clock.now();
  const [p, day, week, month] = await Promise.all([planUsageFor(ctx, userId), spend(ctx, userId, now - (now % 86_400_000)), spend(ctx, userId, now - 7 * 86_400_000), spend(ctx, userId, now - 30 * 86_400_000)]);
  const t = (cost: number) => ({ input: null, output: null, cacheRead: null, cacheWrite: null, reasoning: null, costUsd: Math.round(cost * 1e4) / 1e4, sessions: null });
  return {
    agent: "vixi", label: "Vixi plan", installed: true, connected: true, plan: p.planName, planDetail: p.scope === "organization" ? "organization credits" : null,
    windows: p.limitUsd === null ? [] : [{ id: "day", label: "Daily allowance", usedFraction: p.fraction, resetsAt: p.resetsAt, status: p.reached ? "limited" : "ok", source: "Vixi plan ledger" }],
    tokens: { day: t(day), week: t(week), month: t(month) }, byProject: [],
    notReported: ["token counts (the plan meters money, not tokens)", "per project (set when the project API lands)"],
    source: "Vixi usage ledger", asOf: new Date(now).toISOString(),
  };
}
